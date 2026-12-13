// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI O1: the O1 integration agent, reached through the NMS backend at /api/o1/* (TOSSI_O1_URL, with its token added there; the
// caller's NMS token is not passed on). The agent runs next to the SMO and connects each RAN to it over O1: one pod per RAN (the NETCONF
// server and the O1 adapter) on the RAN's own cluster, the RAN mounted in SDNC, and a check of the data path. Routes:
//   GET    /api/o1/config                  the images, and what a RAN needs
//   GET    /api/o1/rans                    every RAN, with its phase
//   GET    /api/o1/discover                the gNBs the RAN deploy agent sees, each a ready "add a RAN" form (nothing typed or pasted)
//   POST   /api/o1/rans                    add one (admins): {name, kubeconfig, node_ip, ws_host, ws_port?, pm_target?, netconf_node_port?}
//   PUT    /api/o1/rans/<name>             change its settings (admins)
//   DELETE /api/o1/rans/<name>             forget a RAN that is stopped (admins)
//   GET    /api/o1/rans/<name>/status      the phase, the links of the data path with their cause and fix, the timeline
//   POST   /api/o1/rans/<name>/check       what a deploy needs, found against needed (changes nothing)
//   POST   /api/o1/rans/<name>/deploy      -> Job (admins)
//   POST   /api/o1/rans/<name>/verify      look now, deep: writes a slice policy value to the gNB and puts it back (admins)
//   POST   /api/o1/rans/<name>/pm          {target}: the PM consumer (admins)
//   POST   /api/o1/rans/<name>/stop        {} -> what would be removed; {confirm: "stop"} -> Job (admins)
//   GET    /api/o1/jobs[/<id>?offset=], POST /api/o1/jobs/<id>/cancel (admins)
// The support bundle (GET .../bundle) holds the pods' logs: the NMS lets only admins have it, and these pages do not offer it.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";

export * from "./model";
import { mergeJob, type CheckReport, type Discovery, type Job, type O1Config, type Ran, type Status } from "./model";

/** The O1 agent's answer was an error: its own words (`detail`), never a bare status code. */
export class O1Error extends Error {}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

const READ_TIMEOUT_S = 15;
/** a check or a look asks the RAN's cluster, SDNC and the gNB: it may take a while */
const ACT_TIMEOUT_S = 120;

export async function o1Api<T = unknown>(path: string, body?: unknown, method?: "GET" | "POST" | "PUT" | "DELETE", timeoutS?: number): Promise<T> {
  const m = method ?? (body !== undefined ? "POST" : "GET");
  let res: Response;
  try {
    res = await fetch(`/api/o1${path}`, {
      method: m,
      headers: { Authorization: "Bearer " + token(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout((timeoutS ?? (m === "GET" ? READ_TIMEOUT_S : ACT_TIMEOUT_S)) * 1000),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new O1Error("The O1 agent did not answer in time.");
    throw new O1Error("The O1 agent cannot be reached.");
  }
  const raw = await res.text();
  let j: Record<string, unknown> = {};
  try {
    j = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new O1Error(`The O1 agent's answer was cut short or not JSON (${res.status}).`);
  }
  if (!res.ok) {
    const why = j.detail ?? j.why ?? j.error;
    throw new O1Error(typeof why === "string" && why ? why : `The O1 agent answered ${res.status}.`);
  }
  return j as T;
}

// ---- reads, polled ----------------------------------------------------------------------------------------------

export const useO1Config = () =>
  useQuery({ queryKey: ["o1", "config"], queryFn: () => o1Api<O1Config>("/config"), retry: false, staleTime: 60_000 });

export const useRans = (ms = 5000) =>
  useQuery({ queryKey: ["o1", "rans"], queryFn: () => o1Api<Ran[]>("/rans"), retry: false, refetchInterval: ms });

/** The gNBs the agent found (asked while "add a RAN" is open: it looks at every RAN cluster, which can take a while). */
export const useDiscover = (enabled: boolean) =>
  useQuery({ queryKey: ["o1", "discover"], queryFn: () => o1Api<Discovery>("/discover", undefined, "GET", 90), enabled, retry: false, staleTime: 15_000, refetchInterval: enabled ? 30_000 : false });

export const useRanStatus = (name: string | undefined, ms = 5000) =>
  useQuery({
    queryKey: ["o1", "status", name],
    queryFn: () => o1Api<Status>(`/rans/${encodeURIComponent(name as string)}/status`),
    enabled: !!name,
    retry: false,
    refetchInterval: ms,
  });

export const useJobs = (ms = 3000) =>
  useQuery({ queryKey: ["o1", "jobs"], queryFn: () => o1Api<Job[]>("/jobs"), retry: false, refetchInterval: ms });

/** One job with its log: the first read takes all of it, every later one (each second while the job runs) only what is new. */
export function useJob(id: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["o1", "job", id],
    queryFn: async () => {
      const prev = qc.getQueryData<Job>(["o1", "job", id]);
      const next = await o1Api<Job>(`/jobs/${encodeURIComponent(id as string)}?offset=${prev?.id === id ? prev.offset ?? 0 : 0}`);
      return mergeJob(prev, next);
    },
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "running" ? false : 1000),
  });
}

/** What a deploy needs of one RAN (asked on a click: it looks at the RAN's cluster, SDNC and the gNB). */
export const checkRan = (name: string) => o1Api<CheckReport>(`/rans/${encodeURIComponent(name)}/check`, {});

/** Reload every O1 query now (after a deploy, a stop or a change). */
export function useO1Refresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["o1"] });
}

/** Everything that changes a RAN is for admins, as everywhere else in this NMS (the NMS enforces it too). */
export function useO1Admin(): { admin: boolean; why: string } {
  const { user } = useAuth();
  const admin = user?.role === 1;
  return { admin, why: admin ? "" : "Only admins can change what is connected over O1." };
}
