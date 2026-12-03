// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { nodePorts, a1View, alarmsView, attentionRows, componentName, countOf, dashboardLinks, dashboards, e2View, nodeView, platformView, podState, podsOf, quantity, rappsView, tableRows, warningsView, type Table } from "./model";

const COLS = ["Name", "Ready", "Status", "Restarts", "Age", "IP", "Node"].map((name) => ({ name }));
const pod = (name: string, ready: string, status: string, restarts = "0") => ({ cells: [name, ready, status, restarts, "1d", "10.0.0.1", "four"] });
const table = (...rows: ReturnType<typeof pod>[]): Table => ({ columnDefinitions: COLS, rows });

describe("tables and pods", () => {
  it("keys rows by column name", () => {
    expect(tableRows(table(pod("a", "1/1", "Running")))[0]).toMatchObject({ Name: "a", Status: "Running" });
    expect(tableRows(undefined)).toEqual([]);
  });

  it("derives the pod state", () => {
    expect(podState("Completed", "0/1")).toBe("completed");
    expect(podState("Running", "2/2")).toBe("running");
    expect(podState("Running", "1/2")).toBe("pending");
    expect(podState("Running", "0/0")).toBe("pending");
    for (const s of ["Pending", "ContainerCreating", "PodInitializing", "Init:0/1", "Terminating"]) expect(podState(s, "0/1")).toBe("pending");
    for (const s of ["CrashLoopBackOff", "Error", "Evicted", "Init:Error", "Init:CrashLoopBackOff", "Unknown"]) expect(podState(s, "0/1")).toBe("failed");
  });

  it("reads restarts and forgives a failed job attempt after a completed one", () => {
    const pods = podsOf(table(pod("job-x-bcdfg", "0/1", "Error"), pod("job-x-hjklm", "0/1", "Completed"), pod("api-0", "1/1", "Running", "25 (8h ago)")), "ns");
    expect(pods.map((p) => p.state)).toEqual(["completed", "completed", "running"]);
    expect(pods[2].restarts).toBe(25);
  });

  it("forgives only an Error attempt with a completed sibling", () => {
    const states = (...rows: ReturnType<typeof pod>[]) => podsOf(table(...rows), "ns").map((p) => p.state);
    expect(states(pod("job-x-bcdfg", "0/1", "ImagePullBackOff"), pod("job-x-hjklm", "0/1", "Completed"))).toEqual(["failed", "completed"]);
    expect(states(pod("job-x-bcdfg", "0/1", "Error"), pod("job-y-hjklm", "0/1", "Completed"))).toEqual(["failed", "completed"]);
  });

  it("strips controller suffixes only", () => {
    expect(componentName("deployment-ricplt-a1mediator-f4888dfd7-xvvxr")).toBe("deployment-ricplt-a1mediator");
    expect(componentName("kube-proxy-bcdfg")).toBe("kube-proxy");
    expect(componentName("kafka-2")).toBe("kafka");
    expect(componentName("kong-7bfdd99dd-zss52")).toBe("kong");
    expect(componentName("sdnc-web")).toBe("sdnc-web");
  });
});

describe("platformView", () => {
  const view = (rows: ReturnType<typeof pod>[]) => platformView({ ns: podsOf(table(...rows), "ns") });

  it("counts components and health", () => {
    expect(view([]).health).toBe("none");
    const ok = view([pod("a-f4888dfd7-xvvxr", "1/1", "Running"), pod("a-f4888dfd7-bcdfg", "1/1", "Running"), pod("j-bcdfg", "0/1", "Completed")]);
    expect(ok).toMatchObject({ health: "ok", total: 2, up: 2 });
    expect(ok.components).toEqual([{ name: "a", namespace: "ns", up: 2, total: 2, state: "running" }, { name: "j", namespace: "ns", up: 1, total: 1, state: "running" }]);
    expect(view([pod("b-0", "0/1", "Pending")]).health).toBe("starting");
    const bad = view([pod("b-0", "0/1", "CrashLoopBackOff", "3"), pod("c-0", "1/1", "Running")]);
    expect(bad).toMatchObject({ health: "failing", restarts: 3, up: 1 });
    expect(bad.failed.map((p) => p.name)).toEqual(["b-0"]);
  });

  it("groups stateful pods as one component and counts completed ones as up", () => {
    const v = view([pod("kafka-0", "1/1", "Running"), pod("kafka-1", "0/1", "Pending"), pod("kafka-2", "1/1", "Running"), pod("job-bcdfg", "0/1", "Completed")]);
    expect(v.components).toEqual([{ name: "kafka", namespace: "ns", up: 2, total: 3, state: "starting" }, { name: "job", namespace: "ns", up: 1, total: 1, state: "running" }]);
  });
});

