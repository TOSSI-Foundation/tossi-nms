// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI O1: the shapes the O1 integration agent answers, and the plain-words helpers the pages share (no React, no fetch: unit-tested in
// model.test.ts). The routes themselves are in api.ts. The shapes follow o1-agent/o1_agent/api.py, engine.py (status, job), hops.py (a
// check along the data path) and preflight.py (the check before a deploy).

/** idle: nothing deployed · deploying · healthy · degraded: it was healthy and a check fails now · failing: the first deploy did not get there */
export type Phase = "idle" | "deploying" | "healthy" | "degraded" | "failing";
export type HopId = "ran" | "pod" | "adapter" | "mount" | "cm" | "fm" | "pm";
export type HopState = "ok" | "warn" | "problem" | "unknown" | "skipped";
/** who fixes a broken link: the agent itself, the RAN's operator, the SMO's, or an admin of this NMS */
export type Who = "agent" | "ran" | "smo" | "admin" | "";

/** The agent's answer to "what does a RAN need": shown beside the add form. */
export type O1Config = {
  images: { adapter: string; netconf: string };
  namespace: string;
  pm_example: string;
  pm_help: string;
  needs: string[];
  /** the agent can fill "add a RAN" in by itself (it knows the RAN deploy agent) */
  discover?: boolean;
};

/** A gNB the agent found through the RAN deploy agent, as a ready "add a RAN" form (GET /discover). */
export type Found = {
  name: string;
  server: string;
  stack: string;
  pod: string;
  node_ip: string;
  ws_host: string;
  ws_port: number;
  netconf_node_port: number | null;
  pm_target: string;
  ws_in_cluster: boolean;
  /** it can be added now; else `added_as` (already connected) or `why` (the O1 pod cannot reach it) says why not */
  usable: boolean;
  added_as: string;
  why: string;
};
export type Discovery = { available: boolean; why: string; rans: Found[]; pm: { url: string; rapp: string } | null };

/** A RAN as the agent lists it. The RAN cluster's kubeconfig is never in an answer: the page can only say that one is set. */
export type Ran = {
  name: string;
  node_ip: string;
  ws_host: string;
  ws_port: number;
  pm_target?: string;
  netconf_node_port: number;
  /** found by the agent: the RAN cluster's name at the RAN deploy agent, and the stack */
  server?: string;
  stack?: string;
  ws_in_cluster?: boolean;
  created?: number;
  phase?: Phase;
  reason?: string;
  since?: number | null;
};

export type Hop = { id: HopId; title: string; state: HopState; found: string; expected: string; evidence: string; note: string; cause: string; fix: string; who: Who };
export type RanEvent = { t: number; kind: "info" | "problem"; text: string };
export type Attempt = { n: number; ok: boolean; problem: { id: string; title: string; found: string; cause: string; fix: string; who: Who } | null };

export type Status = {
  ran: Ran;
  phase: Phase;
  since: number | null;
  reason: string;
  fix: string;
  healthy_once: boolean;
  attempts: Attempt[];
  hops: Hop[];
  hops_at: number | null;
  first_problem: HopId | null;
  events: RanEvent[];
  job: string | null;
  images: { adapter: string; netconf: string };
};

/** What a deploy needs of a RAN, found against needed (POST .../check; changes nothing). */
export type CheckItem = { id: string; title: string; state: "ok" | "warn" | "problem"; found: string; expected: string; fix: string };
export type CheckReport = { ok: boolean; blockers: string[]; checks: CheckItem[] };

export type StepState = "done" | "current" | "todo" | "failed";
export type Job = {
  id: string;
  action: "deploy" | "stop";
  ran: string;
  user: string;
  state: "running" | "ok" | "failed" | "cancelled";
  rc: number | null;
  started: number;
  ended: number | null;
  steps: { label: string; state: StepState }[];
  log?: string;
  offset?: number;
};

export type StopPreview = { ok: boolean; would_remove: string[]; note: string };
export type PmResult = { ran: Ran; applied: { status: number; ok: boolean; detail: string } | null };

// ---- what the pages say --------------------------------------------------------------------------------------------

/** The links of the data path, in order: the first broken one is the one to fix. */
export const HOP_ORDER: HopId[] = ["ran", "pod", "adapter", "mount", "cm", "fm", "pm"];

