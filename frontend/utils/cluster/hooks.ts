// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { ClusterError, clusterGet } from "./api";
import { PLATFORMS, a1View, alarmsView, countOf, e2View, nodeView, platformView, podsOf, rappsView, tableRows, warningsView, xappsView, type PlatformKey, type Row, type Table } from "./model";

export const base = (ms: number) => ({ retry: false as const, placeholderData: keepPreviousData, refetchInterval: ms, staleTime: ms / 2 });
type NsList = { items?: { metadata?: { name?: string; creationTimestamp?: string } }[] };
const namespacesOf = (v: NsList) => {
  const items = (v.items ?? []).map((i) => ({ name: i.metadata?.name ?? "", at: Date.parse(i.metadata?.creationTimestamp ?? "") }));
  return { names: items.map((i) => i.name), created: Object.fromEntries(items.filter((i) => i.at).map((i) => [i.name, Math.floor(i.at / 1000)])) as Record<string, number> };
};
const proxy = (ns: string, svc: string, path: string) => `/api/v1/namespaces/${ns}/services/${svc}/proxy${path}`;

export const useNamespaces = (enabled = true) => useQuery({ queryKey: ["cluster", "namespaces"], queryFn: () => clusterGet<NsList>("/api/v1/namespaces"), select: namespacesOf, enabled, ...base(60_000) });

function useKube<T, R>(key: string, path: string, ms: number, select: (v: T) => R, ns?: string, enabled = true) {
  const present = useNamespaces(enabled && !!ns).data;
  return useQuery({ queryKey: ["cluster", key], queryFn: () => clusterGet<T>(path), select, enabled: enabled && (!ns || !!present?.names.includes(ns)), ...base(ms) });
}

export function usePlatform(key: PlatformKey, enabled = true) {
  const nq = useNamespaces(enabled);
  const present = PLATFORMS[key].namespaces.filter((n) => nq.data?.names.includes(n));
  const qs = useQueries({ queries: present.map((ns) => ({ queryKey: ["cluster", "pods", ns], queryFn: () => clusterGet<Table>(`/api/v1/namespaces/${ns}/pods`), enabled, ...base(15_000) })) });
  const times = present.flatMap((n) => nq.data?.created[n] ?? []);
  const since = times.length ? Math.min(...times) : undefined;
  const view = nq.data && qs.every((q) => q.data) ? platformView(Object.fromEntries(present.map((ns, i) => [ns, podsOf(qs[i].data, ns)])), since) : undefined;
  const error = nq.error ?? qs.find((q) => q.error)?.error ?? null;
  return { view, error, at: qs.length ? Math.min(...qs.map((q) => q.dataUpdatedAt)) : nq.dataUpdatedAt };
}

export function useServices(namespaces: string[], enabled = true) {
  const present = useNamespaces(enabled).data;
  const qs = useQueries({ queries: namespaces.map((ns) => ({ queryKey: ["cluster", "services", ns], queryFn: () => clusterGet<Table>(`/api/v1/namespaces/${ns}/services`), enabled: enabled && !!present?.names.includes(ns), ...base(60_000) })) });
  return Object.fromEntries(namespaces.map((ns, i) => [ns, tableRows(qs[i].data) as Row[]]));
}

export const useDeployments = (ns: string) => useKube(`deployments-${ns}`, `/apis/apps/v1/namespaces/${ns}/deployments`, 60_000, tableRows, ns);
export const useNodes = () => useKube("nodes", "/api/v1/nodes", 60_000, (v: { items?: object[] }) => (v.items ?? []).map(nodeView));
export const useWarnings = () => useKube("warnings", "/api/v1/events?fieldSelector=type%3DWarning", 60_000, (v: { items?: object[] }) => warningsView(v.items, Date.now()));

async function a1Read() {
  const read = async (root: string) => {
    const get = (p: string) => clusterGet<object>(proxy("nonrtric", "policymanagementservice:8081", `${root}/${p}`));
    const [rics, types, policies] = await Promise.all([get("rics"), get("policy-types").catch(() => null), get("policies").catch(() => null)]);
    return { rics, types: countOf(types, "policytype_ids"), policies: countOf(policies, "policy_ids") };
  };
  try {
    return await read("/a1-policy/v2");
  } catch (e) {
    if (e instanceof ClusterError && e.status === 404) return read("/a1-policy-management/v1");
    throw e;
  }
}

export function useA1() {
  const present = useNamespaces().data;
  return useQuery({ queryKey: ["cluster", "a1"], queryFn: a1Read, select: (v) => ({ rics: a1View(v.rics), types: v.types, policies: v.policies }), enabled: !!present?.names.includes("nonrtric"), ...base(30_000) });
}

export const useE2 = (enabled = true) => useKube("e2", proxy("ricplt", "service-ricplt-e2mgr-http:3800", "/v1/nodeb/states"), 30_000, e2View, "ricplt", enabled);
export const useXapps = () => useKube("xapps", proxy("ricplt", "service-ricplt-appmgr-http:8080", "/ric/v1/xapps"), 30_000, xappsView, "ricplt");
export const useRapps = () => useKube("rapps", proxy("nonrtric", "rappmanager:8080", "/rapps"), 30_000, rappsView, "nonrtric");
export const useInfoTypes = () => useKube("info-types", proxy("nonrtric", "informationservice:9082", "/data-producer/v1/info-types"), 30_000, (v: string[]) => (Array.isArray(v) ? v : []), "nonrtric");
export const useRicAlarms = () => useKube("ric-alarms", proxy("ricplt", "service-ricplt-alarmmanager-http:8080", "/ric/v1/alarms/active"), 15_000, alarmsView, "ricplt");
