"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardHead, Drawer, dur as duration, Empty, Field, PageHead, Pill, Seg, useNow, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConCells, ConShare, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { copyText } from "@/utils/copy";
import { agoS, ranApi, useRanPoll, useRanRefresh, type Alarm, type Proc } from "@/utils/ran/api";
import { ErrLine, useRanAdmin } from "./RanTab";
import { ConfirmAction, ConfirmBox } from "../Confirm";
import { exitAlarmOf, lastKnown, offAir, ProcPill, replacementOf } from "../net/common";
import { fullTime } from "../ops/shared";

// The RAN tab of Deploy: TOSSI RAN stacks built and run from the OCUDU-RAN tree on the RAN server. Pick a stack, set
// it up (its knobs, its config files from configs/, edited in place with a dated backup, any other variable it reads),
// then check (requirements, read-only), build (compiles here, clones nothing), deploy (starts the components in order,
// health-gated) or stop it. One job runs at a time; its log, the components, every RAN process on the host and the
// stack's history are below.

const SUB =
  "Pick a RAN stack (a gNB, CU or DU set-up with its radio), set it up in Configs, then check, build and deploy it from the OCUDU-RAN tree on the RAN server; nothing is cloned. The TossiCore tab deploys the 5G core.";

type Stack = {
  name: string;
  group: string;
  desc: string;
  error?: string;
  components?: string[];
  start_order?: string[];
  needs?: string[];
  oai_branch?: string;
  ocudu?: { branch: string; local: string; merged: boolean | null; build_dir: string; built: boolean; targets: string; cmake: string } | null;
  configs?: { name: string; exists: boolean }[];
};
type JobState = "running" | "ok" | "failed" | "cancelled" | "orphaned" | "lost";
type Job = { id: string; stack: string; action: string; cmd: string; state: JobState; rc: number | null; started: number; ended: number | null };
type Stacks = { tree: string; groups: string[]; stacks: Stack[] };
type Knob = { key: string; choices: string[]; label: string; help: string; value: string; when: [string, string] | null };
type Slot = {
  key: string;
  label: string;
  help: string;
  value: string;
  own: boolean;
  when: [string, string] | null;
  files: { name: string; path: string; exists: boolean; editable: boolean }[];
};
type Cfg = { knobs: Knob[]; slots: Slot[]; other: Record<string, string>; choices: string[] };
type Comp = { name: string; state: "up" | "down"; pid: string | null };
/** The RAN processes on the RAN host and the cells they report, from /api/servers: the same records as /api/state
 *  without the cells' history. */
const useHostProcs = () => useRanPoll<{ procs: Proc[]; cells?: { endpoint: string; pci: number; stale: boolean; ues: number }[] }>("/api/servers", 2000);

const JOB_TONE: Record<JobState, Tone> = { running: "info", ok: "ok", failed: "danger", cancelled: "idle", orphaned: "danger", lost: "idle" };
const JOB_WORD: Record<JobState, string> = { running: "running", ok: "ok", failed: "failed", cancelled: "cancelled", orphaned: "orphaned", lost: "lost" };
// a job state this page does not know yet: in its own words, neutral
const jobTone = (s: string): Tone => JOB_TONE[s as JobState] ?? "idle";
const jobWord = (s: string) => JOB_WORD[s as JobState] ?? s;
type Action = { key: string; label: string; hint: string; confirm?: boolean };
// what a confirmed action does to the network, said before it runs
const ACT_DETAIL: Record<string, string> = {
  all: "Checks the RAN server, compiles this stack, then starts its components in order. A cell that comes up goes on air, and UEs can attach to it.",
  deploy: "Starts this stack's components in order on the RAN server. A cell that comes up goes on air, and UEs can attach to it.",
  stop: "Stops this stack's components: their cells go off the air and every UE on them drops.",
};
const ACTIONS: Action[] = [
  { key: "all", label: "Check, build & deploy", hint: "one job: the requirements check, then compile, then start every component in order", confirm: true },
  { key: "check", label: "Check", hint: "system requirements, read-only" },
  { key: "build", label: "Build", hint: "compile this stack from this tree; nothing is cloned" },
  { key: "deploy", label: "Deploy", hint: "start the components in order", confirm: true },
  { key: "stop", label: "Stop", hint: "stop this stack", confirm: true },
];
// how long a job ran, or has run so far: "12 s", "3 min 5 s", as everywhere in the NMS
const dur = (j: Job) => duration((j.ended ?? Date.now() / 1000) - j.started);
// how a job log line reads: a requirement met or not, its fix, a warning, a section, a command
const LINE: [RegExp, string][] = [
  [/^\s*ok\s/, "is-ok"],
  [/^\s*no\s|^XX\s|\[E\]|\bERROR\b|\bfailed\b|died during/, "is-bad"],
  [/^\s+(fix|installed by):/, "is-fix"],
  [/^!!\s/, "is-warn"],
  [/^==\s/, "is-head"],
  [/^\$\s/, "is-cmd"],
];

/** What a stack runs now, for its confirms: its components that are up, and the live cells of the RAN processes they
 *  are (matched by pid) with the UEs on them. With none of them up, `others`: the RAN processes already running one of
 *  its configs (another stack's, or one started by hand), which a start of this stack collides with. `known` is false
 *  until the stack's status has been read. */
