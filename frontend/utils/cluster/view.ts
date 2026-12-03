// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { usePlatform, useServices } from "./hooks";
import { isLocal, type PlatformKey, type PlatformView, type Row } from "./model";

type Q<T> = { data: T | undefined; error: Error | null; errorUpdatedAt: number; dataUpdatedAt: number };

export const failed = (q: { errorUpdatedAt: number; dataUpdatedAt: number }) => q.errorUpdatedAt > q.dataUpdatedAt;

export const targetIsLocal = (t: Q<Parameters<typeof isLocal>[0]>) => (t.data ? isLocal(t.data) : failed(t));

export function useAgentOrCluster<S>(t: Q<Parameters<typeof isLocal>[0]>, s: Q<S>, key: PlatformKey, build: (view: PlatformView, services: Record<string, Row[]>) => S, linkNamespaces: string[] = []) {
  const local = targetIsLocal(t);
  const useCluster = local && (!s.data || failed(s));
  const p = usePlatform(key, useCluster);
  const services = useServices(linkNamespaces, useCluster);
  const cluster = p.view ? build(p.view, services) : undefined;
  const status = useCluster ? cluster ?? s.data : s.data;
  const agentFailed = failed(t) || failed(s);
  const error = !status && agentFailed && (!local || p.error) ? t.error ?? s.error ?? p.error : null;
  return { status, error, agentDown: local && agentFailed, fromCluster: useCluster && !!cluster, pending: !status && !error };
}
