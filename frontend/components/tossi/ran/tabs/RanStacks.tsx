// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import { RadioBox } from "@/components/tossi/ran/RadioBox";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getDeployProgress, getLinkPrepare, getLinks, getTargets, installKubernetes, runLinkPrepare, type DeployStatus } from "@/utils/deploy";
import { notConnected } from "@/utils/ran/reach";
import { Card, CardHead, Drawer, dur as duration, Empty, Field, PageHead, Pill, Seg, useNow, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { useAgents } from "@/utils/agents/hooks";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { copyText } from "@/utils/copy";
import { agoS, ranApi, useRanPoll, useRanRefresh, type Alarm, type Proc } from "@/utils/ran/api";
import { ErrLine, useRanAdmin, useView } from "./RanTab";
import { DeployAgentCard, Readiness } from "./RanDeployAgent";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { IsacConfig } from "@/components/tossi/isac/Isac";
import { ConfirmAction, ConfirmBox } from "../Confirm";
import { exitAlarmOf, lastKnown, offAir, ProcPill, replacementOf } from "../net/common";
import { fullTime } from "../ops/shared";
import { type RunRow } from "@/components/tossi/deploy/Running";
import { State, Summary, type Tally } from "@/components/tossi/Summary";

// The RAN tab of Deploy: TOSSI RAN stacks built and run from the OCUDU-RAN tree on the RAN server. Pick a stack, set
// it up (its knobs, its config files from configs/, edited in place with a dated backup, any other variable it reads),
// then check (requirements, read-only), build (compiles here, clones nothing), deploy (starts the components in order,
// health-gated) or stop it. One job runs at a time; its log, the components, every RAN process on the host and the
// stack's history are below.

export type Stack = {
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
  /** the visualizers the stack starts with itself, e.g. "leo-tracker" */
  viz?: string[];
  /** Where the stack sits in the picker; read from its name, description and configs when the backend omits it. */
  radio?: Radio;
  arch?: Arch;
  option?: Opt;
  l1?: L1;
  l1_accel?: Accel;
  ai?: Ai;
  ntn?: string | null;
  /** a Helm release of it is installed */
  deployed?: boolean;
  /** the server each of its Helm releases runs on (a kubeconfig context of the deploy agent) */
  placement?: Record<string, string>;
  /** a CU and a DU of its own: they may run on different servers */
  splittable?: boolean;
};

// a server as the deploy agent names it: "host" is the server TOSSI RAN runs on, the others are named by their address
const serverName = (c: string) => (c === "host" ? "this server" : /^\d+-\d+-\d+-\d+$/.test(c) ? c.replace(/-/g, ".") : c);
const placeText = (p?: Record<string, string>) => {
  const v = Array.from(new Set(Object.values(p ?? {})));
  if (v.length < 2) return v[0] ? serverName(v[0]) : "";
  return Object.entries(p ?? {}).map(([rel, c]) => `${rel.toUpperCase()} ${serverName(c)}`).join(", ");
};
type JobState = "running" | "ok" | "failed" | "cancelled" | "orphaned" | "lost";
export type Job = { id: string; stack: string; action: string; cmd: string; state: JobState; rc: number | null; started: number; ended: number | null };
type Stacks = { tree: string; groups: string[]; stacks: Stack[] };
type Knob = { key: string; choices: string[]; label: string; help: string; value: string; when: [string, string] | null };
type Slot = {
  key: string;
  label: string;
  help: string;
  value: string;
  own: boolean;
  when: [string, string] | null;
  files: {
    name?: string;
    given?: string;
    path: string;
    exists: boolean;
    editable: boolean;
  }[];
};
/** `other`: the saved variables no knob or slot shows. A deploy runner that sends only `settings` (all it saved) has them
 *  worked out here, so a save keeps them. `oai_ue`: the OAI tree and UE image in use, for a stack with an OAI UE. */
type Cfg = {
  knobs: Knob[];
  slots: Slot[];
  other?: Record<string, string>;
  settings?: Record<string, string>;
  choices: string[];
  oai_ue?: { tree: string; image: string } | null;
};
const UE_KEYS = ["OAI_TREE", "UE_IMAGE"];
const otherOf = (r: Cfg) =>
  r.other ??
  Object.fromEntries(
    Object.entries(r.settings ?? {}).filter(
      ([k]) =>
        !r.knobs.some((x) => x.key === k) &&
        !r.slots.some((x) => x.key === k && x.own),
    ),
  );
export type Comp = { name: string; state: "up" | "down"; pid: string | null; containers?: { name: string; state: "up" | "down"; restarts?: number }[] };
/** The RAN processes on the RAN host and the cells they report, from /api/servers: the same records as /api/state
 *  without the cells' history. */
const useHostProcs = () => useRanPoll<{ procs: Proc[]; cells?: { endpoint: string; pci: number; stale: boolean; ues: number }[] }>("/api/servers", 2000);

const JOB_WORD: Record<JobState, string> = { running: "Running", ok: "Finished", failed: "Failed", cancelled: "Cancelled", orphaned: "Orphaned", lost: "Lost" };
// a job's state as a dot and a word
const JOB_DOT: Record<JobState, "ok" | "warn" | "danger" | "idle"> = { running: "warn", ok: "ok", failed: "danger", cancelled: "idle", orphaned: "danger", lost: "idle" };
// a job state this page does not know yet: in its own words, neutral
const jobWord = (s: string) => JOB_WORD[s as JobState] ?? s;
type Action = { key: string; label: string; hint: string; confirm?: boolean };
// what a confirmed action does to the network, said before it runs
const ACT_DETAIL: Record<string, string> = {
  all: "Checks the cluster, pulls this stack's images into the node, then installs its Helm releases. A cell that comes up goes on air, and UEs can attach to it.",
  deploy:
    "Pulls this stack's images into the node, then installs its Helm releases. A cell that comes up goes on air, and UEs can attach to it.",
  stop: "Uninstalls this stack's Helm releases: their cells go off the air and every UE on them drops.",
};
const ACTIONS: Action[] = [
  {
    key: "all",
    label: "Check, pull and deploy",
    hint: "one job: the check, the images into the node, then the Helm install",
    confirm: true,
  },
  {
    key: "check",
    label: "Check",
    hint: "cluster, charts, configs and images; changes nothing",
  },
  {
    key: "build",
    label: "Pull images",
    hint: "the stack's images from Docker Hub (and the local UE image) into the node; nothing is compiled",
  },
  {
    key: "deploy",
    label: "Deploy",
    hint: "pull the images, then install the stack's Helm releases",
    confirm: true,
  },
  {
    key: "stop",
    label: "Stop",
    hint: "uninstall the stack's Helm releases",
    confirm: true,
  },
];
// an action by its button's name ("all" is Check, pull and deploy), and what the page says while it runs
const actionName = (key: string) => ACTIONS.find((a) => a.key === key)?.label ?? key;
const DOING: Record<string, string> = { all: "Deploying", check: "Checking", build: "Pulling the images of", deploy: "Deploying", stop: "Stopping" };
const doing = (key: string) => DOING[key] ?? `${actionName(key)}:`;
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
export function Term({ text, title, state, tall }: { text: string; title: ReactNode; state?: string; tall?: boolean }) {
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

/** A job's log as it runs, with Cancel (also AI studio's training jobs). */
export function JobLog({ job, onCancel, admin, why }: { job?: Job; onCancel: (id: string) => void; admin: boolean; why: string }) {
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
          <span className="t-muted">{met} met</span>
          {unmet.map((u) => (
            <span key={u} className="t-ran-reqs__miss">
              {u}
            </span>
          ))}
        </div>
      )}
      <div className="t-row" style={{ flexWrap: "wrap" }}>
        <State tone={JOB_DOT[st.state] ?? "idle"}>{`${actionName(st.action)}: ${jobWord(st.state).toLowerCase()}`}</State>
        <span className="t-faint">
          {st.state === "running" ? `Running for ${dur(st)}, started ${agoS(st.started)}` : `Took ${dur(st)}, started ${agoS(st.started)}`}
        </span>
        <span className="t-mono t-muted t-ran-break">{st.cmd}</span>
        {(st.state === "running" || st.state === "orphaned") && (
          <span style={{ marginLeft: "auto" }}>
            <ConfirmAction
              label="Cancel"
              yes="Yes, cancel the job"
              question={`Cancel ${actionName(st.action).toLowerCase()} of ${st.stack}?`}
              detail="A half-built or half-started stack stays as it is."
              disabled={!admin}
              title={why || undefined}
              onConfirm={() => onCancel(st.id)}
            />
          </span>
        )}
      </div>
      <Term key={st.id} text={text} title={`${actionName(st.action)} of ${st.stack}`} state={st.state === "running" ? "running" : `finished${st.rc != null ? `, exit ${st.rc}` : ""}`} tall />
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
            question="Discard unsaved changes to this file?"
            detail="All changes since the last save are lost."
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
        className="t-ran-editor t-mono"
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

/** `lean` (dApps › Deploy): no free "Other settings" and no DAPP_* knobs, which the dApp settings card already sets */
export function Configs({ stack, onSaved, admin, why, lean = false }: { stack: string; onSaved: () => void; admin: boolean; why: string; lean?: boolean }) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<{ k: string; v: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [ue, setUe] = useState<Record<string, string>>({});
  const got = (r: Cfg) => {
    const o = otherOf(r);
    setCfg(r);
    setDraft({});
    setUe(Object.fromEntries(UE_KEYS.map((k) => [k, o[k] ?? ""])));
    setRows(
      Object.entries(o)
        .filter(([k]) => !UE_KEYS.includes(k))
        .map(([k, v]) => ({ k, v })),
    );
  };
  // read again after a file was saved in the editor
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let live = true;
    setCfg(null);
    setMsg(null);
    ranApi<Cfg>(`/api/deploy/stacks/${stack}/configs`)
      .then((r) => live && got(r))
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
    cfg.slots
      .filter((x) => x.own)
      .forEach((x) => {
        s[x.key] = x.value;
      });
    rows
      .filter((r) => r.k.trim())
      .forEach((r) => {
        s[r.k.trim().toUpperCase()] = r.v;
      });
    UE_KEYS.forEach((k) => {
      if (ue[k]?.trim()) s[k] = ue[k].trim();
    });
    return { ...s, ...patch };
  };
  const save = (patch: Record<string, string>) =>
    // the whole list (replace): a row deleted here is a setting removed; other callers only change what they name
    ranApi<Cfg>(`/api/deploy/stacks/${stack}/settings`, { method: "PUT", json: { settings: settings(patch), replace: true } })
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
            .filter((k) => on(k.when) && !(lean && k.key.startsWith("DAPP_")))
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
          // the slot's main file is edited from the button next to the dropdown
          const main = sl.files.find((f) => f.editable && f.exists);
          if (!sl.files.length && !cfg.choices.length && !sl.own && draft[sl.key] === undefined)
            return (
              <div key={sl.key} className="t-box t-ran-slot">
                <div className="t-ran-slot__label">No separate files</div>
                <div className="t-faint">
                  {lean ? "This stack uses the chart's own values. The config the DU starts with is shown above." : "This stack uses the chart's own values."}
                </div>
              </div>
            );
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
                      {fileOf(f.name ?? f.given ?? f.path)}
                    </span>
                    {!f.exists && <span className="t-ran-err">missing</span>}
                    {f.editable && f.exists && f !== main ? (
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
                {cfg.choices.length > 0 && (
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
                )}
                {main && (
                  <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why || `Edit ${fileOf(main.name ?? main.given ?? main.path)}`} onClick={() => setEdit(main.path)}>
                    Edit
                  </button>
                )}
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
      {cfg.oai_ue && (
        <div className="t-box t-ran-slot">
          <div
            className="t-row"
            style={{ justifyContent: "space-between", flexWrap: "wrap" }}
          >
            <span className="t-ran-slot__label">OAI UE</span>
            <button
              type="button"
              className="t-btn t-btn--primary t-btn--sm"
              disabled={!admin}
              title={why || undefined}
              onClick={() => save({})}
            >
              Save
            </button>
          </div>
          <div className="t-faint">
            In use: <span className="t-mono">{cfg.oai_ue.tree}</span>
            {cfg.oai_ue.image ? (
              <>
                , UE binary from the image{" "}
                <span className="t-mono">{cfg.oai_ue.image}</span>
              </>
            ) : (
              ", UE built there"
            )}
            .
          </div>
          <div className="t-ran-fields">
            <Field
              label="OAI tree"
              hint="An OAI-RAN checkout (branch rfsim_ocudu for NTN): the UE configs, and the UE binary unless an image is set. Empty: the stack's own."
            >
              <input
                className="t-input t-mono"
                value={ue.OAI_TREE ?? ""}
                placeholder={cfg.oai_ue.tree}
                disabled={!admin}
                onChange={(e) => setUe({ ...ue, OAI_TREE: e.target.value })}
              />
            </Field>
            <Field
              label="UE image"
              hint="Run nr-uesoftmodem from this image instead of building it. Empty: build it in the OAI tree."
            >
              <input
                className="t-input t-mono"
                value={ue.UE_IMAGE ?? ""}
                placeholder="localhost/oai-nrue-rfsim:ubuntu-24.04-595e3af"
                disabled={!admin}
                onChange={(e) => setUe({ ...ue, UE_IMAGE: e.target.value })}
              />
            </Field>
          </div>
        </div>
      )}
      {!lean && <div className="t-ran-stack">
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
      </div>}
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
          Logs of {proc.binary.split("/").pop()} #{proc.id}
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
  // no RAN backend (stacks deployed with Helm): a stack's processes are its pods, listed above
  if (q.isError && !q.data) return null;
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
                      <span className="t-muted">bare metal, pid {p.pid}</span>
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
                        <Pill tone={p.link_up ? "ok" : "idle"}>{`${p.endpoint}${p.link_up ? "" : ", down"}`}</Pill>
                      ) : (
                        <span className="t-mono t-faint">{p.endpoint}, not running</span>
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

export function Components({ stack, comps, failed, waiting }: { stack: string; comps: Comp[] | undefined; failed: boolean; waiting?: string }) {
  // a pod, or one container of a pod of several ("pod|container": the FAPI split's DU runs du, odu-low and xfapi)
  const [pick, setPick] = useState("");
  const [pod, cont] = pick.split("|");
  const log = useRanPoll<{ log: string }>(
    pick ? `/api/deploy/stacks/${stack}/logs/${pod}?lines=400${cont ? `&container=${encodeURIComponent(cont)}` : ""}` : null,
    3000,
  );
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
            <span className="t-mono">{c.name}</span>, {c.state}
            {c.pid ? <span className="t-faint">, pid {c.pid}</span> : null}
            {(c.containers?.length ?? 0) > 1 ? <span className="t-faint">, {c.containers!.length} containers</span> : null}
          </button>
        ))}
        {(comps ?? [])
          .filter((c) => (c.containers?.length ?? 0) > 1)
          .flatMap((c) =>
            c.containers!.map((k) => {
              const key = `${c.name}|${k.name}`;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={pick === key}
                  className={`t-ran-comp${pick === key ? " is-picked" : ""}`}
                  onClick={() => setPick(pick === key ? "" : key)}
                  title={`${c.name}: the ${k.name} container. ${pick === key ? "Hide its log" : "Show its log"}`}
                >
                  <span className={`t-ran-mark is-${k.state === "up" ? "ok" : "idle"}`} aria-hidden>
                    {k.state === "up" ? <Icon.check size={12} width={3} /> : null}
                  </span>
                  <span className="t-faint">{c.name.split("-").slice(0, -2).join("-")} ›</span> <span className="t-mono">{k.name}</span>, {k.state}
                  {k.restarts ? <span className="t-faint">, {k.restarts} restarts</span> : null}
                </button>
              );
            }),
          )}
        {waiting && <span className="t-faint">{waiting}</span>}
        {comps && !comps.length && !waiting && <span className="t-faint">Not deployed.</span>}
        {!comps && <span className="t-faint">{failed ? "Could not be read." : "Reading…"}</span>}
      </div>
      {pick && <Term key={pick} title={`${cont ? `${pod} › ${cont}` : pod}, last 400 lines`} text={log.data?.log ?? (log.isError ? "Could not read its log." : "Reading…")} />}
    </div>
  );
}

