// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Deploy (Q104, operator 2026-11-29): THE integrated deploy. TOSSI Core + TOSSI RAN always; TOSSI SMO, the Near-RT RIC and
// xApps when picked. Every stack is chosen on a grid like the RAN flowchart (the RAN's own flowchart here); one box runs
// the deploy agents these choices need; one Deploy. The core deploy agent runs the plan (deploy_agent/plan.py): each part
// by its own deploy agent, the links (core<->RAN, E2, A1) made because both ends are picked.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { Configs as RanConfigs, StackPicker, type Stack } from "@/components/tossi/ran/tabs/RanStacks";
import { useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { useAuth } from "@/utils/auth";
import { TEST_SIMS, getQuestions, getTargets, type DeployTarget } from "@/utils/deploy";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { smoApi, useChoices, useServers as useSmoServers, useSmoStatus } from "@/utils/smo/api";
import { useRicStatus } from "@/utils/ric/api";
import { serviceAction, useServices } from "@/utils/services";
import { failed } from "@/utils/cluster/view";
import { useXappList } from "@/utils/xapp/api";
import { ByoXapp } from "@/components/tossi/apps/ByoXapp";
import { xappApi } from "@/utils/xapp/api";
import { cancelPlan, checkPlan, destroyPlan, startPlan, usePlanJob, usePlanJobById, type Fit, type Plan, type PlanStep } from "@/utils/plan";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, useDraft, type DeployWindows } from "@/components/tossi/deploy/windows";

const TONE: Record<string, "ok" | "warn" | "info" | "idle" | "danger"> = {
  ok: "ok", running: "info", waiting: "idle", skipped: "idle", failed: "danger", interrupted: "warn", cancelled: "warn",
};
const STATE_WORD: Record<string, string> = {
  ok: "Done", running: "Running", waiting: "Waiting", skipped: "Skipped", failed: "Failed", interrupted: "Interrupted", cancelled: "Cancelled",
};

// ---- a choice grid, the RAN flowchart's look: a row per choice, a cell per option -----------------------------------------
type Opt = { k: string; label: string; hint?: string; off?: string };
type Row = { key: string; label: string; opts: Opt[]; picked: string[]; onPick: (k: string) => void };