describe("shapers", () => {
  it("reads a node", () => {
    const n = nodeView({ metadata: { name: "four", labels: { "node-role.kubernetes.io/control-plane": "" } }, status: { conditions: [{ type: "Ready", status: "True" }, { type: "MemoryPressure", status: "True" }, { type: "DiskPressure", status: "False" }], nodeInfo: { kubeletVersion: "v1.32.8" }, addresses: [{ type: "InternalIP", address: "10.1.1.1" }] } });
    expect(n).toEqual({ name: "four", ready: true, pressure: ["MemoryPressure"], version: "v1.32.8", cpu: 0, memory: 0 });
    expect(nodeView({}).ready).toBe(false);
  });

  it("keeps the last hour of warnings, newest first", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const ev = (name: string, t: string) => ({ lastTimestamp: t, reason: "BackOff", message: "m", count: 3, involvedObject: { kind: "Pod", name } });
    const w = warningsView([ev("old", "2026-01-01T10:00:00Z"), ev("a", "2026-01-01T11:30:00Z"), ev("b", "2026-01-01T11:50:00Z")], now);
    expect(w.map((e) => e.object)).toEqual(["Pod/b", "Pod/a"]);
    expect(warningsView(undefined, now)).toEqual([]);
  });

  it("dates a warning by its series, then last timestamp, event time and creation", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const at = (e: object) => warningsView([{ involvedObject: {}, ...e }], now)[0]?.at;
    const t = (m: number) => Date.parse(`2026-01-01T11:${m}:00Z`);
    expect(at({ series: { lastObservedTime: "2026-01-01T11:50:00Z" }, lastTimestamp: "2026-01-01T11:10:00Z" })).toBe(t(50));
    expect(at({ lastTimestamp: "2026-01-01T11:20:00Z", eventTime: "2026-01-01T11:10:00Z" })).toBe(t(20));
    expect(at({ eventTime: "2026-01-01T11:30:00Z", metadata: { creationTimestamp: "2026-01-01T11:10:00Z" } })).toBe(t(30));
    expect(at({ metadata: { creationTimestamp: "2026-01-01T11:40:00Z" } })).toBe(t(40));
  });

  it("names the E2 node part", () => {
    const r = e2View([{ inventoryName: "gnb_001", connectionStatus: "CONNECTED" }, { inventoryName: "gnbc_1", connectionStatus: "DISCONNECTED" }, { inventoryName: "gnbd_1" }, { inventoryName: "enb_1" }, { inventoryName: "x" }]);
    expect(r.map((n) => n.part)).toEqual(["CU-CP", "CU-UP", "DU", "eNB", "E2 node"]);
    expect(r.map((n) => n.connected)).toEqual([true, false, false, false, false]);
  });

  it("groups the parts of one gNB like the RIC agent", () => {
    const r = e2View([{ inventoryName: "gnb_001_001_00019b" }, { inventoryName: "gnbd_001_001_00019b_0" }, { inventoryName: "gnbc_001_001_00019b_1" }, { inventoryName: "ng_enb_001_01_1a" }, { inventoryName: "x" }]);
    expect(r.map((n) => n.gnb)).toEqual(["001-001/00019b", "001-001/00019b", "001-001/00019b", "001-01/1a", "x"]);
    expect(r[3].part).toBe("ng-eNB");
  });

  it("reads the A1 policy RICs and alarms", () => {
    expect(a1View({ rics: [{ ric_id: "ric1", state: "AVAILABLE", policytype_ids: ["1"] }] })).toEqual([{ id: "ric1", state: "AVAILABLE", available: true, types: 1 }]);
    expect(a1View(undefined)).toEqual([]);
    expect(countOf({ policytype_ids: ["1", "2"] }, "policytype_ids")).toBe(2);
    expect(alarmsView([{ managedObjectId: "o", perceivedSeverity: "MAJOR" }])[0]).toMatchObject({ object: "o", severity: "MAJOR" });
  });

  it("reads the A1 policy management v1 shapes", () => {
    expect(a1View({ rics: [{ ricId: "ric1", managedElementIds: ["g"], state: "UNAVAILABLE", policyTypeIds: ["1", "2"] }] })).toEqual([{ id: "ric1", state: "UNAVAILABLE", available: false, types: 2 }]);
    expect(countOf([{ policyTypeId: "1", nearRtRicId: "ric1" }], "policytype_ids")).toBe(1);
    expect(countOf(null, "policy_ids")).toBe(0);
  });

  it("builds dashboard links for known NodePorts", () => {
    const svc = { nonrtric: [{ Name: "controlpanel", Type: "NodePort", "Port(s)": "8182:30091/TCP,8082:30092/TCP" }], onap: [{ Name: "sdnc-web", Type: "ClusterIP", "Port(s)": "8080/TCP" }] };
    expect(dashboards(svc, "h")).toEqual([{ label: "NONRTRIC Control Panel", url: "http://h:30091/" }]);
  });

  it("lists what needs attention", () => {
    const v = platformView({ ns: podsOf(table(pod("b-0", "0/1", "Error", "2")), "ns") });
    const rows = attentionRows([v], [], alarmsView([{ managedObjectId: "o", specificProblem: "p", perceivedSeverity: "MAJOR" }]), []);
    expect(rows.map((r) => r.kind)).toEqual(["Pod", "Alarm"]);
    expect(rows[0].detail).toBe("Error · 2 restarts");
  });

  it("groups warning events by reason", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const ev = (name: string, ns: string, reason: string) => ({ reason, message: `m ${name}`, lastTimestamp: "2026-01-01T11:50:00Z", involvedObject: { kind: "Pod", name, namespace: ns } });
    const rows = attentionRows([], [], [], warningsView([ev("a", "x", "Pull"), ev("b", "y", "Pull"), ev("c", "x", "BackOff")], now));
    expect(rows.map((r) => [r.name, r.detail.split(":")[0]])).toEqual([["2 objects in x, y", "Pull"], ["Pod/c", "BackOff"]]);
  });
});

