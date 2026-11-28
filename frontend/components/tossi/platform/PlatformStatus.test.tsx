import { renderToString } from "react-dom/server";
import { ClusterError } from "@/utils/cluster/api";
import { platformView, podsOf } from "@/utils/cluster/model";

const COLS = ["Name", "Ready", "Status", "Restarts", "Age"].map((name) => ({ name }));
const view = (status: string, ready: string) => platformView({ ns: podsOf({ columnDefinitions: COLS, rows: [{ cells: ["a-0", ready, status, "0", "1d"] }] }, "ns") });
const ok = (data: unknown) => ({ data, error: null });
const E2 = [{ name: "gnb_001", part: "CU-CP", status: "CONNECTED", connected: true }];
const svc = (Name: string, Type: string, ports: string) => ({ Name, Type, "Port(s)": ports });
const state = { services: { nonrtric: [svc("controlpanel", "NodePort", "8182:30091/TCP"), svc("topology", "NodePort", "8080:30001/TCP"), svc("oran-nonrtric-kong-proxy", "NodePort", "80:30002/TCP"), svc("demo-rapp-nodeport", "NodePort", "8080:30095/TCP")], onap: [svc("sdnc-web", "NodePort", "8080:30205/TCP")] } as Record<string, object[]>, usage: { view: undefined as unknown, stale: false, error: "", capacity: { cpu: 8, mem: 32 * 2 ** 30 }, pending: false }, platform: { view: view("Running", "1/1") as ReturnType<typeof view> | undefined, error: null as Error | null, at: 1700000000000 }, warnings: [] as unknown[], e2: ok(E2) as Record<string, unknown> };

jest.mock("@/utils/cluster/hooks", () => ({
  usePlatform: () => state.platform,
  useA1: () => ok({ rics: [{ id: "ric1", state: "AVAILABLE", available: true, types: 1 }], types: 1, policies: 2 }),
  useE2: () => state.e2,
  useXapps: () => ok([{ name: "handover-xapp", version: "1.0.0", status: "deployed", instances: 1 }]),
  useRapps: () => ok([]),
  useInfoTypes: () => ok(["ran-alerts-events"]),
  useNamespaces: () => ({ data: { names: ["nonrtric", "onap", "tossi-unms"], created: {} } }),
  useServices: () => state.services,
  useNodes: () => ok([{ name: "four", ready: true, pressure: [], version: "v1.32.8" }, { name: "five", ready: true, pressure: [], version: "v1.32.8" }]),
  useWarnings: () => ({ data: state.warnings, error: null }),
  useRicAlarms: () => ok([]),
}));

jest.mock("@/utils/cluster/usage", () => ({ useUsage: () => state.usage }));

import { PlatformStatus } from "./PlatformStatus";

describe("PlatformStatus", () => {
  it("renders the tiles and cards from data", () => {
    const html = renderToString(<PlatformStatus />);
    for (const t of ["Platform", "Cluster four +1 · 2 nodes · updated ", "SMO", "Near-RT RIC", "UNMS", "Kubernetes", "1 of 1 pod ready", "A1: 1 of 1 RIC available", "2 policies", "E2: 1 of 1 node connected", "1 xApp", "2 nodes ready · v1.32.8", "0 warnings in the last hour", "gnb_001", "CU-CP", "ric1", "handover-xapp", "1 information type", "No rApps registered", "Needs attention"]) expect(html).toContain(t);
    expect(html).toContain("All platform components are running.");
  });

  it("links the dashboards, UNMS and the rApps, in new tabs", () => {
    const html = renderToString(<PlatformStatus />);
    for (const t of ["Dashboards", "NONRTRIC Control Panel", "SDNR Web", ">UNMS</a>", ":30091/", ":3000\"", ">demo-rapp</a>", ":30095\"", 'target="_blank"']) expect(html).toContain(t);
    for (const t of ["topology", "kong", "30001", "30002", "demo-rapp-nodeport"]) expect(html).not.toContain(t);
  });

  it("shows one resource row per platform and a total, with the top pods", () => {
    state.usage.view = { rows: [{ key: "smo", title: "SMO", cpu: 1.5, mem: 8 * 2 ** 30, trend: [1, 2] }, { key: "other", title: "Other", cpu: 0.2, mem: 2 ** 30, trend: [] }, { key: "total", title: "Total", cpu: 1.7, mem: 9 * 2 ** 30, trend: [] }], top: [{ name: "onap/a-0", mem: 3 * 2 ** 30, cpu: 0.7 }] };
    const html = renderToString(<PlatformStatus />);
    for (const t of ["Resource use", "Node capacity 8.00 cores · 32.0 GiB", "SMO", "Other", "Total", "1.50 cores · 18.8%", "8.0 GiB · 25.0%", "t-ml-spark", "Top pods by memory", "onap/a-0", "3.0 GiB", "0.70 cores"]) expect(html).toContain(t);
    expect(html).not.toContain("come from the cluster's Prometheus");
    state.usage.view = undefined;
  });

  it("flags stale use and shows an error in place of the install note", () => {
    state.usage.view = { rows: [], top: [] };
    state.usage.stale = true;
    expect(renderToString(<PlatformStatus />)).toContain("Prometheus not answering, showing the last answer");
    state.usage.view = undefined;
    state.usage.stale = false;
    state.usage.error = "proxy refused";
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain("proxy refused");
    expect(html).not.toContain("installed with the Near-RT RIC");
    state.usage.error = "";
  });

  it("says where use comes from when Prometheus is missing", () => {
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain("CPU and memory use come from the cluster&#x27;s Prometheus, installed with the Near-RT RIC.");
    expect(html).toContain("Node capacity 8.00 cores");
  });

  it("lists what is not running", () => {
    state.platform = { ...state.platform, view: view("CrashLoopBackOff", "0/1") };
    const html = renderToString(<PlatformStatus />);
    expect(html).not.toContain("All platform components are running.");
    expect(html).toContain("ns/a-0");
    expect(html).toContain("Degraded");
  });

  it("shows the not-connected card on 503", () => {
    state.platform = { view: undefined, error: new ClusterError("The cluster is not connected to this NMS.", 503), at: 0 };
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain("The cluster is not connected to this NMS.");
    expect(html).toContain("See Live platform data in BUILD.md.");
    expect(html).not.toContain("E2 nodes");
    expect(html).not.toContain("All platform components are running.");
  });

  it.each([403, 502, 404])("shows the error text, not all-good, on %i", (code) => {
    state.platform = { view: undefined, error: new ClusterError(`forbidden ${code}`, code), at: 0 };
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain(`forbidden ${code}`);
    expect(html).not.toContain("BUILD.md");
    expect(html).not.toContain("All platform components are running.");
  });

  it("shows no verdict while the pods are still being read", () => {
    state.platform = { view: undefined, error: null, at: 0 };
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain("Reading…");
    expect(html).not.toContain("Needs attention");
    expect(html).not.toContain("All platform components are running.");
  });

  it("says a block is not deployed when its query is idle, and not answering when it fails after data", () => {
    state.platform = { ...state.platform, view: view("Running", "1/1") };
    state.e2 = { data: undefined, error: null, fetchStatus: "idle", isPending: true };
    expect(renderToString(<PlatformStatus />)).toContain("Not deployed");
    state.e2 = { data: E2, error: new Error("gone") };
    const html = renderToString(<PlatformStatus />);
    expect(html).toContain("gnb_001");
    expect(html).toContain("The E2 manager not answering, showing the last answer");
    state.e2 = ok(E2);
  });
});