export const HOP_SHORT: Record<HopId, string> = { ran: "gNB", pod: "Pod", adapter: "Adapter", mount: "SDNC", cm: "CM", fm: "FM", pm: "PM" };

export type Tone = "ok" | "warn" | "danger" | "info" | "idle";

export const HOP_TONE: Record<HopState, Tone> = { ok: "ok", warn: "warn", problem: "danger", unknown: "idle", skipped: "idle" };
export const HOP_TEXT: Record<HopState, string> = {
  ok: "Working",
  warn: "Works, with a warning",
  problem: "Broken",
  unknown: "Cannot see it",
  skipped: "Not looked at: an earlier link is broken",
};

export const PHASE_TONE: Record<Phase, Tone> = { idle: "idle", deploying: "info", healthy: "ok", degraded: "warn", failing: "danger" };
export const PHASE_TEXT: Record<Phase, string> = {
  idle: "Not connected",
  deploying: "Connecting",
  healthy: "Connected, every check passes",
  degraded: "Connected, a check fails now",
  failing: "Not connected: the first deploy failed",
};

export const WHO_TEXT: Record<Exclude<Who, "">, string> = {
  agent: "The agent fixes this itself",
  ran: "The RAN's operator fixes this",
  smo: "The SMO's operator fixes this",
  admin: "An admin of this NMS fixes this",
};

export function whoText(w: Who | undefined): string {
  return w ? WHO_TEXT[w] : "";
}

/** The first link that is broken, in the agent's order (it says so too: `first_problem`); skipped links are only fallout. */
export function firstProblem(hops: Hop[] | undefined): Hop | null {
  const order = (h: Hop) => HOP_ORDER.indexOf(h.id);
  return [...(hops ?? [])].sort((a, b) => order(a) - order(b)).find((h) => h.state === "problem") ?? null;
}

/** The links, in the order of the data path, whatever order the agent listed them in. */
export function orderHops(hops: Hop[] | undefined): Hop[] {
  return [...(hops ?? [])].sort((a, b) => HOP_ORDER.indexOf(a.id) - HOP_ORDER.indexOf(b.id));
}

/** "3 of 7 links work" for the overview line of a RAN. */
export function hopCounts(hops: Hop[] | undefined): { ok: number; total: number; problems: number; unknown: number } {
  const l = hops ?? [];
  return { ok: l.filter((h) => h.state === "ok" || h.state === "warn").length, total: l.length, problems: l.filter((h) => h.state === "problem").length, unknown: l.filter((h) => h.state === "unknown").length };
}

export function since(t: number | null | undefined, now = Date.now() / 1000): string {
  if (!t) return "—";
  const s = Math.max(0, Math.round(now - t));
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

/** A RAN can be removed from the list only when nothing of it is deployed (the agent says "stop the RAN first" otherwise). */
export function canForget(phase: Phase | undefined): boolean {
  return phase === "idle" || phase === "failing";
}

/** What the page tells the admin before the deep verify: it is a change, not a look. */
export const VERIFY_WARNING =
  "The deep verify writes a slice policy value (RRMPolicyRatio) through SDNC to the live gNB, waits for the gNB to acknowledge it, and puts the old value back. " +
  "If the agent or the connection stops in between, the gNB is left with the test value. Run it only when a short change of that value on the RAN is acceptable.";

export const STOP_NOTE = "The RAN itself is not touched: the gNB keeps running.";

// ---- the add / edit form --------------------------------------------------------------------------------------------

export type RanForm = {
  name: string;
  node_ip: string;
  ws_host: string;
  ws_port: string;
  pm_target: string;
  netconf_node_port: string;
  /** the RAN cluster's kubeconfig, pasted. It is sent once, on adding, and is never read back. Not needed for a RAN the agent found. */
  kubeconfig: string;
  /** a RAN the agent found: its cluster as the RAN deploy agent names it (that agent makes the access), its stack, and whether the
   * gNB's remote control is inside the RAN's cluster (a pod IP) */
  server: string;
  stack: string;
  ws_in_cluster: boolean;
};

export const EMPTY_FORM: RanForm = { name: "", node_ip: "", ws_host: "", ws_port: "8001", pm_target: "", netconf_node_port: "", kubeconfig: "", server: "", stack: "", ws_in_cluster: false };

/** A found gNB as the add form, every field filled in. */
export function formOfFound(g: Found): RanForm {
  return {
    name: g.name, node_ip: g.node_ip, ws_host: g.ws_host, ws_port: String(g.ws_port), pm_target: g.pm_target,
    netconf_node_port: g.netconf_node_port ? String(g.netconf_node_port) : "", kubeconfig: "", server: g.server, stack: g.stack, ws_in_cluster: g.ws_in_cluster,
  };
}

export const NAME_RE = /^[a-z][a-z0-9-]{1,30}$/;
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PM_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/%-]*)?$/;