const covered = (s: Stack) =>
  !s.error &&
  (s.ocudu?.merged ?? true) &&
  (s.configs ?? []).every((c) => c.exists);
// The summary every TOSSI page opens with (redesign 2026-12-05, tossi-nms-ui-research/RAN-REVIEW.md): what runs, which
// stacks this tree can deploy, the job running, the RAN processes; the picked stack's own state is in its section.
function RanSummary({
  data,
  jobs,
  jobsRead,
  stack,
  procs,
  alarms,
  stale,
  isac,
}: {
  data: Stacks;
  jobs: Job[];
  jobsRead: boolean;
  stack?: Stack;
  procs: Proc[];
  /** the backend's active alarms: which failed process is history */
  alarms?: Alarm[];
  stale: boolean;
  isac: boolean;
}) {
  const what = isac ? "ISAC" : "RAN";
  const n = data.stacks.length;
  const ready = data.stacks.filter(covered);
  const gaps = data.stacks.filter((s) => !covered(s));
  const running = data.stacks.filter((s) => s.deployed);
  const active = jobs.find((j) => j.state === "running" || j.state === "orphaned");
  const last = jobs.find((j) => j.stack === stack?.name && j.state !== "running");
  const procsUp = procs.filter((p) => p.state === "running").length;
  // a failure a running process took over from is history (no alarm), as on the RAN overview
  const failedProcs = procs.filter((p) => p.state === "failed" && !replacementOf(p, procs, alarms)).length;
  const where = (s: Stack) => (placeText(s.placement) ? ` on ${placeText(s.placement)}` : "");
  const title = active
    ? `${doing(active.action)} ${active.stack}`
    : stack && last?.state === "failed"
      ? `The last ${actionName(last.action).toLowerCase()} of ${stack.name} failed`
      : running.length === 1
        ? `${running[0].name} is running${where(running[0])}`
        : running.length
          ? `${running.length} ${what} stacks are running`
          : n
            ? `No ${what} stack is running`
            : `No ${what} stack found`;
  // the recent jobs of the stacks on this view (the ISAC view counts only ISAC jobs)
  const count = (st: JobState) => jobs.filter((j) => j.state === st && data.stacks.some((x) => x.name === j.stack)).length;
  const jobParts = (["ok", "failed", "running", "cancelled", "orphaned", "lost"] as JobState[]).filter((st) => count(st)).map((st) => `${count(st)} ${JOB_WORD[st].toLowerCase()}`);
  // the stacks not ready, counted by why (operator 2026-12-07: the head listed all 20 by name): each one's own gaps are
  // in the stack list below, where it is picked
  const why = (
    [
      [["waits for its feature branch to be merged", "wait for their feature branch to be merged"], gaps.filter((s) => s.ocudu?.merged === false || s.ocudu?.merged === null).length],
      [["misses a config file", "miss a config file"], gaps.filter((s) => (s.configs ?? []).some((c) => !c.exists)).length],
      [["reports an error", "report an error"], gaps.filter((s) => !!s.error).length],
    ] as [[string, string], number][]
  )
    .filter(([, k]) => k)
    .map(([w, k]) => `${k} ${w[k === 1 ? 0 : 1]}`);
  const lines = [
    running.length > 1 && `${running.map((s) => `${s.name}${where(s)}`).join(", ")}.`,
    n > 0 &&
      (gaps.length
        ? `${ready.length} of ${n} stacks are ready to deploy. ${gaps.length} ${gaps.length === 1 ? "needs" : "need"} setup first: ${why.join(", ")}. Pick one below to see what it needs.`
        : `All ${n} stacks are ready to deploy.`),
    !jobsRead ? "Reading the jobs…" : jobParts.length ? `Recent jobs: ${jobParts.join(", ")}.` : "No job has run yet.",
  ];
  const tallies: Tally[] = [
    { k: "running", label: "Stacks running", n: running.length, tone: running.length ? "ok" : undefined, means: running.length ? "Listed under Running" : "Pick one below" },
    { k: "ready", label: "Ready to deploy", n: n ? ready.length : null, means: `Out of ${n}`, title: `Stacks this tree can build: branch merged, configs present. Stacks from ${String(data.tree ?? "").replace(/ · /g, ", ")}` },
    { k: "setup", label: "Need setup", n: n ? gaps.length : null, tone: undefined, means: gaps.length ? "Marked in the list below" : "None", title: "A feature branch to merge or a config to add before they can deploy" },
    {
      k: "job",
      label: "Job running",
      n: null,
      text: !jobsRead ? "Reading" : active ? actionName(active.action) : "None",
      tone: active?.state === "orphaned" ? "danger" : undefined,
      means: active ? `${active.stack}, for ${dur(active)}` : last ? `Last for ${stack?.name}: ${JOB_WORD[last.state as JobState]?.toLowerCase() ?? last.state}` : undefined,
      title: !jobsRead ? "Reading the jobs" : active ? `${actionName(active.action)} of ${active.stack}, running for ${dur(active)}` : "No job is running",
    },
    {
      k: "procs",
      label: "RAN processes",
      n: procsUp,
      tone: failedProcs ? "danger" : undefined,
      means: failedProcs ? `Running on the RAN host, ${failedProcs} failed` : "Running on the RAN host",
      title: `RAN processes on the RAN backend's host${failedProcs ? `; ${failedProcs} failed, still listed` : ""}`,
    },
  ];
  return (
    <Summary
      id="ran-deploy-head"
      title={lastKnown(title, stale)}
      lines={lines}
      source={stale ? "TOSSI RAN is not answering. These are its last answers." : undefined}
      tallies={tallies}
    />
  );
}

const PICK_KEY = "tossi-ran-deploy";
// a server picked for TOSSI RAN that has no Kubernetes yet (the deploy installs it there first), kept in this browser
const PENDING_KEY = "tossi-ran-pending-server";
// "New deploy": nothing picked, the flowchart from the start (the tab opens on a running stack otherwise)
const NEW = "__new__";

type Place = { placement: Record<string, string>; splittable: boolean; servers: string[]; selected: string };

/** The server TOSSI RAN deploys on, at the top of the tab as TOSSI Core has it: one tile per server the deploy agent
 *  reaches (its default for every stack), with its address and what already runs there; a CU/DU stack may put its CU
 *  and its DU on servers of their own. A running stack keeps its server until it is stopped. */
/** Kubernetes on a server that has none, before a TOSSI RAN stack goes there, as a TOSSI Core deploy does it (operator
 *  2026-11-18: "like we have in the TOSSI Core section"): the deploy agent's own checks and kubeadm step, its progress
 *  shown; then the server is the RAN deploy agent's and is picked. */
