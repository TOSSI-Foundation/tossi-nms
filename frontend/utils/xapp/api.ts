// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The TOSSI xApp deploy agent (tossi-xapp-deploy) through the NMS proxy /api/xapp (operator 2026-11-29): any xApp from
// its descriptor, installed on the Near-RT RIC the RIC deploy agent runs.
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { mergeJob, type Job, type Xapp } from "@/utils/ric/api";

export class XappError extends Error {}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export async function xappApi<T = unknown>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/xapp${path}`, {
      method: body !== undefined ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: body === undefined ? AbortSignal.timeout(15_000) : undefined,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new XappError("The xApp deploy agent did not answer in 15 s.");
    throw new XappError("The xApp deploy agent cannot be reached.");
  }
  const raw = await res.text();
  let j: Record<string, unknown> = {};
  try {
    j = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new XappError(`The xApp deploy agent's answer was not JSON (${res.status}).`);
  }
  if (!res.ok) {
    const why = j.detail ?? j.why ?? j.error;
    throw new XappError(typeof why === "string" && why ? why : `The xApp deploy agent answered ${res.status}.`);
  }
  return j as T;
}

export type XappRow = Xapp & { onboarded: boolean; version: string };
export type XappStatus = { ok: boolean; agent: string; target: string; ric: { phase: string; installed: boolean; release: string } };

export const useXappStatus = (ms = 10_000) =>
  useQuery({ queryKey: ["xapp", "status"], queryFn: () => xappApi<XappStatus>("/status"), retry: false, refetchInterval: ms });

export const useXappList = (ms = 10_000) =>
  useQuery({ queryKey: ["xapp", "xapps"], queryFn: () => xappApi<{ ok: boolean; why?: string; xapps: XappRow[] }>("/xapps"), retry: false, refetchInterval: ms });

/** One pod of an xApp, as the agent lists it for the log reader: why it is not ready (state) and what it was restarted. */
export type XappPod = { name: string; phase: string; state: string; ready: boolean; restarts: number; containers: string[] };
/** The log of one xApp's pod, with every pod of the xApp (the agent picks the one that is not ready when none is asked for). */
export type XappLog = { ok: boolean; why?: string; xapp?: string; pods: XappPod[]; pod?: string; container?: string; previous?: boolean; tail?: number; log: string };
export type XappLogOpts = { pod: string; container: string; previous: boolean; tail: number; follow: boolean };

/** an xApp's pod log (admins): the last `tail` lines, read again every 3 s while followed (never for the run before a restart) */
export const useXappLog = (name: string | null, o: XappLogOpts) =>
  useQuery({
    queryKey: ["xapp", "log", name, o.pod, o.container, o.previous, o.tail],
    queryFn: () => xappApi<XappLog>(`/xapps/${encodeURIComponent(name as string)}/logs?tail=${o.tail}&pod=${encodeURIComponent(o.pod)}&container=${encodeURIComponent(o.container)}&previous=${o.previous ? 1 : 0}`),
    enabled: !!name,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: o.follow && !o.previous ? 3000 : false,
  });

/** one job and its log: all of it first, then only what is new each second while it runs */
export function useXappJob(id: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["xapp", "job", id],
    queryFn: async () => {
      const prev = qc.getQueryData<Job>(["xapp", "job", id]);
      const next = await xappApi<Job>(`/jobs/${encodeURIComponent(id as string)}?offset=${prev?.id === id ? prev.offset ?? 0 : 0}`);
      return mergeJob(prev, next);
    },
    enabled: !!id,
    retry: false,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "running" ? false : 1000),
  });
}
