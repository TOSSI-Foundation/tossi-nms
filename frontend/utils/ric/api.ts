// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI NRT RIC: the Near-RT RIC deploy agent, reached through the NMS backend at /api/ric/* (TOSSI_RIC_URL, with its token added
// there; the caller's NMS token is not passed on). The agent installs the O-RAN SC Near-RT RIC (ric-plt/ric-dep, M release) on a
// server, this one or another the TOSSI agents reach. Every call is about one server: `target` in the query or the body, else the
// server the agent has selected. Routes:
//   GET  /api/ric/flavours        the release offered, what it installs and what a server needs
//   GET  /api/ric/targets         the servers the RIC can go on, and the selected one; POST {name} selects
//   GET  /api/ric/servers         a read-only look at each server: what kind it is, whether the RIC fits, and why not (?fresh=1: look again)
//   POST /api/ric/check           {target, install_kubernetes?} -> Report: every requirement, found against needed (changes nothing)
//   POST /api/ric/deploy          {target, install_kubernetes?} -> Job (admins; one at a time)
//   POST /api/ric/reinstall       {confirm: "reinstall"} -> Job (admins)
//   POST /api/ric/accept          keep a RIC that is up with problems as it is (admins)
//   POST /api/ric/stop            {} -> what would be removed; {confirm: "stop"} -> Job (admins)
//   GET  /api/ric/status?target=  the phase, the pods, the components, the ports and the registration
//   GET  /api/ric/registration    what the SMO deploy agent reads to put this RIC into the PMS configuration
//   GET  /api/ric/jobs[/<id>?offset=], POST /api/ric/jobs/<id>/cancel

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";

export * from "./model";
import { mergeJob, type Flavours, type Job, type Registrations, type Servers, type Status, type Targets } from "./model";

/** The RIC agent's answer was an error: its own words (`detail`, or `why`), never a bare status code. */
export class RicError extends Error {}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

const READ_TIMEOUT_S = 15;
/** a look at the servers asks each one over SSH, in parallel: it may take longer than a read of the RIC */
const SERVERS_TIMEOUT_S = 90;

const CHECK_TIMEOUT_S = 150;

export async function ricApi<T = unknown>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  const secs = path.startsWith("/servers") ? SERVERS_TIMEOUT_S : READ_TIMEOUT_S;
  try {
    res = await fetch(`/api/ric${path}`, {
      method: body !== undefined ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      // a read the agent does not answer in 15 s fails ("not answering"); a check or a deploy request may take longer
      // a check: CHECK_TIMEOUT_S at most, never for ever (operator 2026-12-06: Check spun for ages, then showed nothing)
      signal: body === undefined ? AbortSignal.timeout(secs * 1000) : path === "/check" ? AbortSignal.timeout(CHECK_TIMEOUT_S * 1000) : undefined,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new RicError(`The RIC agent did not answer in ${body === undefined ? secs : CHECK_TIMEOUT_S} s.`);
    throw new RicError("The RIC agent cannot be reached.");
  }
  const raw = await res.text();
  let j: Record<string, unknown> = {};
  try {
    j = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new RicError(`The RIC agent's answer was cut short or not JSON (${res.status}).`);
  }
  if (!res.ok) {
    const why = j.detail ?? j.why ?? j.error;
    throw new RicError(typeof why === "string" && why ? why : `The RIC agent answered ${res.status}.`);
  }
  return j as T;
}

// ---- reads, polled ----------------------------------------------------------------------------------------------

export const useFlavours = () =>
  useQuery({ queryKey: ["ric", "flavours"], queryFn: () => ricApi<Flavours>("/flavours"), retry: false, staleTime: 60_000 });

export const useTargets = () =>
  useQuery({ queryKey: ["ric", "targets"], queryFn: () => ricApi<Targets>("/targets"), retry: false, refetchInterval: (q) => (q.state.errorUpdatedAt > q.state.dataUpdatedAt ? 5_000 : 30_000) });

/** Each server, looked at (read-only). Kept for a minute: the agent keeps its look as long, and a look asks each server over SSH. */
export const useServers = () =>
  useQuery({ queryKey: ["ric", "servers"], queryFn: () => ricApi<Servers>("/servers"), retry: false, staleTime: 60_000 });

export const useRicStatus = (target: string | undefined, ms = 3000) =>
  useQuery({
    queryKey: ["ric", "status", target],
    queryFn: () => ricApi<Status>(`/status?target=${encodeURIComponent(target as string)}`),
    enabled: !!target,
    retry: false,
    refetchInterval: ms,
  });

/** The RICs the agent has deployed, as the SMO reads them (one per server with a RIC). */
export const useRegistration = (ms = 10_000) =>
  useQuery({ queryKey: ["ric", "registration"], queryFn: () => ricApi<Registrations>("/registration"), retry: false, refetchInterval: ms });

/** The E2 nodes the RIC's E2 Manager knows (each part of a gNB that set up E2: CU-CP, DU, CU-UP). */
export type E2Node = { name: string; status: string; part: string; gnb: string };
export const useE2Nodes = (ms = 10_000, enabled = true) =>
  useQuery({ queryKey: ["ric", "e2", "nodes"], queryFn: () => ricApi<{ ok: boolean; why?: string; nodes: E2Node[] }>("/e2/nodes"), enabled, retry: false, refetchInterval: ms });

/** The xApps the RIC agent installs (its catalog), and which run on the selected server's RIC. */
export type Xapp = { name: string; title: string; what: string; image: string; source?: string; a1_types: number[]; installed: boolean; release_status: string; chart: string; pods: number; ready: number };
export const useXapps = (ms = 10_000) =>
  useQuery({ queryKey: ["ric", "xapps"], queryFn: () => ricApi<{ ok: boolean; why?: string; xapps: Xapp[] }>("/xapps"), retry: false, refetchInterval: ms });

export const useJobs = (ms = 3000) =>
  useQuery({ queryKey: ["ric", "jobs"], queryFn: () => ricApi<Job[]>("/jobs"), retry: false, refetchInterval: ms });

/** One job with its log: the first read takes all of it, every later one (each second while the job runs) only what is new, from the
 *  offset the agent last gave. */
export function useJob(id: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["ric", "job", id],
    queryFn: async () => {
      const prev = qc.getQueryData<Job>(["ric", "job", id]);
      const next = await ricApi<Job>(`/jobs/${encodeURIComponent(id as string)}?offset=${prev?.id === id ? prev.offset ?? 0 : 0}`);
      return mergeJob(prev, next);
    },
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "running" ? false : 1000),
  });
}

/** Reload every RIC query now (after a deploy, a stop or a new target). */
export function useRicRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["ric"] });
}

/** Changes to the RIC (a deploy, a stop, a new server) are for admins, as everywhere else in this NMS. */
export function useRicAdmin(): { admin: boolean; why: string } {
  const { user } = useAuth();
  const admin = user?.role === 1;
  return { admin, why: admin ? "" : "Only admins can change the RIC." };
}
