// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The platform parts this NMS governs (operator 2026-12-07: "the agents are part of the NMS: it controls them fully, and
// if one is down the NMS redeploys it"): TOSSI Agents, metrics, the learning memory and the host deploy agents, each with
// its state, installed or redeployed alone by the core deploy agent (GET /api/deploy/platform, POST .../platform/step).
import { useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

/** a step's state from the deploy agent's plan: "done" is in place as the release has it; "will-run" is not installed,
 *  or differs from the release (an update) */
export type PlatformStep = { step: string; title?: string; status: string; detail?: string; expires?: number };
export type PlatformJob = { state: "running" | "done" | "failed"; action: "install" | "redeploy" | "remove" | "restart" | "stop" | "block" | "restore" | "test"; why?: string; at?: number };
export type Platform = { installed: boolean; why?: string; steps: PlatformStep[]; jobs: Record<string, PlatformJob> };
export type PlatformAction = PlatformJob["action"];

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: { Authorization: "Bearer " + token(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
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
export const platformStep = (step: string, action: PlatformAction | "fallback", more: object = {}, signal?: AbortSignal) =>
  call<{ ok: boolean; said?: string }>("POST", "/api/deploy/platform/step", { step, action, ...more }, signal);

export type AifRun = { id: string; action: string; state: "running" | "ok" | "failed"; started: number | null; ended: number | null; steps: { label: string; state: string }[]; agent?: string; by?: string };
export type AifCheck = { at: number; agent: string; tool?: string; tier: string; decision: "allow" | "deny"; failed: string };
export type AifAgent = { name: string; did: string; tiers: string[]; issued: number | null; expires: number | null; state?: string };
export type AifPod = { name: string; state: string; status: string; group: "service" | "fabric" | "chaincode"; memory?: number | null };
export type AifDetail = { fallback?: { minutes: number; since: number | null }; memory?: number | null; installed: boolean; gateway: string; containers: AifPod[]; agents: AifAgent[]; checks: AifCheck[]; runs: AifRun[] };

const NO_AIF: AifDetail = { installed: false, gateway: "", containers: [], agents: [], checks: [], runs: [] };

export const useAifDetail = (enabled: boolean, busy: boolean) =>
  useQuery({
    queryKey: ["deploy", "aif"],
    queryFn: () => call<Partial<AifDetail>>("GET", "/api/deploy/aif"),
    select: (d): AifDetail => ({ ...NO_AIF, ...d }),
    refetchInterval: (q) => (busy || q.state.data?.runs?.some((r) => r.state === "running") ? 4000 : 30_000),
    retry: false,
    enabled,
  });

export type AifAlarm = { key: string; severity: string; object: string; problem: string; since: number | null };
export const useAifAlarms = () => {
  const q = useQuery({
    queryKey: ["deploy", "aif", "alarms"],
    queryFn: () => call<{ alarms?: AifAlarm[] }>("GET", "/api/deploy/aif/alarms"),
    refetchInterval: 30_000,
    retry: false,
  });
  return !q.isError && Array.isArray(q.data?.alarms) ? q.data.alarms : [];
};

export const aifLog = (src: string, tail: number, brief = false) =>
  call<{ src: string; text: string }>("GET", `/api/deploy/aif/logs?src=${encodeURIComponent(src)}&tail=${tail}${brief ? "&brief=1" : ""}`);
