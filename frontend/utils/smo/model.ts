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
export type Report = {
  flavour: string;
  target: string;
  t: number;
  verdict: Verdict;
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
  flavour?: string;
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
  action: "check" | "deploy" | "stop" | "reinstall";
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
