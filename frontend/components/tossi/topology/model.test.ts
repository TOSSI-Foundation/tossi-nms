// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { PAD, TYPE, buildTopology, fitText, smoGroups, tally, textW, type Inputs } from "./model";
import type { Cell, Proc } from "@/utils/ran/api";

const gnb = (state: Proc["state"]): Proc =>
  ({ id: "4", binary: "/opt/ocudu/apps/gnb/gnb", config: "configs/gnb_rfsim.yaml", state, endpoint: "127.0.0.1:8001", peers: { amf: "10.10.1.111:38412", rus: [], sdr: "rfsimulator", cells: [] } }) as unknown as Proc;
const cell = (pci: number, ues: number, stale = false): Cell =>
  ({ endpoint: "127.0.0.1:8001", pci, stale, dl_bps: 4e7, ul_bps: 1e7, ues: Array.from({ length: ues }, (_, i) => ({ rnti: 0x4600 + i, pci })), config: { band: 78, bw_mhz: 40 } }) as unknown as Cell;

const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  core: { read: true, deployed: true, server: "10.10.1.111", nfs: ["amf", "smf", "nrf", "eupf"].map((nf) => ({ nf, state: "up" })), gnbsAtAmf: 1, sessions: 5 },
  ran: { read: true, server: "10.10.1.113", procs: [gnb("running")], cells: [cell(1, 3), cell(2, 2)] },
  ric: { read: true, deployed: false, server: "", phase: "", e2: null, xapps: [] },
  smo: { read: true, deployed: false, server: "", phase: "", a1: null, o1: null },
  mcx: { read: true, deployed: false, running: false, server: "" },
  ...over,
});
const linkOf = (t: ReturnType<typeof buildTopology>, iface: string) => t.links.find((l) => l.iface === iface)!;

test("a running gNB on the AMF's list: N2 and N3 up, RIC and SMO drawn as not deployed", () => {
  const t = buildTopology(inputs());
  expect(t.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["gnb-4", "nf-AMF", "nf-SMF", "nf-UPF", "nf-NRF", "ric", "smo", "dn"]));
  expect(t.nodes.filter((n) => n.kind === "cell")).toHaveLength(2);
  expect(linkOf(t, "N2").state).toBe("up");
  expect(linkOf(t, "N3").state).toBe("up");
  expect(linkOf(t, "E2").state).toBe("none");
  const k = tally(t);
  expect(k.absent.map((n) => n.id)).toEqual(expect.arrayContaining(["ric", "smo", "mcx"]));
  expect(k.down).toHaveLength(0);
});

test("the AMF lists no gNB while the gNB runs: N2 is down", () => {
  const t = buildTopology(inputs({ core: { ...inputs().core, gnbsAtAmf: 0 } }));
  expect(linkOf(t, "N2").state).toBe("down");
  expect(tally(t).linksDown.map((l) => l.iface)).toContain("N2");
});

test("a failed gNB and a stale cell are not running; TOSSI RAN not answering is not read, not down", () => {
  const t = buildTopology(inputs({ ran: { read: true, server: "", procs: [gnb("failed")], cells: [cell(1, 0, true)] } }));
  expect(t.nodes.find((n) => n.id === "gnb-4")?.state).toBe("down");
  expect(t.nodes.find((n) => n.kind === "cell")?.state).toBe("down");
  const off = buildTopology(inputs({ ran: { read: false, server: "", procs: [], cells: [] } }));
  expect(off.nodes.find((n) => n.id === "gnb")?.state).toBe("unknown");
});

test("RANs on other servers: a frame each, N2 matched by the address the AMF lists", () => {
  const others = [
    { stack: "split72-cu-du-dapp", server: "ran-two", address: "10.10.1.117", state: "running" },
    { stack: "liteon-7.2", server: "ran-three", address: "10.10.1.120", state: "running" },
  ];
  const t = buildTopology(inputs({ ran: { ...inputs().ran, others }, core: { ...inputs().core, gnbsAtAmf: 2, gnbAt: ["10.10.1.113", "10.10.1.117"] } }));
  expect(t.frames.filter((f) => f.id.startsWith("f-ran")).map((f) => f.where)).toEqual(["10.10.1.113", "10.10.1.117", "10.10.1.120"]);
  const n2 = (id: string) => t.links.find((l) => l.iface === "N2" && l.a === id)!.state;
  expect(n2("gnb-4")).toBe("up");
  expect(n2("ran-10.10.1.117")).toBe("up");
  expect(n2("ran-10.10.1.120")).toBe("down");
});

