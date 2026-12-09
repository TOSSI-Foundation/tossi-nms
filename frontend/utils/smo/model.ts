// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI SMO: the shapes the SMO deploy agent answers, and the plain-words helpers the pages share (no React, no fetch:
// unit-tested in model.test.ts). The routes themselves are in api.ts.

export type Flavour = {
  name: string;
  title: string;
  desc: string;
  includes: string[];
  leaves_out: string[];
  heavy?: boolean;
  note?: string;
};
export type Needs = { cpu: number; mem_gb: number; disk_gb: number; k8s: string; helm_min: string; helm_max: string };

export type Check = { name: string; need: string; found: string; ok: boolean; fix?: string };
export type Verdict = "ready" | "prepare" | "incompatible";
/** what a server's cluster already runs, and what the SMO would add to it (read by the agent, nothing is changed) */
export type ClusterFacts = {
  exists: boolean;
  nodes?: number;
  ready?: number;
  cpu?: number;
  mem_gb?: number;
  free_cpu?: number;
  free_mem_gb?: number;
  other_namespaces?: string[];
  other_pods?: number;
  shared?: boolean;
  adds?: string[];
  leaves?: string;
};
export type Report = {
  flavour: string;
  target: string;
  t: number;
  verdict: Verdict;
  cluster?: ClusterFacts;
  checks: Check[];
  problems: { level: "block" | "warn"; text: string; fix?: string }[];
  prepare: string[];
};

export type PodState = "running" | "pending" | "failed" | "completed";
export type Pod = { name: string; ready: string; state: PodState; restarts: number };
export type Namespace = { name: string; pods: Pod[] };
/** idle: nothing there · deploying · healthy · partial: up with problems, the operator chooses · degraded: a pod is down
 *  (it was healthy, or the operator kept it as it is) · failing: the attempts are used up and little of it is up */
export type Phase = "idle" | "deploying" | "healthy" | "partial" | "degraded" | "failing";
/** a failed pod, with what it means (`hint`) and whether a reinstall could fix it */
export type Problem = { name: string; namespace?: string; why: string; hint?: string; reinstall_helps?: boolean; image?: string };
/** a component: the pods that are copies of one thing, and how many are up */
export type Component = { name: string; namespace: string; up: number; total: number; state: "running" | "starting" | "failed" };
export type Links = {
  node_ip: string;
  /** every address of the server: a NodePort answers on all of them */
  host_ips?: string[];
  links: { label: string; url: string; service: string; namespace: string }[];
  other: { service: string; namespace: string; port: number; node_port: number }[];
};
export type Status = {
  target: string;
  deployed: boolean;
  /** a deploy job is installing it now: the pods that exist so far */
  deploying?: boolean;
  /** a stop runs (the phase stays "deploying" inside the agent so nothing else starts; Q162) */
  stopping?: boolean;
  flavour?: string;
  /** the components the SMO was deployed with (its choice), as the agent keeps it */
  selection?: Record<string, boolean>;
  since?: number;
  namespaces: Namespace[];
  phase?: Phase;
  cycle?: number;
  max_cycles?: number;
  reason?: string;
  accepted?: boolean;
  can_accept?: boolean;
  problems?: Problem[];
  components?: Component[];
  links?: Links;
};
/** default: preselected (the recommended SMO); in_default_flavour: what smo-install's own default flavour has (the Full SMO) */
export type Choice = { key: string; name: string; default: boolean; in_default_flavour?: boolean };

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

export const NAMESPACES = ["onap", "nonrtric", "smo"] as const;

/** "5 of 7 pods running" for a namespace's pods (and how many are not). */
export function podCounts(pods: Pod[]): { total: number; running: number; failed: number; pending: number } {
  const running = pods.filter((p) => p.state === "running" || p.state === "completed").length;
  const failed = pods.filter((p) => p.state === "failed").length;
  return { total: pods.length, running, failed, pending: pods.length - running - failed };
}

export type Health = "none" | "starting" | "ok" | "partial" | "degraded" | "failing";

/** The SMO as a whole: nothing there, still coming up, every pod up, up with problems, a pod down, or failing. The agent's
 *  own phase says it when it has one; the pods say it for an agent that does not. */