describe("rApp names, dashboard links and node capacity", () => {
  const svc = (Name: string, Type: string, ports: string) => ({ Name, Type, "Port(s)": ports });
  const nonrtric = [
    svc("controlpanel", "NodePort", "8182:30091/TCP"),
    svc("controlpanel-nodeport", "NodePort", "8182:30092/TCP"),
    svc("topology", "NodePort", "8080:30093/TCP"),
    svc("oran-nonrtric-kong-proxy", "NodePort", "80:30094/TCP"),
    svc("my-rapp-nodeport", "NodePort", "8080:30095/TCP,9090:30096/TCP"),
    svc("other-rapp", "ClusterIP", "8080/TCP"),
  ];

  it("shows the rApp name, falling back to its id", () => {
    expect(rappsView([{ rappId: "u-1", name: "Traffic rApp", state: "PRIMED" }, { rappId: "u-2", state: "COMMISSIONED" }]).map((r) => r.name)).toEqual(["Traffic rApp", "u-2"]);
  });

  it("lists the platform dashboards, UNMS and only the rApp node ports", () => {
    const services = { nonrtric: [...nonrtric, svc("controlpanel", "NodePort", "8182:30091/TCP")], onap: [svc("sdnc-web", "NodePort", "8080:30205/TCP")] };
    const links = dashboardLinks(services, "h", true);
    expect(links.map((l) => l.label)).toEqual(["NONRTRIC Control Panel", "SDNR Web", "UNMS", "my-rapp"]);
    expect(links[3].url).toBe("http://h:30095");
    expect(links[2].url).toBe("http://h:3000");
    expect(dashboardLinks({}, "h", false)).toEqual([]);
  });

  it("reads node capacity", () => {
    expect(nodeView({ status: { capacity: { cpu: "64", memory: "263000000Ki" } } })).toMatchObject({ cpu: 64, memory: 263000000 * 1024 });
    expect(quantity("500m")).toBe(0.5);
  });

  it("reads every quantity suffix", () => {
    expect([quantity("2T"), quantity("1P"), quantity("1E"), quantity("1Ti"), quantity("1Pi"), quantity("1Ei")]).toEqual([2e12, 1e15, 1e18, 1024 ** 4, 1024 ** 5, 1024 ** 6]);
    expect([Math.round(quantity("100n") * 1e7), Math.round(quantity("5u") * 1e6), quantity("1e3"), quantity("2Zi"), quantity("")]).toEqual([1, 5, 1000, 0, 0]);
  });

  it("keeps one link per label", () => {
    const links = dashboardLinks({ nonrtric: [svc("my-rapp", "NodePort", "80:30001/TCP"), svc("my-rapp-nodeport", "NodePort", "80:30002/TCP")] }, "h", false);
    expect(links).toEqual([{ label: "my-rapp", url: "http://h:30001" }]);
  });

  it("carries the platform's earliest start", () => {
    expect(platformView({}, 123).since).toBe(123);
  });

  it("lists every exposed node port of the services", () => {
    const rows = { nonrtric: [{ Name: "controlpanel", Type: "NodePort", "Port(s)": "8182:30091/TCP,8082:30092/TCP" }, { Name: "db", Type: "ClusterIP", "Port(s)": "5432/TCP" }] };
    expect(nodePorts(rows)).toEqual([{ service: "controlpanel", namespace: "nonrtric", port: 8182, node_port: 30091 }, { service: "controlpanel", namespace: "nonrtric", port: 8082, node_port: 30092 }]);
  });
});