const isIp = (v: string): boolean => {
  const m = IP_RE.exec(v.trim());
  return !!m && m.slice(1).every((g) => Number(g) <= 255);
};

/** The form's mistakes in the agent's own words (it checks again): [] when the agent may be asked. `adding`: the kubeconfig is needed. */
export function validateRan(f: RanForm, adding: boolean): string[] {
  const out: string[] = [];
  if (adding && !NAME_RE.test(f.name)) out.push("The name: 2 to 31 characters, lower-case letters, digits and dashes, starting with a letter.");
  if (!isIp(f.node_ip)) out.push("The node's IP: an IPv4 address (the address SDNC reaches the RAN by).");
  if (!isIp(f.ws_host)) out.push("The gNB's address: an IPv4 address.");
  const p = Number(f.ws_port || 8001);
  if (!Number.isInteger(p) || p < 1 || p > 65535) out.push("The gNB's WebSocket port: 1 to 65535.");
  if (f.pm_target.trim() && !PM_RE.test(f.pm_target.trim())) out.push("The PM consumer: an http(s) address without a login, for example http://192.0.2.50:8080/pm.");
  if (f.netconf_node_port.trim()) {
    const n = Number(f.netconf_node_port);
    if (!Number.isInteger(n) || n < 30000 || n > 32767) out.push("The NETCONF NodePort: 30000 to 32767.");
  }
  if (adding && !f.server && !f.kubeconfig.trim()) out.push("The RAN cluster's kubeconfig is needed (what tools/onboard-ran.sh prints), or pick a RAN the agent found.");
  if (adding && f.kubeconfig.trim() && !/^\s*(apiVersion|kind|clusters)\s*:/m.test(f.kubeconfig)) out.push("That does not look like a kubeconfig.");
  return out;
}

/** The body for POST /rans (add) or PUT /rans/<name> (edit: no name, no kubeconfig, no port: the agent keeps them). */
export function ranBody(f: RanForm, adding: boolean): Record<string, unknown> {
  const b: Record<string, unknown> = { node_ip: f.node_ip.trim(), ws_host: f.ws_host.trim(), ws_port: Number(f.ws_port || 8001), pm_target: f.pm_target.trim() };
  if (adding) {
    b.name = f.name.trim();
    if (f.server && !f.kubeconfig.trim()) {
      // found by the agent: the RAN deploy agent makes the access to that cluster, nothing is pasted
      b.server = f.server;
      if (f.stack) b.stack = f.stack;
      b.ws_in_cluster = f.ws_in_cluster;
    } else b.kubeconfig = f.kubeconfig;
    if (f.netconf_node_port.trim()) b.netconf_node_port = Number(f.netconf_node_port);
  }
  return b;
}

export function formOf(r: Ran): RanForm {
  return { name: r.name, node_ip: r.node_ip, ws_host: r.ws_host, ws_port: String(r.ws_port), pm_target: r.pm_target ?? "", netconf_node_port: String(r.netconf_node_port), kubeconfig: "", server: r.server ?? "", stack: r.stack ?? "", ws_in_cluster: !!r.ws_in_cluster };
}

/** A job's log arrives in pieces (from the offset the agent last gave): the first read is all of it, every later one what is new. */
export function mergeJob(prev: Job | undefined, next: Job): Job {
  if (!prev || prev.id !== next.id || (next.offset ?? 0) < (prev.offset ?? 0)) return { ...next, log: next.log ?? "" };
  return { ...next, log: (prev.log ?? "") + (next.log ?? "") };
}
