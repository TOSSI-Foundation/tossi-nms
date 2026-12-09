// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI NRT RIC: the shapes the Near-RT RIC deploy agent answers, and the plain-words helpers the pages share (no React, no fetch:
// unit-tested in model.test.ts). The routes themselves are in api.ts. The shapes follow ric-agent/ric_agent/engine.py (status,
// survey, registration, job) and preflight.py (the check report).

export type Flavour = { name: string; title: string; desc: string; includes: string[]; heavy?: boolean };
export type Needs = { cpu: number; mem_gb: number; pods: number; disk_gb: number; k8s: string; helm_min: string; helm_max: string };
/** what the RIC exposes: its Kong (HTTP, TLS), the o1mediator's NETCONF port and the e2term's SCTP port */
export type Ports = { kong_http: number; kong_tls: number; o1_netconf: number; e2term_sctp: number };
export type Flavours = { flavours: Flavour[]; needs: Needs; ref: string; sha: string; ports: Ports; ingress_class: string };

export type Check = { name: string; need: string; found: string; ok: boolean; fixable?: boolean; advisory?: boolean; fix?: string };
export type Verdict = "ready" | "prepare" | "incompatible";
/** what a server's cluster already runs, and what the RIC would add to it and leave alone (read by the agent, nothing is changed) */
export type ClusterFacts = {
  exists: boolean;
  nodes?: number;
  ready?: number;
  cpu?: number;
  mem_gb?: number;
  free_cpu?: number;
  free_mem_gb?: number;
  pod_slots_free?: number;
  other_namespaces?: string[];
  other_pods?: number;
  shared?: boolean;
  adds?: string[];
  /** what the RIC shares with what is there (the Kong CRDs) */
  shares?: string;
  leaves?: string;
};
export type Report = {
  release: string;
  sha: string;
  target: string;
  t: number;
  verdict: Verdict;
  cluster?: ClusterFacts;
  /** the signals that say a RAN runs on the server (the RIC never goes on a RAN server): empty when none */
  ran?: string[];
  checks: Check[];
  problems: { level: "block" | "warn"; text: string; fix?: string }[];
  prepare: string[];
};

export type PodState = "running" | "pending" | "failed" | "completed";
export type Pod = { name: string; ready: string; state: PodState; restarts: number; why?: string };
export type Namespace = { name: string; pods: Pod[] };
/** idle: nothing there · deploying · healthy · partial: up with problems, the operator chooses · degraded: a pod is down
 *  (it was healthy, or the operator kept it as it is) · failing: the attempts are used up and little of it is up */
export type Phase = "idle" | "deploying" | "healthy" | "partial" | "degraded" | "failing";
/** a failed pod (or a route that does not answer), with what it means (`hint`) and whether a reinstall could fix it */
export type Problem = { name: string; namespace?: string; why: string; hint?: string; reinstall_helps?: boolean; image?: string };
/** a component: the pods that are copies of one thing, and how many are up */
export type Component = { name: string; namespace: string; up: number; total: number; state: "running" | "starting" | "failed" };

/** what the SMO deploy agent reads to put this RIC into the PMS configuration (GET /registration; one entry per server with a RIC) */
export type Registration = {
  name: string;
  target: string;
  phase: Phase;
  available: boolean;
  release: string;
  sha: string;
  cluster_uid: string;
  cluster_server: string;
  a1: { in_cluster_url: string; external_url: string; adapter_class: string };
  ports: Ports;
};
export type Registrations = { rics: Registration[] };

export type Status = {
  target: string;
  host?: boolean;
  address?: string;
  deployed: boolean;
  /** a deploy job is installing it now: the pods that exist so far */
  deploying?: boolean;
  /** a stop runs (the phase stays "deploying" inside the agent so nothing else starts; Q162) */
  stopping?: boolean;
  flavour?: string | null;
  since?: number;
  namespaces: Namespace[];
  phase?: Phase;
  cycle?: number;
  max_cycles?: number;
  reason?: string;
  healthy_once?: boolean;
  accepted?: boolean;
  can_accept?: boolean;
  problems?: Problem[];
  components?: Component[];
  release?: string;
  sha?: string;
  ports?: Ports;
  /** the A1 Mediator answered the agent's last look */
  a1_ok?: boolean;
  /** the SMO's address, as a setting of the agent (not used to reach anything yet) */
  smo_url?: string;
  registration?: Registration | null;
  /** nothing of this agent's is here, but a RIC somebody installed by hand is: its pods are listed, read only */
  foreign?: boolean;
};