export function healthOf(s: Status | undefined): Health {
  // an install in progress is never judged: while the old SMO is taken apart, or the new one comes up, pods that are down are
  // expected (the agent judges only after the install has ended)
  if (s?.phase === "deploying" || s?.deploying) return "starting";
  if (s?.phase === "partial") return "partial";
  if (s?.phase === "degraded") return "degraded";
  if (s?.phase === "failing") return "failing";
  const pods = (s?.namespaces ?? []).flatMap((n) => n.pods);
  if (!s || (!s.deployed && !s.deploying)) return "none";
  const c = podCounts(pods);
  if (c.failed) return "failing";
  if (s.deploying || c.pending || !c.total) return "starting";
  return "ok";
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

/** "76 of 78 components up" */
export function upText(components: Component[] | undefined): string {
  const c = components ?? [];
  return `${c.filter((x) => x.state === "running").length} of ${c.length} components up`;
}

// ---- what may be chosen (the same rules as the agent's components.py, so a bad choice is said at once; the agent decides) --

/** The choice as a full {key: on}: what is not named keeps the preselected value. */
export function selection(choices: Choice[], given: Record<string, boolean> = {}): Record<string, boolean> {
  return { ...Object.fromEntries(choices.map((c) => [c.key, c.default])), ...given };
}

/** What makes a choice impossible, in words. */
export function ruleProblems(choices: Choice[], sel: Record<string, boolean>): string[] {
  const name = (k: string) => choices.find((c) => c.key === k)?.name ?? k;
  const bad: string[] = [];
  if (!choices.some((c) => !["common", "teiv", "onap"].includes(c.key) && sel[c.key])) bad.push("Choose at least one Non-RT RIC component.");
  if (sel.servicemanager && !(sel.kong && sel.capif)) bad.push("Service Manager needs Kong and CAPIF Core (the install stops without them).");
  // RANPM's data collector and producers use MinIO, one of the common services
  if (sel.ranpm && !sel.common) bad.push("RANPM needs the common services (its components use MinIO).");
  if (!sel.onap) for (const k of ["dme", "ranpm", "topology", "common", "teiv"]) if (sel[k]) bad.push(`Without the ONAP components, ${name(k)} must be off too (the standalone flavour turns them off together).`);
  return bad;
}

/** A link to a dashboard of the SMO, on the address the operator reached this page by when that is one of the server's addresses
 *  (a NodePort answers on all of them: a laptop on a VPN cannot reach the cluster's LAN address). */
export const hereLink = (url: string, hostIps: string[] | undefined): string => linkUrl(url, hostIps, typeof window === "undefined" ? "" : window.location.hostname);

export function linkUrl(url: string, hostIps: string[] | undefined, here: string): string {
  try {
    const u = new URL(url);
    if (here && hostIps?.includes(here)) u.hostname = here;
    return u.toString();
  } catch {
    return url;
  }
}

/** The Full SMO: what smo-install's own default flavour installs (the agent says it as in_default_flavour). */
export function fullSelection(choices: Choice[]): Record<string, boolean> {
  return Object.fromEntries(choices.map((c) => [c.key, c.in_default_flavour ?? c.default]));
}

/** Which of the two named choices a selection is, or neither. */
export function whichChoice(choices: Choice[], sel: Record<string, boolean>): "recommended" | "full" | "own" {
  if (choices.every((c) => sel[c.key] === c.default)) return "recommended";
  const full = fullSelection(choices);
  return choices.every((c) => sel[c.key] === full[c.key]) ? "full" : "own";
}

// ---- the servers the SMO can go on ---------------------------------------------------------------------------------------------------

/** ours: an SMO this agent installed there · has-smo: one it did not · has-ran: the server runs the RAN (the SMO and the RIC never go on a
 *  RAN server) · shared: a cluster that runs other things · cluster: one with nothing else on it · empty: no Kubernetes (the deploy can
 *  install it) · has-parts: Kubernetes parts but no cluster · no-sudo · unreachable */
export type ServerKind = "ours" | "has-smo" | "has-ran" | "shared" | "cluster" | "empty" | "has-parts" | "no-sudo" | "unreachable";

/** What a RAN server is for the SMO, said whenever a server of that kind is shown: there is no way round it. */
export const RAN_RULE = "A RAN server is allowed: it shares its CPU and memory with the RIC and the SMO.";
export type ServerLook = {
  name: string;
  address?: string;
  host?: boolean;
  kind: ServerKind;
  /** the SMO can go here (every check that cannot be fixed by the deploy passes) */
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
export type Targets = { targets: string[]; selected: string; servers?: { name: string; address?: string; host?: boolean }[] };

/** "host" is the server the agent runs on */
export const serverLabel = (name: string): string => (name === "host" ? "this server" : name);

export type BadgeTone = "ok" | "info" | "warn" | "danger" | "idle";
/** The one line a server card leads with: what kind of server it is for the SMO, in the order of what matters. */
export function serverBadge(s: ServerLook): { text: string; tone: BadgeTone } {
  switch (s.kind) {
    case "ours":
      return { text: "SMO installed here", tone: "ok" };
    case "unreachable":
      return { text: "Cannot be reached", tone: "danger" };
    case "no-sudo":
      return { text: "Needs passwordless sudo", tone: "danger" };
    case "has-ran":
      return { text: "Shares with the RAN", tone: "warn" };
    case "has-smo":
      return { text: "Has an SMO already", tone: "danger" };
    case "has-parts":
      return { text: "Kubernetes parts, no cluster", tone: "danger" };
  }
  if (!s.fits) return { text: "Cannot hold the SMO", tone: "danger" };
  // it can run here, with a condition (fewer CPUs, less disk than asked ...): yellow, the condition on the card (operator 2026-11-27)
  if ((s.warns ?? []).length > 0) return { text: "Can run, with a condition", tone: "warn" };
  if (s.kind === "empty") return { text: "Recommended: a dedicated server; the agent installs Kubernetes", tone: "ok" };
  if (s.kind === "cluster") return { text: "Recommended: a cluster with nothing else on it", tone: "ok" };
  return { text: "Shared cluster: allowed, and checked", tone: "warn" };
}

/** What the page tells before the SMO goes on a cluster that already runs other things: what is shared, what is added, what is left alone. */
export function sharedNotice(s: ServerLook | undefined): { title: string; lines: string[] } | null {
  const c = s?.facts?.cluster;
  // only where the SMO can go: on a server that has an SMO already, or cannot hold it, "it would share it" would be untrue
  if (!s || !c?.exists || !c.shared || !s.fits || s.kind === "has-smo" || s.kind === "has-ran" || s.kind === "ours") return null;
  const ns = c.other_namespaces ?? [];
  return {
    title: `This cluster already runs ${c.other_pods ?? 0} other pod${c.other_pods === 1 ? "" : "s"} (${ns.slice(0, 5).join(", ")}${ns.length > 5 ? ", …" : ""}). The SMO would share it.`,
    lines: [
      ...(c.adds ?? []).map((a) => `Adds: ${a}`),
      `Leaves alone: ${c.leaves ?? "everything else"}`,
      "If this cluster goes down, so do the things on it and the SMO together. A server of its own avoids that.",
    ],
  };
}

/** The servers in the order the page shows them: the recommended ones first, then those that fit, then the rest; this server before another. */
export function orderServers(list: ServerLook[]): ServerLook[] {
  const rank = (s: ServerLook) => (s.recommended ? 0 : s.fits ? 1 : s.kind === "ours" ? 2 : s.kind === "has-ran" ? 4 : 3);
  return [...list].sort((a, b) => rank(a) - rank(b) || Number(!!b.host) - Number(!!a.host) || a.name.localeCompare(b.name));
}

// ---- the ops agent's autonomy ---------------------------------------------------------------------------------------------------------

const AUTONOMY_ORDER = ["L0", "L1", "L2", "L3"];
/**
 * What choosing `chosen` would do to the level the agent has now. Choosing a level only selects it: nothing is sent until the operator
 * applies it. "raise" gives the agent more freedom to change the SMO (it asks once more before it is applied); "lower" gives it less;
 * "same" is no change at all.
 */
export function autonomyMove(current: string, chosen: string | null): "same" | "raise" | "lower" {
  if (chosen === null || chosen === current) return "same";
  return AUTONOMY_ORDER.indexOf(chosen) > AUTONOMY_ORDER.indexOf(current) ? "raise" : "lower";
}
