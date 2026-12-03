// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The network builder's plan (Q104): checked and started on the core deploy agent (/api/deploy/plan*, deploy_agent/plan.py).
import { useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

export type Plan = {
  core: { server: string; answers: Record<string, unknown> | null; mcx?: boolean; senf?: boolean };
  ran: { server: string; stack: string };
  ric?: { server: string; a1_from?: string; e2?: { stack: string; server: string }[] };
  smo?: { server: string; unms?: boolean; unms_password?: string; unms_aif?: boolean; components?: Record<string, unknown>; a1?: string[] };
  xapps: string[];
  install_kubernetes?: boolean;
};
export type PlanStep = { id: string; title: string; part?: string; state?: string; said?: string; started?: number; ended?: number };
/** a server and what the plan places on it: ok (>= recommended), low (runs, may be slow), no (cannot run), unknown */
export type Fit = { server: string; parts: string[]; level: "ok" | "low" | "no" | "unknown"; says: string; estimate: boolean;
  facts: { cpus: number; mem_gb: number; disk_free_gb: number } | null; min: number[]; rec: number[] };
export type PlanJob = { id: string; kind?: string; of?: string; state: string; started: number; ended: number | null; lines: string[]; steps: PlanStep[]; plan: Plan };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/deploy${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + token(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 503) throw new Error("The core deploy agent is not connected: it runs the plan.");
  if (!res.ok && !(res.status === 400 && Array.isArray(j.problems))) throw new Error(j.why || j.detail || `The core deploy agent answered ${res.status}.`);
  return j as T;
}

export const checkPlan = (plan: Plan) => call<{ ok: boolean; problems: string[]; steps: PlanStep[]; fit?: Fit[] }>("/plan/check", { plan });

export async function startPlan(plan: Plan) {
  const r = await call<{ ok: boolean; problems?: string[]; why?: string; job?: PlanJob }>("/plan", { plan });
  if (!r.ok) throw new Error(r.problems?.join("; ") || r.why || "The plan was refused.");
  return r;
}

/** stop the running deploy and take down what it made so far (Q182): "cancel" = do it */
export async function cancelPlan() {
  const r = await call<{ ok: boolean; why?: string }>("/plan/cancel", { confirm: "cancel" });
  if (!r.ok) throw new Error(r.why || "The cancel was refused.");
  return r;
}

/** the last deploy taken down: {} = what would go, "destroy" = do it (each part by its own agent, Q143) */
export async function destroyPlan(confirm: "" | "destroy") {
  const r = await call<{ ok: boolean; why?: string; would_remove?: PlanStep[] }>("/plan/destroy", { confirm });
  if (!r.ok) throw new Error(r.why || "The destroy was refused.");
  return r;
}

export const usePlanJob = () =>
  useQuery({
    queryKey: ["deploy", "plan"],
    queryFn: () => call<{ job: PlanJob | null; destroy?: PlanStep[] }>("/plan"),
    retry: false,
    refetchInterval: (q) => (q.state.data?.job?.state === "running" ? 3000 : 30_000),
  });

/** an earlier plan job by its id (a deploy window's own log, Q154): read again while it runs */
export const usePlanJobById = (id: string | null) =>
  useQuery({
    queryKey: ["deploy", "plan", "job", id],
    queryFn: () => call<{ job: PlanJob }>(`/plan/jobs/${encodeURIComponent(id as string)}`),
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data?.job?.state === "running" ? 3000 : false),
  });