async function kubeFirst(server: string, show: (lines: string[]) => void): Promise<void> {
  const r = await installKubernetes(server);
  if (!r.ok) throw new Error(r.why || "the deploy agent did not start installing Kubernetes");
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
  let missed = 0;
  for (let i = 0; ; i++) {
    if (i > 1200) throw new Error(`Kubernetes on ${serverName(server)}: no end after an hour (see the Deploy page)`);
    await wait(3000);
    let st: DeployStatus;
    try {
      st = await getDeployProgress(server);
      missed = 0;
    } catch (e) {
      if (++missed >= 10) throw new Error(`The deploy agent stopped answering while it installed Kubernetes on ${serverName(server)}: ${(e as Error).message}`);
      continue;
    }
    show(st.lines ?? []);
    if (!st.running && st.last?.action === "kubernetes") {
      if (!st.last.ok) throw new Error(`Kubernetes on ${serverName(server)} stopped: ${st.last.why || "see the Deploy page"}`);
      break;
    }
  }
  for (let i = 0; i < 20; i++) {
    const t = await ranApi<{ targets: string[] }>("/api/deploy/targets");
    if ((t.targets ?? []).includes(server)) {
      await ranApi("/api/deploy/targets", { method: "POST", json: { name: server } });
      return;
    }
    await wait(3000);
  }
  throw new Error(`Kubernetes runs on ${serverName(server)}, but the RAN deploy agent does not list it yet: deploy again in a minute`);
}

type KubeRun = { server: string; lines: string[] } | null;

/** The server TOSSI RAN deploys on, at the top of the tab as TOSSI Core has it: one tile per server the deploy agent
 *  reaches, with its address and what already runs there. One without Kubernetes is picked like any other: the deploy
 *  installs Kubernetes there first (kubeFirst). A CU/DU stack may put its CU and its DU on servers of their own where
 *  the RAN deploy agent keeps placements. A running stack keeps its server until it is stopped. */
function RanServer({ stack, stacks, admin, why, onSaved, isac = false, pending, setPending, kube }: { stack?: Stack; stacks: Stack[]; admin: boolean; why: string; onSaved: () => void; isac?: boolean; pending: string; setPending: (s: string) => void; kube: KubeRun }) {
  const what = isac ? "ISAC" : "TOSSI RAN";
  const tq = useRanPoll<{ targets: string[]; selected: string }>("/api/deploy/targets", 30000);
  const sites = useAgents().data?.sites ?? [];
  const [v, setV] = useState<Place | null>(null);
  const [apart, setApart] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const name = stack?.name;
  useEffect(() => {
    let live = true;
    setV(null);
    if (!name) return;
    ranApi<Place>(`/api/deploy/stacks/${name}/placement`)
      .then((r) => {
        if (!live) return;
        setV(r);
        setApart(r.splittable && r.placement.cu !== r.placement.du);
      })
      .catch(() => live && setV(null));
    return () => {
      live = false;
    };
  }, [name]);
  // the servers the RAN deploy agent deploys on (their Kubernetes): this server first, then the others by name
  const servers = [...(tq.data?.targets ?? v?.servers ?? [])].sort((x, y) => Number(y === "host") - Number(x === "host") || x.localeCompare(y));
  // every other server the deploy agent reaches, as the TOSSI Core section lists them, with why one cannot be used
  const dq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, staleTime: 10000, refetchInterval: 30000 });
  const links = useQuery({ queryKey: ["deploy", "links"], queryFn: () => getLinks(), staleTime: 60000, refetchInterval: 120000 });
  const access = (n: string) => (links.data?.access ?? []).find((a) => a.server === n);
  const others = (dq.data ?? []).filter((t) => !t.host && !servers.includes(t.name)).sort((x, y) => x.name.localeCompare(y.name));
  if (!servers.length && !others.length) return null;
  const site = (c: string) => (c === "host" ? sites.find((x) => x.host) : sites.find((x) => !x.host && (x.address === serverName(c) || x.key === c || x.id === c)));
  const label = (c: string) => (c === "host" ? "This server" : serverName(c));
  const address = (c: string) => (c === "host" ? site(c)?.address || "" : serverName(c));
  // what already runs there: the TOSSI RAN stacks deployed on it, else a core or RAN TOSSI Agents find on it
  const runs = (c: string) => {
    const mine = stacks.filter((x) => x.deployed && Object.values(x.placement ?? {}).includes(c)).map((x) => x.name);
    if (mine.length) return `${what}: ${mine.join(", ")}`;
    const found = (site(c)?.stacks ?? []).filter((k) => (k.count ?? 0) > 0 && k.id && k.id !== "tossi-anaf" && k.id !== "other-5g").map((k) => k.name);
    return found.length ? `${found.join(", ")} found on it` : "No 5G stack on it yet";
  };
  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    setBusy(true);
    try {
      await fn();
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  const locked = !!stack?.deployed;
  const off = !admin || locked || busy || !!kube;
  const hint = !admin ? why : locked ? `${stack?.name} runs there now: stop it to move it` : undefined;
  const current = pending || (v ? (apart ? "" : Object.values(v.placement)[0] ?? v.selected) : tq.data?.selected ?? "");
  // a tile: the deploy agent's server for every stack; the picked stack follows it (its own choice cleared)
  const pick = (c: string) =>
    run(async () => {
      setPending("");
      await ranApi("/api/deploy/targets", { method: "POST", json: { name: c } });
      // a stack's own server only where the RAN deploy agent keeps one (its placement read answered): an agent without
      // it deploys every stack on the server picked here (live 2026-11-18: "cannot PUT placement on a stack")
      if (name && v) setV(await ranApi<Place>(`/api/deploy/stacks/${name}/placement`, { method: "PUT", json: { server: "", cu: "", du: "" } }));
      setApart(false);
      await tq.refetch();
    });
  const put = (json: Record<string, string>) => run(async () => name && setV(await ranApi<Place>(`/api/deploy/stacks/${name}/placement`, { method: "PUT", json })));
  const where = pending
    ? label(pending)
    : v && apart ? `CU on ${label(v.placement.cu)}, DU on ${label(v.placement.du)}` : current ? `${label(current)}${address(current) && current === "host" ? ` (${address(current)})` : ""}` : "";
  const row = (part: "cu" | "du") =>
    v && (
      <div className="t-ranserver__row">
        <span className="t-ranserver__part">{part.toUpperCase()} on</span>
        <span className="t-ranserver__pills" role="group" aria-label={`${part.toUpperCase()} server`}>
          {servers.map((c) => (
            <button key={c} type="button" className={`t-ranserver__pill${v.placement[part] === c ? " is-on" : ""}`} aria-pressed={v.placement[part] === c} disabled={off || !!notConnected(c, dq.data)} title={notConnected(c, dq.data) || hint} onClick={() => void put({ [part]: c })}>
              {label(c)}
            </button>
          ))}
        </span>
      </div>
    );
  return (
    <section className="t-core-sec t-ranserver" aria-labelledby="ran-server">
      <div className="t-core-sec__head">
        <h2 id="ran-server">Server</h2>
        <p>{where ? <>{what} deploys on {where}.</> : `Where ${what} runs.`}</p>
      </div>
      <div className="t-core-sec__body" style={{ display: "grid", gap: 14 }}>
        <div className="t-choices">
          {servers.map((c) => {
            const away = notConnected(c, dq.data);
            return (
              <button key={c} type="button" className={`t-choice${c === current ? " is-on" : ""}`} disabled={off || !!away} title={away || hint} onClick={() => void pick(c)}>
                <b className="t-ranserver__name">
                  <Icon.servers size={16} />
                  {label(c)}
                </b>
                {c === "host" && address(c) ? <span className="t-mono">{address(c)}</span> : <span>{c === "host" ? "TOSSI runs here" : "Managed server"}</span>}
                <span>{away || runs(c)}</span>
              </button>
            );
          })}
          {others.map((t) => {
            const a = access(t.name);
            const bare = !!a?.install;
            const can = t.connected && bare;
            const note = !t.connected
              ? "Not reached yet"
              : bare
                ? "No Kubernetes yet"
                : a && !a.ok
                  ? `Not usable yet: ${a.why}`
                  : "Being read…";
            return (
              <button key={t.name} type="button" className={`t-choice${t.name === pending ? " is-on" : ""}`} disabled={off || !can} title={!can && a?.fix ? `Fix: ${a.fix}` : hint} onClick={() => setPending(t.name)}>
                <b className="t-ranserver__name">
                  <Icon.servers size={16} />
                  {label(t.name)}
                </b>
                <span>Managed server</span>
                <span>{bare ? runs(t.name) : note}</span>
                {bare && <span className="t-faint">{note}</span>}
                {!can && t.connected && a?.fix && <span className="t-faint" style={{ wordBreak: "break-word" }}>Fix: {a.fix}</span>}
              </button>
            );
          })}
        </div>
        {v?.splittable ? (
          <div className="t-ranserver__split">
            <div className="t-ranserver__row">
              <span className="t-ranserver__part">CU and DU</span>
              <span className="t-ranserver__pills" role="group" aria-label="CU and DU">
                <button type="button" className={`t-ranserver__pill${!apart ? " is-on" : ""}`} aria-pressed={!apart} disabled={off} title={hint} onClick={() => { setApart(false); void put({ cu: "", du: "" }); }}>
                  Together
                </button>
                <button type="button" className={`t-ranserver__pill${apart ? " is-on" : ""}`} aria-pressed={apart} disabled={off} title={hint} onClick={() => setApart(true)}>
                  On different servers
                </button>
              </span>
            </div>
            {apart && row("cu")}
            {apart && row("du")}
          </div>
        ) : isac ? null : (
          <div className="t-faint">A CU/DU stack can also put its CU and its DU on different servers: select one in the flowchart below.</div>
        )}
        {locked && <div className="t-faint">{`${stack?.name} runs on ${placeText(stack?.placement)} now: stop it to move it.`}</div>}
        {err && <div className="t-ran-where__err">{err}</div>}
      </div>
    </section>
  );
}
// TOSSI Core for this stack, before it is deployed (operator 2026-11-14: "when I deploy my gNB it should offer my
// TOSSI Core, and the RAN deploy agent sets the gNB up for it"): every deployed TOSSI Core with the values the gNB gets
// from it. One click sets the stack up through the TOSSI Core deploy agent (ranlink prepare: the route to the AMF, the
// N3 route through the core's server, SIMs for simulated UEs, its core settings saved); nothing is deployed until Deploy.
const plmnText = (p?: string) => (p && p.length >= 5 ? `${p.slice(0, 3)}/${p.slice(3)}` : p || "-");
const sdText = (d?: string) => (d && /^\d+$/.test(d) ? Number(d).toString(16).padStart(6, "0") : d || "-");
export function CoreLink({ stack, admin, why, onReady }: { stack?: Stack; admin: boolean; why: string; onReady: () => void }) {
  const tq = useRanPoll<{ targets: string[]; selected: string }>("/api/deploy/targets", 30000);
  const name = stack?.name ?? "";
  const pl = stack?.placement ?? {};
  // a CU and a DU apart: the CU is the part that opens N2 to the AMF and sends the phones' data (N3)
  const server = pl.cu || Object.values(pl)[0] || tq.data?.selected || "";
  const q = useQuery({
    queryKey: ["deploy", "prepare", name, server],
    queryFn: () => getLinkPrepare(name, server),
    enabled: !!name && !!server,
    retry: false,
    refetchInterval: (x) => (x.state.data?.job?.state === "running" ? 2000 : 30000),
  });
  const [err, setErr] = useState("");
  const done = useRef("");
  const v = q.data;
  const job = v?.job && v.job.id.startsWith("prepare:") && v.job.id.endsWith(`:${server}:${name}`) ? v.job : null;
  useEffect(() => {
    if (!job || job.state === "running" || done.current === `${job.id}@${job.started}`) return;
    done.current = `${job.id}@${job.started}`;
    if (job.state === "ok") onReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.state, job?.started]);
  const cores = v?.cores ?? [];
  const inUse = cores.find((c) => c.matches);
  const running = job?.state === "running";
  const use = (core: string) => {
    setErr("");
    runLinkPrepare(core, server, name)
      .then(() => q.refetch())
      .catch((e: Error) => setErr(e.message));
  };
  if (!stack || !(stack.needs ?? []).includes("core")) return null;
  // a stack that does not run is not connected to anything: its settings only say which core it will use
  const state = inUse ? (stack.deployed === false ? "Set for TOSSI Core, not running" : "Connected")
    : running ? "Connecting…" : cores.length ? "Not connected" : "No TOSSI Core yet";
  return (
    <section className={`t-corelink${inUse ? " is-on" : ""}`} aria-label={`Connect ${name} to TOSSI Core`}>
      <div className="t-corelink__head">
        <b className="t-corelink__title">
          <Icon.servers size={18} />
          {name} → TOSSI Core
        </b>
        <span className={`t-corelink__state${inUse ? " is-on" : cores.length ? "" : " is-none"}`}>{state}</span>
      </div>
      {!inUse && cores.length > 0 && (
        <div className="t-corelink__what">
          <b>Connect</b> checks the route to the AMF, routes the phones&apos; data (N3), adds SIMs for the simulated UEs and saves the core&apos;s settings for {name}. Nothing is deployed until Deploy is pressed.
        </div>
      )}
      {q.isError ? (
        <div className="t-ran-where__err">{(q.error as Error).message}</div>
      ) : !v ? (
        <div className="t-corelink__note">Reading the deployed cores…</div>
      ) : cores.length === 0 ? (
        <div className="t-corelink__note">No TOSSI Core is deployed yet: deploy one (Deploy › TOSSI Core), or set the AMF and the rest in Configs for another core.</div>
      ) : (
        cores.map((c) => (
          <div key={c.server} className="t-corelink__core">
            <div className="t-corelink__row">
              <span className="t-corelink__name">
                <Icon.servers size={16} />
                TOSSI Core on {c.where}
              </span>
              {!c.matches && (
                <button
                  type="button"
                  className="t-btn t-btn--primary t-btn--sm"
                  disabled={!admin || running}
                  title={!admin ? why : `Set ${name} up for TOSSI Core on ${c.where}`}
                  onClick={() => use(c.server)}
                >
                  {running ? "Connecting…" : "Connect"}
                </button>
              )}
            </div>
            <dl className="t-corelink__kv">
              {(
                [
                  ["AMF", c.settings.AMF],
                  ["PLMN", plmnText(c.settings.PLMN)],
                  ["TAC", c.settings.TAC],
                  ["Slice", `${c.settings.SST || "-"}/${sdText(c.settings.SD)}`],
                  ["DNN", c.settings.DNN],
                ] as [string, string | undefined][]
              ).map(([k, val]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className="t-mono">{val || "-"}</dd>
                </div>
              ))}
            </dl>
            <div className="t-corelink__note">
              {c.matches
                ? `${name} starts on this core when deployed.`
                : c.same_server
                  ? "Same server: nothing to route."
                  : "Another server: the phones' data (N3) is routed through it."}
            </div>
          </div>
        ))
      )}
      {job && <Term text={job.lines.join("\n")} title={`Connecting ${name} to TOSSI Core`} state={job.state} />}
      {(v?.errors ?? []).map((e) => (
        <div key={e} className="t-corelink__note">{e}</div>
      ))}
      {err && <div className="t-ran-where__err">{err}</div>}
    </section>
  );
}

