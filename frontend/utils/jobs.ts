// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Every deploy job that runs, from every deploy agent, as one list (operator 2026-12-08: "show the currently running
// job, if many then in a drop down and a number for the number of jobs", for every deployment, not only the RAN's).
// Pure: the top bar (components/tossi/JobsBar.tsx) reads the agents and draws what this returns.
//
// The agents and what each says of its jobs:
//   the core deploy agent  GET /api/deploy/jobs       TossiCore runs, the Deploy page's network deploy, platform parts,
//                                                     agent installs, MCX on or off, a RAN set up for a core
//   the RAN deploy agent   GET /api/ran/deploy/jobs   stacks (gNBs, UE simulator, dApps, ISAC) and AI studio training;
//                                                     its step and server only in a job's own log (ranTail)
//   the Near-RT RIC deploy agent, the xApp deploy agent, the SMO deploy agent (and UNMS), the O1 agent: GET .../jobs
// A network deploy runs each part as a job on that part's own agent: both are listed and counted (operator's choice).
import { parseRun } from "@/utils/deployLog";

export type JobState = "running" | "queued" | "ok" | "failed" | "cancelled";
export type RunJob = {
  /** unique across every agent */
  key: string;
  /** what is done, as a verb: Deploy, Remove, Install */
  verb: string;
  /** to what: TOSSI Core, a stack, an xApp */
  what: string;
  /** the part of the network it belongs to, when `what` does not say it */
  domain: string;
  server: string;
  state: JobState;
  /** epoch seconds, the agent's clock */
  started: number | null;
  ended: number | null;
  /** the step it is on, while it runs */
  step: string;
  /** why it did not end well */
  why: string;
  /** the page it is followed on */
  href: string;
};

const RUNS: JobState[] = ["running", "queued"];
export const isRunning = (j: { state: string }) => RUNS.includes(j.state as JobState);
const state = (s: unknown): JobState => {
  const v = String(s ?? "");
  return v === "running" || v === "queued" || v === "ok" || v === "cancelled" ? v : v === "done" || v === "succeeded" ? "ok" : "failed";
};
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

const VERB: Record<string, string> = {
  deploy: "Deploy", reinstall: "Reinstall", stop: "Stop", destroy: "Remove", remove: "Remove", kubernetes: "Install Kubernetes on",
  install: "Install", redeploy: "Redeploy", start: "Start", prepare: "Prepare", connect: "Connect", train: "Train",
  "xapp-install": "Install", "xapp-remove": "Remove", "xapp-config": "Configure", "unms-deploy": "Deploy", "unms-redeploy": "Redeploy",
  "unms-destroy": "Remove", "unms-password": "Change the password of", "pms-sync": "Sync PM data of",
};
const verbOf = (a: unknown) => VERB[String(a ?? "")] ?? cap(String(a ?? "Run").replace(/[-_]/g, " "));

// the platform parts and agents the core deploy agent installs, by name
const PART: Record<string, string> = {
  agents: "TOSSI Agents", aif: "AIF for TOSSI Agents", monitoring: "Metrics", learning: "Learning memory", "agent-control": "Agent Control", "ran-agent": "RAN deploy agent",
  "ran-services": "RAN live backend", "smo-agent": "SMO deploy agent", "smo-ops-agent": "SMO ops agent", "ric-agent": "Near-RT RIC and xApp deploy agents",
  "o1-agent": "O1 agent", "tossi-ran-deploy": "RAN deploy agent", "tossi-smo-deploy": "SMO deploy agent", "tossi-smo-ops": "SMO ops agent",
  "tossi-ric-deploy": "Near-RT RIC deploy agent", "tossi-xapp-deploy": "xApp deploy agent", "tossi-ric-ops": "Near-RT RIC ops agent", "tossi-o1-agent": "O1 agent",
};
const where = (s: unknown) => (s === "host" || !s ? "" : String(s));

