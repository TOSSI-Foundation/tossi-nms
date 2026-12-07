// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The NMS's own view of the core and the framework (GET /api/core/status, /api/framework/status): the NMS backend reads
// each core NF's KPI endpoint (/metrics) or service port, and asks each service whether it answers — no TOSSI Agents.
import { useQuery } from "@tanstack/react-query";

export type NfView = { nf: string; kind: "metrics" | "port"; answers: boolean; why?: string; kpis?: Record<string, unknown> };
export type CoreStatus = {
  namespace: string;
  at: string;
  nfs: NfView[];
  summary: { nfs: number; answering: number; gnbs_connected?: number | null; pdu_sessions?: number | null };
};
export type ServiceView = { name: string; env: string; set: boolean; answers: boolean; code?: number; why?: string; with_stack?: boolean };
export type FrameworkStatus = { at: string; services: ServiceView[] };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

/** `ok` checks the answer's shape: one that is not what the NMS backend sends (a proxy's "{}", an older backend) reads
 *  as not answering, never as data a page then fails on */
async function get<T>(path: string, ok: (j: Record<string, unknown>) => boolean): Promise<T> {
  const res = await fetch(path, { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const j = await res.json();
  if (!j || typeof j !== "object" || !ok(j)) throw new Error(`${path}: unexpected answer`);
  return j as T;
}
const isObj = (v: unknown) => !!v && typeof v === "object";

export const useCoreStatus = () =>
  useQuery<CoreStatus>({ queryKey: ["nms", "core-status"], queryFn: () => get("/api/core/status", (j) => isObj(j.summary) && Array.isArray(j.nfs)), refetchInterval: 10000, retry: false });
export const useFrameworkStatus = () =>
  useQuery<FrameworkStatus>({ queryKey: ["nms", "framework-status"], queryFn: () => get("/api/framework/status", (j) => Array.isArray(j.services)), refetchInterval: 10000, retry: false });

// RAN, dApps, SMO, Near-RT RIC and O1 from their own services (GET /api/domains/status)
export type DomainView = { answers: boolean; why?: string; data?: Record<string, unknown> };
export type DomainsStatus = { at: string; ran?: DomainView; smo?: DomainView; ric?: DomainView; o1?: DomainView };
export const useDomainsStatus = () =>
  useQuery<DomainsStatus>({ queryKey: ["nms", "domains-status"], queryFn: () => get("/api/domains/status", (j) => typeof j.at === "string"), refetchInterval: 15000, retry: false });

// the machine this NMS runs on (GET /api/nms/host): its address, node and namespace; no address when the backend cannot
// tell (the Servers page then marks no server)
export type NmsHost = { address: string; node?: string; namespace?: string; how?: string; why?: string; at: string };
export const useNmsHost = () =>
  useQuery<NmsHost>({ queryKey: ["nms", "host"], queryFn: () => get("/api/nms/host", (j) => typeof j.at === "string" && typeof j.address === "string"), refetchInterval: 60000, retry: false });

// an intent the NMS reads by its own rules (POST /api/intent/quick): matched or not, and its question / plan / result
export type Quick = { matched: boolean; rule?: string; reading?: string; question?: string; confirm?: string; done?: string; answer?: string;
  error?: string; plan?: { group: string; dnn: string; from: string; to: string }[]; plan_image?: { nf: string; from: string; to: string; checked?: boolean; note?: string } };
export async function quickIntent(text: string, apply: boolean): Promise<Quick | null> {
  try {
    const res = await fetch("/api/intent/quick", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: JSON.stringify({ text, apply }), signal: AbortSignal.timeout(30000) });
    return res.ok ? ((await res.json()) as Quick) : null;
  } catch {
    return null;
  }
}