// E2 to a Near-RT RIC for this stack (operator 2026-11-25: "when we deploy RAN we give it the E2 option, in a box like
// TOSSI Core's"): off, any RIC (auto: also one deployed later, the stack then connects by itself) or one RIC the RAN
// deploy agent found (GET /api/deploy/e2). A running stack is redeployed when that changes what it connects to.
type E2Ric = { name: string; context: string; addr: string; port: number; reach: string };
type E2Stack = { stack: string; want: string; deployed: boolean; ric: { name: string; addr: string; port: number } | null; connected_to: string | null; step: string };
function E2Link({ stack, admin, why }: { stack?: Stack; admin: boolean; why: string }) {
  const q = useRanPoll<{ rics: E2Ric[]; stacks: E2Stack[] }>("/api/deploy/e2", 15000);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [choosing, setChoosing] = useState(false);       // E2 ticked, no RIC picked yet (nothing saved)
  if (!stack || !(stack.needs ?? []).includes("core")) return null;
  const name = stack.name;
  const rics = q.data?.rics ?? [];
  const st = q.data?.stacks.find((x) => x.stack === name);
  const want = st?.want ?? "off";
  // E2 only to a Near-RT RIC the operator picks (operator 2026-11-27: a stack connected by itself to a RIC never chosen):
  // ticking E2 opens the list, nothing is saved until one is picked; "auto" (an earlier "any RIC") is never offered again
  const on = want !== "off" || choosing;
  const legacy = want === "auto";
  const set = (e2: string) => {
    setErr("");
    setBusy(true);
    ranApi("/api/deploy/e2", { method: "POST", json: { stack: name, e2, apply: !!st?.deployed } })
      .then(() => q.refetch())
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  const state = !on
    ? "Off"
    : st?.connected_to
      ? `Connected to ${st.connected_to}`
      : want === "off" || legacy
        ? "Choose a Near-RT RIC"
        : st?.ric
          ? st.deployed ? "Connecting…" : "Connects on deploy"
          : "Its Near-RT RIC is not running";
  // by its address (never "host": operator 2026-11-26), the cluster's name only when it says more
  const ricLabel = (r: E2Ric) => `Near-RT RIC on ${r.addr}:${r.port}${r.context && r.context !== "host" && r.context.replace(/-/g, ".") !== r.addr ? ` (${r.context})` : ""}`;
  return (
    <section className={`t-corelink${st?.connected_to ? " is-on" : ""}`} aria-label={`E2 for ${name}`}>
      <div className="t-corelink__head">
        <label className="t-corelink__title">
          <input type="checkbox" checked={on} disabled={!admin || busy} title={!admin ? why : undefined} onChange={(e) => (e.target.checked ? setChoosing(true) : (setChoosing(false), set("off")))} />{" "}
          E2 to a Near-RT RIC
        </label>
        <span className={`t-corelink__state${st?.connected_to ? " is-on" : ""}`}>{state}</span>
      </div>
      {q.isError ? (
        <div className="t-ran-where__err">{(q.error as Error).message}</div>
      ) : !on ? (
        <div className="t-corelink__note">
          {rics.length ? `${rics.length === 1 ? "A Near-RT RIC runs" : `${rics.length} Near-RT RICs run`}: tick E2 and choose the one ${name} connects to.` : "No Near-RT RIC runs yet: deploy one (TOSSI NRT RIC › Deploy), then choose it here."}
        </div>
      ) : (
        <>
          <div className="t-corelink__row" role="radiogroup" aria-label="Which Near-RT RIC">
            {rics.map((r) => (
              <label key={r.name}>
                <input type="radio" name={`e2-${name}`} checked={want === r.name} disabled={!admin || busy} onChange={() => (setChoosing(false), set(r.name))} /> {ricLabel(r)}
              </label>
            ))}
          </div>
          <div className="t-corelink__note">
            {legacy && (
              <>
                <b>E2 was set to &quot;any Near-RT RIC&quot; before.</b> It no longer connects by itself: choose the RIC {name} connects to
                {st?.connected_to ? ` (it stays on ${st.connected_to} until then)` : ""}.{" "}
              </>
            )}
            {!rics.length && "No Near-RT RIC runs yet: deploy one (TOSSI NRT RIC › Deploy), then choose it here. "}
            E2 agents of the CU-CP, DU and CU-UP, with measurements (KPM) and control (RC).{" "}
            {st?.deployed ? `Choosing a RIC redeploys ${name} once to connect (its gNB restarts).` : ""}
          </div>
        </>
      )}
      {err && <div className="t-ran-where__err">{err}</div>}
    </section>
  );
}

const TABS = ["Readiness", "Configs", "Job log", "Components", "History"] as const;
// ISAC deploy adds the range-Doppler receiver's options
const ISAC_TABS = ["Readiness", "Visualizer", "Configs", "Job log", "Components", "History"] as const;
type Tab = (typeof ISAC_TABS)[number];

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
  const stopsIt = a.key === "stop" && !!busy && busy.stack === stack && busy.action !== "train";
  const title = !admin ? why : busy && stopsIt ? `Cancels ${busy.action} ${stack}, then stops it` : busy ? `Busy: ${busy.action} ${busy.stack}` : a.hint;
  // while one action is being sent no other starts: the backend runs one job at a time
  const off = !admin || (!!busy && !stopsIt) || !!starting;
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

// The stack picker follows the TOSSI flowchart (TOSSI flowchart.pdf) as a grid: one row per level (radio, split, the
// option, with the FAPI split the L1 and its acceleration, and one AI-RAN use case), every choice shown. Picking one
// lights the flowchart paths through it and blurs every choice off them, so the picked branch reads as a tree.
type Radio = "commercial" | "sdr" | "rfsim";
type Arch = "mono" | "cudu";
type Accel = "vanilla" | "acc100" | "gpu-acc";
type Opt = Accel | "ntn" | "sionna" | "fapi";
type L1 = "tossi" | "oai" | "aerial";
type Ai = "none" | "ml-mcs" | "ml-bsr" | "csi" | "slice";
type Ntn = "geo" | "leo" | "ho-intra" | "ho-inter" | "pos" | "pos-dual";
type Path = {
  radio: Radio | null;
  arch: Arch;
  option: Opt;
  l1: L1;
  l1_accel: Accel;
  ai: Ai;
  ntn?: Ntn;
};

const RADIOS: { key: Radio; label: string; hint: string }[] = [
  {
    key: "commercial",
    label: "C-RADIO",
    hint: "a commercial O-RU over O-RAN 7.2 fronthaul",
  },
  { key: "sdr", label: "SDR", hint: "a USRP or ZeroMQ" },
  { key: "rfsim", label: "Simulation", hint: "RFSIM: simulated radio and UEs" },
];
const ARCHS: { key: Arch; label: string; hint: string }[] = [
  { key: "mono", label: "Monolithic", hint: "one gNB process" },
  { key: "cudu", label: "DU-CU", hint: "CU and DU over F1" },
];
const OPTS: Record<Opt, { label: string; hint: string }> = {
  vanilla: { label: "vanilla", hint: "no offload" },
  acc100: { label: "ACC100", hint: "FEC offload card" },
  "gpu-acc": { label: "GPU ACC", hint: "GPU acceleration" },
  ntn: { label: "NTN", hint: "GEO or LEO satellite link" },
  sionna: { label: "sionna", hint: "Sionna channel model" },
  fapi: { label: "fapi split", hint: "TOSSI L2 and a separate L1 over xFAPI" },
};
/** The options each radio has, per architecture, and the L1s its FAPI split takes (the flowchart). */
const TREE: Record<Radio, { mono: Opt[]; cudu: Opt[]; l1: L1[] }> = {
  commercial: {
    mono: ["vanilla", "acc100", "gpu-acc"],
    cudu: ["vanilla", "acc100", "gpu-acc", "fapi"],
    l1: ["tossi", "oai", "aerial"],
  },
  sdr: { mono: ["vanilla"], cudu: ["vanilla", "fapi"], l1: ["tossi", "oai"] },
  rfsim: {
    mono: ["vanilla", "ntn", "sionna"],
    cudu: ["vanilla", "ntn", "sionna", "fapi"],
    l1: ["tossi", "oai"],
  },
};
const L1S: Record<L1, { label: string; hint: string }> = {
  tossi: { label: "TOSSI", hint: "TOSSI L1 (odu_low)" },
  oai: { label: "OAI", hint: "OAI L1" },
  aerial: { label: "Aerial", hint: "NVIDIA Aerial L1 on the GPU" },
};
const L1_ACCELS: Accel[] = ["vanilla", "acc100", "gpu-acc"];
/** The NTN runs of this tree (all on the rfsim gNB image): their configs (configs/ntn), and whether the LEO tracker
 *  follows them (scripts/leo_tracker.py, a page on :8500). The RAN backend's ntn-<key> stack runs each one: its run
 *  script, and the tracker as one of its components. */
const LEO: [string, string] = ["gNB", "ntn/leo_rfsim_gnb.yml"];
const NTNS: Record<
  Ntn,
  {
    label: string;
    hint: string;
    configs: [string, string][];
    tracker?: boolean;
  }
> = {
  geo: {
    label: "GEO",
    hint: "transparent GEO satellite, about 540 ms round trip",
    configs: [["gNB", "ntn/geo_rfsim_gnb.yml"]],
  },
  leo: {
    label: "LEO",
    hint: "transparent LEO satellite, 600 km orbit",
    configs: [LEO],
    tracker: true,
  },
  "ho-intra": {
    label: "LEO HO (intra-gNB)",
    hint: "one gNB flying two satellites: satellite switch with re-sync (Rel-18)",
    configs: [
      LEO,
      ["sat switch", "ntn/leo_satswitch.yml"],
      ["sat train", "ntn/leo_sattrain.yml"],
    ],
    tracker: true,
  },
  "ho-inter": {
    label: "LEO HO (inter-gNB)",
    hint: "two gNBs, one satellite each: inter-satellite handover",
    configs: [
      LEO,
      ["sat 1", "ntn/leo_ho_sat1.yml"],
      ["sat 2", "ntn/leo_ho_sat2.yml"],
    ],
    tracker: true,
  },
  pos: {
    label: "UE positioning",
    hint: "NTN Multi-RTT over NRPPa/LPP, fixed by the OAI LMF (positioning core)",
    configs: [LEO, ["NRPPa/LPP", "ntn/leo_nrppa.yml"]],
    tracker: true,
  },
  "pos-dual": {
    label: "Dual-sat positioning",
    hint: "two satellites serve one UE at once, positioned by the OAI LMF",
    configs: [
      LEO,
      ["sat 1", "ntn/leo_dualsat_sat1.yml"],
      ["sat 2", "ntn/leo_dualsat_sat2.yml"],
    ],
    tracker: true,
  },
};
/** Metrics for any path: Grafana on :3300 over the gNB's metrics WebSocket (docker/README.md). */
const AIS: Record<Ai, { label: string; hint: string }> = {
  none: { label: "None", hint: "conventional algorithms only" },
  "ml-mcs": {
    label: "ML-Based UL MCS",
    hint: "ML link adaptation in the scheduler",
  },
  "ml-bsr": {
    label: "ML-Based BSR Periodicity",
    hint: "BSR periodicity from a model",
  },
  csi: { label: "Predictive CSI", hint: "predicted CSI for link adaptation" },
  slice: { label: "Slice-ML", hint: "hierarchical RAN slicing" },
};

/** The TOSSI RAN images a path runs (tossi-ran-helm/IMAGES.md); the AI-RAN use cases are in every image. "GPU ACC"
 *  is two images on Hub: GPU PRACH, and on split 7.2 also GPU uplink inline fronthaul. */
function imagesOf(p: Path): [string, string][] {
  const r = p.radio ?? "rfsim";
  const sfx = (o: string) =>
    o === "gpu-acc"
      ? r === "commercial"
        ? ["-gpu-prach", "-gpu-inline"]
        : ["-gpu-prach"]
      : o === "acc100" || o === "sionna"
        ? [`-${o}`]
        : [""];
  const each = (role: string, base: string, o: string): [string, string][] =>
    sfx(o).map((x) => [role, `${base}${x}`]);
  if (p.arch === "mono") return each("gNB", `tossi-ran-${r}-mono`, p.option);
  if (p.option !== "fapi")
    return [["CU", "tossi-ran-cu"], ...each("DU", `tossi-ran-${r}-du`, p.option)];
  return [
    ["CU", "tossi-ran-cu"],
    ["DU L2", `tossi-ran-${r}-du-fapi`],
    ...(p.l1 === "tossi"
      ? each("L1", `tossi-ran-${r}-l1-fapi`, p.l1_accel)
      : [["L1", `${(L1S[p.l1]?.label ?? p.l1)} L1 (not a TOSSI image)`] as [string, string]]),
  ];
}

/** The reference configs in the OCUDU-RAN tree (configs/) each path runs with: NTN, sionna and the AI-RAN use cases
 *  run on the same images as their base path, only the config changes. */
const REFS: Record<string, [string, string][]> = {
  "commercial/mono/vanilla": [
    ["LiteOn", "gnb_ru_liteon_tdd_n78_100mhz.yml"],
    ["RAN550", "gnb_ru_ran550_tdd_n78_100mhz_4x2.yml"],
    ["RPQN4800E", "gnb_ru_rpqn4800e_tdd_n78_20mhz_2x2.yml"],
    ["Picocom", "gnb_ru_picocom_scb_tdd_n78_20mhz.yml"],
  ],
  "commercial/mono/gpu-acc": [["gNB", "gpu_inline_acc_gnb.yml"]],
  "commercial/cudu/vanilla": [
    ["CU", "cu.yml"],
    ["DU (LiteOn)", "demo_sf10.yaml"],
  ],
  "commercial/cudu/fapi/tossi": [
    ["CU", "cu.yml"],
    ["L1 (odu_low)", "odu_low_xfapi.yaml"],
    ["L2 (odu_high)", "odu_high_xfapi.yaml"],
  ],
  "commercial/cudu/fapi/oai": [
    ["CU", "cu.yml"],
    ["L2 (odu_high)", "ocudu_xfapi_oai.yaml"],
  ],
  "commercial/cudu/fapi/aerial": [
    ["CU", "cu.yml"],
    ["L2 (odu_high)", "aerial_l1_xfapi_ocudu_l2.yaml"],
  ],
  "sdr/mono/vanilla": [
    ["B200", "gnb_rf_b200_tdd_n78_20mhz.yml"],
    ["N310", "gnb_rf_n310_fdd_n3_20mhz.yml"],
    ["B210 (srsUE)", "gnb_rf_b210_fdd_srsUE.yml"],
    ["ZMQ", "config.yaml"],
  ],
  "sdr/cudu/vanilla": [
    ["CU", "cu.yml"],
    ["DU (B200)", "du_rf_b200_tdd_n78_20mhz.yml"],
    ["DU (ZMQ)", "du_liteon_zmq.yaml"],
  ],
  "rfsim/mono/vanilla": [
    ["gNB", "gnb_rfsim.yaml"],
    ["gNB (100 MHz)", "gnb_rfsim_100mhz.yaml"],
    ["HO gNB 1", "gnb1_rfsim_ho_tossicore.yaml"],
    ["HO gNB 2", "gnb2_rfsim_ho_tossicore.yaml"],
  ],
  "rfsim/mono/sionna": [
    ["gNB", "gnb_sionna_rfsim.yaml"],
    ["HO gNB 1", "gnb1_sionna_ho.yaml"],
    ["HO gNB 2", "gnb2_sionna_ho.yaml"],
  ],
  "rfsim/cudu/sionna": [
    ["CU", "cu_sionna_rfsim.yml"],
    ["DU", "du_sionna_rfsim_n78_40mhz.yaml"],
  ],
};
const AI_REFS: Record<Ai, [string, string][]> = {
  none: [],
  "ml-mcs": [["ML UL MCS", "ml_mcs_example.yaml"]],
  "ml-bsr": [
    ["ML BSR", "bsr_ml_example.yaml"],
    ["ML BSR (DU)", "du_bsr_ml_e2e.yaml"],
  ],
  csi: [["Predictive CSI (DU)", "csi_ml_example.yaml"]],
  slice: [
    ["Slicing", "slicing.yml"],
    ["Slice-ML (DU)", "slicemanager.yaml"],
  ],
};
const refsOf = (p: Path) => [
  ...((p.ntn
    ? (NTNS[p.ntn]?.configs ?? [])
    : REFS[
        `${p.radio}/${p.arch}/${p.option}${p.option === "fapi" ? `/${p.l1}` : ""}`
      ]) ?? []),
  ...AI_REFS[p.ai],
];

// ponytail: keyword guess from the stack's own text; exact once the backend sends radio/arch/option/l1/ai per stack.
function pathOf(s: Stack): Path {
  const t = [s.name, s.group, s.desc, ...(s.configs ?? []).map((c) => c.name)]
    .join(" ")
    .toLowerCase();
  const has = (re: RegExp) => re.test(t);
  const fapi = has(/fapi|split-6|split 6|\bl1\b/);
  const radio =
    s.radio ??
    (has(/7\.2|liteon|o-ru|open fronthaul|aerial|commercial/)
      ? "commercial"
      : has(/rfsim|simulat|sionna|\bntn\b|leo|geo/)
        ? "rfsim"
        : has(/usrp|b210|x310|n310|zmq|zeromq|\bsdr\b|split 8/)
          ? "sdr"
          : null);
  const accel: Accel = has(/acc100/)
    ? "acc100"
    : has(/gpu|cuda/)
      ? "gpu-acc"
      : "vanilla";
  return {
    radio,
    arch: s.arch ?? (fapi || has(/cu-du|cu and du|\bf1\b/) ? "cudu" : "mono"),
    option:
      s.option ??
      (fapi
        ? "fapi"
        : has(/\bntn\b|leo|geo|satellite/)
          ? "ntn"
          : has(/sionna/)
            ? "sionna"
            : accel),
    l1:
      s.l1 ??
      (has(/aerial/) ? "aerial" : has(/oai l1|l1.{0,20}oai/) ? "oai" : "tossi"),
    l1_accel: s.l1_accel ?? (has(/aerial/) ? "vanilla" : accel),
    // the backend's NTN run (an AI-RAN variant names its base: ntn-leo-ml-mcs runs ntn-leo), else the stack's name
    ntn:
      s.ntn && s.ntn in NTNS
        ? (s.ntn as Ntn)
        : s.name.startsWith("ntn-") && s.name.slice(4) in NTNS
          ? (s.name.slice(4) as Ntn)
          : undefined,
    ai:
      s.ai ??
      (has(/link adaptation|ml.?la|ul mcs/)
        ? "ml-mcs"
        : has(/bsr/)
          ? "ml-bsr"
          : has(/predictive csi|csi.?ml/)
            ? "csi"
            : has(/slice.?ml|slicing/)
              ? "slice"
              : "none"),
  };
}

/** What stands between this tree and deploying the stack; empty when it is ready. */
function gapsOf(s: Stack): string[] {
  const o = s.ocudu;
  const g: string[] = s.error ? [s.error] : [];
  if (o?.merged === false)
    g.push(`feature branch ${o.branch} is not merged into this tree`);
  if (o?.merged === null)
    g.push(`feature branch ${o.branch} has no local branch`);
  for (const c of s.configs ?? [])
    if (!c.exists) g.push(`config ${fileOf(c.name)} is missing in configs/`);
  return g;
}

function Choice({
  on,
  title,
  note,
  text,
  onClick,
}: {
  on: boolean;
  title: string;
  note?: string;
  text: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`t-choice t-choice--rich${on ? " is-on" : ""}`}
      aria-pressed={on}
      onClick={onClick}
    >
      <span className="t-choice__mark" aria-hidden>
        <Icon.check size={13} />
      </span>
      <b>{title}</b>
      <span>{text}</span>
      {note && <State tone={note === "ready" ? "ok" : "warn"}>{note === "ready" ? "Ready" : "Needs something first"}</State>}
    </button>
  );
}