type Cells = { pci: number; ues: number }[];
type Live = { known: boolean; up: string[]; cells: Cells; others: { name: string; config: string; cells: Cells }[] };
const fileOf = (path: string) => path.split("/").pop() ?? path;
function liveOf(comps: Comp[] | undefined, host?: { procs: Proc[]; cells?: { endpoint: string; pci: number; stale: boolean; ues: number }[] }, configs: string[] = []): Live {
  const up = (comps ?? []).filter((c) => c.state === "up");
  const pids = new Set(up.map((c) => c.pid).filter((x): x is string => !!x));
  const eps = new Set((host?.procs ?? []).filter((p) => p.state === "running" && !!p.endpoint && pids.has(String(p.pid))).map((p) => p.endpoint as string));
  const onAir = (ep: (e: string) => boolean): Cells => (host?.cells ?? []).filter((c) => !c.stale && ep(c.endpoint)).map((c) => ({ pci: c.pci, ues: c.ues }));
  const mine = new Set(configs.map(fileOf));
  const others =
    comps && !up.length
      ? (host?.procs ?? [])
          .filter((p) => p.state === "running" && mine.has(fileOf(p.config)))
          .map((p) => ({ name: `${fileOf(p.binary)} #${p.id}`, config: fileOf(p.config), cells: onAir((e) => !!p.endpoint && e === p.endpoint) }))
      : [];
  return { known: !!comps, up: up.map((c) => c.name), cells: onAir((e) => eps.has(e)), others };
}
const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");
/** Starting this stack beside the RAN processes already on its configs: they hold the ports it needs. */
function clashOf(others: Live["others"]) {
  if (!others.length) return "";
  const one = others.length === 1;
  const names = and(others.map((o) => o.name));
  const cells = others.flatMap((o) => o.cells);
  return ` ${names} already ${one ? "runs" : "run"} ${and(Array.from(new Set(others.map((o) => o.config))))} on the RAN host, and a second process on that config needs the same ports: the one this stack starts fails unless ${names} ${one ? "is" : "are"} stopped first, and then ${
    cells.length ? offAir(cells) : `${one ? "its" : "their"} cells go off the air and their UEs drop.`
  }`;
}
/** What a confirmed action does, with what the stack runs now. */
function impactOf(key: string, live: Live) {
  const base = ACT_DETAIL[key] ?? "This starts or stops RAN processes on the RAN server.";
  if (!live.known) return base;
  if (!live.up.length) return key === "stop" ? "None of its components is up now: nothing on the air changes." : `${base}${clashOf(live.others)}`;
  const are = live.up.length > 1 ? "are" : "is";
  if (key === "stop") return `${and(live.up)} ${are} up now: ${live.cells.length ? offAir(live.cells) : "its cells go off the air and their UEs drop."}`;
  const ues = live.cells.reduce((n, c) => n + c.ues, 0);
  const onAir = live.cells.length ? `, with ${and(live.cells.map((c) => `PCI ${c.pci}`))} on the air and ${ues === 1 ? "1 UE" : `${ues} UEs`} on ${live.cells.length > 1 ? "them" : "it"}` : "";
  return `${and(live.up)} ${are} up now${onAir}. ${key === "all" ? "Once checked and built, it starts its components again" : "It starts its components again"}, in order: if what runs now restarts, ${
    ues ? "those UEs drop and reattach" : "its cells go off the air for a while"
  }.`;
}

/** A log in the dark terminal: follows the end unless you scroll up. */
function Term({ text, title, state, tall }: { text: string; title: ReactNode; state?: string; tall?: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <div className="t-term">
      <div className="t-term__head">
        <span className="t-ran-term__title">{title}</span>
        {state && <span className="t-term__state">{state}</span>}
      </div>
      <pre
        ref={ref}
        className={`t-term__body t-ran-term${tall ? " is-tall" : ""}`}
        tabIndex={0}
        aria-label={typeof title === "string" ? title : "Log"}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {text
          ? text.split("\n").map((l, i) => (
              <div key={i} className={`t-term__line ${LINE.find(([re]) => re.test(l))?.[1] ?? ""}`}>
                {l || " "}
              </div>
            ))
          : "—"}
      </pre>
    </div>
  );
}

function JobLog({ job, onCancel, admin, why }: { job?: Job; onCancel: (id: string) => void; admin: boolean; why: string }) {
  const [text, setText] = useState("");
  const [st, setSt] = useState<Job | undefined>(job);
  const off = useRef(0);
  const first = useRef(job);
  first.current = job;
  const id = job?.id;
  // the log arrives in pieces from an offset, every second while the job runs
  useEffect(() => {
    setText("");
    off.current = 0;
    setSt(first.current);
    if (!id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const r = await ranApi<Job & { log: string; offset: number }>(`/api/deploy/jobs/${id}?offset=${off.current}`);
        if (!live) return;
        if (r.log) setText((t) => t + r.log);
        off.current = r.offset;
        setSt(r);
        if (r.state === "running") timer = setTimeout(tick, 1000);
      } catch {
        if (live) timer = setTimeout(tick, 3000);
      }
    };
    tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [id]);
  if (!job || !st)
    return (
      <Empty icon="play" title="No jobs yet for this stack">
        Check, Build or Deploy starts one; its log shows here.
      </Empty>
    );
  // the requirements check ("ok" / "no" lines) runs first in check, build, deploy and all
  const lines = text.split("\n");
  const end = lines.findIndex((l) => /system requirements met|requirement\(s\) not met/.test(l));
  const head = end < 0 ? lines : lines.slice(0, end + 1);
  const met = head.filter((l) => /^\s+ok\s/.test(l)).length;
  const unmet = head.filter((l) => /^\s+no\s/.test(l)).map((l) => l.replace(/^\s+no\s+/, ""));
  return (
    <div className="t-ran-stack">
      {(met > 0 || unmet.length > 0) && (
        // announced once the check is over, not at every line while it runs
        <div className={`t-ran-reqs${unmet.length ? " is-bad" : " is-ok"}`} role={st.state === "running" ? undefined : "status"}>
          <b>
            {unmet.length ? <Icon.x size={15} width={2.6} /> : <Icon.check size={15} width={2.6} />}
            {unmet.length ? `${unmet.length} requirement${unmet.length > 1 ? "s" : ""} not met` : "All requirements met"}
          </b>
          <span className="t-muted">{met} ok</span>
          {unmet.map((u) => (
            <span key={u} className="t-ran-reqs__miss">
              {u}
            </span>
          ))}
        </div>
      )}
      <div className="t-row" style={{ flexWrap: "wrap" }}>
        <Pill tone={jobTone(st.state)}>{jobWord(st.state)}</Pill>
        <span className="t-mono t-muted">{st.cmd}</span>
        <span className="t-faint">
          {dur(st)} · {agoS(st.started)}
        </span>
        {(st.state === "running" || st.state === "orphaned") && (
          <span style={{ marginLeft: "auto" }}>
            <ConfirmAction
              label="Cancel"
              yes="Yes, cancel the job"
              question={`Cancel ${st.action} of ${st.stack}?`}
              detail="A half-built or half-started stack stays as it is."
              disabled={!admin}
              title={why || undefined}
              onConfirm={() => onCancel(st.id)}
            />
          </span>
        )}
      </div>
      <Term key={st.id} text={text} title={`${st.action} · ${st.stack}`} state={st.state === "running" ? "running" : `finished${st.rc != null ? `, exit ${st.rc}` : ""}`} tall />
    </div>
  );
}

