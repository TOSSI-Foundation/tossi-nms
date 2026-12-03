// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import type { Component, Pod, PodState } from "@/utils/smo/model";

export type PlatformKey = "smo" | "ric" | "unms" | "system";
export const PLATFORMS: Record<PlatformKey, { title: string; namespaces: string[] }> = {
  smo: { title: "SMO", namespaces: ["onap", "nonrtric", "smo", "mariadb-operator", "strimzi-system"] },
  ric: { title: "Near-RT RIC", namespaces: ["ricplt", "ricinfra", "ricxapp"] },
  unms: { title: "UNMS", namespaces: ["tossi-unms"] },
  system: { title: "Kubernetes", namespaces: ["kube-system", "openebs"] },
};

export type Table = { columnDefinitions?: { name: string }[]; rows?: { cells?: unknown[] }[] };
export type Row = Record<string, string>;
export type KPod = Pod & { namespace: string; status: string; age?: string };
export type PlatformView = { namespaces: { name: string; pods: KPod[] }[]; components: Component[]; total: number; up: number; failed: KPod[]; pending: KPod[]; restarts: number; health: "none" | "ok" | "starting" | "failing"; since?: number };

export function tableRows(t: Table | undefined): Row[] {
  const names = (t?.columnDefinitions ?? []).map((c) => c.name);
  return (t?.rows ?? []).map((r) => Object.fromEntries(names.map((n, i) => [n, String(r.cells?.[i] ?? "")])));
}

const SAFE = "bcdfghjklmnpqrstvwxz2456789";
const SUFFIX = new RegExp(`-[${SAFE}]{5}$`);
const COMPONENT = /(-[a-f0-9]{8,10}-[a-z0-9]{5}|-\d+|-[a-z0-9]{5})$/;
const WAITING = /^(Pending|ContainerCreating|PodInitializing|Terminating|Init:\d+\/\d+)$/;

export const baseName = (name: string) => name.replace(SUFFIX, "");
export const componentName = (name: string) => name.replace(COMPONENT, "");

export function podState(status: string, ready: string): PodState {
  if (status === "Completed") return "completed";
  if (status === "Running") {
    const m = ready.match(/^(\d+)\/(\d+)$/);
    return m && +m[1] > 0 && m[1] === m[2] ? "running" : "pending";
  }
  return WAITING.test(status) ? "pending" : "failed";
}

export function podsOf(t: Table | undefined, namespace: string): KPod[] {
  const pods = tableRows(t).map((r) => ({ name: r.Name, ready: r.Ready, state: podState(r.Status, r.Ready), restarts: parseInt(r.Restarts, 10) || 0, namespace, status: r.Status, age: r.Age }));
  const done = new Set(pods.filter((p) => p.state === "completed").map((p) => baseName(p.name)));
  return pods.map((p) => (p.state === "failed" && p.status === "Error" && done.has(baseName(p.name)) ? { ...p, state: "completed" as const } : p));
}

export function componentsOf(namespace: string, pods: Pod[]): Component[] {
  const groups = new Map<string, Pod[]>();
  for (const p of pods) groups.set(componentName(p.name), [...(groups.get(componentName(p.name)) ?? []), p]);
  return Array.from(groups).map(([name, g]: [string, Pod[]]) => ({ name, namespace, up: g.filter((p) => p.state === "running" || p.state === "completed").length, total: g.length, state: g.some((p) => p.state === "failed") ? "failed" : g.some((p) => p.state === "pending") ? "starting" : "running" }));
}

export function platformView(podsByNs: Record<string, KPod[]>, since?: number): PlatformView {
  const namespaces = Object.entries(podsByNs).map(([name, pods]) => ({ name, pods }));
  const live = namespaces.flatMap((n) => n.pods).filter((p) => p.state !== "completed");
  const failed = live.filter((p) => p.state === "failed");
  const pending = live.filter((p) => p.state === "pending");
  const health = !live.length ? "none" : failed.length ? "failing" : pending.length ? "starting" : "ok";
  return { namespaces, components: namespaces.flatMap((n) => componentsOf(n.name, n.pods)), total: live.length, up: live.length - failed.length - pending.length, failed, pending, restarts: live.reduce((s, p) => s + p.restarts, 0), health, since };
}

