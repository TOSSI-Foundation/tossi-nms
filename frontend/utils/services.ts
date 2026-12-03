// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The TOSSI services and agents of this server, turned on and off through TOSSI Agent Control (/api/agent-control, deps/agent-control, Q137:
// not an agent, so no agent is a single point of failure for the on/off; the core deploy agent is switched like the rest).
// A start of what already runs changes nothing (Agent Control checks).
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

export type Service = { name: string; active: "active" | "inactive" | "failed" | "activating" | "deactivating"; enabled: string; since: number | null };
/** an agent Deployment as Agent Control lists it: "tossi-anaf/cu-agent"; fleet = the MDO starts it again while its stack runs */
export type ControlledAgent = { name: string; on: boolean; wanted: number; ready: number; state: string; why: string; fleet: boolean };
type Listing = { services?: { name: string; on: boolean; state: string; why?: string }[]; agents?: ControlledAgent[]; errors?: string[] };

async function call<T>(body?: unknown): Promise<T> {
  const res = await fetch("/api/agent-control", {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + token(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) throw new Error(res.status === 503 ? "TOSSI Agent Control is not connected to this NMS" : j.why || j.error || `The request failed (${res.status}).`);
  return j as T;
}

/** a unit name without ".service" (tossi-smo-deploy), as the pages name them */
export const unitName = (n: string) => n.replace(/\.service$/, "");

export function servicesOf(l: Listing): Service[] {
  return (l.services ?? []).map((s) => ({
    name: unitName(s.name), active: (s.on ? "active" : s.state === "failed" ? "failed" : "inactive") as Service["active"], enabled: "", since: null,
  }));
}

export const useAgentControl = () =>
  useQuery({ queryKey: ["services", "all"], queryFn: () => call<Listing>(), refetchInterval: 5000, retry: false, placeholderData: keepPreviousData });

export const useServices = () =>
  useQuery({ queryKey: ["services"], queryFn: async () => ({ services: servicesOf(await call<Listing>()) }), refetchInterval: 5000, retry: false, placeholderData: keepPreviousData });

/** a TOSSI service (tossi-ran-deploy) or an agent ("tossi-anaf/cu-agent") on, off or restarted */
export const serviceAction = (name: string, verb: "start" | "stop" | "restart") =>
  call<{ ok: boolean; changed?: boolean; note?: string }>({ name: name.includes("/") || name.endsWith(".service") ? name : `${name}.service`, action: verb });