export type StepState = "done" | "current" | "todo" | "failed";
export type Job = {
  id: string;
  action: string;          // check, deploy, stop, reinstall, and the agent's other jobs (UNMS, xApps, PMS sync...)
  flavour: string;
  target: string;
  user: string;
  state: "running" | "ok" | "failed" | "cancelled";
  rc: number | null;
  started: number;
  ended: number | null;
  steps: { label: string; state: StepState }[];
  log?: string;
  offset?: number;
};

// ---- what the pages say about what they read ----------------------------------------------------------------------

export const NAMESPACES = ["ricplt", "ricinfra", "ricxapp"] as const;

/** "5 of 7 pods running" for a namespace's pods (and how many are not). */
export function podCounts(pods: Pod[]): { total: number; running: number; failed: number; pending: number } {
  const running = pods.filter((p) => p.state === "running" || p.state === "completed").length;
  const failed = pods.filter((p) => p.state === "failed").length;
  return { total: pods.length, running, failed, pending: pods.length - running - failed };
}

export type Health = "none" | "starting" | "ok" | "partial" | "degraded" | "failing";

/** The RIC as a whole: nothing there, still coming up, every pod up and its routes answering, up with problems, a pod down, or
 *  failing. The agent's own phase says it. */
export function healthOf(s: Status | undefined): Health {
  // an install in progress is never judged: pods that are down are expected until the agent judges, after the install has ended
  if (s?.phase === "deploying" || s?.deploying) return "starting";
  if (s?.phase === "partial") return "partial";
  if (s?.phase === "degraded") return "degraded";
  if (s?.phase === "failing") return "failing";
  if (s?.phase === "healthy") return "ok";
  return "none";
}

/** The plain words for a prerequisite verdict. */
export const VERDICT_TEXT: Record<Verdict, string> = {
  ready: "Ready to deploy",
  prepare: "Ready after the agent prepares this server",
  incompatible: "Cannot deploy here",
};