function Editor({ stack, path, onClose }: { stack: string; path: string | null; onClose: (saved: boolean) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [orig, setOrig] = useState("");
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setText(null);
    setMsg(null);
    setSaved(false);
    setAsking(false);
    if (!path) return;
    ranApi<{ content: string }>(`/api/deploy/stacks/${stack}/file?path=${encodeURIComponent(path)}`)
      .then((r) => {
        setText(r.content);
        setOrig(r.content);
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, [stack, path]);
  const dirty = text !== null && text !== orig;
  const save = () => {
    setSaving(true);
    return ranApi<{ backup: string }>(`/api/deploy/stacks/${stack}/file`, { method: "PUT", json: { path, content: text } })
      .then((r) => {
        setOrig(text ?? "");
        setSaved(true);
        setMsg({ ok: true, text: `Saved; the old version is in ${r.backup}` });
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }))
      .finally(() => setSaving(false));
  };
  const close = () => (dirty ? setAsking(true) : onClose(saved));
  return (
    <Drawer
      open={!!path}
      onClose={close}
      wide
      className="t-ran-tabs"
      title={path ? path.split("/").pop() : ""}
      head={
        <span className="t-row" style={{ flexWrap: "wrap" }}>
          <span className="t-mono t-faint t-ran-break">{path}</span>
          <span className="t-faint">applies at the next deploy</span>
          {dirty && <Pill tone="warn">unsaved</Pill>}
        </span>
      }
      foot={
        asking ? (
          <ConfirmBox
            question="Discard your changes to this file?"
            detail="What you changed since the last save is lost."
            yes="Yes, discard them"
            onCancel={() => setAsking(false)}
            onYes={() => {
              setAsking(false);
              onClose(saved);
            }}
          />
        ) : (
          <div className="t-row">
            <button type="button" className="t-btn t-btn--primary" disabled={!dirty || saving} onClick={save}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button type="button" className="t-btn" onClick={close}>
              Close
            </button>
          </div>
        )
      }
    >
      {msg && <div className={msg.ok ? "t-ran-ok" : "t-ran-err"} role="status">{msg.text}</div>}
      <textarea
        className="t-ran-editor"
        value={text ?? ""}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        disabled={text === null}
        placeholder={text === null && !msg ? "Reading the file…" : undefined}
        aria-label={`Contents of ${path ?? "the config file"}`}
      />
    </Drawer>
  );
}

function Configs({ stack, onSaved, admin, why }: { stack: string; onSaved: () => void; admin: boolean; why: string }) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<{ k: string; v: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const got = (r: Cfg) => {
    setCfg(r);
    setDraft({});
    setRows(Object.entries(r.other).map(([k, v]) => ({ k, v })));
  };
  // read again after a file was saved in the editor
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let live = true;
    setCfg(null);
    setMsg(null);
    ranApi<Cfg>(`/api/deploy/stacks/${stack}/configs`)
      .then((r) => {
        if (!live) return;
        setCfg(r);
        setDraft({});
        setRows(Object.entries(r.other).map(([k, v]) => ({ k, v })));
      })
      .catch((e: Error) => live && setMsg({ ok: false, text: e.message }));
    return () => {
      live = false;
    };
  }, [stack, loads]);
  if (!cfg) return <Empty icon={msg ? "info" : "spinner"} title={msg?.text ?? "Reading the stack configuration"} />;
  const settings = (patch: Record<string, string>) => {
    const s: Record<string, string> = {};
    cfg.knobs.forEach((k) => {
      s[k.key] = k.value;
    });
    cfg.slots.filter((x) => x.own).forEach((x) => {
      s[x.key] = x.value;
    });
    rows.filter((r) => r.k.trim()).forEach((r) => {
      s[r.k.trim().toUpperCase()] = r.v;
    });
    return { ...s, ...patch };
  };
  const save = (patch: Record<string, string>) =>
    ranApi<Cfg>(`/api/deploy/stacks/${stack}/settings`, { method: "PUT", json: { settings: settings(patch) } })
      .then((r) => {
        got(r);
        setMsg({ ok: true, text: "Saved; applies at the next build or deploy" });
        onSaved();
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  const on = (w: [string, string] | null) => !w || cfg.knobs.find((k) => k.key === w[0])?.value === w[1];
  return (
    <div className="t-ran-stack">
      {msg && (
        <div className={msg.ok ? "t-ran-ok" : "t-ran-err"} role="status">
          {msg.text}
        </div>
      )}
      {!admin && <div className="t-faint">{why}</div>}
      {cfg.knobs.some((k) => on(k.when)) && (
        <div className="t-ran-fields">
          {cfg.knobs
            .filter((k) => on(k.when))
            .map((k) => (
              <Field key={k.key} label={k.label} hint={k.help || undefined}>
                <select className="t-input t-mono" value={k.value} disabled={!admin} onChange={(e) => save({ [k.key]: e.target.value })}>
                  {k.choices.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
            ))}
        </div>
      )}
      {cfg.slots
        .filter((s) => on(s.when))
        .map((sl) => {
          const v = draft[sl.key] ?? sl.value;
          return (
            <div key={sl.key} className="t-box t-ran-slot">
              <div className="t-ran-slot__label">{sl.label}</div>
              {sl.help && <div className="t-faint">{sl.help}</div>}
              <ul className="t-ran-files">
                {sl.files.map((f, i) => (
                  <li key={i}>
                    <span className={`t-ran-mark is-${f.exists ? "ok" : "bad"}`} aria-hidden>
                      {f.exists ? <Icon.check size={12} width={3} /> : <Icon.x size={12} width={3} />}
                    </span>
                    <span className="t-mono t-ran-files__name" title={f.path}>
                      {f.name.split("/").pop()}
                    </span>
                    {!f.exists && <span className="t-ran-err">missing</span>}
                    {f.editable ? (
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why || undefined} onClick={() => setEdit(f.path)}>
                        Edit
                      </button>
                    ) : (
                      f.exists && <span className="t-faint">part of the stack</span>
                    )}
                  </li>
                ))}
                {!sl.files.length && <li className="t-faint">none</li>}
              </ul>
              <div className="t-row t-ran-slot__pick">
                <select
                  className="t-input t-mono"
                  value=""
                  disabled={!admin}
                  aria-label={`Choose ${sl.label}`}
                  onChange={(e) =>
                    setDraft({ ...draft, [sl.key]: [e.target.value, ...(sl.key === "ML_EXTRA_CFG" ? v.split(" ").filter(Boolean) : [])].join(" ") })
                  }
                >
                  <option value="" disabled>
                    Use a config from configs/…
                  </option>
                  {cfg.choices.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                {(sl.own || draft[sl.key] !== undefined) && (
                  <input
                    className="t-input t-mono"
                    value={v}
                    disabled={!admin}
                    onChange={(e) => setDraft({ ...draft, [sl.key]: e.target.value })}
                    aria-label={sl.label}
                  />
                )}
                {draft[sl.key] !== undefined && draft[sl.key] !== sl.value && (
                  <>
                    <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={() => save({ [sl.key]: draft[sl.key] })}>
                      Use
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn--sm"
                      onClick={() => setDraft(Object.fromEntries(Object.entries(draft).filter(([k]) => k !== sl.key)))}
                    >
                      Cancel
                    </button>
                  </>
                )}
                {sl.own && draft[sl.key] === undefined && (
                  <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => save({ [sl.key]: "" })}>
                    Back to the stack default
                  </button>
                )}
              </div>
            </div>
          );
        })}
      <div className="t-ran-stack">
        <div className="t-row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
          <span className="t-ran-slot__label">Other settings</span>
          <span className="t-row">
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => setRows([...rows, { k: "", v: "" }])}>
              <Icon.plus size={14} /> Add
            </button>
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin} title={why || undefined} onClick={() => save({})}>
              Save settings
            </button>
          </span>
        </div>
        <div className="t-faint">Any variable the stack reads, e.g. NUM_UES or OCUDU_TASKSET.</div>
        {rows.map((r, i) => (
          <div key={i} className="t-row t-ran-kvrow">
            <input
              className="t-input t-mono"
              value={r.k}
              placeholder="KEY"
              aria-label={`Variable ${i + 1}`}
              disabled={!admin}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, k: e.target.value.toUpperCase() } : x)))}
            />
            <input
              className="t-input t-mono"
              value={r.v}
              placeholder="value"
              aria-label={`Value of ${r.k || `variable ${i + 1}`}`}
              disabled={!admin}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))}
            />
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" aria-label={`Remove ${r.k || `variable ${i + 1}`}`} disabled={!admin} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Icon.x size={15} />
            </button>
          </div>
        ))}
      </div>
      <Editor
        stack={stack}
        path={edit}
        onClose={(changed) => {
          setEdit(null);
          if (changed) setLoads((n) => n + 1);
        }}
      />
    </div>
  );
}