type Obj = Record<string, any>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");

const UNITS: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, "": 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6 };

export function quantity(v: unknown) {
  const s = str(v);
  if (/^\d+(\.\d+)?[eE][+-]?\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d*\.?\d+)([A-Za-z]*)$/);
  return m ? Number(m[1]) * (UNITS[m[2]] ?? 0) : 0;
}

export function nodeView(n: Obj) {
  const conds = list(n?.status?.conditions);
  return {
    name: str(n?.metadata?.name),
    ready: conds.some((c) => c.type === "Ready" && c.status === "True"),
    pressure: conds.filter((c) => c.type !== "Ready" && c.status === "True").map((c) => str(c.type)),
    version: str(n?.status?.nodeInfo?.kubeletVersion),
    cpu: quantity(n?.status?.capacity?.cpu),
    memory: quantity(n?.status?.capacity?.memory),
  };
}
export type NodeView = ReturnType<typeof nodeView>;

export function warningsView(events: unknown, now: number) {
  return list(events)
    .map((e) => ({ at: Date.parse(str(e.series?.lastObservedTime) || str(e.lastTimestamp) || str(e.eventTime) || str(e.metadata?.creationTimestamp)), kind: str(e.involvedObject?.kind), name: str(e.involvedObject?.name), namespace: str(e.involvedObject?.namespace), reason: str(e.reason), message: str(e.message), count: Number(e.count) || 1 }))
    .filter((e) => e.at >= now - 3_600_000)
    .sort((a, b) => b.at - a.at)
    .map((e) => ({ ...e, object: `${e.kind}/${e.name}` }));
}
export type Warning = ReturnType<typeof warningsView>[number];

const PARTS: [string, string][] = [["gnbd_", "DU"], ["gnbc_", "CU-UP"], ["gnb_", "CU-CP"], ["enb_", "eNB"], ["ng_enb", "ng-eNB"]];
const GNB = /^(?:gnb[dc]?|enb|ng_enb)_(\d+)_(\d+)_([0-9a-fA-F]+)/;
const gnbOf = (name: string) => {
  const m = name.match(GNB);
  return m ? `${m[1]}-${m[2]}/${m[3]}` : name;
};
export const e2View = (raw: unknown) => list(raw).map((n) => ({ name: str(n.inventoryName), part: PARTS.find(([p]) => str(n.inventoryName).toLowerCase().startsWith(p))?.[1] ?? "E2 node", gnb: gnbOf(str(n.inventoryName)), status: str(n.connectionStatus), connected: n.connectionStatus === "CONNECTED" }));
export type E2Node = ReturnType<typeof e2View>[number];

export const a1View = (raw: Obj | undefined) => list(raw?.rics).map((r) => ({ id: str(r.ric_id ?? r.ricId), state: str(r.state), available: r.state === "AVAILABLE", types: list(r.policytype_ids ?? r.policyTypeIds).length }));
export const countOf = (raw: Obj | null | undefined, key: string) => (Array.isArray(raw) ? raw.length : list(raw?.[key]).length);
export type A1Ric = ReturnType<typeof a1View>[number];

export const xappsView = (raw: unknown) => list(raw).map((x) => ({ name: str(x.name), version: str(x.version), status: str(x.status) }));
export const rappsView = (raw: unknown) => list(raw).map((r) => ({ name: str(r.name) || str(r.rappId), state: str(r.state) }));
export const alarmsView = (raw: unknown) => list(raw).map((a) => ({ object: str(a.managedObjectId), app: str(a.applicationId), problem: str(a.specificProblem), severity: str(a.perceivedSeverity) }));
export type RicAlarm = ReturnType<typeof alarmsView>[number];