/** The flowchart levels a path sets, top to bottom; the AI-RAN use case runs on any path, so it is not one of them. */
type Lvl = "radio" | "arch" | "option" | "ntn" | "l1" | "l1_accel";
type Sel = Partial<Record<Lvl, string>> & { ai?: Ai };
const LEVELS: Lvl[] = ["radio", "arch", "option", "ntn", "l1", "l1_accel"];
/** Every path through the flowchart; l1 and l1_accel only where the FAPI split takes them, ntn only where a run
 *  script carries it (the monolithic rfsim gNB). */
type Row = Partial<Record<Lvl, string>>;
const PATHS: Row[] = (Object.keys(TREE) as Radio[]).flatMap((radio) =>
  ARCHS.flatMap(({ key: arch }) =>
    TREE[radio][arch].flatMap<Row>((option) =>
      option === "ntn" && arch === "mono"
        ? (Object.keys(NTNS) as Ntn[]).map((ntn) => ({
            radio,
            arch,
            option,
            ntn,
          }))
        : option !== "fapi"
          ? [{ radio, arch, option }]
          : (TREE[radio]?.l1 ?? []).flatMap<Row>((l1) =>
              l1 === "tossi"
                ? L1_ACCELS.map((l1_accel) => ({
                    radio,
                    arch,
                    option,
                    l1,
                    l1_accel,
                  }))
                : [{ radio, arch, option, l1 }],
            ),
    ),
  ),
);
const fits = (p: Row, s: Sel) => LEVELS.every((l) => !s[l] || p[l] === s[l]);
const info =
  (m: Record<string, { label: string; hint: string }>) => (k: string) =>
    m[k];