/** How long ago, in the short form the pages use ("4 min"). */
export function since(t: number | undefined, now = Date.now() / 1000): string {
  if (!t) return "—";
  const s = Math.max(0, Math.round(now - t));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d`;
}

/** The components that are not up, worst first (failed, then starting). */
export function notUp(components: Component[] | undefined): Component[] {
  return (components ?? []).filter((c) => c.state !== "running").sort((a, b) => (a.state === b.state ? 0 : a.state === "failed" ? -1 : 1));
}

/** "13 of 15 components up" */
export function upText(components: Component[] | undefined): string {
  const c = components ?? [];
  return `${c.filter((x) => x.state === "running").length} of ${c.length} components up`;
}

/** The addresses of the RIC a person opens: its Kong on the server's address (the agent's registration has it), each route the
 *  agent itself checks to call the RIC healthy. Nothing before the RIC is registered. */
export function ricLinks(reg: Registration | null | undefined): { label: string; url: string; note: string }[] {
  const ext = reg?.a1?.external_url ?? "";
  const m = ext.match(/^(https?:\/\/[^/]+)/);
  if (!m) return [];
  const base = m[1];
  return [
    { label: "Application manager: ready", url: `${base}/appmgr/ric/v1/health/ready`, note: "answers 200 when the RIC's application manager is up" },
    { label: "A1 Mediator: health", url: `${base}/a1mediator/A1-P/v2/healthcheck`, note: "the A1 interface the SMO's Policy Management Service talks to" },
    { label: "A1 Mediator: policy types", url: `${base}/a1mediator/A1-P/v2/policytypes`, note: "the policy types the RIC offers (an empty list until an xApp or an operator adds one)" },
    { label: "E2 manager: health", url: `${base}/e2mgr/v1/health`, note: "answers 200 when the E2 manager is up" },
  ];
}

// ---- the servers the RIC can go on ---------------------------------------------------------------------------------------------------

/** ours: a RIC this agent installed there · has-ric: one it did not (or what is left of one) · has-ran: the server runs the RAN, and the
 *  RIC and the SMO never go on a RAN server · shared: a cluster that runs other things · cluster: one with nothing else on it · empty: no
 *  Kubernetes (the deploy can install it) · has-parts: Kubernetes parts but no cluster · no-sudo · unreachable */
export type ServerKind = "ours" | "has-ric" | "has-ran" | "shared" | "cluster" | "empty" | "has-parts" | "no-sudo" | "unreachable";
export type ServerLook = {
  name: string;
  address?: string;
  host?: boolean;
  kind: ServerKind;
  /** the RIC can go here (every check that cannot be fixed by the deploy passes) */
  fits: boolean;
  /** a server of its own (no Kubernetes, or a cluster with nothing else on it) that fits */
  recommended: boolean;
  summary: string;
  blocks: string[];
  warns?: string[];
  fixes?: string[];
  fix?: string;
  facts?: { kubernetes?: string; cpu?: string; memory?: string; phase?: string; cluster?: ClusterFacts };
  t?: number;
};
export type Servers = { servers: ServerLook[]; selected: string };
export type Targets = { targets: string[]; selected: string };

/** "host" is the server the agent runs on */
export const serverLabel = (name: string): string => (name === "host" ? "this server" : name);

/** What a RAN server is for the RIC, said whenever a server of that kind is shown: there is no way round it. */
export const RAN_RULE = "A RAN server is allowed: it shares its CPU and memory with the RIC and the SMO.";

/** The RIC and the SMO may share a server; only the RAN may not. */
export const isRanServer = (s: ServerLook | undefined): boolean => s?.kind === "has-ran";

export type BadgeTone = "ok" | "info" | "warn" | "danger" | "idle";
/** The one line a server card leads with: what kind of server it is for the RIC, in the order of what matters. */
export function serverBadge(s: ServerLook): { text: string; tone: BadgeTone } {
  switch (s.kind) {
    case "ours":
      return { text: "RIC installed here", tone: "ok" };
    case "unreachable":
      return { text: "Cannot be reached", tone: "danger" };
    case "no-sudo":
      return { text: "Needs passwordless sudo", tone: "danger" };
    case "has-ran":
      return { text: "Shares with the RAN", tone: "warn" };
    case "has-ric":
      return { text: "A RIC is already here", tone: "danger" };
    case "has-parts":
      return { text: "Kubernetes parts, no cluster", tone: "danger" };
  }
  if (!s.fits) return { text: "Cannot hold the RIC", tone: "danger" };
  // it can run here, with a condition (fewer CPUs, less disk than asked ...): yellow, the condition on the card (operator 2026-11-27)
  if ((s.warns ?? []).length > 0) return { text: "Can run, with a condition", tone: "warn" };
  if (s.kind === "empty") return { text: "Recommended: a dedicated server; the agent installs Kubernetes", tone: "ok" };
  if (s.kind === "cluster") return { text: "Recommended: a cluster with nothing else on it", tone: "ok" };
  return { text: "Shared cluster: allowed, and checked", tone: "warn" };
}

/** What the page tells before the RIC goes on a cluster that already runs other things: what is shared, what is added, what is left alone. */
export function sharedNotice(s: ServerLook | undefined): { title: string; lines: string[] } | null {
  const c = s?.facts?.cluster;
  // only where the RIC can go: on a server that has a RIC already, or cannot hold it, "it would share it" would be untrue
  if (!s || !c?.exists || !c.shared || !s.fits || s.kind === "has-ric" || s.kind === "has-ran" || s.kind === "ours") return null;
  const ns = c.other_namespaces ?? [];
  return {
    title: `This cluster already runs ${c.other_pods ?? 0} other pod${c.other_pods === 1 ? "" : "s"} (${ns.slice(0, 5).join(", ")}${ns.length > 5 ? ", …" : ""}). The RIC would share it.`,
    lines: [
      ...(c.adds ?? []).map((a) => `Adds: ${a}`),
      ...(c.shares ? [`Shares: ${c.shares}`] : []),
      `Leaves alone: ${c.leaves ?? "everything else"}`,
      "If this cluster goes down, so do the things on it and the RIC together. A server of its own avoids that.",
    ],
  };
}

/** The servers in the order the page shows them: the recommended ones first, then those that fit, then the rest; this server before another. */
export function orderServers(list: ServerLook[]): ServerLook[] {
  const rank = (s: ServerLook) => (s.recommended ? 0 : s.fits ? 1 : s.kind === "ours" ? 2 : s.kind === "has-ran" ? 4 : 3);
  return [...list].sort((a, b) => rank(a) - rank(b) || Number(!!b.host) - Number(!!a.host) || a.name.localeCompare(b.name));
}

/** The checks a person has to act on (not met and not set up by the deploy), then those the deploy sets up, then the rest. */
export function orderChecks(checks: Check[]): Check[] {
  const rank = (c: Check) => (c.ok ? 2 : c.fixable ? 1 : 0);
  return [...checks].sort((a, b) => rank(a) - rank(b));
}

// ---- the job's log, read in pieces ---------------------------------------------------------------------------------------------------

/** The job as read so far, with the log the agent sent from `offset` added to the log already held. The agent answers
 *  `{log, offset}`: the text from the offset asked for, and the length of the whole log; the next read asks from there. */
export function mergeJob(prev: Job | undefined, next: Job): Job {
  // a different job, or a log the agent has started again (it is shorter than what is held): what comes is all there is
  if (!prev || prev.id !== next.id || (next.offset ?? 0) < (prev.offset ?? 0)) return { ...next, log: next.log ?? "" };
  return { ...next, log: (prev.log ?? "") + (next.log ?? "") };
}
