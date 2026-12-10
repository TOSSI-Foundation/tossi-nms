// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI SMO, Ops agent: the agent that watches the SMO after it is deployed and fixes it (smo-ops-agent/), reached through the
// NMS backend at /api/smo-ops/* (TOSSI_SMO_OPS_URL, with its token added there; the caller's NMS token is not passed on).
//   GET  status, notifications, incidents[?all=1], incidents/<id>, activity, learned, governance, llm
//   POST incidents/<id>/(approve|hold|reopen|revert|answer {choice: apply|skip|ask, note?}), governance {autonomy?, frozen?},
//        llm {provider, base_url, model, api_key?}, llm/test, llm/clear, scan                      (admins only)

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SmoError } from "./api";

export type Autonomy = "L0" | "L1" | "L2" | "L3";

export interface OpsStatus {
  gate: { may_act: boolean; why: string; deploy_phase: string; quiet: boolean };
  governance: { autonomy: Autonomy; label: string; frozen: boolean; levels: Record<Autonomy, string> };
  model: { configured: boolean; source: string; breaker_open: boolean; provider?: string; base_url?: string; model?: string; key_set?: boolean; key_hint?: string };
  scan: { at: number; pods: number; counts: Record<string, number> };
  error: string;
  namespaces: string[];
  grace_s: number;
  incidents: { open: number; waiting_for_operator: number; held: number };
  learned: number;
}

export interface OpsOption { id: "apply" | "skip" | "ask"; label: string }
export interface OpsQuestion {
  text: string;
  verdict: string;
  quotes: string[];
  quotes_dropped: number;
  not_established: string;
  proposal: string;
  why: string;
  options: OpsOption[];
}
export interface OpsProposal { action: string; cls: string; label: string; why: string; note?: string; pod?: string }

export interface OpsNotification {
  id: string;
  kind: "notice" | "question" | "info";
  namespace: string;
  workload: string;
  cause: string;
  title: string;
  detail: string;
  note: string;
  /** seconds left when the server answered; null: it waits for the operator */
  countdown_s: number | null | undefined;
  waits_for_operator: boolean | undefined;
  question: OpsQuestion | null;
  opened: number;
}

export type IncidentStatus = "new" | "noticed" | "investigating" | "asked" | "info" | "verifying" | "resolved" | "held";
export interface OpsIncident {
  id: string;
  key: string;
  namespace: string;
  kind: string;
  workload: string;
  cause: string;
  status: IncidentStatus;
  known: boolean;
  source?: string;
  detail?: string;
  opened: number;
  closed?: number;
  attempts?: number;
  data?: boolean;
  healthy_pods?: number;
  can_revert?: boolean;
  proposal: OpsProposal | null;
  question: OpsQuestion | null;
  pods: string[];
  countdown_s?: number | null;
  waits_for_operator?: boolean;
  // only from /incidents/<id>
  log?: { at: number; who: string; text: string }[];
  investigation?: { summary?: string; verdict?: string; quotes_ok?: string[]; quotes_bad?: string[]; not_established?: string; turns?: number; error?: string } | null;
  applied?: { did: string; detail: string } | null;
}
export interface OpsActivity { at: number; who: string; what: string; incident?: string; key?: string }
export interface OpsLearned { cause: string; workload: string; namespace: string; action: string; ok: number; fail: number; since: number }

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

const READ_TIMEOUT_S = 15;

export async function opsApi<T = unknown>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/smo-ops${path}`, {
      method: body !== undefined ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      // a model test may take a long while; reads must not
      signal: body === undefined ? AbortSignal.timeout(READ_TIMEOUT_S * 1000) : undefined,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new SmoError(`The SMO ops agent did not answer in ${READ_TIMEOUT_S} s.`);
    throw new SmoError("The SMO ops agent cannot be reached.");
  }
  let raw = "";
  try {
    raw = await res.text();          // the time limit covers the whole answer, not only its start (live 12-10)
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new SmoError(`The SMO ops agent did not finish its answer in ${READ_TIMEOUT_S} s.`);
    throw new SmoError("The SMO ops agent's answer was cut off.");
  }
  let j: Record<string, unknown> = {};
  try {
    j = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new SmoError(`The SMO ops agent's answer was cut short or not JSON (${res.status}).`);
  }
  if (!res.ok) {
    const why = j.detail ?? j.why ?? j.error;
    throw new SmoError(typeof why === "string" && why ? why : `The SMO ops agent answered ${res.status}.`);
  }
  return j as T;
}

export const useOpsStatus = (ms = 5000) =>
  useQuery({ queryKey: ["smo-ops", "status"], queryFn: () => opsApi<OpsStatus>("/status"), retry: false, refetchInterval: ms });

export const useOpsNotifications = (ms = 5000) =>
  useQuery({ queryKey: ["smo-ops", "notifications"], queryFn: () => opsApi<OpsNotification[]>("/notifications"), retry: false, refetchInterval: ms });

export const useOpsIncidents = (all: boolean) =>
  useQuery({ queryKey: ["smo-ops", "incidents", all], queryFn: () => opsApi<OpsIncident[]>(`/incidents${all ? "?all=1" : ""}`), retry: false, refetchInterval: 10_000 });

export const useOpsIncident = (id: string | null) =>
  useQuery({ queryKey: ["smo-ops", "incident", id], queryFn: () => opsApi<OpsIncident>(`/incidents/${encodeURIComponent(id as string)}`), enabled: !!id, retry: false, refetchInterval: 5000 });

export const useOpsActivity = () =>
  useQuery({ queryKey: ["smo-ops", "activity"], queryFn: () => opsApi<OpsActivity[]>("/activity"), retry: false, refetchInterval: 15_000 });

export const useOpsLearned = () =>
  useQuery({ queryKey: ["smo-ops", "learned"], queryFn: () => opsApi<OpsLearned[]>("/learned"), retry: false, refetchInterval: 30_000 });

/** Reload every ops query now (after an answer, a new autonomy level, a new model). */
export function useOpsRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["smo-ops"] });
}

/** What is left of a notice's countdown now: the server's seconds minus what has passed since it answered. */
export const secondsLeft = (n: Pick<OpsNotification, "countdown_s">, answeredAt: number, now: number): number | null =>
  typeof n.countdown_s === "number" ? Math.max(0, Math.round(n.countdown_s - (now - answeredAt) / 1000)) : null;

export const AUTONOMY_NAME: Record<Autonomy, string> = { L0: "Advisory", L1: "Assisted", L2: "Supervised", L3: "Conditional" };