const ROWS: {
  key: Lvl | "ai";
  label: string;
  keys: string[];
  info: (k: string) => { label: string; hint: string };
}[] = [
  {
    key: "radio",
    label: "Radio",
    keys: RADIOS.map((r) => r.key),
    info: info(Object.fromEntries(RADIOS.map((r) => [r.key, r]))),
  },
  {
    key: "arch",
    label: "Split",
    keys: ARCHS.map((a) => a.key),
    info: info(Object.fromEntries(ARCHS.map((a) => [a.key, a]))),
  },
  { key: "option", label: "Option", keys: Object.keys(OPTS), info: info(OPTS) },
  { key: "ntn", label: "NTN", keys: Object.keys(NTNS), info: info(NTNS) },
  { key: "l1", label: "L1", keys: Object.keys(L1S), info: info(L1S) },
  { key: "l1_accel", label: "TOSSI L1", keys: L1_ACCELS, info: info(OPTS) },
  { key: "ai", label: "AI-RAN", keys: Object.keys(AIS), info: info(AIS) },
];

// ponytail: the visualizers run on the RAN host, taken to be the host serving this page; a RAN host of its own needs
// its address from the RAN backend.
const vizUrl = (port: number) =>
  typeof window === "undefined"
    ? ""
    : `${window.location.protocol}//${window.location.hostname}:${port}/`;

/** Grafana for the gNB metrics: the RAN backend's metrics-grafana stack, started from here. */
const GRAFANA_STACK = "metrics-grafana";
function Grafana({ stacks }: { stacks: Stack[] }) {
  const { admin, why } = useRanAdmin();
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [err, setErr] = useState("");
  const g = stacks.find((x) => x.name === GRAFANA_STACK);
  return (
    <span className="t-ran-viz">
      <span className="t-faint">Grafana, gNB metrics</span>
      {g ? (
        <button
          type="button"
          className="t-btn t-btn--sm t-btn--primary"
          disabled={!admin || state === "busy"}
          title={why || `deploy ${GRAFANA_STACK} on the RAN host`}
          onClick={() => {
            setState("busy");
            setErr("");
            ranApi(`/api/deploy/stacks/${GRAFANA_STACK}/deploy`, {
              method: "POST",
            })
              .then(() => setState("sent"))
              .catch((e: Error) => (setErr(e.message), setState("")));
          }}
        >
          {state === "busy"
            ? "Starting…"
            : state === "sent"
              ? "Started: see Job log"
              : "Start Grafana"}
        </button>
      ) : (
        <span className="t-faint">
          (the RAN backend has no {GRAFANA_STACK} stack)
        </span>
      )}
      <a
        className="t-btn t-btn--sm"
        href={vizUrl(3300)}
        target="_blank"
        rel="noreferrer"
      >
        Open :3300
      </a>
      {err && <ErrLine text={err} />}
    </span>
  );
}

/** The TOSSI RAN stack picker: the flowchart as a grid; once the picks leave one path, the images it runs, the stacks
 *  that deploy it, whether this tree can, and the actions. `details` shows under it once a stack is picked. */
