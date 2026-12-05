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

/** the agents the core deploy agent installs when they are not on this server yet (their platform step alone) */
export const INSTALLABLE = new Set(["tossi-ran-deploy", "tossi-smo-deploy", "tossi-smo-ops", "tossi-ric-deploy", "tossi-xapp-deploy", "tossi-ric-ops", "tossi-o1-agent"]);
type Install = { state: "running" | "done" | "failed"; why?: string };

/** install an agent that is not on this server (operator 2026-12-05: a switch saying "not installed" could do nothing):
 * the core deploy agent runs its install step; resolves when it is done, throws with why when it is not */
export async function installAgent(unit: string): Promise<void> {
  const send = async (method: "GET" | "POST") => {
    const res = await fetch("/api/deploy/agents/install", {
      method, cache: "no-store",
      headers: { Authorization: "Bearer " + token(), ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      body: method === "POST" ? JSON.stringify({ unit }) : undefined,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.ok === false) throw new Error(j.why || j.error || (res.status === 503 ? "The core deploy agent is not connected to this NMS" : `The install could not start (${res.status}).`));
    return j;
  };
  await send("POST");
  for (let i = 0; i < 120; i++) {                    // up to 10 minutes: an install step is an Ansible run
    await new Promise((r) => setTimeout(r, 5000));
    const j = (await send("GET")) as { installs?: Record<string, Install> };
    const st = j.installs?.[unit];
    if (st?.state === "done") return;
    if (st?.state === "failed") throw new Error(`The install did not go through: ${st.why || "see the deploy agent's log"}`);
  }
  throw new Error("The install is taking long: it goes on, and the switch shows it once it is in place.");
}

/** a TOSSI service (tossi-ran-deploy) or an agent ("tossi-anaf/cu-agent") on, off or restarted */
export const serviceAction = (name: string, verb: "start" | "stop" | "restart") =>
  call<{ ok: boolean; changed?: boolean; note?: string }>({ name: name.includes("/") || name.endsWith(".service") ? name : `${name}.service`, action: verb });
