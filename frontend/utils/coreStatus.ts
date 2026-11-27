// The NMS's own view of the core and the framework (GET /api/core/status, /api/framework/status): read by the NMS
// backend from Kubernetes, the core's NRF records and each service's address — it never needs TOSSI Agents.
import { useQuery } from "@tanstack/react-query";

export type PodView = { name: string; ready: boolean; phase: string; restarts: number; image: string; node: string; since?: string; why?: string };
export type NfView = { nf: string; core: boolean; ready: number; total: number; restarts: number; pods: PodView[]; registered?: boolean };
export type CoreStatus = {
  namespace: string;
  at: string;
  nfs?: NfView[];
  summary?: { nfs: number; ready: number; registered: number };
  pods_error?: string;
  nrf_error?: string;
};
export type ServiceView = { name: string; env: string; set: boolean; answers: boolean; code?: number; why?: string };
export type FrameworkStatus = { at: string; services: ServiceView[]; agents: { agent: string; pod: PodView }[]; agents_namespace: string; agents_error?: string };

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
