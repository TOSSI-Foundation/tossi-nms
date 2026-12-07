"use client";

// The platform parts this NMS governs (operator 2026-12-07: "the agents are part of the NMS: it controls them fully, and
// if one is down the NMS redeploys it"): TOSSI Agents, metrics, the learning memory and the host deploy agents, each with
// its state, installed or redeployed alone by the core deploy agent (GET /api/deploy/platform, POST .../platform/step).
import { useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

/** a step's state from the deploy agent's plan: "done" is in place as the release has it; "will-run" is not installed,
 *  or differs from the release (an update) */
export type PlatformStep = { step: string; title?: string; status: string; detail?: string };
export type PlatformJob = { state: "running" | "done" | "failed"; action: "install" | "redeploy"; why?: string; at?: number };
export type Platform = { installed: boolean; why?: string; steps: PlatformStep[]; jobs: Record<string, PlatformJob> };
export type PlatformAction = PlatformJob["action"];

/** each part by its name on the pages */
export const PART: Record<string, string> = {
  agents: "TOSSI Agents", monitoring: "Metrics", learning: "Learning memory", "agent-control": "Agent Control",
  "ran-agent": "TOSSI RAN deploy agent", "ran-services": "TOSSI RAN services", "smo-agent": "SMO deploy agent",
  "smo-ops-agent": "SMO ops agent", "ric-agent": "NRT RIC deploy agent", "o1-agent": "O1 agent",
};

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: { Authorization: "Bearer " + token(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false)
    throw new Error(res.status === 503 ? "The core deploy agent is not connected to this NMS" : j.why || j.error || `The deploy agent answered ${res.status}.`);
  return j as T;
}

const running = (p?: Platform) => Object.values(p?.jobs ?? {}).some((j) => j.state === "running");

/** the parts and their jobs: every 4 s while one installs, else every 30 s (the deploy agent runs every check for it) */
export const usePlatform = (enabled = true) =>
  useQuery({
    queryKey: ["deploy", "platform"],
    queryFn: () => call<Platform>("GET", "/api/deploy/platform"),
    refetchInterval: (q) => (running(q.state.data) ? 4000 : 30_000),
    retry: false,
    enabled,
  });

/** install (when not in place) or redeploy (even when it is) one part; the job is followed through usePlatform */
export const platformStep = (step: string, action: PlatformAction) =>
  call<{ ok: boolean; said?: string }>("POST", "/api/deploy/platform/step", { step, action });

/** the word for a part's state, its job first */
export function partState(s: PlatformStep | undefined, j: PlatformJob | undefined): { word: string; tone: "ok" | "warn" | "danger" | "idle" } {
  if (j?.state === "running") return { word: j.action === "redeploy" ? "Redeploying…" : "Installing…", tone: "warn" };
  if (j?.state === "failed") return { word: `${j.action === "redeploy" ? "Redeploy" : "Install"} failed`, tone: "danger" };
  if (!s) return { word: "Unknown", tone: "idle" };
  if (s.status === "done") return { word: "Installed", tone: "ok" };
  if (s.status === "will-run") return { word: "Not installed or out of date", tone: "warn" };
  return { word: s.status.replace(/-/g, " "), tone: "idle" };
}