test("a RAN on another server read in full: its own CU, DU, cells and UEs, its ids apart from the first RAN's", () => {
  const cu = { ...gnb("running"), id: "1", binary: "build/apps/cu/ocu", endpoint: null } as unknown as Proc;
  const du = { ...gnb("running"), id: "2", binary: "build/apps/du/odu", endpoint: "127.0.0.1:8001", peers: { amf: null, rus: ["10.10.2.31"], sdr: null, cells: [] } } as unknown as Proc;
  const others = [{ stack: "split72", server: "ran-two", address: "10.10.1.117", state: "running", detail: { procs: [cu, du], cells: [cell(11, 4)] } }];
  const t = buildTopology(inputs({ ran: { ...inputs().ran, others }, core: { ...inputs().core, gnbAt: ["10.10.1.113", "10.10.1.117"] } }));
  expect(t.nodes.filter((n) => n.kind === "cell")).toHaveLength(3);
  expect(t.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["r1-cu-1", "r1-du-2"]));
  expect(t.links.find((l) => l.iface === "F1" && l.b === "r1-cu-1")?.state).toBe("up");
  // no radio is drawn: the DU names its O-RU in its facts, and the cell links to the DU
  expect(t.nodes.some((n) => n.id.includes("radio"))).toBe(false);
  expect(t.nodes.find((n) => n.id === "r1-du-2")?.facts).toContainEqual(["O-RU", "10.10.2.31"]);
  expect(t.links.find((l) => l.iface === "N2" && l.a === "r1-cu-1")?.state).toBe("up");
  expect(t.links.find((l) => l.iface === "N3" && l.a === "r1-cu-1")?.state).toBe("up");
});

test("the SMO's components as its functions: one part not running marks its function", () => {
  const g = smoGroups([{ name: "policymanagementservice", up: true }, { name: "onap-sdnc", up: false }, { name: "onap-strimzi-kafka", up: true }, { name: "something-new", up: true }]);
  expect(g.map((x) => x.title)).toEqual(["Non-RT RIC", "OAM", "Platform"]);
  expect(g[1].chips).toEqual([{ label: "SDNC (O1)", up: false }]);
  expect(g[2].chips.map((c) => c.label)).toEqual(["Kafka", "Other"]);
});

test("cards grow to their names: a long pod name fits, nothing overlaps, and past the widest the name is cut in its middle", () => {
  const proc = (id: string, bin: string, endpoint: string, state: Proc["state"] = "running") =>
    ({ id, binary: `/opt/ocudu/apps/${bin}/${bin}`, config: "c.yaml", state, endpoint, peers: { amf: "", rus: [], sdr: "", cells: [] } }) as unknown as Proc;
  const t = buildTopology(inputs({
    ran: { read: true, server: "10.10.1.113", procs: [proc("rfsim-cu-7c9d5b8f4-x2kqp", "cu", "127.0.0.1:8000"), proc("rfsim-du-88b9fd7c5-g95qv", "du", "127.0.0.1:8001")], cells: [cell(1, 3)] },
  }));
  const cards = t.nodes.filter((n) => n.kind === "box" || n.kind === "cell");
  for (const n of cards) {
    // the name and the line fit in the card
    expect(PAD.left + textW(fitText(n.label, n.w - PAD.left - PAD.right, TYPE.name, true), TYPE.name) + PAD.right).toBeLessThanOrEqual(n.w);
    expect(fitText(n.label, n.w - PAD.left - PAD.right, TYPE.name, true)).toBe(n.label);
  }
  // no two parts overlap
  const parts = t.nodes.filter((n) => n.kind !== "frame");
  for (const a of parts) for (const b of parts) {
    if (a === b) continue;
    const apart = Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2;
    expect(apart).toBe(true);
  }
  // every part sits inside the drawing, and the RAN's frame holds its parts
  const ran = t.frames.find((f) => f.id === "f-ran")!;
  for (const n of t.nodes) expect(n.x + n.w / 2).toBeLessThanOrEqual(t.W);
  for (const n of t.nodes.filter((n) => n.area === "ran")) expect(n.x + n.w / 2).toBeLessThanOrEqual(ran.x + ran.w);
  // the core starts right of the RAN
  expect(t.frames.find((f) => f.id === "f-core")!.x).toBeGreaterThan(ran.x + ran.w);
  // a name too long for the widest card: cut in its middle, its suffix kept
  const cut = fitText("DU #" + "a".repeat(80) + "-g95qv", 195, TYPE.name, true);
  expect(cut).toContain("…");
  expect(cut.endsWith("g95qv")).toBe(true);
  expect(textW(cut, TYPE.name)).toBeLessThanOrEqual(195);
});