/** the core deploy agent's jobs (GET /api/deploy/jobs) */
export type DeployAgentJob = {
  id: string; kind: string; action: string; name: string; server: string; state: string;
  started: number | null; ended: number | null; step?: string; why?: string; lines?: string[];
};
export function fromDeployAgent(jobs: DeployAgentJob[]): RunJob[] {
  return jobs.map((j) => {
    const base = { key: `deploy:${j.id}`, server: where(j.server), state: state(j.state), started: num(j.started), ended: num(j.ended), step: j.step ?? "", why: j.why ?? "", domain: "" };
    switch (j.kind) {
      case "core": {
        const run = parseRun(j.lines ?? []);
        const step = [...run.steps].reverse().find((x) => !x.result)?.title ?? run.steps.at(-1)?.title ?? "";
        if (j.action === "kubernetes") return { ...base, verb: "Install", what: "Kubernetes", step, href: "/ran/deploy" };
        return { ...base, verb: verbOf(j.action), what: "TOSSI Core", step, href: "/core/deploy" };
      }
      case "plan":
        return { ...base, verb: verbOf(j.action), what: "the network", step: j.step ? `now: ${j.step}` : "", href: "/deploy" };
      case "platform":
      case "install":
        return { ...base, verb: verbOf(j.action), what: ["block", "restore"].includes(j.action) ? "an agent in AIF" : PART[j.name] ?? j.name, domain: "Platform", href: j.name === "aif" ? "/agents?view=aif" : "/agents?view=control" };
      case "mcx":
        return { ...base, verb: verbOf(j.action), what: "MCX", href: "/core/mcx" };
      case "link":
        return j.action === "prepare"
          ? { ...base, verb: "Prepare", what: j.name, domain: "TOSSI RAN, for the core", href: "/ran/deploy" }
          : { ...base, verb: "Connect", what: "a RAN to the core", href: "/deploy" };
      default:
        return { ...base, verb: verbOf(j.action), what: j.name || j.kind, href: "/deploy" };
    }
  });
}

/** the RAN deploy agent's jobs (GET /api/ran/deploy/jobs): no step or server in the list (see ranTail) */
export type RanJob = { id: string; stack: string; action: string; state: string; started: number; ended: number | null };
export type RanTail = { server: string; step: string; offset: number; rest: string };
export function fromRan(jobs: RanJob[], tails: Record<string, RanTail | undefined> = {}): RunJob[] {
  return jobs.map((j) => {
    const t = tails[j.id];
    const sim = j.stack === "ue-sim" || j.stack === "rfsim-ho";
    const train = j.action === "train";
    return {
      key: `ran:${j.id}`, verb: verbOf(j.action), what: j.stack, state: state(j.state), started: num(j.started), ended: num(j.ended),
      domain: train ? "AI studio" : sim ? "UE simulator" : j.stack.endsWith("-dapp") ? "dApps" : "TOSSI RAN",
      server: t?.server ?? "", step: t?.step ?? "", why: "",
      href: train ? "/ran/ai-studio" : sim ? "/ran/uesim" : j.stack.endsWith("-dapp") ? "/apps/dapps?view=deploy" : "/ran/deploy",
    };
  });
}
/** a running RAN job's log read on from where it was: its server (the first line, "$ deploy <stack>  [<server>]") and
 *  its step (its last "== " line, not the "== why:" a deploy may start with). `rest`: a line not ended yet. */
export function ranTail(prev: RanTail | undefined, chunk: string, offset: number): RanTail {
  const text = (prev?.rest ?? "") + chunk;
  const lines = text.split("\n");
  const rest = lines.pop() ?? "";
  let { server = "", step = "" } = prev ?? {};
  for (const l of lines) {
    const m = !server ? l.match(/^\$ \S+ \S+\s+\[([^\]]*)\]/) : null;
    if (m) server = m[1];
    if (l.startsWith("== ") && !l.startsWith("== why:")) step = l.slice(3).trim();
  }
  return { server, step, offset, rest };
}

