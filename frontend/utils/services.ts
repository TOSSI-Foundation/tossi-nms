"use client";

// The TOSSI services and agents of this server, started and stopped through the core deploy agent's agent control
// (GET /api/deploy/agents, POST /api/deploy/agents/<name>/<verb>): installed with every NMS, no second root service.
// A start of what already runs changes nothing (the deploy agent checks); the deploy agent itself is never stopped.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

export type Service = { name: string; active: "active" | "inactive" | "failed" | "activating" | "deactivating"; enabled: string; since: number | null };
type Listing = { services?: { name: string; active: string; state: string }[]; agents?: { name: string; wanted: number; ready: number; state: string }[]; errors?: string[] };

async function call<T>(path: string, post = false): Promise<T> {
  const res = await fetch(`/api/deploy/agents${path}`, { method: post ? "POST" : "GET", headers: { Authorization: "Bearer " + token() }, cache: "no-store" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) throw new Error(res.status === 503 ? "The core deploy agent is not connected" : j.why || j.error || `The request failed (${res.status}).`);
  return j as T;
}

/** a unit name without ".service" (tossi-smo-deploy), as the pages name them */
export const unitName = (n: string) => n.replace(/\.service$/, "");

export function servicesOf(l: Listing): Service[] {
  return (l.services ?? []).map((s) => ({ name: unitName(s.name), active: (s.active || "inactive") as Service["active"], enabled: "", since: null }));
}

export const useServices = () =>
  useQuery({ queryKey: ["services"], queryFn: async () => ({ services: servicesOf(await call<Listing>("")) }), refetchInterval: 5000, retry: false, placeholderData: keepPreviousData });

export const serviceAction = (name: string, verb: "start" | "stop" | "restart") => call<{ ok: boolean; changed?: boolean }>(`/${name}.service/${verb}`, true);