const SKIP = ["controlpanel", "nonrtricgateway", "policymanagementservice", "servicemanager", "topology"];
const nodePort = (row: Row | undefined) => (row?.["Port(s)"] ?? "").split(",")[0].split("/")[0].split(":")[1];

export function rappLinks(services: Row[] | undefined, host: string) {
  const seen: string[] = [];
  return (services ?? []).flatMap((s) => {
    const label = s.Name.replace(/-nodeport$/, "");
    const port = nodePort(s);
    if (s.Type !== "NodePort" || !port || SKIP.includes(label) || s.Name.startsWith("oran-nonrtric-kong") || seen.includes(label)) return [];
    seen.push(label);
    return [{ label, url: `http://${host}:${port}` }];
  });
}

const KNOWN = [{ namespace: "nonrtric", service: "controlpanel", port: "8182", label: "NONRTRIC Control Panel", path: "/" }, { namespace: "onap", service: "sdnc-web", port: "8080", label: "SDNR Web", path: "/odlux/index.html" }];

export function nodePorts(servicesByNs: Record<string, Row[]>) {
  return Object.keys(servicesByNs).flatMap((ns) => servicesByNs[ns].filter((s) => s.Type === "NodePort" || s.Type === "LoadBalancer").flatMap((s) =>
    (s["Port(s)"] ?? "").split(",").map((p) => p.split("/")[0].split(":")).filter((p) => p.length === 2).map(([port, node]) => ({ service: s.Name, namespace: ns, port: Number(port), node_port: Number(node) }))));
}

export function dashboards(servicesByNs: Record<string, Row[]>, host: string) {
  return KNOWN.flatMap((k) => {
    const row = servicesByNs[k.namespace]?.find((s) => s.Name === k.service && s.Type === "NodePort");
    const node = (row?.["Port(s)"] ?? "").split(",").map((p) => p.split("/")[0].split(":")).find((p) => p[0] === k.port)?.[1];
    return node ? [{ label: k.label, url: `http://${host}:${node}${k.path}` }] : [];
  });
}

function eventGroups(warnings: Warning[]) {
  const by = new Map<string, Warning[]>();
  for (const w of warnings) by.set(w.reason, [...(by.get(w.reason) ?? []), w]);
  return Array.from(by.values()).slice(0, 6).map((g: Warning[]) => {
    const names = new Set(g.map((w) => w.object));
    const ns = Array.from(new Set(g.map((w) => w.namespace).filter(Boolean))).join(", ");
    return { kind: "Event", name: names.size === 1 ? g[0].object : `${names.size} objects${ns ? ` in ${ns}` : ""}`, detail: `${g[0].reason}: ${g[0].message}` };
  });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function attentionRows(views: PlatformView[], nodes: NodeView[], alarms: RicAlarm[], warnings: Warning[]) {
  const pods = views.flatMap((v) => [...v.failed, ...v.pending]).map((p) => ({ kind: "Pod", name: `${p.namespace}/${p.name}`, detail: `${p.status} · ${p.restarts} restarts` }));
  const pressure = nodes.filter((n) => n.pressure.length || !n.ready).map((n) => ({ kind: "Node", name: n.name, detail: n.ready ? n.pressure.join(", ") : "Not ready" }));
  const al = alarms.map((a) => ({ kind: "Alarm", name: a.object || a.app, detail: `${a.severity} · ${a.problem}` }));
  return [...pods, ...pressure, ...al, ...eventGroups(warnings)].map((r, i) => ({ ...r, key: `${i}-${r.name}` }));
}

export const isLocal = (t: { selected: string; servers?: { name: string; host?: boolean }[] } | undefined) =>
  !t || t.selected === "host" || !!t.servers?.some((s) => s.name === t.selected && s.host);

export function dashboardLinks(services: Record<string, Row[]>, host: string, unms: boolean) {
  return [...dashboards(services, host), ...(unms ? [{ label: "UNMS", url: `http://${host}:3000` }] : []), ...rappLinks(services.nonrtric, host)];
}