/** the Near-RT RIC, xApp, SMO and O1 agents' jobs: {id, action, flavour | ran, target, state, started, ended, steps} */
export type AgentJob = {
  id: string; action: string; flavour?: string; ran?: string; target?: string; state: string;
  started: number; ended: number | null; steps?: { label: string; state: string }[];
};
const current = (j: AgentJob) => j.steps?.find((s) => s.state === "current")?.label ?? "";
export function fromRic(jobs: AgentJob[]): RunJob[] {
  return jobs.map((j) => ({ key: `ric:${j.id}`, verb: verbOf(j.action), what: "Near-RT RIC", domain: "", server: where(j.target), state: state(j.state),
    started: num(j.started), ended: num(j.ended), step: current(j), why: "", href: "/ric/deploy" }));
}
export function fromXapp(jobs: AgentJob[]): RunJob[] {
  return jobs.map((j) => ({ key: `xapp:${j.id}`, verb: verbOf(j.action), what: j.flavour || "an xApp", domain: "xApp", server: where(j.target), state: state(j.state),
    started: num(j.started), ended: num(j.ended), step: current(j), why: "", href: "/apps/xapps" }));
}
export function fromSmo(jobs: AgentJob[]): RunJob[] {
  return jobs.map((j) => {
    const unms = j.action.startsWith("unms-");
    return { key: `smo:${j.id}`, verb: verbOf(j.action), what: unms ? (j.flavour === "unms+aif" ? "UNMS and AIF" : "UNMS") : "SMO", domain: unms ? "SMO" : "",
      server: where(j.target), state: state(j.state), started: num(j.started), ended: num(j.ended), step: current(j), why: "", href: "/smo/deploy" };
  });
}
export function fromO1(jobs: AgentJob[]): RunJob[] {
  return jobs.map((j) => ({ key: `o1:${j.id}`, verb: verbOf(j.action), what: `O1 for ${j.ran || "a RAN"}`, domain: "", server: "", state: state(j.state),
    started: num(j.started), ended: num(j.ended), step: current(j), why: "", href: "/smo/o1/setup" }));
}

/** the running ones first, the longest running first; then those that ended, the latest first */
export function ordered(jobs: RunJob[]): RunJob[] {
  return [...jobs].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)) || (isRunning(a) ? (a.started ?? 0) - (b.started ?? 0) : (b.ended ?? 0) - (a.ended ?? 0)));
}

/** what the bar shows: every running job, and each that ended while this page watched it, for `keepS` after (operator:
 *  10 s). `seen` remembers across reads: when a job was first seen running, when first seen ended (this browser's clock,
 *  so an agent's clock that is off does not hide or keep it). */
export type Seen = Map<string, { ran: boolean; endedAt?: number }>;
export function shown(jobs: RunJob[], seen: Seen, now: number, keepS = 10): RunJob[] {
  const out: RunJob[] = [];
  for (const j of jobs) {
    const s = seen.get(j.key) ?? { ran: false };
    if (isRunning(j)) { s.ran = true; s.endedAt = undefined; }
    else if (s.ran && s.endedAt == null) s.endedAt = now;
    seen.set(j.key, s);
    if (isRunning(j) || (s.endedAt != null && now - s.endedAt < keepS)) out.push(j);
  }
  return ordered(out);
}

/** how long it has run: 0:42, 12:05, 1:02:09 */
export function elapsed(s: number) {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
}

/** a job's second line: where, and the step it is on (or how it ended) */
export function detailOf(j: RunJob) {
  const end = j.state === "ok" ? "Done" : j.state === "cancelled" ? "Cancelled" : j.state === "failed" ? (j.why ? `Failed: ${j.why}` : "Failed") : "";
  return [j.domain, j.server ? `on ${j.server}` : "", isRunning(j) ? (j.state === "queued" ? "waiting to start" : j.step) : end].filter(Boolean).join(", ");
}
