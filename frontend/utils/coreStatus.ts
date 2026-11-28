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
export type ServiceView = { name: string; env: string; set: boolean; answers: boolean; code?: number; why?: string };
export type FrameworkStatus = { at: string; services: ServiceView[] };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

export const useCoreStatus = () =>
  useQuery<CoreStatus>({ queryKey: ["nms", "core-status"], queryFn: () => get("/api/core/status"), refetchInterval: 10000, retry: false });
export const useFrameworkStatus = () =>
  useQuery<FrameworkStatus>({ queryKey: ["nms", "framework-status"], queryFn: () => get("/api/framework/status"), refetchInterval: 10000, retry: false });

// RAN, dApps, SMO, Near-RT RIC and O1 from their own services (GET /api/domains/status)
export type DomainView = { answers: boolean; why?: string; data?: Record<string, unknown> };
export type DomainsStatus = { at: string; ran?: DomainView; smo?: DomainView; ric?: DomainView; o1?: DomainView };
export const useDomainsStatus = () =>
  useQuery<DomainsStatus>({ queryKey: ["nms", "domains-status"], queryFn: () => get("/api/domains/status"), refetchInterval: 15000, retry: false });