export function StackPicker({
  stacks,
  sel,
  pick,
  actions,
  details,
  core,
  footer,
  head,
  title = "TOSSI RAN",
  meta = "Pick options to narrow down the stacks",
}: {
  /** the card's heading and note (the RAN Deploy page names it for what it does) */
  title?: string;
  meta?: string;
  stacks: Stack[];
  sel?: Stack;
  pick: (name: string) => void;
  actions: ReactNode;
  details: ReactNode;
  core?: ReactNode;
  /** drawn inside the card, under the tree (the Deploy page's TOSSI RAN configs, Q178) */
  footer?: ReactNode;
  /** the card head's right side in place of New deploy (the Deploy page: the RAN's server) */
  head?: ReactNode;
}) {
  const paths = new Map(stacks.map((s) => [s.name, pathOf(s)]));
  const [p, setP] = useState<Sel>({});
  // a stack picked elsewhere (the running list, a job's Open, the last visit) lights its branch
  useEffect(() => {
    const x = sel && paths.get(sel.name);
    if (!x) {
      if (!sel) setP({});                 // New deploy: every pick cleared
      return;
    }
    setP({
      radio: x.radio ?? undefined,
      arch: x.arch,
      option: x.option,
      ...(x.ntn ? { ntn: x.ntn } : {}),
      ...(x.option === "fapi" ? { l1: x.l1, ...(x.l1 === "tossi" ? { l1_accel: x.l1_accel } : {}) } : {}),
      ai: x.ai,
    });
  }, [sel?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showViz, setShowViz] = useState(false);
  const any = LEVELS.some((l) => p[l]);
  const live = PATHS.filter((x) => fits(x, p));
  // picking keeps the other picks that still share a path with it; picking a lit choice again drops it. The NTN row
  // shows only while NTN is picked, so its pick goes with it.
  const click = (lvl: Lvl | "ai", k: string) => {
    let next: Sel;
    if (p[lvl] === k)
      next = Object.fromEntries(Object.entries(p).filter(([l]) => l !== lvl));
    else if (lvl === "ai") next = { ...p, ai: k as Ai };
    else {
      next = { ai: p.ai, [lvl]: k };
      for (const l of LEVELS)
        if (
          l !== lvl &&
          p[l] &&
          PATHS.some((x) => fits(x, { ...next, [l]: p[l] }))
        )
          next[l] = p[l];
    }
    if (next.option !== "ntn") delete next.ntn;
    setP(next);
  };
  const state = (lvl: Lvl | "ai", k: string) => {
    if (p[lvl] === k) return " is-on";
    if (lvl === "ai") return p.ai ? " is-dim" : "";
    if (!any) return "";
    return live.some((x) => x[lvl] === k) ? " is-lit" : " is-dim";
  };
  // one path left: the picks (and what they imply) name a whole stack
  const path =
    any && live.length === 1
      ? ({ ...live[0], ai: p.ai ?? "none" } as Path)
      : undefined;
  const here = path
    ? stacks.filter((s) => {
        const x = paths.get(s.name)!;
        return (
          x.radio === path.radio &&
          x.arch === path.arch &&
          x.option === path.option &&
          (!path.l1 || x.l1 === path.l1) &&
          (!path.ntn || x.ntn === path.ntn) &&
          (!path.l1_accel || x.l1_accel === path.l1_accel) &&
          (!p.ai || x.ai === p.ai)
        );
      })
    : [];
  const on = sel && here.some((s) => s.name === sel.name) ? sel : undefined;
  // the deploy agent's check (cached 2 min) adds what the cluster lacks: hardware, core, PTP
  const [blocks, setBlocks] = useState<{ stack: string; texts: string[] }>();
  useEffect(() => {
    if (!on) return;
    ranApi<{ problems: { level: string; text: string }[] }>(`/api/deploy/stacks/${on.name}/report`)
      .then((r) => setBlocks({ stack: on.name, texts: r.problems.filter((x) => x.level === "block").map((x) => x.text) }))
      .catch(() => setBlocks(undefined));
  }, [on?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const gaps = on ? [...gapsOf(on), ...(blocks?.stack === on.name ? blocks.texts : [])] : [];
  const ntn = path?.ntn ? NTNS[path.ntn] : undefined;
  // what the RAN backend can show for this path: the LEO tracker when a stack of it runs one, Grafana when it has the stack
  const tracker =
    !!ntn?.tracker && here.some((s) => s.viz?.includes("leo-tracker"));
  const grafana = !ntn && stacks.some((s) => s.name === GRAFANA_STACK);

  return (
    <>
      <Card>
        <CardHead
          title={title}
          meta={meta}
          actions={
            head ??
            (sel && (
              <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={() => pick(NEW)}>
                New deploy
              </button>
            ))
          }
        />
        <div className="t-card__body" style={{ display: "grid", gap: 18 }}>
          <div className="t-ran-tree">
            {ROWS.filter((r) => r.key !== "ntn" || p.option === "ntn").map(
              (r) => (
                <div
                  key={r.key}
                  className="t-ran-tree__row"
                  role="group"
                  aria-label={r.label}
                >
                  <div className="t-ran-tree__label">{r.label}</div>
                  <div className="t-ran-tree__cells">
                    {r.keys.map((k) => (
                      <button
                        key={k}
                        type="button"
                        className={`t-ran-node${state(r.key, k)}`}
                        aria-pressed={p[r.key] === k}
                        title={r.info(k).hint}
                        onClick={() => click(r.key, k)}
                      >
                        {r.info(k).label}
                      </button>
                    ))}
                  </div>
                </div>
              ),
            )}
          </div>

          {path && (
            <div
              className="t-box"
              style={{ padding: 16, display: "grid", gap: 12 }}
            >
              {path && (
                <dl className="t-ran-refs">
                  <dt>Images</dt>
                  <dd>
                    {imagesOf(path).map(([role, img]) => (
                      <span key={img} className="t-ran-ref">
                        <span>{role}</span>{" "}
                        <span className="t-mono">{img}</span>
                      </span>
                    ))}
                  </dd>
                  <dt>Configs</dt>
                  <dd>
                    {refsOf(path).length ? (
                      refsOf(path).map(([role, file]) => (
                        <span
                          key={file}
                          className="t-ran-ref"
                          title={`OCUDU-RAN/configs/${file}`}
                        >
                          <span>{role}</span>{" "}
                          <span className="t-mono">{file}</span>
                        </span>
                      ))
                    ) : (
                      <span className="t-faint">
                        No reference config in configs/ for this path yet.
                      </span>
                    )}
                  </dd>
                  {(tracker || grafana) && <dt>Visualizer</dt>}
                  {(tracker || grafana) && (
                    <dd>
                      {tracker && (
                        <span className="t-ran-viz">
                          <span className="t-faint">
                            LEO tracker: satellites, switches, handovers, UE
                          </span>
                          <a
                            className="t-btn t-btn--sm"
                            href={vizUrl(8500)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open :8500
                          </a>
                          <button
                            type="button"
                            className="t-btn t-btn--sm"
                            aria-expanded={showViz}
                            onClick={() => setShowViz(!showViz)}
                          >
                            {showViz ? "Hide" : "Show here"}
                          </button>
                        </span>
                      )}
                      {grafana && <Grafana stacks={stacks} />}
                    </dd>
                  )}
                </dl>
              )}
              {tracker && showViz && (
                <iframe
                  className="t-ran-vizframe"
                  src={vizUrl(8500)}
                  title="LEO tracker"
                />
              )}
              {here.length ? (
                <div className="t-choices">
                  {here.map((s) => (
                    <Choice
                      key={s.name}
                      on={on?.name === s.name}
                      title={s.name}
                      note={gapsOf(s).length ? "gap" : "ready"}
                      text={s.desc}
                      onClick={() => pick(s.name)}
                    />
                  ))}
                </div>
              ) : (
                <div className="t-faint">
                  No stack on the RAN backend deploys this path yet.
                </div>
              )}
              {on && (
                <>
                  {core}
                  <b>Can {on.name} be deployed?</b>
                  <div
                    className={`t-banner ${on.error ? "t-banner--down" : gaps.length ? "t-banner--warn" : "t-banner--ok"}`}
                  >
                    <span>
                      <b>{gaps.length ? "Not yet. " : "Ready. "}</b>
                      {gaps.length
                        ? `${gaps.join("; ")}.`
                        : `${(on.start_order ?? []).join(" → ")}${on.ocudu ? `, ${on.ocudu.built ? "incremental build" : "full build first"} in ${on.ocudu.build_dir}` : ""}.`}
                    </span>
                  </div>
                  {actions}
                </>
              )}
            </div>
          )}
        </div>
        {footer && <div className="t-card__body" style={{ paddingTop: 0 }}>{footer}</div>}
      </Card>
      {on && details}
    </>
  );
}

// What runs now, at the top of the page as TOSSI Core has it (operator 2026-11-25: "when my stack is running in RAN, ISAC,
// SMO or Near-RT RIC, show at the top that it runs, like in core"): one row per deployed stack; a row opens that stack
// below (its components, logs and Stop).
type RunningRan = { stack: string; group: string; server: string; address: string; state: string };

/** Every RAN and ISAC stack that runs, on any server the RAN deploy agent reaches. Every row opens its stack (Q128,
 *  operator 2026-11-29: "click it and go to the page that deployed it, to stop it"): its server is selected in the RAN
 *  deploy agent, its tab (TOSSI RAN or ISAC) opened and the stack picked there, so Stop is right below. */
function RanRunning({ stacks, target, isac, onOpen }: { stacks: Stack[]; target: string; isac: boolean; onOpen: (name: string) => void }) {
  const q = useRanPoll<{ running: RunningRan[] }>("/api/deploy/running", 15000);
  const refresh = useRanRefresh();
  const [, setView] = useView();
  const [err, setErr] = useState("");
  const here = new Set(stacks.map((s) => s.name));
  const open = async (r: RunningRan) => {
    setErr("");
    const theirs = r.group === "ISAC";
    try {
      if (r.server !== target) await ranApi("/api/deploy/targets", { method: "POST", json: { name: r.server } });
      try {
        localStorage.setItem(PICK_KEY + (theirs ? "-isac" : ""), r.stack);
      } catch {}
      refresh();
      if (theirs !== isac) setView(theirs ? "isac" : "ran");
      else onOpen(r.stack);
    } catch (e) {
      setErr(`${r.stack} could not be opened: ${(e as Error).message}`);
    }
  };
  const rows: RunRow[] = (q.data?.running ?? []).map((r) => ({
    key: `${r.server}/${r.stack}`,
    what: r.stack,
    kind: r.group === "ISAC" ? "ISAC" : "TOSSI RAN",
    // the server's address (a context named 192-168-1-11 is 192.168.1.11), never "this server"
    where: r.address || (/^\d{1,3}(-\d{1,3}){3}$/.test(r.server) ? r.server.replace(/-/g, ".") : r.server),
    state: r.state,
    onOpen: () => (r.server === target && here.has(r.stack) ? onOpen(r.stack) : void open(r)),
  }));
  return (
    <>
      <RunTable rows={rows} loading={!q.data && !q.isError} note="Every RAN and ISAC stack the RAN deploy agent runs, on any server." empty="No RAN or ISAC stack runs on any server. Choose one below and deploy it." />
      {err && <ErrLine text={err} />}
    </>
  );
}

// a running stack's state as a dot and a word
const RUN_DOT: Record<string, "ok" | "warn" | "danger"> = { running: "ok", healthy: "ok", deployed: "ok", partial: "warn", degraded: "warn", deploying: "warn", starting: "warn", failing: "danger", failed: "danger" };
const cap1 = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;

/** What runs, as the Core pages list it: one row per stack, Open shows it below (its components, logs and Stop). */
function RunTable({ rows, loading, note, empty }: { rows: RunRow[]; loading?: boolean; note: string; empty: ReactNode }) {
  return (
    <section className="t-alm-list t-core-sec" aria-labelledby="ran-running">
      <div className="t-core-sec__head">
        <h2 id="ran-running">Running</h2>
        <p>{note}</p>
      </div>
      {loading ? (
        <p className="t-core-sec__foot">Reading what runs…</p>
      ) : !rows.length ? (
        <p className="t-core-sec__foot">{empty}</p>
      ) : (
        <div className="t-alm-scroll">
          <table className="t-alm-table">
            <thead>
              <tr>
                <th scope="col">Stack</th>
                <th scope="col">Part of</th>
                <th scope="col">Server</th>
                <th scope="col">State</th>
                <th scope="col"><span className="u-off-screen">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td><b>{r.what}</b></td>
                  <td>{r.kind}</td>
                  <td className="t-mono">{r.where}</td>
                  <td><State tone={RUN_DOT[r.state] ?? "idle"}>{cap1(r.state)}</State></td>
                  <td className="t-cd-acts">
                    {r.onOpen && (
                      <button type="button" className="t-btn t-btn--sm" onClick={r.onOpen} title={`Show ${r.what} below: its components, logs and Stop`}>
                        Open
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The RAN deploy agent off never hides what runs (operator 2026-12-04: "pages show nothing till the deploy agents
 * run"): the RAN stacks TOSSI Agents find on the servers they watch, with their pods, read only. */
function RanSeen() {
  const q = useAgents();
  if (!q.data) return null;
  const rows: RunRow[] = q.data.sites.flatMap((x) =>
    x.stacks
      .filter((k) => (k.id === "tossiran" || k.id === "ocudu") && (k.count ?? 0) > 0)
      .map((k) => ({
        key: `${x.address}/${k.id}`,
        what: `${k.name}, ${k.running} of ${k.count} pods`,
        kind: "Seen by TOSSI Agents",
        where: x.address,
        state: k.running === k.count ? "running" : "partial",
      })));
  return <RunTable rows={rows} note="The RAN stacks TOSSI Agents find on the servers they watch." empty="TOSSI Agents see no RAN stack running on the servers they watch." />;
}

/** The ISAC deploy page's picker: its stacks as a list (the radio/split flowchart does not describe them), and the
 *  picked stack's gaps and actions. */
function IsacPicker({ stacks, sel, pick, actions, details, core, title = "ISAC stacks", meta }: { stacks: Stack[]; sel?: Stack; pick: (name: string) => void; actions: ReactNode; details: ReactNode; core?: ReactNode; title?: string; meta?: string }) {
  const on = sel && stacks.some((s) => s.name === sel.name) ? sel : undefined;
  const gaps = on ? gapsOf(on) : [];
  return (
    <>
      <Card>
        <CardHead title={title} meta={meta} />
        <div className="t-card__body t-ran-stack">
          {stacks.length ? (
            <div className="t-choices">
              {stacks.map((s) => (
                <Choice key={s.name} on={on?.name === s.name} title={s.name} note={gapsOf(s).length ? "gap" : "ready"} text={s.desc} onClick={() => pick(s.name)} />
              ))}
            </div>
          ) : (
            <div className="t-faint">The deploy agent has no ISAC stack.</div>
          )}
          {on && (
            <>
              {core}
              {gaps.length > 0 && (
                <div className={`t-banner ${on.error ? "t-banner--down" : "t-banner--warn"}`}>
                  <span>{gaps.join("; ")}</span>
                </div>
              )}
              {actions}
            </>
          )}
        </div>
      </Card>
      {on && details}
    </>
  );
}

/** The RAN tab of the Deploy page. */
/** the stack section's note: its components and its last job */
function stackNote(comps: Comp[] | undefined, last?: Job) {
  const up = comps?.filter((c) => c.state === "up").length ?? 0;
  return [
    comps ? (comps.length ? `${up} of ${comps.length} components up.` : "Not deployed.") : "",
    last ? `Last job: ${actionName(last.action).toLowerCase()}, ${jobWord(last.state).toLowerCase()} ${agoS(last.started)}.` : "No job yet.",
  ].filter(Boolean).join(" ");
}

function RanStacksView({ tabs, isac = false }: { tabs: ReactNode; isac?: boolean }) {
  useNow(1000);
  const { admin, why } = useRanAdmin();
  const stacksQ = useRanPoll<Stacks>("/api/deploy/stacks", 15000);
  const jobsQ = useRanPoll<Job[]>("/api/deploy/jobs?limit=60", 3000);
  const procsQ = useHostProcs();
  // the active alarms, for which failed process is history (the alarm bar reads the same, every 5 s)
  const alarmsQ = useRanPoll<{ active: Alarm[] }>("/api/alarms", 5000);
  const refresh = useRanRefresh();
  const [sel, setSel] = useState("");
  const [tab, setTab] = useState<Tab>("Readiness");
  const [err, setErr] = useState("");
  const [starting, setStarting] = useState("");
  const [coreSet, setCoreSet] = useState(0);            // a core set up: the readiness is read again
  // a server with no Kubernetes yet picked in the Server card: the deploy installs it there first (kubeFirst)
  const [pending, setPendingState] = useState("");
  const [kube, setKube] = useState<KubeRun>(null);
  useEffect(() => {
    try {
      setPendingState(localStorage.getItem(PENDING_KEY) || "");
    } catch {}
  }, []);
  const setPending = (server: string) => {
    setPendingState(server);
    try {
      if (server) localStorage.setItem(PENDING_KEY, server);
      else localStorage.removeItem(PENDING_KEY);
    } catch {}
  };
  // the stack picked last time, kept in this browser
  useEffect(() => {
    try {
      setSel(localStorage.getItem(PICK_KEY + (isac ? "-isac" : "")) || "");
    } catch {}
  }, []);
  const pick = (name: string) => {
    setSel(name);
    try {
      localStorage.setItem(PICK_KEY + (isac ? "-isac" : ""), name);
    } catch {}
  };
  const data = stacksQ.data;
  const jobs = jobsQ.data ?? [];
  const jobsRead = !!jobsQ.data;
  // ISAC › ISAC deploy has the ISAC stacks, Deploy › TOSSI RAN the rest
  // (the UE simulator's own stack is deployed from TOSSI RAN, UE simulator)
  const stacks = (data?.stacks ?? []).filter((s) => (s.group === "ISAC") === isac && s.group !== "UE simulator");
  const stack = sel === NEW ? undefined : (stacks.find((s) => s.name === sel) ?? stacks.find((s) => s.deployed) ?? stacks[0]);
  type NtnPass = { phase: "in view" | "over" | "waiting" | "unknown"; words: string; elevation?: number | null; ue?: string | null };
  const compsQ = useRanPoll<{ components: Comp[]; pass?: NtnPass | null; waiting?: string }>(stack ? `/api/deploy/stacks/${stack.name}/status` : null, 5000);
  // an NTN stack's satellite pass, from its LEO tracker: Running to Kubernetes says nothing of the pass (operator 2026-11-27)
  const pass = compsQ.data?.pass ?? null;
  const comps = compsQ.data?.components;
  const live = liveOf(comps, procsQ.data, (stack?.configs ?? []).map((c) => c.name));
  const active = jobs.find((j) => j.state === "running" || j.state === "orphaned");
  const stackJobs = jobs.filter((j) => j.stack === stack?.name);

  const start = async (a: Action) => {
    if (!stack) return;
    setErr("");
    // a server picked that has no Kubernetes yet: deploying installs it there first, as a TOSSI Core deploy does; a check
    // alone changes nothing on it
    if (pending && a.key === "check") {
      setErr(`${serverName(pending)} has no Kubernetes yet: use Check, pull and deploy.`);
      return;
    }
    setStarting(a.key);
    try {
      if (pending && a.key !== "stop") {
        const server = pending;
        setKube({ server, lines: [] });
        await kubeFirst(server, (lines) => setKube({ server, lines }));
        setPending("");
      }
      await ranApi(`/api/deploy/stacks/${stack.name}/${a.key}`, { method: "POST" });
      setTab("Job log");
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
    setKube(null);
    setStarting("");
  };
  const cancel = (id: string) =>
    ranApi(`/api/deploy/jobs/${id}/cancel`, { method: "POST" })
      .then(refresh)
      .catch((e: Error) => setErr(e.message));

  const head = <><PageHead title="Deploy" sub={isac ? "Choose an ISAC stack, check that it can run, and deploy it to a server." : "Choose a RAN stack, check that it can run, and deploy it to a server."} /><PlanBanner parts={["TOSSI RAN", "CORE-RAN LINK", "E2 RAN-RIC"]} name="TOSSI RAN" /></>;
  const PickerOf = isac ? IsacPicker : StackPicker;
  if (!data)
    return (
      <>
        {head}
        {tabs}
        {/* Q124: with the RAN deploy agent off the page stays: its switch to turn it on, and where what runs is seen */}
        <div className="t-core-agent">
        <ServiceSwitch unit="tossi-ran-deploy" label="RAN deploy agent" what="the TOSSI RAN deploy agent" invalidate={["ran"]}
          stopDetail="Deploying and stopping RAN stacks, their checks and the agent chat stop until it is started again; running stacks keep running." />
        </div>
        {stacksQ.isError ? (
          <>
            <RanProblem error={stacksQ.error} what="RAN stacks" />
            <RanSeen />
            <div className="t-faint">
              Deploying needs the RAN deploy agent: turn it on above. What runs now (cells, UEs, processes) is on <a href="/ran/overview">TOSSI RAN › KPIs</a>.
            </div>
          </>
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
      <RanSummary
        data={{ ...data, stacks }}
        jobs={jobs}
        jobsRead={jobsRead}
        stack={stack}
        procs={procsQ.data?.procs ?? []}
        alarms={alarmsQ.data?.active}
        stale={stacksQ.isError || jobsQ.isError}
        isac={isac}
      />
      <div className="t-core-agent">
        <ServiceSwitch unit="tossi-ran-deploy" label="RAN deploy agent" what="the TOSSI RAN deploy agent" invalidate={["ran"]}
          stopDetail="Deploying and stopping RAN stacks, their checks and the agent chat stop until it is started again; running stacks keep running." />
      </div>
      <RanRunning stacks={stacks} target={(data?.tree ?? "").split(" · ").pop() ?? ""} isac={isac} onOpen={pick} />
      <RanServer stack={stack} stacks={stacks} admin={admin} why={why} onSaved={refresh} isac={isac} pending={pending} setPending={setPending} kube={kube} />
      <RanStale show={stacksQ.isError || jobsQ.isError} at={(jobsQ.isError ? jobsQ : stacksQ).dataUpdatedAt} error={jobsQ.error ?? stacksQ.error} />
      {/* no live region: its clock ticks every second; the summary's title says a job runs */}
      {active && (
        <div className="t-ran-banner is-info">
          <State tone={JOB_DOT[active.state as JobState] ?? "warn"}>{`${actionName(active.action)} of ${active.stack}`}</State>
          <span className="t-muted">{`running for ${dur(active)}`}</span>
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
              question={`Cancel ${actionName(active.action).toLowerCase()} of ${active.stack}?`}
              detail="A half-built or half-started stack stays as it is."
              disabled={!admin}
              title={why || undefined}
              onConfirm={() => cancel(active.id)}
            />
          </span>
        </div>
      )}
      {!stack && <ErrLine text={err} />}
      {!admin && <div className="t-faint">{`${why} Stacks, jobs, logs and processes are read-only here; check, build, deploy, stop, cancel and config changes require admin rights.`}</div>}

      <div className="t-ran-col">
        <PickerOf
          title={isac ? "Choose an ISAC stack" : "Choose a stack"}
          meta="Pick options to narrow down the stacks."
          stacks={stacks}
          sel={stack}
          pick={pick}
          core={
            <>
              <CoreLink stack={stack} admin={admin} why={why} onReady={() => { refresh(); setCoreSet((n) => n + 1); }} />
              <E2Link stack={stack} admin={admin} why={why} />
              <RadioBox needs={stack?.needs} admin={admin} why={why} />
            </>
          }
          actions={
            stack && (
              <>
              <div className="t-row t-ran-actions">
                {ACTIONS.map((a) => (
                  <RunButton
                    key={a.key}
                    a={a}
                    stack={stack.name}
                    busy={active}
                    starting={starting}
                    start={start}
                    admin={admin}
                    why={why}
                    live={live}
                  />
                ))}
              </div>
              {kube && (
                <div style={{ display: "grid", gap: 4 }}>
                  <b>Installing Kubernetes on {serverName(kube.server)}…</b>
                  {kube.lines.slice(-4).map((l, i) => (
                    <span key={i} className="t-faint t-mono" style={{ wordBreak: "break-word" }}>
                      {l}
                    </span>
                  ))}
                </div>
              )}
              <ErrLine text={err} />
              </>
            )
          }
          details={
            stack && (
              <section className="t-core-sec" aria-labelledby="ran-stack-sec">
                <div className="t-core-sec__head">
                  <h2 id="ran-stack-sec">{stack.name}</h2>
                  <p>{stackNote(comps, stackJobs[0])}</p>
                </div>
                <div className="t-core-sec__body t-ran-stack">
                  <Seg options={isac ? ISAC_TABS : TABS} value={tab} onChange={setTab} />
                  {pass && (
                    <div className={`t-banner ${pass.phase === "over" ? "t-banner--warn" : pass.phase === "in view" ? "t-banner--ok" : ""}`} role="status" style={{ marginTop: 10 }}>
                      <b>Satellite pass:</b>&nbsp;<span>{pass.words}</span>
                    </div>
                  )}
                  {tab === "Readiness" && <div className="t-ran-agent"><Readiness key={`${stack.name}-${coreSet}`} stack={stack.name} /></div>}
                  {tab === "Visualizer" && <IsacConfig />}
                  {tab === "Configs" && (
                    <Configs
                      key={stack.name}
                      stack={stack.name}
                      onSaved={refresh}
                      admin={admin}
                      why={why}
                    />
                  )}
                  {tab === "Components" && (
                    <>
                      <Components
                        key={stack.name}
                        stack={stack.name}
                        comps={comps}
                        waiting={compsQ.data?.waiting}
                        failed={compsQ.isError}
                      />
                      <HostProcesses
                        admin={admin}
                        why={why}
                        alarms={alarmsQ.data?.active}
                      />
                    </>
                  )}
                  {tab === "Job log" &&
                    (jobsRead ? (
                      <JobLog
                        job={stackJobs[0]}
                        onCancel={cancel}
                        admin={admin}
                        why={why}
                      />
                    ) : (
                      <Empty
                        icon="spinner"
                        title={
                          jobsQ.isError
                            ? "The jobs could not be read"
                            : "Reading the jobs"
                        }
                      />
                    ))}
                  {tab === "History" &&
                    (!jobsRead ? (
                      <Empty
                        icon="spinner"
                        title={
                          jobsQ.isError
                            ? "The jobs could not be read"
                            : "Reading the jobs"
                        }
                      />
                    ) : !stackJobs.length ? (
                      <Empty icon="clock" title="No jobs yet for this stack" />
                    ) : (
                      <div className="t-alm-scroll">
                        <table className="t-alm-table">
                          <thead>
                            <tr>
                              {["Action", "State", "Took", "Started", ""].map((h) => (
                                <th key={h} scope="col">{h || <span className="u-off-screen">Run again</span>}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {stackJobs.map((j) => {
                              const a = ACTIONS.find((y) => y.key === j.action);
                              return (
                                <tr key={j.id}>
                                  <td>{actionName(j.action)}</td>
                                  <td>
                                    <State tone={JOB_DOT[j.state as JobState] ?? "idle"}>{jobWord(j.state)}</State>
                                  </td>
                                  <td>{dur(j)}</td>
                                  <td title={fullTime(j.started)}>
                                    {agoS(j.started)}
                                  </td>
                                  <td className="t-cd-acts">
                                    {a && (
                                      <RunButton
                                        a={a}
                                        stack={stack.name}
                                        busy={active}
                                        starting={starting}
                                        start={start}
                                        admin={admin}
                                        why={why}
                                        small
                                        live={live}
                                      />
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ))}
                </div>
              </section>
            )
          }
        />
      </div>
      <DeployAgentCard stack={sel || undefined} admin={admin} why={why} />
    </>
  );
}

export function RanStacks({ tabs, isac = false }: { tabs: ReactNode; isac?: boolean }) {
  return (
    <div className="t-ran-tabs t-ran-deploy">
      <RanStacksView tabs={tabs} isac={isac} />
    </div>
  );
}