function Grid({ rows }: { rows: Row[] }) {
  return (
    <div className="t-ran-tree">
      {rows.map((r) => (
        <div key={r.key} className="t-ran-tree__row" role="group" aria-label={r.label}>
          <div className="t-ran-tree__label">{r.label}</div>
          <div className="t-ran-tree__cells">
            {r.opts.map((o) => {
              const on = r.picked.includes(o.k);
              return (
                <button key={o.k} type="button" className={`t-ran-node${on ? " is-on" : o.off ? " is-dim" : ""}`} aria-pressed={on}
                  disabled={!!o.off} title={o.off || o.hint} onClick={() => r.onPick(o.k)}>
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function ServerPick({ value, onChange, servers }: { value: string; onChange: (v: string) => void; servers: DeployTarget[] }) {
  return (
    <label className="t-nb-server">
      <span>Server</span>
      <select className="t-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={servers.length < 2}>
        {!servers.length && <option value="host">This server</option>}
        {servers.map((s) => (
          <option key={s.name} value={s.name} disabled={!s.host && !s.connected}>
            {s.host ? `This server (${s.address || s.name})` : `${s.name} (${s.address})${s.connected ? "" : ", not connected"}`}
          </option>
        ))}
      </select>
    </label>
  );
}

function Section({ title, meta, actions, id, children }: { title: string; meta?: ReactNode; actions?: ReactNode; id?: string; children: ReactNode }) {
  return (
    <Card className="t-builder__sec">
      <CardHead title={title} meta={meta} actions={actions} />
      <div id={id} className="t-card__body" style={{ display: "grid", gap: 14 }}>{children}</div>
    </Card>
  );
}

/** an optional part's switch, in its section's head: off, the section is one line */
function Include({ on, set, name }: { on: boolean; set: (v: boolean) => void; name: string }) {
  return (
    <span className="t-nb-include">
      <span aria-hidden>{on ? "Included" : "Not included"}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={`Include ${name}`} className={`t-switch${on ? " is-on" : ""}`} onClick={() => set(!on)}>
        <span />
      </button>
    </span>
  );
}

// ---- the deploy agents these choices need: one box, a toggle each, Turn all on -----------------------------------------------
const AGENTS: { unit: string; name: string; need: (p: Picks) => boolean }[] = [
  { unit: "tossi-deploy", name: "TOSSI Core", need: () => true },
  { unit: "tossi-ran-deploy", name: "TOSSI RAN", need: () => true },
  { unit: "tossi-smo-deploy", name: "TOSSI SMO", need: (p) => p.smo },
  { unit: "tossi-ric-deploy", name: "TOSSI NRT RIC", need: (p) => p.ric },
  { unit: "tossi-xapp-deploy", name: "xApps", need: (p) => p.ric && p.xapps.length > 0 },
];
type Picks = { smo: boolean; ric: boolean; xapps: string[] };

function AgentsBox({ picks }: { picks: Picks }) {
  const q = useServices();
  const qc = useQueryClient();
  const admin = useAuth().user?.role === 1;
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const down = failed(q);
  const need = AGENTS.filter((a) => a.need(picks));
  const stateOf = (unit: string) => q.data?.services.find((s) => s.name === unit)?.active;
  const off = need.filter((a) => stateOf(a.unit) !== "active");
  const act = async (units: string[], verb: "start" | "stop") => {
    setErr("");
    setBusy(units.join(","));
    try {
      for (const u of units) await serviceAction(u, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy("");
    qc.invalidateQueries({ queryKey: ["services"] });
  };
  return (
    <section className="t-nb-agents" aria-labelledby="nb-agents">
      <div className="t-nb-rail__head">
        <h3 id="nb-agents">Deploy agents</h3>
        {off.length > 0 && (
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || down || !!busy} onClick={() => act(off.map((a) => a.unit), "start")}>
            Turn all on
          </button>
        )}
      </div>
      <div>
        {down && <div className="t-banner t-banner--down"><span>TOSSI Agent Control is not responding. On the server, run <span className="t-mono">sudo systemctl restart tossi-agent-control.socket</span></span></div>}
        <div className="t-agentlist">
          {need.map((a) => {
            const st = stateOf(a.unit);
            const on = st === "active" || st === "activating";
            const word = down ? "Unknown" : !q.data ? "—" : !st ? "Not installed" : on ? "Running" : st === "failed" ? "Failed" : "Off";
            return (
              <div key={a.unit} className={`t-agentlist__row is-${on ? "on" : st === "failed" ? "bad" : "off"}`}>
                <span className="t-agentlist__name">{a.name}</span>
                <span className="t-agentlist__state">{busy.includes(a.unit) ? (on ? "Stopping…" : "Starting…") : word}</span>
                <button type="button" role="switch" aria-checked={on} aria-label={`${a.name} deploy agent`}
                  className={`t-switch${on ? " is-on" : ""}`} disabled={!admin || down || !st || !!busy}
                  title={!admin ? "Only admins can turn agents on or off" : on ? "Turn off" : "Turn on"}
                  onClick={() => act([a.unit], on ? "stop" : "start")}>
                  <span />
                </button>
              </div>
            );
          })}
        </div>
        {err && <div className="t-banner t-banner--warn" style={{ marginTop: 10 }}><span>{err}</span></div>}
        <p className="t-nb-rail__note">Stopped agents start on their own when you deploy.</p>
      </div>
    </section>
  );
}

// ---- a part's configs: the defaults the deploy agents use, each one editable (Q137 d) --------------------------------------------
type Cfg = { key: string; label: string; short?: string; value: string; options?: { value: string; label: string }[]; help?: string };

/** A part's configs: a small box (title, a one-line summary, Edit); Edit opens everything the part can change (Q141). */
type Tone = "core" | "ran" | "smo" | "ric";
/** a sub-section inside a configs box: a small heading, then its fields (Q175: the box reads in parts, not one wall) */
function CfgSec({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="t-cfgsec">
      <div className="t-cfgsec__title">{title}{hint && <span className="t-cfgsec__hint">{hint}</span>}</div>
      {children}
    </section>
  );
}

function Fold({ title, summary, changed = 0, onReset, children, tone }: {
  title: string; summary: ReactNode; changed?: number; onReset?: () => void; children: ReactNode; tone?: Tone;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`t-cfgbox${open ? " is-open" : ""}${tone ? ` t-cfgbox--${tone}` : ""}`}>
      <div className="t-cfgbox__head">
        <b>{title}</b>
        <span className="t-cfgbox__sum">{changed ? `${changed} changed, ` : ""}{summary}</span>
        <span className="t-row" style={{ gap: 6, marginLeft: "auto" }}>
          {changed > 0 && onReset && <button type="button" className="t-btn t-btn--sm" onClick={onReset}>Reset</button>}
          <button type="button" className="t-btn t-btn--sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Done" : "Edit"}</button>
        </span>
      </div>
      {open && <div className="t-cfgbox__body">{children}</div>}
    </div>
  );
}

function Configs({ title, rows, edits, onEdit, note, extra, extraChanged = 0, tone, sections }: {
  title: string; rows: Cfg[]; edits: Record<string, string>; onEdit: (e: Record<string, string>) => void; note?: string;
  extra?: ReactNode; extraChanged?: number; tone?: Tone; sections?: { title: string; hint?: string; keys: string[] }[];
}) {
  const changed = Object.keys(edits).length + extraChanged;
  const summary = rows.length
    ? rows.slice(0, 4).map((r) => { const v = edits[r.key] ?? r.value; return `${r.short ?? r.label} ${(r.options?.find((o) => o.value === v)?.label ?? v) || "—"}`; }).join(", ") +
      (rows.length > 4 ? ` and ${rows.length - 4} more` : "")
    : note ?? "Loading…";
  return (
    <Fold title={title} summary={summary} changed={changed} onReset={() => onEdit({})} tone={tone}>
      {(sections ?? [{ title: "", keys: rows.map((r) => r.key) }]).map((sec) => {
        const mine = rows.filter((r) => sec.keys.includes(r.key));
        if (!mine.length) return null;
        const grid = (
        <div className="t-cfgbox__rows">
          {mine.map((r) => {
            const v = edits[r.key] ?? r.value;
            const set = (x: string) => {
              const next = { ...edits };
              if (x === r.value) delete next[r.key];
              else next[r.key] = x;
              onEdit(next);
            };
            return (
              <label key={r.key} className={`t-cfgbox__row${r.key in edits ? " is-changed" : ""}`} title={r.help}>
                <span className="t-cfgbox__label">{r.label}</span>
                {r.options ? (
                  <select className="t-input" value={v} onChange={(e) => set(e.target.value)}>
                    {r.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (
                  <input className="t-input t-mono" value={v} onChange={(e) => set(e.target.value)} />
                )}
              </label>
            );
          })}
        </div>
        );
        return sec.title ? <CfgSec key={sec.title} title={sec.title} hint={sec.hint}>{grid}</CfgSec> : <div key="rows">{grid}</div>;
      })}
      {extra}
    </Fold>
  );
}

type Question = { id: string; ask: string; default: unknown; type: string; options?: { value: unknown; label: string }[]; help?: string };
// the core's settings shown in its Configs (the rest come from the grid, or TOSSI CORE › Deploy for subscribers)
// the core's own settings; the address pool and QoS are per data network now (the DNN rows, Q166)
const CORE_CFG = ["plmn", "tac", "pcscf", "setu"];
const IMS_CFG = ["pcscf", "setu"];
const SHORT_CFG: Record<string, string> = { plmn: "PLMN", tac: "TAC", ue_pool: "Pool", five_qi: "5QI", arp: "ARP", ambr_dl_mbps: "DL", ambr_ul_mbps: "UL", pcscf: "P-CSCF", setu: "SETU" };
type RanKnob = { key: string; label: string; help: string; value: string; choices: string[]; when: [string, string] | null };

/** a choice of two or three, the chosen one filled (Q145: the old chosen button looked disabled) */
function Pick<T extends string | boolean>({ label, value, set, opts, help }: {
  label: string; value: T; set: (v: T) => void; opts: { v: T; label: string }[]; help?: string;
}) {
  return (
    <div className="t-pickrow">
      <span className="t-field__label">{label}</span>
      <span className="t-seg2" role="radiogroup" aria-label={label}>
        {opts.map((o) => (
          <button key={String(o.v)} type="button" role="radio" aria-checked={o.v === value} className={`t-seg2__opt${o.v === value ? " is-on" : ""}`} onClick={() => set(o.v)}>
            {o.label}
          </button>
        ))}
      </span>
      {help && <span className="t-pickrow__help">{help}</span>}
    </div>
  );
}

function K8sChoice({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return <Pick label="If the server has no Kubernetes" value={on} set={set} opts={[{ v: true, label: "Install it" }, { v: false, label: "Don't install it" }]}
    help={on ? "Kubernetes is installed first, then the part." : "The deploy fails on a server without Kubernetes."} />;
}

/** what a deploy agent installs and does not take per deploy: shown as facts (read from the agent), not as fields */
function Facts({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  if (!rows.length) return null;
  return (
    <div className="t-cfgfacts">
      <div className="t-cfgfacts__title">{title}</div>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    </div>
  );
}

type AgentStatus = { phase?: string; deployed?: boolean; release?: string; sha?: string; flavour?: string | null; image_hub?: string;
  ports?: Record<string, number>; namespaces?: { name: string }[]; components?: unknown[];
  registration?: { name?: string } | null; links?: { links?: { label: string; url: string }[] } };
const runsKept = (st: AgentStatus | undefined, what: string, page: string) =>
  st && (st.phase === "healthy" || st.phase === "degraded") && st.deployed !== false ? (
    <div className="t-banner t-banner--ok"><span><b>{what} is already running on that server ({st.phase}).</b> This deploy leaves it as it is; the settings below only apply to a new install. To change it, use Reinstall on {page}.</span></div>
  ) : null;

// ---- fit, steps ------------------------------------------------------------------------------------------------------------
const FIT_BANNER = { ok: "t-banner--ok", low: "t-banner--warn", no: "t-banner--down", unknown: "" } as const;
const PART: Record<string, string> = { core: "TOSSI Core", ran: "TOSSI RAN", ric: "Near-RT RIC", smo: "SMO", xapp: "xApp" };

function FitRows({ fit, servers }: { fit: Fit[]; servers: DeployTarget[] }) {
  const name = (s: string) => { const t = servers.find((x) => x.name === s); return t?.host ? `This server (${t.address || s})` : t ? `${s} (${t.address})` : s; };
  const parts = (p: string[]) => Object.entries(p.reduce<Record<string, number>>((a, x) => ({ ...a, [x]: (a[x] ?? 0) + 1 }), {}))
    .map(([k, n]) => (n > 1 ? `${n} ${PART[k]}s` : PART[k])).join(", ");
  return (
    <div className="t-stack" style={{ gap: 6 }}>
      {fit.map((f) => (
        <div key={f.server} className={`t-banner ${FIT_BANNER[f.level]}`}>
          <span>
            <b>{name(f.server)}</b>{`, ${parts(f.parts)}: ${f.says}`}
            {f.facts && <span className="t-faint">{` (has ${f.facts.cpus} cores, ${f.facts.mem_gb} GB RAM and ${f.facts.disk_free_gb} GB free disk; recommended: ${f.rec[0]} cores, ${f.rec[1]} GB RAM, ${f.rec[2]} GB disk${f.estimate ? ". The RAN's share is an estimate" : ""})`}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** the deploy's steps as aligned rows (Q187): number · part · what · state · time, its result on the line under it */
function Steps({ steps }: { steps: PlanStep[] }) {
  const running = steps.some((s) => s.state === "running");
  const now = useNow(running);
  return (
    <div className="t-steps" role="list">
      {steps.map((s, i) => {
        const t = s.started ? (s.ended ?? (s.state === "running" ? now : undefined)) : undefined;
        return (
          <div key={s.id} role="listitem" className={`t-steps__row${s.state ? ` is-${s.state}` : ""}`}>
            <span className="t-steps__n">{i + 1}</span>
            <span className={`t-steps__part ${partTone(s.part || "")}`}>{s.part || ""}</span>
            <span className="t-steps__title">{s.title}</span>
            <span className="t-steps__state">{s.state && <Pill tone={TONE[s.state] ?? "idle"} dot={false}>{STATE_WORD[s.state] ?? s.state}</Pill>}</span>
            <span className="t-steps__time">{t && s.started ? took(t - s.started) : ""}</span>
            {s.said && <span className="t-steps__said">{s.said}</span>}
          </div>
        );
      })}
    </div>
  );
}

// ---- the deploy's log (Q174, operator 2026-11-30: "make the part starts a little bigger, with colour") -------------------------
/** the colour of a part: TOSSI Core, TOSSI RAN, the RIC, the SMO, xApps, the links between them, the rest */
function partTone(part: string): string {
  const p = part.toUpperCase();
  if (/CORE-RAN|^E2|^A1/.test(p)) return "is-link";
  if (p.startsWith("TOSSI CORE")) return "is-core";
  if (p.startsWith("TOSSI RAN")) return "is-ran";
  if (p.includes("NRT RIC")) return "is-ric";
  if (p.includes("SMO")) return "is-smo";
  if (p.startsWith("XAPP")) return "is-xapp";
  return "is-plain";
}

function PlanLine({ l }: { l: string }) {
  let m = l.match(/^=== \[(\d+)\/(\d+)\] (.+?): (.*)$/);
  if (m) {
    return (
      <div className="t-planterm__head">
        <span className={`t-planterm__part ${partTone(m[3])}`}>{m[3]}</span>
        <span className="t-planterm__n">{`${m[1]}/${m[2]}`}</span>
        <span>{m[4]}</span>
      </div>
    );
  }
  if ((m = l.match(/^--- \[(\d+)\/(\d+)\] (.+?): skipped (.*)$/))) {
    return <div className="t-planterm__skip"><span className={`t-planterm__tag ${partTone(m[3])}`}>{m[3]}</span> skipped {m[4]}</div>;
  }
  if ((m = l.match(/^--- (.+?) OK in (.+?): (.*)$/))) {
    return <div className="t-planterm__ok"><b>{`${m[1]} OK`}</b>{` in ${m[2]}: ${m[3]}`}</div>;
  }
  if ((m = l.match(/^!!! (.+?) FAILED after (.+?): (.*)$/))) {
    return <div className="t-planterm__bad"><b>{`${m[1]} FAILED`}</b>{` after ${m[2]}: ${m[3]}`}</div>;
  }
  if (/^=== (DONE|DESTROY DONE)/.test(l)) return <div className="t-planterm__end is-ok">{l.replace(/^=== /, "")}</div>;
  if (/^=== (FAILED|DESTROY FAILED)/.test(l)) return <div className="t-planterm__end is-bad">{l.replace(/^=== /, "")}</div>;
  if (/^=== CANCEL/.test(l)) return <div className="t-planterm__end is-cancel">{l.replace(/^=== /, "")}</div>;
  if ((m = l.match(/^ {2}(.+?) \| (.*)$/))) {
    return <div className="t-planterm__sub"><span className={`t-planterm__tag ${partTone(m[1])}`}>{m[1]}</span>{m[2]}</div>;
  }
  return <div>{l || " "}</div>;
}

/** the plan's log in the dark terminal, a part's lines under its coloured header; follows the end unless scrolled up */
function PlanTerm({ lines, title, running, started, ended }: { lines: string[]; title: string; running: boolean; started?: number; ended?: number | null }) {
  const now = useNow(running);
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines.length]);
  return (
    <div className="t-term">
      <div className="t-term__head">
        <span className="t-ran-term__title">{title}</span>
        {started ? <span className="t-term__state">{running ? `Running for ${took(now - started)}` : ended ? `Took ${took(ended - started)}` : ""}</span> : running && <span className="t-term__state">Running</span>}
      </div>
      <div ref={ref} className="t-term__body t-planterm" tabIndex={0} aria-label={title}
        onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        {lines.length ? lines.map((l, i) => <PlanLine key={i} l={l} />) : "—"}
      </div>
    </div>
  );
}

/** "4 min 12 s" for a number of seconds */
const took = (s: number) => { const x = Math.max(0, Math.floor(s)); return x >= 60 ? `${Math.floor(x / 60)} min ${x % 60} s` : `${x} s`; };
/** now, in seconds, every second while `on` (a running deploy's timer, Q179) */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** one line over the log: the part running now, the part that failed, or everything deployed (Q147) */
function JobBanner({ j }: { j: { kind?: string; state: string; steps: PlanStep[]; started?: number; ended?: number | null } }) {
  const now = useNow(j.state === "running");
  const n = j.steps.length;
  const at = j.steps.findIndex((s) => s.state === "running");
  const name = (s: PlanStep) => s.part || s.title;
  const real = (s: PlanStep) => s.id !== "agents" && s.id !== "check";
  const parts = (st: string) => Array.from(new Set(j.steps.filter((s) => s.state === st && real(s)).map(name)));
  const what = j.kind === "destroy" ? "Removal" : "Deploy";
  if (j.state === "running") {
    const s = j.steps[at];
    return (
      <div className="t-banner t-jobline is-run">
        <span><b>{j.kind === "destroy" ? "Removing" : "Deploying"}: step {at + 1} of {n}, {s ? name(s) : "starting"}</b>{s ? `. ${s.title}` : ""}</span>
        <span className="t-jobline__time">{s?.started ? `This step ${took(now - s.started)}, ` : ""}{j.started ? `total ${took(now - j.started)}` : ""}</span>
      </div>
    );
  }
  const bad = j.steps.filter((s) => s.state === "failed");
  if (bad.length) {
    return (
      <div className="t-banner t-banner--down t-jobline"><span>
        <b>The {what.toLowerCase()} failed at {bad.map(name).join(", ")}.</b> {bad.map((s) => `${name(s)}: ${s.said || s.title}.`).join(" ")}
        {parts("ok").length > 0 && <> Completed: {parts("ok").join(", ")}.</>}
        {parts("skipped").length > 0 && <> Skipped: {parts("skipped").join(", ")}.</>}
      </span></div>
    );
  }
  if (j.state === "cancelled") {
    return <div className="t-banner t-banner--warn t-jobline"><span><b>Deploy cancelled.</b> {parts("ok").length ? `What it had set up was removed: ${parts("ok").join(", ")}.` : "Nothing had been set up yet."}</span></div>;
  }
  if (j.state === "ok") {
    return <div className="t-banner t-banner--ok t-jobline"><span><b>{j.kind === "destroy" ? "Removed:" : "Deployed:"}</b> {parts("ok").join(", ")}</span></div>;
  }
  return null;
}

// ---- stop the running deploy (Q182): the running step ends first, then what it made is taken down ---------------------------
function CancelBox({ admin, onDone }: { admin: boolean; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const [working, setWorking] = useState(false);
  const go = async () => {
    setErr("");
    setWorking(true);
    try {
      await cancelPlan();
      setAsk(false);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
    setWorking(false);
  };
  return (
    <div className="t-stack" style={{ gap: 8 }}>
      {!ask ? (
        <div>
          <button type="button" className="t-btn t-btn--danger" disabled={!admin} title={admin ? undefined : "Only admins can cancel a deploy"} onClick={() => setAsk(true)}>
            Cancel this deploy
          </button>
        </div>
      ) : (
        <div className="t-banner t-banner--warn t-stack" style={{ gap: 8, display: "grid" }}>
          <b>Cancel this deploy?</b>
          <span>The current step finishes first (TOSSI Core can&apos;t stop half-way). Then everything this deploy set up is removed.</span>
          <span className="t-row" style={{ gap: 6 }}>
            <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={working} onClick={go}>{working ? "Stopping…" : "Yes, cancel it"}</button>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setAsk(false)}>Keep it running</button>
          </span>
        </div>
      )}
      {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
    </div>
  );
}

// ---- take down what the last deploy made (Q143): each part by its own agent, in reverse; asks first ----------------------------
function DestroyBox({ undo, admin, busy, onDone }: { undo: PlanStep[]; admin: boolean; busy: boolean; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const [working, setWorking] = useState(false);
  if (!undo.length) return null;
  const go = async () => {
    setErr("");
    setWorking(true);
    try {
      await destroyPlan("destroy");
      setAsk(false);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
    setWorking(false);
  };
  return (
    <div className="t-stack" style={{ gap: 8 }}>
      {!ask ? (
        <div>
          <button type="button" className="t-btn t-btn--danger" disabled={!admin || busy} title={admin ? undefined : "Only admins can remove a deploy"} onClick={() => setAsk(true)}>
            Remove what this deploy set up
          </button>
        </div>
      ) : (
        <div className="t-banner t-banner--warn t-stack" style={{ gap: 8, display: "grid" }}>
          <b>This removes the following, in this order:</b>
          <ol style={{ margin: 0, paddingLeft: 20 }}>{undo.map((u) => <li key={u.id}>{u.title}</li>)}</ol>
          <span>Parts that were already running before this deploy are not touched.</span>
          <span className="t-row" style={{ gap: 6 }}>
            <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={working} onClick={go}>{working ? "Starting…" : "Yes, remove them"}</button>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setAsk(false)}>Keep them</button>
          </span>
        </div>
      )}
      {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
    </div>
  );
}

// ---- subscribers: IMSI, K, OPc, how many (Q156) ---------------------------------------------------------------------------
type SimRow = { id: number; imsi: string; key: string; opc: string; count: string; label?: string; msin?: string };
const HEX32 = /^[0-9a-fA-F]{32}$/;
// a test SIM's IMSI follows the network code: the code, then the SIM's own last digits (its MSIN)
const imsiOf = (r: SimRow, plmn: string) => (r.msin && /^\d{5,6}$/.test(plmn) ? plmn + r.msin.slice(-(15 - plmn.length)) : r.imsi);
function rowProblems(r: SimRow, plmn: string): string[] {
  const out: string[] = [];
  const imsi = imsiOf(r, plmn);
  if (!/^\d{15}$/.test(imsi)) out.push("the IMSI must be 15 digits");
  else if (plmn && !imsi.startsWith(plmn)) out.push(`the IMSI must start with the network code ${plmn}`);
  if (!HEX32.test(r.key)) out.push("K must be 32 hex characters");
  if (!HEX32.test(r.opc)) out.push("OPc must be 32 hex characters");
  const n = Number(r.count);
  if (!Number.isInteger(n) || n < 1 || n > 1000) out.push("the count must be 1 to 1000");
  return out;
}
let simId = 1;
// the two test SIM sets (operator 2026-11-30): Test SIM 1 = his phones' SIMs (…7487), Test SIM 2 = …0001, K and OPc shown
const testSim = (i: 0 | 1, count: string): SimRow => {
  const t = TEST_SIMS[i];
  return { id: simId++, imsi: t.imsi, key: t.key, opc: t.opc, count, label: `Test SIM ${i + 1}`, msin: t.imsi.slice(5) };
};
const DEFAULT_SIMS = () => [testSim(0, "2"), testSim(1, "3")];

function SimEditor({ sims, setSims, rows, setRows, plmn, showKeys, setShowKeys }: {
  sims: "none" | "list"; setSims: (v: "none" | "list") => void; rows: SimRow[]; setRows: (r: SimRow[]) => void;
  plmn: string; showKeys: boolean; setShowKeys: (v: boolean) => void;
}) {
  const set = (id: number, p: Partial<SimRow>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const add = (r: SimRow) => { setRows([...rows, r]); setSims("list"); };
  const next = (): string => {                              // a new row starts after the last IMSI (same network code)
    const last = rows[rows.length - 1];
    const li = last ? imsiOf(last, plmn) : "";
    if (/^\d{15}$/.test(li)) return String(Number(li) + (Number(last.count) || 1)).padStart(15, "0");
    return plmn ? (plmn + "0".repeat(15)).slice(0, 14) + "1" : "";
  };
  return (
    <div className="t-cfgbox__sims">
      <Pick label="SIMs on this network" value={sims} set={setSims}
        opts={[{ v: "list", label: "Add SIMs now" }, { v: "none", label: "No SIMs (add them later)" }]} />
      {sims === "list" && (
        <>
          <div className="t-simtable" role="table" aria-label="SIMs">
            <div className="t-simtable__head" role="row">
              <span>IMSI</span><span>K (key)</span><span>OPc</span><span>Count</span><span />
            </div>
            {rows.map((r, i) => {
              const bad = rowProblems(r, plmn);
              const imsi = imsiOf(r, plmn);
              return (
                <div key={r.id} className={`t-simtable__row${bad.length ? " is-bad" : ""}`} role="row">
                  <input className="t-input t-mono" aria-label={`SIM ${i + 1} IMSI`} inputMode="numeric" maxLength={15} placeholder={plmn ? `${plmn}0000000001` : "15 digits"}
                    value={imsi} onChange={(e) => set(r.id, { imsi: e.target.value.replace(/\D/g, ""), msin: undefined })} />
                  <input className="t-input t-mono" aria-label={`SIM ${i + 1} K`} type={showKeys ? "text" : "password"} autoComplete="off" maxLength={32} placeholder="32 hex characters"
                    value={r.key} onChange={(e) => set(r.id, { key: e.target.value.trim() })} />
                  <input className="t-input t-mono" aria-label={`SIM ${i + 1} OPc`} type={showKeys ? "text" : "password"} autoComplete="off" maxLength={32} placeholder="32 hex characters"
                    value={r.opc} onChange={(e) => set(r.id, { opc: e.target.value.trim() })} />
                  <input className="t-input t-mono" aria-label={`SIM ${i + 1} count`} inputMode="numeric" value={r.count} onChange={(e) => set(r.id, { count: e.target.value.replace(/\D/g, "") })} />
                  <button type="button" className="t-btn t-btn--sm" aria-label={`Remove SIM row ${i + 1}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><Icon.x size={13} /></button>
                  {bad.length > 0 && <span className="t-simtable__why">{`${r.label ? `${r.label}: ` : ""}${bad.join("; ")}`}</span>}
                  {!bad.length && <span className="t-simtable__note">{`${r.label ? `${r.label}: ` : ""}${Number(r.count) > 1 ? `IMSIs ${imsi} to ${String(Number(imsi) + Number(r.count) - 1).padStart(15, "0")}, sharing one K and OPc` : `IMSI ${imsi}`}`}</span>}
                </div>
              );
            })}
            {!rows.length && <span className="t-faint">No SIMs added. Add an operator SIM or a test SIM.</span>}
          </div>
          <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="t-btn t-btn--sm" onClick={() => add({ id: simId++, imsi: next(), key: "", opc: "", count: "1" })}><Icon.plus size={13} /> Add a SIM</button>
            {([0, 1] as const).map((i) => (
              <button key={i} type="button" className="t-btn t-btn--sm" onClick={() => add(testSim(i, "1"))}>
                <Icon.plus size={13} /> {`Test SIM ${i + 1} (…${TEST_SIMS[i].imsi.slice(-4)})`}
              </button>
            ))}
            {rows.length > 0 && <button type="button" className="t-btn t-btn--sm" onClick={() => setShowKeys(!showKeys)}>{showKeys ? "Hide K and OPc" : "Show K and OPc"}</button>}
          </div>
          <span className="t-faint">{`Each IMSI must start with the network code (${plmn || "PLMN"}). K and OPc are used for this deploy only and are not saved.`}</span>
        </>
      )}
    </div>
  );
}

// ---- data networks (Q166): internet and IMS from the grid, and any of the operator's own -----------------------------------
type DnnRow = { dnn: string; ue_pool: string; five_qi: string; arp: string; ambr_dl_mbps: string; ambr_ul_mbps: string };
const INTERNET_ROW: DnnRow = { dnn: "internet", ue_pool: "172.250.0.0/16", five_qi: "9", arp: "6", ambr_dl_mbps: "1000", ambr_ul_mbps: "200" };
const IMS_ROW: DnnRow = { dnn: "ims", ue_pool: "172.251.0.0/16", five_qi: "5", arp: "1", ambr_dl_mbps: "100", ambr_ul_mbps: "100" };
const CIDR = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
function dnnProblems(rows: DnnRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const n = r.dnn || `row ${i + 1}`;
    if (!/^[a-z0-9][a-z0-9.-]{0,62}$/.test(r.dnn)) out.push(`${n}: the name can only use lowercase letters, digits, dots and dashes (for example internet, ims, oai)`);
    if (seen.has(r.dnn)) out.push(`${n}: listed twice`);
    seen.add(r.dnn);
    if (!CIDR.test(r.ue_pool)) out.push(`${n}: the address pool must look like 172.252.0.0/16`);
    for (const [k, lo, hi] of [["five_qi", 1, 255], ["arp", 1, 15], ["ambr_dl_mbps", 1, 100000], ["ambr_ul_mbps", 1, 100000]] as const) {
      const v = Number(r[k]);
      if (!Number.isInteger(v) || v < lo || v > hi) out.push(`${n}: ${k === "five_qi" ? "5QI" : k === "arp" ? "ARP" : k === "ambr_dl_mbps" ? "download" : "upload"} must be ${lo} to ${hi}`);
    }
  });
  if (rows.length > 5) out.push("at most 5 data networks");
  return out;
}

function DnnEditor({ rows, setRows, fiveQi }: { rows: DnnRow[]; setRows: (r: DnnRow[]) => void; fiveQi: { value: string; label: string }[] }) {
  const set = (i: number, p: Partial<DnnRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const freePool = () => {                                   // the next 172.25x.0.0/16 no row uses
    for (let n = 252; n < 256; n++) { const p = `172.${n}.0.0/16`; if (!rows.some((r) => r.ue_pool === p)) return p; }
    return "";
  };
  const bad = dnnProblems(rows);
  return (
    <div className="t-cfgbox__sims">
      <div className="t-dnntable" role="table" aria-label="Data networks">
        <div className="t-dnntable__head" role="row"><span>DNN</span><span>Address pool</span><span>5QI</span><span>ARP</span><span>Down Mbit/s</span><span>Up Mbit/s</span><span /></div>
        {rows.map((r, i) => (
          <div key={i} className="t-dnntable__row" role="row">
            <input className="t-input t-mono" aria-label={`DNN ${i + 1} name`} value={r.dnn} placeholder="e.g. oai" onChange={(e) => set(i, { dnn: e.target.value.trim().toLowerCase() })} />
            <input className="t-input t-mono" aria-label={`DNN ${i + 1} pool`} value={r.ue_pool} onChange={(e) => set(i, { ue_pool: e.target.value.trim() })} />
            {fiveQi.length ? (
              <select className="t-input" aria-label={`DNN ${i + 1} 5QI`} value={r.five_qi} onChange={(e) => set(i, { five_qi: e.target.value })}>
                {fiveQi.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : <input className="t-input t-mono" aria-label={`DNN ${i + 1} 5QI`} value={r.five_qi} onChange={(e) => set(i, { five_qi: e.target.value.replace(/\D/g, "") })} />}
            <input className="t-input t-mono" aria-label={`DNN ${i + 1} ARP`} value={r.arp} onChange={(e) => set(i, { arp: e.target.value.replace(/\D/g, "") })} />
            <input className="t-input t-mono" aria-label={`DNN ${i + 1} download`} value={r.ambr_dl_mbps} onChange={(e) => set(i, { ambr_dl_mbps: e.target.value.replace(/\D/g, "") })} />
            <input className="t-input t-mono" aria-label={`DNN ${i + 1} upload`} value={r.ambr_ul_mbps} onChange={(e) => set(i, { ambr_ul_mbps: e.target.value.replace(/\D/g, "") })} />
            <button type="button" className="t-btn t-btn--sm" aria-label={`Remove DNN ${i + 1}`} disabled={rows.length < 2} title={rows.length < 2 ? "The core needs at least one data network" : undefined}
              onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon.x size={13} /></button>
          </div>
        ))}
      </div>
      {bad.length > 0 && <span className="t-simtable__why">{bad.join("; ")}</span>}
      <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="t-btn t-btn--sm" disabled={rows.length >= 5} onClick={() => setRows([...rows, { ...INTERNET_ROW, dnn: "", ue_pool: freePool() }])}>
          <Icon.plus size={13} /> Add a data network
        </button>
      </div>
      <span className="t-faint">Address pools must not overlap. You can also turn internet and IMS on or off in the grid above.</span>
    </div>
  );
}

// ---- the page -----------------------------------------------------------------------------------------------------------------
/** a strong password for UNMS's admin (16 letters and digits, from the browser's secure random) */
function genPassword(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const r = new Uint32Array(16);
  crypto.getRandomValues(r);
  return Array.from(r, (x) => abc[x % abc.length]).join("");
}
// short names in the grid cells, the full name on hover (the SMO agent's component list)
const SHORT: Record<string, string> = {
  pms: "PMS", ics: "ICS", gateway: "Gateway", kong: "Kong", a1sim: "A1 sim", a1controller: "A1 control", topology: "Topology",
  dmaap: "DMaaP Adapter", dme: "DME", rappmanager: "rApp Manager", capif: "CAPIF", servicemanager: "Service Manager", ranpm: "RANPM",
  teiv: "TEIV", common: "Common services", onap: "ONAP",
};
const NONRT = ["pms", "ics", "gateway", "kong", "a1sim", "a1controller", "topology", "dmaap", "dme", "rappmanager", "capif", "servicemanager", "ranpm"];

// every deploy is a window (Q154, operator 2026-11-30): "Start a new deploy" opens a new one, the earlier ones stay as tabs
// with their choices (useDraft; never a password or a SIM key) and their own log (the plan job by its id)
export function NetworkBuilder() {
  const w = useDeployWindows("network");
  return (
    <DraftScope w={w}>
      <Builder w={w} />
    </DraftScope>
  );
}

function Builder({ w }: { w: DeployWindows }) {
  const admin = useAuth().user?.role === 1;
  const qc = useQueryClient();
  const tq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30_000 });
  const servers = useMemo(() => (tq.data ?? []).filter((t) => t.host || t.connected), [tq.data]);
  const stacksQ = useRanPoll<{ stacks: Stack[] }>("/api/deploy/stacks", 60_000);
  const choicesQ = useChoices();
  const xq = useXappList(60_000);
  const job = usePlanJob();

  // core
  const [coreAt, setCoreAt] = useDraft("coreAt", "host");
  // TossiCore runs next to its NMS only (the deploy agent refuses another server: its NFs read this NMS, which another
  // server cannot reach yet). A draft that kept another server from before is put back here (operator 2026-12-14: the
  // DGX deploy failed with "TossiCore on another server is not ready yet" from an old draft)
  useEffect(() => {
    if (coreAt !== "host") setCoreAt("host");
  }, [coreAt, setCoreAt]);
  const coreHere = (tq.data ?? []).find((t) => t.name === coreAt);
  const was = (coreHere?.answers ?? null) as { upf_type?: string; upf_mode?: string; dnns?: { dnn: string }[] } | null;
  const [upf, setUpf] = useDraft("upf", "bess");
  const [mode, setMode] = useDraft("mode", "af_packet");
  // the data networks (Q166): rows; the grid's internet / IMS add or take away theirs, the operator adds his own
  const [dnnRows, setDnnRowsState] = useDraft<DnnRow[]>("dnnRows", [INTERNET_ROW]);
  const [dnnTouched, setDnnTouched] = useState(false);
  const setDnnRows = (r: DnnRow[]) => { setDnnRowsState(r); setDnnTouched(true); };
  const dnnPick: string[] = dnnRows.map((r) => r.dnn).filter((d) => d === "internet" || d === "ims");
  const setDnnPick = (names: string[]) => setDnnRowsState([
    ...names.map((n) => dnnRows.find((r) => r.dnn === n) ?? (n === "ims" ? IMS_ROW : INTERNET_ROW)),
    ...dnnRows.filter((r) => r.dnn !== "internet" && r.dnn !== "ims"),
  ]);
  const [mcx, setMcx] = useDraft("mcx", false);
  const [senf, setSenf] = useDraft<boolean | null>("senf", null);
  const [imsStack, setImsStack] = useDraft("imsStack", false);   // our IMS (Kamailio + SETU) with the core (Q177)   // Sensing: null = as it is (on by default), else the choice
  // a window opened again keeps its own choices: what runs only fills a new window
  const restored = useRef(Object.keys(w.cur.draft ?? {}).length > 0);
  useEffect(() => {                                    // a core that runs: its grid starts from what it runs
    if (!was) return;
    if (restored.current) { restored.current = false; return; }
    if (was.upf_type) setUpf(was.upf_type);
    if (was.upf_mode) setMode(was.upf_mode);
    const names = (was.dnns ?? []).map((d) => d.dnn).filter((d) => d === "internet" || d === "ims");
    setDnnPick(names.length ? names : ["internet"]);
  }, [coreAt, !!was]); // eslint-disable-line react-hooks/exhaustive-deps
  // ran
  const [ranAt, setRanAt] = useDraft("ranAt", "host");
  const [stack, setStack] = useDraft("stack", "");
  // smo
  const [smo, setSmo] = useDraft("smo", false);
  const [smoAt, setSmoAt] = useDraft("smoAt", "host");
  const [comps, setComps] = useDraft<Record<string, boolean>>("comps", {});
  const [unms, setUnms] = useDraft("unms", false);
  // UNMS signs in as admin with a password of 8+ characters: no default can work, so it is asked (operator 2026-11-29)
  const [unmsPw, setUnmsPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [unmsAif, setUnmsAif] = useDraft("unmsAif", true);         // UNMS with its AI Factory (the SMO agent's own choice)
  // ric + xApps
  const [ric, setRic] = useDraft("ric", false);
  const [ricAt, setRicAt] = useDraft("ricAt", "host");
  const [xapps, setXapps] = useDraft<string[]>("xapps", []);
  // E2: the RAN stacks the RIC serves ("here" = this deploy's stack; "server|stack" = one of ours that runs);
  // A1: the RICs the SMO controls ("here" = this deploy's RIC; else a RIC our RIC agent deployed). Only our own stacks:
  // never a stack TOSSI did not deploy (operator 2026-11-29: security)
  const [e2Pick, setE2Pick] = useDraft<string[]>("e2Pick", ["here"]);
  const [a1Pick, setA1Pick] = useDraft<string[]>("a1Pick", ["here"]);
  // A1 seen from the RIC (Q158): which SMO controls this deploy's RIC: "" none, "here" this deploy's SMO, else the server of
  // an SMO of ours that runs. One link with the SMO's "A1 TO": a RIC answers to one SMO, so the two are kept in step.
  const [ricA1, setRicA1] = useDraft("ricA1", "");

  const [coreEdits, setCoreEdits] = useDraft<Record<string, string>>("coreEdits", {});
  // subscribers (Q156, operator 2026-11-30: "they should get IMSI, key, OPc, not names like test SIM"): keep what the core
  // has, none, or a list the operator sees and edits: each row an IMSI, its K and OPc, and how many SIMs count up from it.
  // K and OPc are used for this deploy and never stored (plain state, not the page's saved choices).
  // the SIMs (Q165): by default the two test SIM sets; changed = the core is deployed again with them
  const [sims, setSimsState] = useDraft<"none" | "list">("sims", "list");
  const [simRows, setSimRowsState] = useState<SimRow[]>(DEFAULT_SIMS);
  const [showKeys, setShowKeys] = useState(true);
  const [simsTouched, setSimsTouched] = useState(false);
  const setSims = (v: "none" | "list") => { setSimsState(v); setSimsTouched(true); };
  const setSimRows = (r: SimRow[]) => { setSimRowsState(r); setSimsTouched(true); };
  const [k8s, setK8s] = useDraft("k8s", true);
  const [ranSaved, setRanSaved] = useDraft("ranSaved", false);   // the RAN configs were saved here: a running stack is deployed again       // install Kubernetes on a server that has none (SMO / RIC configs)
  const [ranEdits, setRanEdits] = useDraft<Record<string, string>>("ranEdits", {});
  const [problems, setProblems] = useState<string[]>([]);
  const [preview, setPreview] = useState<PlanStep[]>([]);
  const [fit, setFit] = useState<Fit[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const ranStacks = (stacksQ.data?.stacks ?? []).filter((s) => s.group !== "ISAC" && s.group !== "UE simulator");
  const runningQ = useRanPoll<{ running: { stack: string; server: string; address: string; state: string }[] }>(ric ? "/api/deploy/running" : null, 30_000);
  const a1Q = useQuery({ queryKey: ["smo", "a1"], enabled: smo, retry: false, refetchInterval: 30_000,
    queryFn: () => smoApi<{ rics: { name: string; server: string; address: string; available: boolean; chosen: boolean; held_by: string[] }[] }>("/a1") });
  const smoSt = useSmoStatus(smo ? smoAt : undefined, 30_000).data as AgentStatus | undefined;
  const smoSrv = useSmoServers();
  const smosUp = (smoSrv.data?.servers ?? []).filter((x) => x.facts?.phase && x.facts.phase !== "idle");
  const ricSt = useRicStatus(ric ? ricAt : undefined, 30_000).data as AgentStatus | undefined;
  const flip = (xs: string[], k: string) => (xs.includes(k) ? xs.filter((x) => x !== k) : [...xs, k]);
  const sel = ranStacks.find((s) => s.name === stack);
  const choices = choicesQ.data?.components ?? [];
  const compOn = (k: string) => comps[k] ?? choices.find((c) => c.key === k)?.default ?? false;
  const toggleComp = (k: string) => setComps({ ...comps, [k]: !compOn(k) });
  const chosenComps = Object.fromEntries(choices.map((c) => [c.key, compOn(c.key)]));

  // configs: what is edited per part (the rest stays the deploy agents' defaults)
  const qq = useQuery({ queryKey: ["deploy", "questions"], queryFn: getQuestions, retry: false, staleTime: 300_000 });
  const schema = (((qq.data as { schema?: Question[] } | undefined)?.schema) ?? []).filter((q) => CORE_CFG.includes(q.id) && (!IMS_CFG.includes(q.id) || (dnnPick.includes("ims") && !imsStack)));
  const coreRows: Cfg[] = schema.map((q) => ({
    key: q.id, label: q.ask, short: SHORT_CFG[q.id], help: q.help, value: String(q.default ?? ""),
    ...(q.options ? { options: q.options.map((o) => ({ value: String(o.value), label: o.label })) } : {}),
  }));
  const ranAdmin = useRanAdmin();
  const ranCfgQ = useQuery({
    queryKey: ["ran", "cfg", sel?.name], enabled: !!sel?.name, retry: false, staleTime: 60_000,
    queryFn: () => ranApi<{ knobs: RanKnob[]; settings?: Record<string, string> }>(`/api/deploy/stacks/${sel?.name}/configs`),
  });
  const knobVal = (k: RanKnob) => ranEdits[k.key] ?? k.value;
  const ranRows: Cfg[] = (ranCfgQ.data?.knobs ?? [])
    .filter((k) => !k.when || knobVal((ranCfgQ.data?.knobs ?? []).find((x) => x.key === k.when![0]) ?? k) === k.when[1])
    .map((k) => ({ key: k.key, label: k.label || k.key, help: k.help, value: k.value, ...(k.choices?.length ? { options: k.choices.map((c) => ({ value: c, label: c })) } : {}) }));
  const typed = (k: string, v: string) => (["tac", "five_qi", "arp", "ambr_dl_mbps", "ambr_ul_mbps"].includes(k) && /^\d+$/.test(v) ? Number(v) : v);
  const plmnNow = coreEdits.plmn ?? coreRows.find((r) => r.key === "plmn")?.value ?? "";
  const simBad = sims === "list" ? (!simRows.length ? ["add at least one SIM, or select No SIMs"] : simRows.flatMap((r, i) => rowProblems(r, plmnNow).map((p) => `SIM row ${i + 1}: ${p}`))) : [];
  const dnnBad = dnnProblems(dnnRows);
  const subscribers = {
    blocks: sims === "list" ? simRows.filter((r) => (Number(r.count) || 1) > 1).map((r) => ({ first_imsi: imsiOf(r, plmnNow), key: r.key, opc: r.opc, count: Number(r.count) || 1 })) : [],
    custom: sims === "list" ? simRows.filter((r) => (Number(r.count) || 1) === 1).map((r) => ({ imsi: imsiOf(r, plmnNow), key: r.key, opc: r.opc })) : [],
    preset: null,
  };
  // with our IMS the P-CSCF and SETU are this server's: an address typed for another IMS is not sent (Q178)
  const coreAns: Record<string, unknown> = { ...Object.fromEntries(Object.entries(coreEdits).filter(([k]) => !(imsStack && IMS_CFG.includes(k))).map(([k, v]) => [k, typed(k, v)])), subscribers,
    ims_stack: imsStack && dnnPick.includes("ims") ? "yes" : "no" };

  // every data network as the agent takes them (its dnns list); the first is the core's default one
  const dnns = dnnRows.map((r) => ({ dnn: r.dnn, ue_pool: r.ue_pool, five_qi: Number(r.five_qi), arp: Number(r.arp), ambr_dl_mbps: Number(r.ambr_dl_mbps), ambr_ul_mbps: Number(r.ambr_ul_mbps) }));
  const fiveQi = ((((qq.data as { schema?: Question[] } | undefined)?.schema) ?? []).find((q) => q.id === "five_qi")?.options ?? []).map((o) => ({ value: String(o.value), label: o.label }));
  const wasDnns = (was?.dnns ?? []).map((d) => d.dnn).filter((d) => d === "internet" || d === "ims").sort().join(",") || "internet";
  const same = !!was && was.upf_type === upf && was.upf_mode === mode && wasDnns === [...dnnPick].sort().join(",") && !Object.keys(coreEdits).length && !simsTouched && !dnnTouched;
  const plan: Plan = useMemo(() => ({
    core: { server: coreAt, answers: coreHere?.deployed && same ? null : { ...coreAns, upf_type: upf, upf_mode: mode, dnns, dnn: dnns[0]?.dnn ?? "internet" }, mcx, ...(senf !== null ? { senf } : {}) },
    ran: { server: ranAt, stack: sel?.name ?? "", ...(Object.keys(ranEdits).length ? { settings: ranEdits } : {}), ...(ranSaved ? { redeploy: true } : {}) },
    ...(ric ? { ric: { server: ricAt, a1_from: ricA1 === "here" && !smo ? "" : ricA1, e2: e2Pick.map((k) => (k === "here" ? { stack: "here", server: "here" } : { server: k.split("|")[0], stack: k.split("|")[1] })) } } : {}),
    ...(smo ? { smo: { server: smoAt, unms, ...(unms ? { unms_password: unmsPw, unms_aif: unmsAif } : {}), components: chosenComps, a1: a1Pick.filter((k) => k !== "here" || ric) } } : {}),
    xapps: ric ? xapps : [],
    install_kubernetes: k8s,
  }), [coreAt, coreHere?.deployed, same, upf, mode, JSON.stringify(dnnRows), imsStack, mcx, senf, ranAt, sel?.name, ric, ricAt, smo, smoAt, unms, unmsPw, unmsAif, JSON.stringify(chosenComps), xapps, JSON.stringify(coreAns), JSON.stringify(ranEdits), e2Pick.join(), a1Pick.join(), ricA1, k8s, ranSaved]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!plan.ran.stack) { setPreview([]); setFit([]); setProblems([]); return; }
    const t = setTimeout(() => {
      checkPlan(plan)
        .then((r) => { setProblems(r.problems ?? []); setPreview(r.steps ?? []); setFit(r.fit ?? []); })
        .catch((e: Error) => { setProblems([e.message]); setPreview([]); setFit([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [plan]);

  const running = job.data?.job?.state === "running";
  const block = !admin ? "Only admins can deploy" : running ? "A deploy is already running" : !plan.ran.stack ? "Choose a TOSSI RAN stack first" :
    problems.length ? "Fix the problems listed under Before you deploy" : simBad.length ? `SIMs: ${simBad[0]}` : dnnBad.length ? `Data networks: ${dnnBad[0]}` : fit.some((f) => f.level === "no") ? "A server does not have enough resources for its parts" : busy ? "Starting…" : "";
  const deploy = async () => {
    setErr("");
    setBusy(true);
    try {
      const r = await startPlan(plan);
      if (r.job?.id) w.setJob(r.job.id, `${plan.ran.stack}${plan.smo ? " + SMO" : ""}${plan.ric ? " + RIC" : ""}`);
      qc.invalidateQueries({ queryKey: ["deploy", "plan"] });
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  // the open window's job: its own (read by id; the newest one live), or, in the first window, the agent's newest
  const latest = job.data?.job ?? null;
  const own = usePlanJobById(w.cur.job && latest?.id !== w.cur.job && latest?.of !== w.cur.job ? w.cur.job : null);
  // a finished deploy closed here is not shown again in the first window (operator 2026-12-14: a failed deploy stayed on the
  // page whatever was closed); kept in this browser only, the server keeps its history. A new deploy has a new id.
  const [closed, setClosed] = useState<string>(() => { try { return localStorage.getItem("tossi.deploy.closed") ?? ""; } catch { return ""; } });
  const closeJob = (id: string) => { setClosed(id); try { localStorage.setItem("tossi.deploy.closed", id); } catch { /* private window */ } };
  const j = w.cur.job ? (latest && (latest.id === w.cur.job || latest.of === w.cur.job) ? latest : own.data?.job ?? null)
    : w.isFirst && latest && !(latest.id === closed && latest.state !== "running") ? latest : null;
  const isLatest = !!j && j.id === latest?.id;
  const knownX = xq.data?.xapps ?? [];
  const smoRows = (keys: string[], label: string): Row | null => {
    const opts = keys.filter((k) => choices.some((c) => c.key === k)).map((k) => { const full = choices.find((c) => c.key === k)!.name; return { k, label: SHORT[k] ?? full, hint: full }; });
    return opts.length ? { key: label, label, opts, picked: opts.filter((o) => compOn(o.k)).map((o) => o.k), onPick: toggleComp } : null;
  };
  const otherComps = choices.map((c) => c.key).filter((k) => !NONRT.includes(k));

  // the TOSSI RAN configs, drawn inside the RAN's own box (Q178)
  const ranFold = (
    <Fold title="RAN settings" tone="ran" summary={sel ? `${sel.name}: ${ranSaved ? "saved, applied on the next deploy" : "same settings as on TOSSI RAN › Deploy"}` : "Choose a stack above to see its settings"}>
        {sel ? <RanConfigs stack={sel.name} onSaved={() => setRanSaved(true)} admin={ranAdmin.admin} why={ranAdmin.why} />
          : <span className="t-faint">Choose a stack above to see its settings.</span>}
    </Fold>
  );

  // the RIC's A1 side as the plan sends it: its own pick, or this deploy's SMO when that SMO's A1 list has this RIC
  const a1From = !ricA1 && smo && ric && a1Pick.includes("here") ? "here" : ricA1;
  // the plan's spine (the rail): each part, where it runs, what it is, and the interface to the next one
  const where = (name: string) => {
    const t = (tq.data ?? []).find((x) => x.name === name) ?? (name === "host" ? (tq.data ?? []).find((x) => x.host) : undefined);
    return t?.host ? `This server, ${t.address || t.name}` : t ? t.address || t.name : name === "host" ? "This server" : name;
  };
  const MODE: Record<string, string> = upf === "eupf" ? { af_packet: "Generic XDP", af_xdp: "Native XDP" } : { af_packet: "AF_PACKET", af_xdp: "AF_XDP", dpdk: "DPDK", cndp: "CNDP" };
  const addOns = [mcx && "MCX", senf !== false && "Sensing", imsStack && "IMS"].filter(Boolean).join(", ");
  const nComps = Object.values(chosenComps).filter(Boolean).length;
  const spine: SpinePart[] = [
    { key: "core", name: "TOSSI Core", on: true, where: where(coreAt),
      what: `${upf === "eupf" ? "eUPF" : "BESS UPF"}, ${MODE[mode] ?? mode}. Data networks: ${dnnRows.map((r) => r.dnn || "unnamed").join(", ")}.${addOns ? ` Add-ons: ${addOns}.` : ""}`,
      state: coreHere?.deployed ? (same ? "Already running there with these choices; kept as it is." : "Already running there; it will be deployed again.") : undefined },
    { key: "ran", name: "TOSSI RAN", on: true, where: where(ranAt), what: sel ? sel.name : "No stack chosen yet", missing: !sel,
      state: ranSaved ? "Saved settings are applied on deploy." : undefined, link: "N2, N3" },
    { key: "ric", name: "Near-RT RIC", on: ric, where: ric ? where(ricAt) : "", what: ric ? `M release${xapps.length ? `, ${xapps.length} xApp${xapps.length === 1 ? "" : "s"}` : ""}` : "Not included",
      link: ric && e2Pick.includes("here") ? "E2" : undefined },
    { key: "smo", name: "TOSSI SMO", on: smo, where: smo ? where(smoAt) : "", what: smo ? `${nComps} component${nComps === 1 ? "" : "s"}${unms ? `, UNMS${unmsAif ? " with AI Factory" : ""}` : ""}` : "Not included",
      link: smo && ric && a1From === "here" ? "A1" : undefined },
  ];
  const goWhy = block || (preview.length ? `${preview.length} steps, listed under Before you deploy.` : "");
  const go = (
    <button type="button" className="t-btn t-btn--primary" disabled={!!block} title={block || undefined} onClick={deploy}>
      {busy ? "Starting…" : "Deploy"}
    </button>
  );

  return (
    <div className="t-ran-tabs t-stack t-builder t-nb" style={{ gap: 16 }}>
      <PageHead title="Deploy a network" sub="Choose what to deploy and which server each part runs on, then deploy."
        actions={<NewDeployButton w={w} />} />
      <DeployTabs w={w} stateOf={(id, first) => (id && id === latest?.id ? latest.state : id ? "ran" : first && latest ? latest.state : "new")} />

      <div className="t-nb__grid">
        <div className="t-nb__main">
          {/* a deploy that runs or ran is the first thing in its window */}
          {j && (
            <Section title={j.kind === "destroy" ? "Last removal" : j.state === "running" ? "Deploying now" : "Last deploy"} meta={<Pill tone={TONE[j.state] ?? "idle"} dot={false}>{STATE_WORD[j.state] ?? j.state}</Pill>}
              actions={!w.cur.job && j.state !== "running" ? <button type="button" className="t-btn t-btn--sm" title="Hide this finished deploy here (nothing is removed from the server)" onClick={() => closeJob(j.id)}><Icon.x size={14} /> Close</button> : undefined}>
              <JobBanner j={j} />
              <Steps steps={j.steps} />
              {j.state === "running" && j.kind !== "destroy" && isLatest && <CancelBox admin={admin} onDone={() => qc.invalidateQueries({ queryKey: ["deploy", "plan"] })} />}
              {isLatest ? <DestroyBox undo={job.data?.destroy ?? []} admin={admin} busy={j.state === "running"} onDone={() => qc.invalidateQueries({ queryKey: ["deploy", "plan"] })} />
                : <span className="t-faint">This is an earlier deploy. Only the newest deploy can be removed from here.</span>}
              <PlanTerm title={`${j.kind === "destroy" ? "Removal" : "Deploy"} log, ${j.id}`} running={j.state === "running"} lines={j.lines} started={j.started} ended={j.ended} />
            </Section>
          )}

          <Section title="TOSSI Core" meta="Required" actions={<ServerPick value={coreAt} onChange={setCoreAt} servers={servers.filter((x) => x.host)} />}>
            <Grid rows={[
              { key: "upf", label: "User plane", picked: [upf], onPick: (k) => { setUpf(k); if (k === "eupf" && !["af_packet", "af_xdp"].includes(mode)) setMode("af_packet"); },
                opts: [{ k: "bess", label: "BESS UPF", hint: "Four packet I/O modes" }, { k: "eupf", label: "eUPF", hint: "eBPF/XDP user plane in the kernel" }] },
              // each user plane with its own modes, as TOSSI CORE › Deploy names them
              { key: "mode", label: "UPF mode", picked: [mode], onPick: setMode,
                opts: upf === "eupf"
                  ? [{ k: "af_packet", label: "Generic XDP (any NIC)", hint: "Works on any server" },
                     { k: "af_xdp", label: "Native XDP (in the NIC driver)", hint: "Faster; needs a NIC whose driver runs XDP" }]
                  : [{ k: "af_packet", label: "AF_PACKET", hint: "Works on any server (recommended)" }, { k: "af_xdp", label: "AF_XDP", hint: "Needs two spare NICs with native XDP" },
                     { k: "dpdk", label: "DPDK", hint: "Needs a spare NIC, IOMMU, vfio-pci and hugepages" }, { k: "cndp", label: "CNDP", hint: "Needs two XDP-capable NICs and hugepages" }] },
              // internet, IMS or both; the last one picked cannot be unpicked
              { key: "dnn", label: "Data network", picked: dnnPick,
                onPick: (k) => { setDnnTouched(true); setDnnPick(dnnPick.includes(k) ? (dnnRows.length > 1 ? dnnPick.filter((x) => x !== k) : dnnPick) : [...dnnPick, k]); },
                opts: [{ k: "internet", label: "internet" }, { k: "ims", label: "IMS", hint: "Voice over 5G. Needs an IMS core." }] },
              { key: "addons", label: "Add-ons", picked: [...(mcx ? ["mcx"] : []), ...(senf !== false ? ["senf"] : []), ...(imsStack ? ["ims"] : [])],
                onPick: (k) => {
                  if (k === "mcx") setMcx(!mcx);
                  else if (k === "senf") setSenf(senf === false);
                  else { setImsStack(!imsStack); setDnnTouched(true); if (!imsStack && !dnnPick.includes("ims")) setDnnPick([...dnnPick, "ims"]); }
                },
                opts: [{ k: "mcx", label: "MCX", hint: "Mission-critical push-to-talk, messaging and video" },
                  { k: "senf", label: "Sensing (SenF)", hint: "The core's sensing function. On by default; turn it off to deploy without it, or to remove it." },
                  { k: "ims", label: "IMS (Kamailio + SETU)", hint: "Bundled IMS for voice and SMS on the core's server. Adds the ims data network." }] },
            ]} />
            <Configs title="Core settings" tone="core" rows={coreRows} edits={coreEdits} onEdit={setCoreEdits}
              sections={[{ title: "Network", keys: ["plmn", "tac"] },
                ...(imsStack ? [] : [{ title: "IMS", hint: "Optional. Fill in only to use an IMS that runs elsewhere; leave empty for this server.", keys: IMS_CFG }])]}
              note={qq.isError ? "Turn on the TOSSI Core deploy agent to see its settings." : undefined} extraChanged={(simsTouched ? 1 : 0) + (dnnTouched ? 1 : 0)}
              extra={<>
                {imsStack && dnnPick.includes("ims") && (
                  <CfgSec title="IMS"><span className="t-faint">The bundled IMS (Kamailio + SETU) is installed on the core&apos;s server, and phones and the core are set up to use it.</span></CfgSec>
                )}
                <CfgSec title="Data networks" hint="Every SIM can use every data network."><DnnEditor rows={dnnRows} setRows={setDnnRows} fiveQi={fiveQi} /></CfgSec>
                <CfgSec title="SIMs"><SimEditor sims={sims} setSims={setSims} rows={simRows} setRows={setSimRows} plmn={plmnNow}
                  showKeys={showKeys} setShowKeys={setShowKeys} /></CfgSec>
              </>} />
          </Section>

          {stacksQ.isError && !stacksQ.data ? (
            <Section title="TOSSI RAN" meta="Required" actions={<ServerPick value={ranAt} onChange={setRanAt} servers={servers} />}>
              <span className="t-faint">Turn on the TOSSI RAN deploy agent to choose a stack.</span>
            </Section>
          ) : (
            <StackPicker stacks={ranStacks} sel={sel} pick={(n) => setStack(n === "__new__" ? "" : n)} details={null} actions={null}
              head={<ServerPick value={ranAt} onChange={setRanAt} servers={servers} />}
              footer={ranFold} />
          )}

          <Section title="Near-RT RIC and xApps" meta={ric ? "M release" : "Optional. Runs xApps that tune the RAN."}
            actions={<>{ric && <ServerPick value={ricAt} onChange={setRicAt} servers={servers} />}<Include on={ric} set={setRic} name="the Near-RT RIC" /></>}>
            {!ric ? (
              <span className="t-faint">Not included in this deploy.</span>
            ) : (
              <>
                <Grid rows={[
                  // E2: which of OUR RAN stacks connect to this RIC (this deploy's by default)
                  { key: "e2", label: "RAN stacks (E2)", picked: e2Pick, onPick: (k: string) => setE2Pick(flip(e2Pick, k)),
                    opts: [{ k: "here", label: sel ? `${sel.name} (this deploy)` : "This deploy's RAN" },
                      ...(runningQ.data?.running ?? []).filter((x) => !(sel && x.stack === sel.name && x.server === ranAt)).map((x) => ({
                        k: `${x.server}|${x.stack}`, label: `${x.stack} (${x.address || x.server})`, hint: "Running now, deployed by TOSSI" }))] },
                  ...(smo || smosUp.length ? [{ key: "a1from", label: "Controlled by (A1)", picked: a1From === "here" && !smo ? [] : [a1From],
                    onPick: (k: string) => {
                      const next = k === a1From ? "" : k;                // the same again: no SMO (the operator may leave it)
                      setRicA1(next);
                      if (next === "here" && !a1Pick.includes("here")) setA1Pick([...a1Pick, "here"]);
                      if (next !== "here" && a1Pick.includes("here")) setA1Pick(a1Pick.filter((x) => x !== "here"));
                    },
                    opts: [...(smo ? [{ k: "here", label: "This deploy's SMO" }] : []),
                      ...smosUp.filter((x) => !(smo && x.name === smoAt)).map((x) => ({ k: x.name, label: `SMO (${x.address || x.name})`, hint: "Running now, deployed by TOSSI" }))] }] : []),
                  ...(knownX.length ? [{ key: "xapps", label: "xApps", picked: xapps,
                    onPick: (k: string) => setXapps(xapps.includes(k) ? xapps.filter((x) => x !== k) : [...xapps, k]),
                    opts: knownX.map((x) => ({ k: x.name, label: x.title, hint: x.what })) }] : []),
                ]} />
                {(smo || smosUp.length > 0) && (
                  <span className="t-faint">{a1From === "here" && smo ? "This deploy's SMO will control this RIC over A1. It is the same setting as in the TOSSI SMO section."
                    : a1From && a1From !== "here" ? `The SMO on ${smosUp.find((x) => x.name === a1From)?.address || a1From} will control this RIC. A RIC can only have one SMO, so this deploy's SMO won't connect to it.`
                    : "No SMO will control this RIC. Pick one above, or connect one later from TOSSI SMO › Deploy."}</span>
                )}
                {!knownX.length && <span className="t-faint">Turn on the xApps deploy agent to see the available xApps.</span>}
                {knownX.some((x) => x.onboarded && !x.installed) && (
                  <OwnXapps rows={knownX.filter((x) => x.onboarded && !x.installed)} admin={admin}
                    onGone={(n) => { setXapps(xapps.filter((x) => x !== n)); qc.invalidateQueries({ queryKey: ["xapp"] }); }} />
                )}
                {knownX.length > 0 && <ByoXapp admin={admin} agentOn compact inPlan />}
                <Fold title="RIC settings" tone="ric" summary={`${ricSt?.release ?? "M release"}, E2 port ${ricSt?.ports?.e2term_sctp ?? "unknown"}, ${xapps.length} xApp${xapps.length === 1 ? "" : "s"}, ${k8s ? "installs Kubernetes if missing" : "never installs Kubernetes"}`}>
                  {runsKept(ricSt, "The Near-RT RIC", "TOSSI NRT RIC › Deploy")}
                  <span className="t-cfgfacts__lead">RAN stacks and xApps are chosen above.</span>
                  <K8sChoice on={k8s} set={setK8s} />
                  <Facts title="Set by the RIC deploy agent" rows={[
                    ["Release", ricSt?.release ? `${ricSt.release} (TOSSI Near-RT RIC${ricSt.sha ? ` ${ricSt.sha.slice(0, 7)}` : ""})` : "TOSSI Near-RT RIC, the agent's pinned release"],
                    ...(ricSt?.ports ? [
                      ["E2 (RAN to RIC)", `SCTP port ${ricSt.ports.e2term_sctp}`] as [string, ReactNode],
                      ["RIC API (Kong)", `HTTP ${ricSt.ports.kong_http}, HTTPS ${ricSt.ports.kong_tls}`] as [string, ReactNode],
                      ["O1 (NETCONF)", `port ${ricSt.ports.o1_netconf}`] as [string, ReactNode],
                    ] : []),
                    ...(ricSt?.registration?.name ? [["Name shown to the SMO (A1)", ricSt.registration.name] as [string, ReactNode]] : []),
                    ...(ricSt?.namespaces?.length ? [["Namespaces", ricSt.namespaces.map((n) => n.name).join(", ")] as [string, ReactNode]] : []),
                    // one short line per picked xApp: its name and where it comes from (Q169)
                    ...knownX.filter((x) => xapps.includes(x.name)).map((x) => ["xApp", x.source
                      ? <a key={x.name} href={x.source} target="_blank" rel="noreferrer">{`${x.title} (${x.source.replace(/^https?:\/\/(www\.)?github\.com\//, "")})`}</a>
                      : x.title] as [string, ReactNode]),
                    ...(ricSt?.components?.length ? [["Platform parts", String(ricSt.components.length)] as [string, ReactNode]] : []),
                  ]} />
                </Fold>
              </>
            )}
          </Section>

          <Section title="TOSSI SMO" meta={smo ? undefined : "Optional. Policy, rApps and data management for the RAN."}
            actions={<>{smo && <ServerPick value={smoAt} onChange={setSmoAt} servers={servers} />}<Include on={smo} set={setSmo} name="TOSSI SMO" /></>}>
            {!smo ? (
              <span className="t-faint">Not included in this deploy.</span>
            ) : (
              <>
                <Grid rows={[
                  ...[smoRows(NONRT.slice(0, 7), "Policy and data"), smoRows(NONRT.slice(7), "rApps and PM"), smoRows(otherComps, "Platform")].filter((r): r is Row => !!r),
                  { key: "unms", label: "UNMS", picked: [unms ? "on" : "off"], onPick: (k: string) => setUnms(k === "on"),
                    opts: [{ k: "off", label: "Off" }, { k: "on", label: "On" }] },
                  // A1: which of OUR Near-RT RICs this SMO controls (one RIC, one SMO)
                  ...(ric || (a1Q.data?.rics ?? []).length ? [{ key: "a1", label: "Controls (A1)", picked: a1Pick.filter((k) => k !== "here" || ric),
                    onPick: (k: string) => {
                      setA1Pick(flip(a1Pick, k));
                      if (k === "here") setRicA1(a1Pick.includes("here") ? (ricA1 === "here" ? "" : ricA1) : "here");
                    },
                    opts: [...(ric ? [{ k: "here", label: "This deploy's RIC" }] : []),
                      ...(a1Q.data?.rics ?? []).filter((r) => r.server !== ricAt || !ric).map((r) => ({
                        k: r.name, label: `${r.name} (${r.address || r.server})`,
                        off: r.held_by.length ? `Already controlled by the SMO on ${r.held_by.join(", ")}` : !r.available ? "Not available" : undefined }))] }] : []),
                ]} />
                {!choices.length && <span className="t-faint">Turn on the TOSSI SMO deploy agent to see its components.</span>}
                {unms && unmsPw.length < 8 && <span className="t-faint">UNMS needs an admin password. Set it in SMO settings below.</span>}
                <Fold title="SMO settings" tone="smo" summary={`${unms ? `UNMS ${unmsAif ? "with AI Factory" : "without AI Factory"}, ${unmsPw.length >= 8 ? "password set" : "password needed"}` : "No UNMS"}, ${nComps} component${nComps === 1 ? "" : "s"}, ${k8s ? "installs Kubernetes if missing" : "never installs Kubernetes"}`}>
                  {runsKept(smoSt, "The SMO", "TOSSI SMO › Deploy")}
                  {unms && <>
                    <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                      <div className="t-field" style={{ flex: "0 1 160px" }}>
                        <label className="t-field__label" htmlFor="nb-unms-user">UNMS user</label>
                        <div className="t-inputrow">
                          <input id="nb-unms-user" className="t-input t-mono" value="admin" readOnly aria-readonly title="UNMS has one admin user" />
                        </div>
                      </div>
                      <div className="t-field" style={{ flex: "1 1 360px", maxWidth: 560 }}>
                        <label className="t-field__label" htmlFor="nb-unms-pw">UNMS admin password (at least 8 characters)</label>
                        {/* the buttons sit in the input's own row: level with it (Q157) */}
                        <div className="t-inputrow">
                          <input id="nb-unms-pw" className={`t-input t-mono${unmsPw && unmsPw.length < 8 ? " is-bad" : ""}`} type={showPw ? "text" : "password"} value={unmsPw}
                            autoComplete="new-password" onChange={(e) => setUnmsPw(e.target.value)} placeholder="Type a password or generate one" />
                          <button type="button" className="t-btn" onClick={() => { setUnmsPw(genPassword()); setShowPw(true); }}>Generate</button>
                          <button type="button" className="t-btn" onClick={() => setShowPw(!showPw)}>{showPw ? "Hide" : "Show"}</button>
                        </div>
                      </div>
                    </div>
                    <Pick label="UNMS AI Factory" value={unmsAif} set={setUnmsAif} opts={[{ v: true, label: "With AI Factory" }, { v: false, label: "UNMS only" }]}
                      help={unmsAif ? "Installs UNMS with its AI Factory." : "Installs UNMS only, with fewer containers."} />
                  </>}
                  <K8sChoice on={k8s} set={setK8s} />
                  <Facts title="Set by the SMO deploy agent" rows={[
                    ["Release", "TOSSI SMO, the release the agent is pinned to"],
                    ...(smoSt?.flavour ? [["Flavour", smoSt.flavour] as [string, ReactNode]] : []),
                    ...(smoSt?.image_hub ? [["Images", `docker.io/${smoSt.image_hub}`] as [string, ReactNode]] : []),
                    ["Components", "Chosen above"],
                    ...(smoSt?.namespaces?.length ? [["Namespaces", smoSt.namespaces.map((n) => n.name).join(", ")] as [string, ReactNode]] : []),
                    ...(smoSt?.links?.links?.length ? [["Opens at", <span key="l" className="t-links">{smoSt.links.links.slice(0, 4).map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}</span>] as [string, ReactNode]] : []),
                  ]} />
                </Fold>
              </>
            )}
          </Section>

          <Section title="Before you deploy" id="nb-review" meta={preview.length ? `${preview.length} steps` : undefined}>
            {problems.map((p) => <div key={p} className="t-banner t-banner--warn"><span>{p}</span></div>)}
            {fit.length > 0 && <FitRows fit={fit} servers={tq.data ?? []} />}
            {!problems.length && preview.length > 0 && <Steps steps={preview} />}
            {!plan.ran.stack && <span className="t-faint">The steps show here once a TOSSI RAN stack is chosen.</span>}
            {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
            <ul className="t-nb-notes">
              <li>Deploying again only changes what you changed. TOSSI Core is deployed again if its choices or settings changed, and a TOSSI RAN stack if you saved its settings here.</li>
              <li>A running SMO or Near-RT RIC is left as it is. To change one, use Reinstall on its own deploy page; this deletes its data.</li>
              <li>If one part fails, TOSSI Core and TOSSI RAN are not rolled back.</li>
            </ul>
          </Section>
        </div>

        <aside className="t-nb__rail" aria-label="Your network">
          <section className="t-nb-plan" aria-labelledby="nb-plan">
            <h3 id="nb-plan">Your network</h3>
            <Spine parts={spine} />
          </section>
          <AgentsBox picks={{ smo, ric, xapps }} />
          <div className="t-nb-go">
            {go}
            {goWhy && <p className={`t-nb-go__why${block ? " is-blocked" : ""}`}>{goWhy}</p>}
          </div>
        </aside>
      </div>

      {/* a narrow window: the rail is under the form, so Deploy stays pinned under the page */}
      <div className="t-builder__go t-nb__bar">
        {go}
        {block && <span className="t-builder__why">{block}</span>}
        {preview.length > 0 && <span className="t-builder__steps">{preview.length} steps</span>}
      </div>
    </div>
  );
}

type SpinePart = { key: string; name: string; on: boolean; where: string; what: string; state?: string; missing?: boolean; link?: string };
/** the network being built, top to bottom: a node per part on one line, the interface written where two parts meet */
function Spine({ parts }: { parts: SpinePart[] }) {
  return (
    <ol className="t-nb-spine">
      {parts.map((p, i) => (
        <Fragment key={p.key}>
          {i > 0 && <li className={`t-nb-spine__gap${p.link ? " has-link" : ""}`}>{p.link && <span title="The interface these two parts connect on">{p.link}</span>}</li>}
          <li className={`t-nb-spine__part is-${p.key}${p.on ? " is-on" : ""}${p.missing ? " is-missing" : ""}`}>
          <span className="t-nb-spine__dot" aria-hidden />
          <span className="t-nb-spine__name">{p.name}</span>
          {p.where && <span className="t-nb-spine__where">{p.where}</span>}
          <span className="t-nb-spine__what">{p.what}</span>
          {p.state && <span className="t-nb-spine__state">{p.state}</span>}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

/** The xApps the operator added (Bring your own xApp) that do not run: each can leave the list here, asked once. A running
 * one is stopped first on the xApps page. Our own xApps are never in it. */
function OwnXapps({ rows, admin, onGone }: { rows: { name: string; title: string }[]; admin: boolean; onGone: (name: string) => void }) {
  const [sure, setSure] = useState("");
  const [err, setErr] = useState("");
  const drop = (name: string) =>
    xappApi<{ ok: boolean; why?: string }>(`/xapps/${name}/forget`, { confirm: "forget" })
      .then((r) => { if (r.ok) onGone(name); else setErr(r.why ?? "Refused"); })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setSure(""));
  return (
    <div className="t-stack" style={{ gap: 6 }}>
      <span className="t-faint">Your own xApps that are not running:</span>
      {rows.map((x) => (
        <div key={x.name} className="t-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="t-mono">{x.title}</span>
          {sure === x.name ? (
            <>
              <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={!admin} onClick={() => drop(x.name)}>Yes, remove from list</button>
              <button type="button" className="t-btn t-btn--sm" onClick={() => setSure("")}>Keep</button>
            </>
          ) : (
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={admin ? "Take it out of the list" : "Only admins can remove xApps"} onClick={() => setSure(x.name)}>Remove from list</button>
          )}
        </div>
      ))}
      {err && <span className="t-faint">{err}</span>}
    </div>
  );
}