function LogView({ proc }: { proc: Proc }) {
  const [which, setWhich] = useState<"Console" | "App log">(proc.external ? "App log" : "Console");
  const log = useRanPoll<{ text: string }>(`/api/procs/${proc.id}/log?which=${which === "Console" ? "console" : "app"}&lines=500`, 2000);
  return (
    <div className="t-ran-stack">
      <div className="t-row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <b>
          Logs · {proc.binary.split("/").pop()} #{proc.id}
        </b>
        <Seg options={["Console", "App log"] as const} value={which} onChange={setWhich} />
      </div>
      <Term
        key={which}
        title={<span className="t-ran-break">{which === "Console" ? proc.console : proc.app_log}</span>}
        text={log.data?.text || (log.isError ? `Could not read the log: ${log.error?.message ?? ""}` : log.data ? "No output yet." : "Reading…")}
        tall
      />
    </div>
  );
}

/** The RAN processes on the RAN host, whoever started them: a stack, an agent, or by hand. */
function HostProcesses({ admin, why, alarms }: { admin: boolean; why: string; alarms?: Alarm[] }) {
  const q = useHostProcs();
  const refresh = useRanRefresh();
  const procs = [...(q.data?.procs ?? [])].reverse();
  const [sel, setSel] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const cur = procs.find((p) => p.id === sel) ?? procs[0];
  // what a stop takes off the air: the cells reporting on its remote-control endpoint, and the UEs on them now
  const stopDetail = (p: Proc) => offAir(p.endpoint ? (q.data?.cells ?? []).filter((c) => c.endpoint === p.endpoint && !c.stale) : []);
  // a failure nothing has replaced still holds its alarm: the backend clears that alarm with the record, the fault stays
  const removeDetail = (p: Proc) => {
    const a = alarms ? exitAlarmOf(p, alarms) : undefined;
    return a
      ? `Its record goes, and with it its active ${a.severity} alarm (${a.text}): the RAN backend clears it, though nothing has replaced #${p.id}.`
      : "Only its record goes: the process has already ended.";
  };
  const act = (p: Proc, path: string, method = "POST") =>
    ranApi(`/api/procs/${p.id}${path}`, { method })
      .then(() => {
        setErr("");
        refresh();
      })
      .catch((e: Error) => setErr(e.message));
  return (
    <div className="t-ran-stack">
      <div className="t-ran-slot__label">Processes on the RAN host</div>
      <ErrLine text={err} />
      {!q.data ? (
        <div className="t-faint">{q.isError ? "The RAN backend did not answer." : "Reading…"}</div>
      ) : procs.length === 0 ? (
        <Empty icon="servers" title="No RAN process is running on the RAN host" />
      ) : (
        <div className="t-ran-scroll">
          <table className="t-table">
            <thead>
              <tr>
                {["#", "Binary", "Config", "State", "tmux session", "Started", "Remote control", ""].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {procs.map((p) => (
                <tr key={p.id} className={cur?.id === p.id ? "is-selected" : undefined}>
                  <td>
                    <button
                      type="button"
                      className="t-ran-linkbtn"
                      onClick={() => setSel(p.id)}
                      aria-current={cur?.id === p.id ? "true" : undefined}
                      aria-label={`Show the logs of ${p.binary.split("/").pop()} #${p.id}`}
                    >
                      {p.id}
                    </button>
                  </td>
                  <td className="t-mono">{p.binary}</td>
                  <td className="t-mono">{p.config}</td>
                  <td>
                    <ProcPill p={p} procs={procs} alarms={alarms} />
                  </td>
                  <td>
                    {p.external ? (
                      <span className="t-muted">bare metal · pid {p.pid}</span>
                    ) : (
                      <span className="t-row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="t-btn t-btn--sm t-mono"
                          title="Copy the attach command"
                          onClick={() => {
                            if (copyText(p.attach)) setCopied(p.id);
                          }}
                        >
                          {copied === p.id ? <Icon.check size={14} /> : <Icon.copy size={14} />} {p.attach}
                        </button>
                        {p.sudo && <span className="t-tag">root</span>}
                      </span>
                    )}
                  </td>
                  <td className="t-faint">{agoS(p.started)}</td>
                  <td>
                    {p.endpoint ? (
                      // a link belongs to the process only while it runs (link_up is the endpoint's, whatever the process)
                      p.state === "running" ? (
                        <Pill tone={p.link_up ? "ok" : "idle"}>{`${p.endpoint}${p.link_up ? "" : " · down"}`}</Pill>
                      ) : (
                        <span className="t-mono t-faint">{p.endpoint} · not running</span>
                      )
                    ) : (
                      <span className="t-faint">disabled in config</span>
                    )}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {p.state === "running" && (
                      <ConfirmAction
                        label="Stop"
                        icon={<Icon.x size={14} />}
                        yes={`Yes, stop #${p.id}`}
                        question={`Stop ${p.binary.split("/").pop()} #${p.id}?`}
                        detail={stopDetail(p)}
                        disabled={!admin}
                        title={why || undefined}
                        onConfirm={() => act(p, "/stop")}
                      />
                    )}
                    {p.state === "stopping" && (
                      <ConfirmAction
                        label="Kill"
                        yes="Yes, send SIGKILL"
                        question={`Send SIGKILL to #${p.id}?`}
                        detail="It ends at once, without cleaning up."
                        disabled={!admin}
                        title={why || undefined}
                        onConfirm={() => act(p, "/stop?force=true")}
                      />
                    )}
                    {(p.state === "stopped" || p.state === "failed") && (
                      <ConfirmAction
                        label="Remove"
                        yes={`Yes, remove #${p.id}`}
                        question={`Remove ${p.binary.split("/").pop()} #${p.id} from the list?`}
                        detail={removeDetail(p)}
                        disabled={!admin}
                        title={why || undefined}
                        onConfirm={() => act(p, "", "DELETE")}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cur && <LogView key={cur.id} proc={cur} />}
    </div>
  );
}

function Components({ stack, comps, failed }: { stack: string; comps: Comp[] | undefined; failed: boolean }) {
  const [pick, setPick] = useState("");
  const log = useRanPoll<{ log: string }>(pick ? `/api/deploy/stacks/${stack}/logs/${pick}?lines=400` : null, 3000);
  return (
    <div className="t-ran-stack">
      <div className="t-ran-comps" role="group" aria-label="Components">
        {(comps ?? []).map((c) => (
          <button
            key={c.name}
            type="button"
            aria-pressed={pick === c.name}
            className={`t-ran-comp${pick === c.name ? " is-picked" : ""}`}
            onClick={() => setPick(pick === c.name ? "" : c.name)}
            title={pick === c.name ? "Hide its log" : "Show its log"}
          >
            <span className={`t-ran-mark is-${c.state === "up" ? "ok" : "idle"}`} aria-hidden>
              {c.state === "up" ? <Icon.check size={12} width={3} /> : null}
            </span>
            <span className="t-mono">{c.name}</span> · {c.state}
            {c.pid ? <span className="t-faint"> · pid {c.pid}</span> : null}
          </button>
        ))}
        {comps && !comps.length && <span className="t-faint">Not deployed.</span>}
        {!comps && <span className="t-faint">{failed ? "Could not be read." : "Reading…"}</span>}
      </div>
      {pick && <Term key={pick} title={`${pick} · last 400 lines`} text={log.data?.log ?? (log.isError ? "Could not read its log." : "Reading…")} />}
    </div>
  );
}

function Coverage({ s }: { s: Stack }) {
  const o = s.ocudu;
  const row = (key: string, ok: boolean | null, what: ReactNode, note?: string) => (
    <li key={key}>
      <span className={`t-ran-mark is-${ok ? "ok" : ok === false ? "bad" : "warn"}`} aria-hidden>
        {ok ? <Icon.check size={12} width={3} /> : ok === false ? <Icon.x size={12} width={3} /> : <Icon.alert size={12} width={3} />}
      </span>
      <span className="u-off-screen">{ok ? "Covered: " : ok === false ? "Gap: " : "Outside this tree: "}</span>
      <span className="t-ran-files__name">{what}</span>
      {note && <span className="t-faint">{note}</span>}
    </li>
  );
  return (
    <ul className="t-ran-files">
      {o &&
        row(
          "branch",
          o.merged,
          <>
            feature branch <b>{o.branch}</b> → <span className="t-mono">{o.local}</span>{" "}
            {o.merged ? "is merged into this tree" : o.merged === false ? "is NOT merged into this tree" : "has no local branch"}
          </>,
        )}
      {o &&
        row(
          "build",
          o.built,
          <>
            build dir <span className="t-mono">{o.build_dir}</span>
            {o.targets && (
              <>
                {" "}
                · targets <span className="t-mono">{o.targets}</span>
              </>
            )}
          </>,
          o.built ? "configured, incremental build" : "new build dir, full build",
        )}
      {s.configs?.map((c) =>
        row(
          `cfg-${c.name}`,
          c.exists,
          <>
            config <span className="t-mono">{c.name.split("/").pop()}</span>
          </>,
          c.exists ? undefined : "missing in configs/",
        ),
      )}
      {s.oai_branch &&
        row(
          "oai",
          null,
          <>
            OAI-RAN <span className="t-mono">{s.oai_branch}</span> (UE side, outside this tree)
          </>,
        )}
    </ul>
  );
}

const covered = (s: Stack) => !s.error && (s.ocudu?.merged ?? true) && (s.configs ?? []).every((c) => c.exists);
const JOB_PART: Record<JobState, ConPartTone> = { ok: "ok", failed: "danger", running: "info", cancelled: "idle", orphaned: "danger", lost: "idle" };

function RanStacksConsole({
  data,
  jobs,
  jobsRead,
  stack,
  comps,
  compsFailed,
  procs,
  alarms,
  stale,
}: {
  data: Stacks;
  jobs: Job[];
  jobsRead: boolean;
  stack?: Stack;
  comps?: Comp[];
  compsFailed: boolean;
  procs: Proc[];
  /** the backend's active alarms: which failed process is history */
  alarms?: Alarm[];
  stale: boolean;
}) {
  const n = data.stacks.length;
  const ok = data.stacks.filter(covered).length;
  const active = jobs.find((j) => j.state === "running" || j.state === "orphaned");
  const last = jobs.find((j) => j.stack === stack?.name && j.state !== "running");
  const up = (comps ?? []).filter((c) => c.state === "up").length;
  const running = procs.filter((p) => p.state === "running").length;
  // a failure a running process took over from is history (no alarm), as on the RAN overview
  const failedProcs = procs.filter((p) => p.state === "failed" && !replacementOf(p, procs, alarms)).length;
  const counters: ConCounter[] = [
    { key: "stacks", label: "stacks covered", value: n ? ok : null, of: n || null, tone: ok < n ? "warn" : "none", stale, title: "Stacks this tree can build: branch merged, configs present" },
    {
      key: "job",
      label: "job running",
      value: null,
      text: !jobsRead ? "—" : active ? active.action : "None",
      tone: active?.state === "orphaned" ? "danger" : "none",
      stale,
      title: !jobsRead ? "Reading the jobs" : active ? `${active.action} of ${active.stack}, running ${dur(active)}` : "No job is running",
    },
    {
      key: "comps",
      label: stack ? `${stack.name} components up` : "components up",
      value: comps?.length ? up : null,
      of: comps?.length || null,
      tone: comps?.length && up < comps.length ? "warn" : "none",
      stale,
    },
    {
      key: "last",
      label: stack ? `last job of ${stack.name}` : "last job",
      value: null,
      text: !jobsRead ? "—" : last ? jobWord(last.state) : "None",
      tone: last ? (last.state === "failed" || last.state === "orphaned" ? "danger" : last.state === "ok" ? "none" : "warn") : "none",
      stale,
      title: !jobsRead ? "Reading the jobs" : last ? `${last.action} ${agoS(last.started)}, took ${dur(last)}` : "No job for this stack yet",
    },
    {
      key: "procs",
      label: "running on the RAN host",
      value: running,
      stale,
      tone: failedProcs ? "danger" : "none",
      title: `RAN processes on the RAN backend's host${failedProcs ? `; ${failedProcs} failed, still listed` : ""}`,
    },
  ];
  const title = active
    ? `${active.action} of ${active.stack} running`
    : stack && last?.state === "failed"
      ? `The last ${last.action} of ${stack.name} failed`
      : n
        ? `${n} RAN ${n === 1 ? "stack" : "stacks"}, ${ok === n ? "all covered by this tree" : `${n - ok} with a gap`}`
        : "No RAN stack found";
  const count = (st: JobState) => jobs.filter((j) => j.state === st).length;
  return (
    <Console
      ran
      label="RAN stacks at a glance"
      title={lastKnown(title, stale)}
      sub={<span className="t-mono t-ran-break">{data.tree}</span>}
      side={stale ? "TOSSI RAN not answering" : undefined}
      counters={counters}
    >
      <ConCells
        title="Stacks"
        meta={`${ok} covered · ${n - ok} with a gap`}
        cells={data.stacks.map((s) => ({
          key: s.name,
          label: s.name,
          value: 1,
          tone: s.error ? "danger" : covered(s) ? "ok" : "warn",
          title: `${s.name}: ${s.error ? "cannot be read" : covered(s) ? "covered by this tree" : "gap in this tree"}`,
        }))}
      />
      <ConShare
        title="Recent jobs"
        unit="jobs"
        note={!jobsRead ? "Reading the jobs" : jobs.length ? undefined : "No job yet"}
        parts={(["ok", "failed", "running", "cancelled", "orphaned", "lost"] as JobState[])
          .map((st) => ({ key: st, label: JOB_WORD[st], value: count(st), tone: JOB_PART[st] }))
          .filter((p) => p.value > 0 || p.key === "ok" || p.key === "failed")}
      />
      <ConCells
        title={stack ? `${stack.name} components` : "Components"}
        empty={comps ? "Not deployed" : compsFailed ? "Could not be read" : "Reading"}
        cells={(comps ?? []).map((c) => ({ key: c.name, label: c.name, value: 1, tone: c.state === "up" && !stale ? "ok" : "idle", title: `${c.name}: ${c.state}` }))}
      />
    </Console>
  );
}

const PICK_KEY = "tossi-ran-deploy";
const TABS = ["Configs", "Job log", "Components", "History"] as const;
type Tab = (typeof TABS)[number];

function RunButton({
  a,
  stack,
  busy,
  starting,
  start,
  admin,
  why,
  small,
  live,
}: {
  a: Action;
  stack: string;
  busy?: Job;
  /** the action being sent now */
  starting?: string;
  start: (a: Action) => Promise<void>;
  admin: boolean;
  why: string;
  small?: boolean;
  /** what the stack runs now, for the confirm */
  live: Live;
}) {
  const cls = `t-btn${small ? " t-btn--sm" : ""}${a.key === "all" ? " t-btn--primary" : a.key === "stop" ? " t-btn--danger" : ""}`;
  const title = !admin ? why : busy ? `Busy: ${busy.action} ${busy.stack}` : a.hint;
  // while one action is being sent no other starts: the backend runs one job at a time
  const off = !admin || !!busy || !!starting;
  if (a.confirm)
    return (
      <ConfirmAction
        label={small ? "Run again" : a.label}
        className={cls}
        disabled={off}
        title={title}
        danger={a.key === "stop" || live.up.length > 0 || live.others.length > 0}
        yes={`Yes, ${a.label.toLowerCase()} ${stack}`}
        question={`${a.label} ${stack}?`}
        detail={impactOf(a.key, live)}
        onConfirm={() => start(a)}
      />
    );
  return (
    <button type="button" className={cls} disabled={off} title={title} onClick={() => start(a)}>
      {starting === a.key && !small ? "Starting…" : small ? "Run again" : a.label}
    </button>
  );
}

/** The RAN tab of the Deploy page. */
function RanStacksView({ tabs }: { tabs: ReactNode }) {
  useNow(1000);
  const { admin, why } = useRanAdmin();
  const stacksQ = useRanPoll<Stacks>("/api/deploy/stacks", 15000);
  const jobsQ = useRanPoll<Job[]>("/api/deploy/jobs?limit=60", 3000);
  const procsQ = useHostProcs();
  // the active alarms, for which failed process is history (the alarm bar reads the same, every 5 s)
  const alarmsQ = useRanPoll<{ active: Alarm[] }>("/api/alarms", 5000);
  const refresh = useRanRefresh();
  const [sel, setSel] = useState("");
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<Tab>("Configs");
  const [err, setErr] = useState("");
  const [starting, setStarting] = useState("");
  // the stack picked last time, kept in this browser
  useEffect(() => {
    try {
      setSel(localStorage.getItem(PICK_KEY) || "");
    } catch {}
  }, []);
  const pick = (name: string) => {
    setSel(name);
    try {
      localStorage.setItem(PICK_KEY, name);
    } catch {}
  };
  const data = stacksQ.data;
  const jobs = jobsQ.data ?? [];
  const jobsRead = !!jobsQ.data;
  const stacks = data?.stacks ?? [];
  const stack = stacks.find((s) => s.name === sel) ?? stacks[0];
  const compsQ = useRanPoll<{ components: Comp[] }>(stack ? `/api/deploy/stacks/${stack.name}/status` : null, 5000);
  const comps = compsQ.data?.components;
  const live = liveOf(comps, procsQ.data, (stack?.configs ?? []).map((c) => c.name));
  const active = jobs.find((j) => j.state === "running" || j.state === "orphaned");
  const stackJobs = jobs.filter((j) => j.stack === stack?.name);
  const f = filter.toLowerCase();
  const shown = stacks.filter((s) => !f || s.name.toLowerCase().includes(f) || s.desc.toLowerCase().includes(f));

  const start = async (a: Action) => {
    if (!stack) return;
    setErr("");
    setStarting(a.key);
    try {
      await ranApi(`/api/deploy/stacks/${stack.name}/${a.key}`, { method: "POST" });
      setTab("Job log");
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
    setStarting("");
  };
  const cancel = (id: string) =>
    ranApi(`/api/deploy/jobs/${id}/cancel`, { method: "POST" })
      .then(refresh)
      .catch((e: Error) => setErr(e.message));

  const head = <PageHead title="Deploy" sub={SUB} />;
  if (!data)
    return (
      <>
        {head}
        {tabs}
        {stacksQ.isError ? (
          <RanProblem error={stacksQ.error} what="RAN stacks" />
        ) : (
          <Card>
            <Empty icon="spinner" title="Reading the RAN stacks" />
          </Card>
        )}
      </>
    );

  return (
    <>
      {head}
      {tabs}
      <RanStacksConsole
        data={data}
        jobs={jobs}
        jobsRead={jobsRead}
        stack={stack}
        comps={comps}
        compsFailed={compsQ.isError}
        procs={procsQ.data?.procs ?? []}
        alarms={alarmsQ.data?.active}
        stale={stacksQ.isError || jobsQ.isError}
      />
      <RanStale show={stacksQ.isError || jobsQ.isError} at={(jobsQ.isError ? jobsQ : stacksQ).dataUpdatedAt} error={jobsQ.error ?? stacksQ.error} />
      {/* no live region: its clock ticks every second; the console title says a job runs */}
      {active && (
        <div className="t-ran-banner is-info">
          <Pill tone="info">{`${active.action} · ${active.stack}`}</Pill>
          <span className="t-muted">running {dur(active)}</span>
          <span className="t-row" style={{ marginLeft: "auto" }}>
            {active.stack !== stack?.name && (
              <button
                type="button"
                className="t-btn t-btn--sm"
                onClick={() => {
                  pick(active.stack);
                  setTab("Job log");
                }}
              >
                Open
              </button>
            )}
            <ConfirmAction
              label="Cancel"
              yes="Yes, cancel the job"
              question={`Cancel ${active.action} of ${active.stack}?`}
              detail="A half-built or half-started stack stays as it is."
              disabled={!admin}
              title={why || undefined}
              onConfirm={() => cancel(active.id)}
            />
          </span>
        </div>
      )}
      <ErrLine text={err} />
      {!admin && <div className="t-faint">{`${why} You can read the stacks, their jobs, logs and processes here; check, build, deploy, stop, cancel and config changes are for admins.`}</div>}

      <div className="t-ran-deploy">
        <Card>
          <CardHead title="Stacks" meta={`${stacks.length}`} />
          <div className="t-card__body t-ran-stack">
            <input className="t-input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter stacks…" aria-label="Filter stacks" />
            {data.groups.map((g) => {
              const inG = shown.filter((s) => s.group === g);
              return inG.length ? (
                <div key={g} className="t-ran-group">
                  <div className="t-section-title">{g}</div>
                  <ul>
                    {inG.map((s) => {
                      const ok = covered(s);
                      const on = s.name === stack?.name;
                      const mark = s.error ? "bad" : ok ? "ok" : "warn";
                      return (
                        <li key={s.name}>
                          <button type="button" className={`t-ran-pick${on ? " is-on" : ""}`} aria-current={on ? "true" : undefined} onClick={() => pick(s.name)} title={s.desc}>
                            <span className="t-ran-pick__name">{s.name}</span>
                            <span className={`t-ran-mark is-${mark}`} aria-hidden>
                              {mark === "ok" ? <Icon.check size={12} width={3} /> : mark === "bad" ? <Icon.x size={12} width={3} /> : <Icon.alert size={12} width={3} />}
                            </span>
                            <span className="u-off-screen">{mark === "ok" ? ", covered by this tree" : mark === "bad" ? ", cannot be read" : ", gap in this tree"}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null;
            })}
            {!shown.length && <div className="t-faint">No stack matches.</div>}
          </div>
        </Card>

        {stack && (
          <div className="t-ran-col">
            <Card>
              <CardHead title={stack.name} actions={<span className="t-tag">{stack.group}</span>} />
              <div className="t-card__body t-ran-stack">
                <div className="t-muted">{stack.desc}</div>
                {stack.error ? (
                  <div className="t-mono t-ran-err">{stack.error}</div>
                ) : (
                  <>
                    <div className="t-ran-order">
                      {stack.start_order?.map((c, i) => (
                        <span key={c}>
                          {i ? "→ " : ""}
                          <span className="t-mono">{c}</span>
                        </span>
                      ))}
                      {!!stack.needs?.length && <span className="t-faint">needs {stack.needs.join(", ")}</span>}
                    </div>
                    <Coverage s={stack} />
                  </>
                )}
                <div className="t-row t-ran-actions">
                  {ACTIONS.map((a) => (
                    <RunButton key={a.key} a={a} stack={stack.name} busy={active} starting={starting} start={start} admin={admin} why={why} live={live} />
                  ))}
                </div>
              </div>
            </Card>

            <Card>
              <div className="t-card__body t-ran-stack">
                <Seg options={TABS} value={tab} onChange={setTab} />
                {tab === "Configs" && <Configs key={stack.name} stack={stack.name} onSaved={refresh} admin={admin} why={why} />}
                {tab === "Components" && (
                  <>
                    <Components key={stack.name} stack={stack.name} comps={comps} failed={compsQ.isError} />
                    <HostProcesses admin={admin} why={why} alarms={alarmsQ.data?.active} />
                  </>
                )}
                {tab === "Job log" &&
                  (jobsRead ? (
                    <JobLog job={stackJobs[0]} onCancel={cancel} admin={admin} why={why} />
                  ) : (
                    <Empty icon="spinner" title={jobsQ.isError ? "The jobs could not be read" : "Reading the jobs"} />
                  ))}
                {tab === "History" &&
                  (!jobsRead ? (
                    <Empty icon="spinner" title={jobsQ.isError ? "The jobs could not be read" : "Reading the jobs"} />
                  ) : !stackJobs.length ? (
                    <Empty icon="clock" title="No jobs yet for this stack" />
                  ) : (
                    <div className="t-ran-scroll">
                      <table className="t-table">
                        <thead>
                          <tr>
                            {["Action", "State", "Duration", "When", ""].map((h) => (
                              <th key={h}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {stackJobs.map((j) => {
                            const a = ACTIONS.find((y) => y.key === j.action);
                            return (
                              <tr key={j.id}>
                                <td>{j.action}</td>
                                <td>
                                  <Pill tone={jobTone(j.state)}>{jobWord(j.state)}</Pill>
                                </td>
                                <td>{dur(j)}</td>
                                <td title={fullTime(j.started)}>{agoS(j.started)}</td>
                                <td style={{ textAlign: "right" }}>
                                  {a && <RunButton a={a} stack={stack.name} busy={active} starting={starting} start={start} admin={admin} why={why} small live={live} />}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}
              </div>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}

export function RanStacks({ tabs }: { tabs: ReactNode }) {
  return (
    <div className="t-ran-tabs">
      <RanStacksView tabs={tabs} />
    </div>
  );
}
