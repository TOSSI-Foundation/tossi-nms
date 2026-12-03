// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useQueries } from "@tanstack/react-query";
import { clusterGet } from "./api";
import { failed } from "./view";
import { base, useNamespaces, useNodes } from "./hooks";
import { PLATFORMS, type NodeView, type PlatformKey } from "./model";

type Sample = { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] };
export type PromBody = { data?: { result?: Sample[] } };
export type UsageRow = { key: string; title: string; cpu: number; mem: number; trend: number[] };
export type Usage = { rows: UsageRow[]; top: { name: string; mem: number; cpu: number }[] };
export type Capacity = { cpu: number; mem: number };

const CPU = 'sum by (namespace) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))';
const POD_MEM = 'sum by (namespace,pod) (container_memory_working_set_bytes{container!=""})';
const POD_CPU = 'sum by (namespace,pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))';
const QUERIES: Record<string, string> = {
  cpu: CPU,
  mem: 'sum by (namespace) (container_memory_working_set_bytes{container!=""})',
  top: `topk(5, ${POD_MEM})`,
  podCpu: `${POD_CPU} and on (namespace,pod) topk(5, ${POD_MEM})`,
};
const API = "/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/api/v1";
const instant = (q: string) => `${API}/query?query=${encodeURIComponent(q)}`;
const range = (q: string) => {
  const end = Math.floor(Date.now() / 1000);
  return `${API}/query_range?query=${encodeURIComponent(q)}&start=${end - 3600}&end=${end}&step=120`;
};

const series = (b?: PromBody) => b?.data?.result ?? [];
const platformOf = (ns: string) => (Object.keys(PLATFORMS) as PlatformKey[]).find((k) => PLATFORMS[k].namespaces.includes(ns)) ?? "other";

function sums(b?: PromBody) {
  const out: Record<string, number> = {};
  for (const s of series(b)) {
    const k = platformOf(s.metric?.namespace ?? "");
    out[k] = (out[k] ?? 0) + (Number(s.value?.[1]) || 0);
  }
  return out;
}

function trends(b?: PromBody) {
  const by: Record<string, Record<number, number>> = {};
  for (const s of series(b)) {
    for (const k of [platformOf(s.metric?.namespace ?? ""), "total"]) {
      by[k] = by[k] ?? {};
      for (const [t, v] of s.values ?? []) by[k][t] = (by[k][t] ?? 0) + (Number(v) || 0);
    }
  }
  return Object.fromEntries(Object.keys(by).map((k) => [k, Object.keys(by[k]).map(Number).sort((a, c) => a - c).map((t) => by[k][t])]));
}

const podKey = (s: Sample) => `${s.metric?.namespace}/${s.metric?.pod}`;

export function usageView(r: Record<string, PromBody | undefined>): Usage | undefined {
  if (!r.cpu || !r.mem) return undefined;
  const [cpu, mem, trend] = [sums(r.cpu), sums(r.mem), trends(r.trend)];
  const row = (key: string, title: string): UsageRow => ({ key, title, cpu: cpu[key] ?? 0, mem: mem[key] ?? 0, trend: trend[key] ?? [] });
  const keys = ["smo", "ric", "unms", "system", "other"].filter((k) => k in cpu || k in mem);
  const rows = keys.map((k) => row(k, k === "other" ? "Other" : PLATFORMS[k as PlatformKey].title));
  const add = (f: (x: UsageRow) => number) => rows.reduce((s, x) => s + f(x), 0);
  const total = { key: "total", title: "Total", cpu: add((x) => x.cpu), mem: add((x) => x.mem), trend: trend.total ?? [] };
  const podCpu = Object.fromEntries(series(r.podCpu).map((s) => [podKey(s), Number(s.value?.[1]) || 0]));
  const top = series(r.top).map((s) => ({ name: podKey(s), mem: Number(s.value?.[1]) || 0, cpu: podCpu[podKey(s)] ?? 0 })).sort((a, c) => c.mem - a.mem);
  return { rows: [...rows, total], top };
}

export const capacityOf = (nodes: NodeView[] | undefined): Capacity => ({ cpu: (nodes ?? []).reduce((s, n) => s + n.cpu, 0), mem: (nodes ?? []).reduce((s, n) => s + n.memory, 0) });

export function useUsage() {
  const present = !!useNamespaces().data?.names.includes("ricplt");
  const defs = [...Object.keys(QUERIES).map((k) => ({ k, path: () => instant(QUERIES[k]), ms: 30_000 })), { k: "trend", path: () => range(CPU), ms: 60_000 }];
  const qs = useQueries({ queries: defs.map((d) => ({ queryKey: ["cluster", "prom", d.k], queryFn: () => clusterGet<PromBody>(d.path()), enabled: present, ...base(d.ms) })) });
  const view = present ? usageView(Object.fromEntries(defs.map((d, i) => [d.k, qs[i].data]))) : undefined;
  const bad = qs.filter((q) => failed(q));
  return { view, stale: !!view && bad.length > 0, error: present && !view ? bad[0]?.error?.message ?? "" : "", capacity: capacityOf(useNodes().data), pending: present && !view && !qs.some((q) => q.error) };
}
