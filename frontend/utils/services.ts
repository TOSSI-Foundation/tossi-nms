"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { token } from "@/utils/smo/api";

export type Service = { name: string; active: "active" | "inactive" | "failed" | "activating" | "deactivating"; enabled: string; since: number | null };

async function call<T>(path: string, post = false): Promise<T> {
  const res = await fetch(`/api/services${path}`, { method: post ? "POST" : "GET", headers: { Authorization: "Bearer " + token() }, cache: "no-store" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) throw new Error(res.status === 503 ? "Agent control is not connected" : j.error || `The request failed (${res.status}).`);
  return j as T;
}

export const useServices = () =>
  useQuery({ queryKey: ["services"], queryFn: () => call<{ services: Service[] }>(""), refetchInterval: 5000, retry: false, placeholderData: keepPreviousData });

export const serviceAction = (name: string, verb: "start" | "stop" | "restart") => call<{ service: Service }>(`/${name}/${verb}`, true);
