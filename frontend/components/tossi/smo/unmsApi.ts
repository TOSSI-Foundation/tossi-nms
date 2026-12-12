// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useCallback, useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { smoApi, useJob, useJobs } from "@/utils/smo/api";
import { withDefaults, type Issue, type UJob, type UStatus } from "./unmsLogic";

export const useUStatus = (target: string, ms: number) =>
  useQuery({ queryKey: ["smo", "unms-full", target], queryFn: () => smoApi<Partial<UStatus>>("/unms"), select: withDefaults, retry: false, refetchInterval: ms });

export const useIssues = (enabled: boolean) =>
  useQuery({ queryKey: ["smo", "unms-issues"], enabled, queryFn: () => smoApi<{ issues: Issue[] }>("/unms/issues"), retry: false, refetchInterval: 10_000 });

// ChartMuseum for rApp onboarding: its own card's state (SMO agent GET /unms/chartmuseum)
export type CmStatus = {
  state: "ready" | "incomplete" | "blocked";
  url: string;
  image: string;
  running: boolean;
  registered: boolean;
  unms: boolean;
  missing: string[];
  blocked: string;
  can_install: boolean;
  can_verify: boolean;
};
export const useChartmuseum = () =>
  useQuery({ queryKey: ["smo", "unms-chartmuseum"], queryFn: () => smoApi<CmStatus>("/unms/chartmuseum"), retry: false, refetchInterval: 15_000 });

export const useUJob = (id: string | null) => useJob(id) as unknown as { data?: UJob; error: Error | null };
export const useUJobs = () => useJobs() as unknown as { data?: UJob[] };

export const useUnmsLogs = (target: string, src: string, tail: number, auto: boolean) =>
  useQuery({
    queryKey: ["smo", "unms-logs", target, src, tail],
    queryFn: () => smoApi<{ src: string; text: string }>(`/unms/logs?src=${encodeURIComponent(src)}&tail=${tail}`),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: auto ? 5000 : false,
    refetchIntervalInBackground: false,
  });

export function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(readStored(key, initial)), [key]);
  const set = useCallback((next: T) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return;
    }
  }, [key]);
  return [value, set];
}

export function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const go = async (f: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setErr("");
    setBusy(true);
    try {
      await f();
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, go };
}

export const startJob = (path: string, body: unknown) => smoApi<{ id: string }>(path, body);
