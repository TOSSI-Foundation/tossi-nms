// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI SMO: the SMO deploy agent, reached through the NMS backend at /api/smo/* (TOSSI_SMO_URL, with its token added
// there; the caller's NMS token is not passed on). The agent installs the O-RAN SC SMO (it/dep, smo-install) on a
// Kubernetes cluster. Routes:
//   GET  /api/smo/flavours        the flavours of smo-install and what each installs
//   GET  /api/smo/targets         the servers the SMO can go on (this one, and those the TOSSI agents reach), and the selected one; POST {name} selects
//   GET  /api/smo/servers         a read-only look at each server: what kind it is, whether the SMO fits, and why not (?fresh=1: look again)
//   POST /api/smo/check           {flavour, target} -> Report: every prerequisite, found against needed (changes nothing)
//   POST /api/smo/deploy          {flavour, target} -> Job (admins; one at a time)
//   POST /api/smo/stop            {target} -> what would be removed; {target, confirm: "stop"} -> Job (admins)
//   GET  /api/smo/status?target=  deployed or not, and the pods of the onap, nonrtric and smo namespaces
//   GET  /api/smo/jobs[/<id>?offset=], POST /api/smo/jobs/<id>/cancel

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";

export * from "./model";
import type { Choice, Flavour, Needs, Servers, Status, Job, Targets } from "./model";

/** The SMO agent's answer was an error: its own words (`detail`, or `why`), never a bare status code. */
export class SmoError extends Error {}

export function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

const READ_TIMEOUT_S = 15;
/** a look at the servers asks each one over SSH, in parallel: it may take longer than a read of the SMO */
const SERVERS_TIMEOUT_S = 90;

const CHECK_TIMEOUT_S = 150;

export async function smoApi<T = unknown>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/smo${path}`, {
      method: body !== undefined ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      // a read the agent does not answer in 15 s fails ("not answering"); a check or a deploy request may take longer
      // a check: CHECK_TIMEOUT_S at most, never for ever (operator 2026-12-06)
      signal: body === undefined ? AbortSignal.timeout((path.startsWith("/servers") ? SERVERS_TIMEOUT_S : READ_TIMEOUT_S) * 1000)
        : path === "/check" ? AbortSignal.timeout(CHECK_TIMEOUT_S * 1000) : undefined,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new SmoError(`The SMO agent did not answer in ${body !== undefined ? CHECK_TIMEOUT_S : path.startsWith("/servers") ? SERVERS_TIMEOUT_S : READ_TIMEOUT_S} s.`);
    throw new SmoError("The SMO agent cannot be reached.");
  }
  let raw = "";
  try {
    raw = await res.text();          // the time limit covers the whole answer, not only its start (live 12-10)
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new SmoError(`The SMO agent did not finish its answer in ${body !== undefined ? CHECK_TIMEOUT_S : path.startsWith("/servers") ? SERVERS_TIMEOUT_S : READ_TIMEOUT_S} s.`);
    throw new SmoError("The SMO agent's answer was cut off.");
  }
  let j: Record<string, unknown> = {};
  try {
    j = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new SmoError(`The SMO agent's answer was cut short or not JSON (${res.status}).`);
  }
  if (!res.ok) {
    const why = j.detail ?? j.why ?? j.error;
    throw new SmoError(typeof why === "string" && why ? why : `The SMO agent answered ${res.status}.`);
  }
  return j as T;
}

// ---- reads, polled ----------------------------------------------------------------------------------------------

export const useFlavours = () =>
  useQuery({ queryKey: ["smo", "flavours"], queryFn: () => smoApi<{ flavours: Flavour[]; needs: Needs }>("/flavours"), retry: false, staleTime: 60_000 });

export const useChoices = () =>
  useQuery({ queryKey: ["smo", "components"], queryFn: () => smoApi<{ components: Choice[] }>("/components"), retry: false, staleTime: 300_000 });

export const useTargets = () =>
  useQuery({ queryKey: ["smo", "targets"], queryFn: () => smoApi<Targets>("/targets"), retry: false, refetchInterval: (q) => (q.state.errorUpdatedAt > q.state.dataUpdatedAt ? 5_000 : 30_000) });

/** Each server, looked at (read-only). Kept for a minute: the agent keeps its look as long, and a look asks each server over SSH. */
export const useServers = () =>
  useQuery({ queryKey: ["smo", "servers"], queryFn: () => smoApi<Servers>("/servers"), retry: false, staleTime: 60_000 });

export const useSmoStatus = (target: string | undefined, ms = 3000) =>
  useQuery({
    queryKey: ["smo", "status", target],
    queryFn: () => smoApi<Status>(`/status?target=${encodeURIComponent(target as string)}`),
    enabled: !!target,
    retry: false,
    refetchInterval: ms,
  });

export const useJobs = (ms = 3000) =>
  useQuery({ queryKey: ["smo", "jobs"], queryFn: () => smoApi<Job[]>("/jobs"), retry: false, refetchInterval: ms });

/** One job with its log from `offset`; polled every second while it runs. */
export const useJob = (id: string | null) =>
  useQuery({
    queryKey: ["smo", "job", id],
    queryFn: () => smoApi<Job>(`/jobs/${encodeURIComponent(id as string)}?offset=0`),
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "running" ? false : 1000),
  });

/** Reload every SMO query now (after a deploy, a stop or a new target). */
export function useSmoRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["smo"] });
}

/** Changes to the SMO (a deploy, a stop, a new cluster) are for admins, as everywhere else in this NMS. */
export function useSmoAdmin(): { admin: boolean; why: string } {
  const { user } = useAuth();
  const admin = user?.role === 1;
  return { admin, why: admin ? "" : "Only admins can change the SMO." };
}

