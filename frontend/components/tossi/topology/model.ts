// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The Topology page's model (plan: tossi-nms-ui-research/TOPOLOGY-DESIGN.md): every part of the network and the links
// between them, placed as a 3GPP / O-RAN reference architecture. Left to right as a packet travels: UEs, cells,
// DU, CU (one gNB box for a monolithic gNB), the core (its functions on one service bus; AMF, SMF, UPF under it), the
// data network. Each RAN server's RAN in its own frame, one under the other. The Near-RT RIC and the SMO above.
// Pure: the page reads the backends (useTopology) and draws what this returns (Diagram).
import { hex, type Cell, type Proc } from "@/utils/ran/api";

/** up: running; down: deployed, not running; absent: not deployed; unknown: its source does not answer */
export type PartState = "up" | "down" | "absent" | "unknown";
/** up; down: both ends there, the link is not; none: not connected (an end not deployed, or never set up) */
export type LinkState = "up" | "down" | "none";
export type Area = "ran" | "core" | "dn" | "ric" | "smo";
export type Fact = [string, string];
export type Chip = { label: string; up: boolean };

export type TNode = {
  id: string;
  label: string;
  sub?: string;
  /** the sub line is an address or an identifier (Plex Mono) */
  mono?: boolean;
  kind: "box" | "chip" | "ue" | "cell" | "frame";
  area: Area;
  state: PartState;
  /** the state's word, when not the state's own */
  word?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  href?: string;
  facts: Fact[];
  /** the server it runs on: the drawing gives each server its own colour */
  server?: string;
  /** small parts drawn inside a frame, by group (the RIC's xApps; the SMO's functions) */
  groups?: { title: string; cols: number; chips: Chip[] }[];
};
export type TLink = {
  id: string;
  a: string;
  b: string;
  iface: string;
  state: LinkState;
  /** how the link's state is known, in a sentence */
  how: string;
  points: [number, number][];
  /** where the interface name sits, when not at the middle of the drawn link */
  at?: [number, number];
  /** a stub to the core's service bus: no name of its own */
  bus?: boolean;
};
export type TFrame = { id: string; label: string; where: string; x: number; y: number; w: number; h: number; state: "up" | "absent" | "unknown"; href?: string; note?: string };
export type Topology = { nodes: TNode[]; links: TLink[]; frames: TFrame[]; bus: { x1: number; x2: number; y: number } | null; W: number; H: number };

export type CoreIn = {
  read: boolean;
  deployed: boolean;
  server: string;
  /** each network function and its state ("eupf", "upf" and "bess" are the UPF) */
  nfs: { nf: string; state: PartState }[];
  /** gNBs on the AMF's own list of N2 associations; null: not read */
  gnbsAtAmf: number | null;
  /** the address each of those connects from, when the AMF says */
  gnbAt?: string[] | null;
  sessions: number | null;
  dnn?: string;
  pool?: string;
  upf?: string;
};
/** a RAN on another server: what the RAN deploy agent knows of it, and its RAN backend's processes and cells when read */
export type OtherRan = { stack: string; group?: string; server: string; address: string; state: string; detail?: { procs: Proc[]; cells: Cell[] } | null };
export type RanIn = { read: boolean; server: string; stack?: string; procs: Proc[]; cells: Cell[]; others?: OtherRan[] };
export type RicIn = { read: boolean; deployed: boolean; server: string; phase: string; e2: { part: string; up: boolean }[] | null; xapps: { name: string; up: boolean }[] };
/** parts: the SMO's components, each running or not */
export type SmoIn = { read: boolean; deployed: boolean; server: string; phase: string; a1: boolean | null; o1: number | null; parts?: { name: string; up: boolean }[] };
export type McxIn = { read: boolean; deployed: boolean; running: boolean; server: string };
export type Inputs = { core: CoreIn; ran: RanIn; ric: RicIn; smo: SmoIn; mcx: McxIn };

// ---- geometry (viewBox units; the page scales the drawing to its width, about 0.9 on a laptop) ----
// Each frame is as big as what it holds: the RIC and SMO by their chips, the core by its functions, each RAN by its cells
// and its widest cards. The drawing is as wide as its frames.
const TOP = 16; // the RIC and SMO band
/** a chip in the RIC and SMO frames; three rows of them at most per group */
export const CHIP = { w: 74, gap: 3, h: 15, row: 19, rows: 3 };
type Group = { title: string; cols: number; chips: Chip[] };
const groupW = (g: Group) => g.cols * (CHIP.w + CHIP.gap) + 8;
/** a RIC or SMO frame's size: its title and state, then its groups of chips side by side */
const bandSize = (gs: Group[], min: number) => ({
  w: Math.max(min, 16 + gs.reduce((a, g) => a + groupW(g), 0)),
  h: gs.length ? 61 + Math.max(...gs.map((g) => Math.min(CHIP.rows, Math.ceil(g.chips.length / g.cols)))) * CHIP.row : 44,
});
const ROW = 38; // one cell (and its UEs) per row
const BOX = 32; // a part: its name and one line

// ---- text: a card is as wide as its words, up to a most; past that its name is cut ----
/** the font sizes a card's name and its line are drawn at (Diagram's styles); the name is semibold, a little wider */
export const TYPE = { name: 10.4, sub: 8.5, chip: 8.8, xapp: 8 };
/** about how wide `s` is drawn at `px`, in viewBox units: IBM Plex Sans, by the width of each kind of letter */
export function textW(s: string, px: number) {
  let em = 0;
  for (const c of s) em += /[il.,:;|!'\s-]/.test(c) ? 0.3 : /[mwMW@…]/.test(c) ? 0.88 : /[A-Z#%&]/.test(c) ? 0.68 : /\d/.test(c) ? 0.6 : 0.56;
  return em * px;
}
/** `s` as it fits in `room`: cut at its end, or in its middle (a pod's name keeps its own suffix) */
export function fitText(s: string, room: number, px: number, middle = false) {
  if (textW(s, px) <= room) return s;
  for (let n = s.length - 1; n > 1; n--) {
    const t = middle ? `${s.slice(0, Math.ceil(n / 2))}…${s.slice(s.length - Math.floor(n / 2))}` : `${s.slice(0, n)}…`;
    if (textW(t, px) <= room) return t;
  }
  return "…";
}
/** a card's text starts this far in, and keeps this much room on its right */
export const PAD = { left: 17, right: 8 };
/** a card's width: its names and lines (the widest wins), at least `min`, at most `max` */
const cardW = (min: number, max: number, names: string[], subs: string[] = []) =>
  Math.min(max, Math.max(min, ...names.map((s) => Math.ceil(PAD.left + PAD.right + textW(s, TYPE.name))), ...subs.map((s) => Math.ceil(PAD.left + PAD.right + textW(s, TYPE.sub)))));
const MAXW = 220; // a RAN card at its widest
const SUPPORT = ["NRF", "AUSF", "UDM", "UDR", "PCF", "NSSF", "NEF", "NWDAF", "SENF", "LMF"];
const UPF_NAMES = new Set(["UPF", "EUPF", "BESS", "BESS-UPF"]);

const ROLE: Record<string, "gnb" | "cu" | "du"> = { gnb: "gnb", ocu: "cu", odu: "du", odu_high: "du" };
const roleOf = (p: Proc) => ROLE[p.binary.split("/").pop() ?? ""];
const procState = (p: Proc): PartState => (p.state === "running" ? "up" : "down");
/** the gNBs, CUs and DUs that run or have failed: what the drawing shows */
const drawn = (ps: Proc[]) => ps.filter((x) => roleOf(x) && (x.state === "running" || x.state === "failed"));
const nameOf = (x: Proc) => `${{ gnb: "gNB", cu: "CU", du: "DU" }[roleOf(x)]} #${x.id}`;
const failedWord = (x: Proc) => (x.state === "running" ? undefined : `Failed${x.exit_code != null ? `, exit ${x.exit_code}` : ""}`);
const cellSub = (c: Cell) => (c.config ? `n${c.config.band}, ${c.config.bw_mhz} MHz` : undefined);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const mbit = (bps: number) => `${(bps / 1e6).toFixed(1)} Mbit/s`;
const base = (s: string) => s.split("/").pop() ?? s;

// the SMO's components by what they do: [group, part, its components]
const SMO_PARTS: [string, string, RegExp][] = [
  ["Non-RT RIC", "A1 Policy", /policymanagement/], ["Non-RT RIC", "Information", /informationservice/], ["Non-RT RIC", "rApp Manager", /rappmanager/],
  ["Non-RT RIC", "CAPIF", /capif/], ["Non-RT RIC", "Services", /servicemanager/], ["Non-RT RIC", "Gateway", /gateway|kong/],
  ["Non-RT RIC", "Control Panel", /controlpanel/], ["Non-RT RIC", "DMaaP Adapter", /dmaap/], ["Non-RT RIC", "A1 Simulator", /a1-?sim/],
  ["Non-RT RIC", "A1 Controller", /a1-?controller/], ["Non-RT RIC", "DME", /dme/],
  ["OAM", "SDNC (O1)", /sdnc/], ["OAM", "VES Collector", /ves/], ["OAM", "File Collector", /dfc|datafile/], ["OAM", "PM data", /pmlog|ranpm|pm-/],
  ["OAM", "Topology", /topology|teiv/],
  ["Platform", "Kafka", /kafka|strimzi|zookeeper/], ["Platform", "ONAP policy", /onap-policy|policy-(api|pap)/], ["Platform", "CPS", /cps/],
  ["Platform", "Databases", /mariadb|postgres|influx|minio|redis|mongo/], ["Platform", "Access", /keycloak|opa/], ["Platform", "Bundle Server", /bundle/],
];
const SMO_GROUPS: [string, number][] = [["Non-RT RIC", 3], ["OAM", 2], ["Platform", 2]];
/** the SMO's components as its functions, each running when every component of it runs */
export function smoGroups(parts: { name: string; up: boolean }[]): Group[] {
  const by = new Map<string, Map<string, boolean>>();
  for (const p of parts) {
    const hit = SMO_PARTS.find(([, , re]) => re.test(p.name.toLowerCase()));
    const [g, label] = hit ? [hit[0], hit[1]] : ["Platform", "Other"];
    const m = by.get(g) ?? new Map<string, boolean>();
    m.set(label, (m.get(label) ?? true) && p.up);
    by.set(g, m);
  }
  return SMO_GROUPS.filter(([g]) => by.has(g)).map(([title, cols]) => ({ title, cols, chips: Array.from(by.get(title)!, ([label, up]) => ({ label, up })) }));
}

/** an orthogonal path from a to b through a vertical at `mx` (the middle by default) */
function elbow(a: [number, number], b: [number, number], mx = (a[0] + b[0]) / 2): [number, number][] {
  if (a[1] === b[1]) return [a, b];
  return [a, [mx, a[1]], [mx, b[1]], b];
}
const linkState = (a: PartState, b: PartState, up: boolean | null): LinkState =>
  a === "absent" || b === "absent" ? "none" : a === "unknown" || b === "unknown" ? "none" : up === null ? (a === "up" && b === "up" ? "up" : "down") : up ? "up" : "down";
const BOTH = "Both ends running: the backends do not report this link itself.";

export function buildTopology(inp: Inputs): Topology {
  const nodes: TNode[] = [];
  const links: TLink[] = [];
  const frames: TFrame[] = [];
  const node = (n: Omit<TNode, "facts"> & { facts?: Fact[] }) => {
    const x: TNode = { facts: [], ...n };
    nodes.push(x);
    return x;
  };
  const link = (l: Omit<TLink, "id"> & { id?: string }) => links.push({ ...l, id: l.id ?? `${l.a}~${l.b}~${l.iface}` });
  const R = (n: TNode): [number, number] => [n.x + n.w / 2, n.y];
  const L = (n: TNode): [number, number] => [n.x - n.w / 2, n.y];
  const T = (n: TNode): [number, number] => [n.x, n.y - n.h / 2];
  const B = (n: TNode): [number, number] => [n.x, n.y + n.h / 2];

  // the Near-RT RIC and the SMO above, each as big as its chips: the frames below start under the taller
  const { ric, smo } = inp;
  const ricState: PartState = !ric.read ? "unknown" : ric.deployed ? (ric.phase === "failed" || ric.phase === "failing" ? "down" : "up") : "absent";
  const smoState: PartState = !smo.read ? "unknown" : smo.deployed ? (smo.phase === "failed" || smo.phase === "failing" ? "down" : "up") : "absent";
  const ricGroups: Group[] = ric.xapps.length ? [{ title: "xApps", cols: 3, chips: ric.xapps.map((x) => ({ label: x.name, up: x.up })) }] : [];
  const smoParts = smo.parts ?? [];

  // ---- the columns, each as wide as its widest card: UEs, cells, DUs, CUs (a gNB over the DU and CU), then the core ----
  const { ran } = inp;
  const sets = [{ procs: ran.procs, cells: ran.cells }, ...(ran.others ?? []).flatMap((o) => (o.detail ? [o.detail] : []))];
  const allProcs = sets.flatMap((s) => drawn(s.procs)), allCells = sets.flatMap((s) => s.cells);
  const names = (r: string) => allProcs.filter((x) => roleOf(x) === r).map(nameOf);
  const WID = {
    ue: 64,
    cell: cardW(96, MAXW, allCells.map((c) => `PCI ${c.pci}`), [...allCells.flatMap((c) => cellSub(c) ?? []), "Not reporting"]),
    du: cardW(84, MAXW, names("du"), ["Not running", "10 cells"]),
    cu: cardW(84, MAXW, names("cu"), ["Not running", "10 DUs"]),
    gnb: cardW(136, MAXW, names("gnb"), ["CU and DU in one", "No gNB running", ...allProcs.filter((x) => roleOf(x) === "gnb").flatMap((x) => failedWord(x) ?? [])]),
    other: cardW(184, MAXW, (ran.others ?? []).map((o) => o.stack), (ran.others ?? []).flatMap((o) => [o.group ?? "", o.state])),
  };
  const RAN = { x: 16, w: 0 };
  const left = { ue: RAN.x + 8, cell: 0, du: 0, cu: 0, gnb: 0, other: 0 };
  left.cell = left.ue + WID.ue + 36;
  left.du = left.cell + WID.cell + 54;
  left.cu = left.du + WID.du + 56;
  left.gnb = left.du + 44;
  left.other = left.du + 40;
  /** each column's middle */
  const X = { ue: left.ue + WID.ue / 2, cell: left.cell + WID.cell / 2, du: left.du + WID.du / 2, cu: left.cu + WID.cu / 2, gnb: left.gnb + WID.gnb / 2, other: left.other + WID.other / 2 };
  // room on the right of the CU for the N2 and N3 names
  RAN.w = Math.max(560, Math.max(left.cu + WID.cu, left.gnb + WID.gnb, left.other + WID.other) + 78 - RAN.x);
  const CORE = { x: RAN.x + RAN.w + 104, w: 320 };
  const DN = { x: CORE.x + CORE.w + 60, w: 164 };
  const W = DN.x + DN.w + 16;
  const smoFns = smoState === "absent" ? [] : smoGroups(smoParts);
  // the RIC ends where the RAN does, so E2 drops straight onto its CU and DU (it reaches over the DU); the SMO ends at the drawing's right
  const ricBox = bandSize(ricGroups, Math.max(280, RAN.x + RAN.w - X.du + 20)), smoBox = bandSize(smoFns, 300);
  const RIC_F = { x: RAN.x + RAN.w - ricBox.w, w: ricBox.w, h: ricBox.h };
  const SMO_F = { x: W - 16 - smoBox.w, w: smoBox.w, h: smoBox.h };
  const BODY = TOP + Math.max(RIC_F.h, SMO_F.h) + 34; // the RAN, core and data network frames start here

  // ---- TOSSI RAN: one frame per RAN server, each with its gNBs (or CUs and DUs), cells and UEs ----
  type Cu = { node: TNode; address: string };
  const cus: Cu[] = []; // each CU (or gNB): where N2 and N3 leave
  let e2To: TNode[] = []; // the first RAN's first CU and DU (or gNB): where E2 arrives
  let y = BODY;

  /** one RAN server's RAN in full: `p` prefixes its ids (the first RAN's are bare) */
  function drawRan(p: string, server: string, read: boolean, allProcs: Proc[], allCells: Cell[]) {
    const procs = drawn(allProcs);
    type Group = { gnb?: Proc; cus: Proc[]; dus: Proc[]; cells: Cell[] };
    const groups: Group[] = procs.filter((x) => roleOf(x) === "gnb").map((g) => ({ gnb: g, cus: [], dus: [], cells: [] }));
    const split = procs.filter((x) => roleOf(x) !== "gnb");
    if (split.length) groups.push({ cus: split.filter((x) => roleOf(x) === "cu"), dus: split.filter((x) => roleOf(x) === "du"), cells: [] });
    for (const c of allCells) {
      const g = groups.find((x) => [x.gnb, ...x.cus, ...x.dus].some((q) => q?.endpoint && q.endpoint === c.endpoint)) ?? groups[0];
      if (g) g.cells.push(c);
      else groups.push({ cus: [], dus: [], cells: [c] });
    }
    for (const g of groups) g.cells.sort((a, b) => a.pci - b.pci);
    // the radio its configuration names (an O-RU by its MAC address, or the SDR or RF simulator): in its facts, not drawn
    const radio = (x: Proc): Fact[] => (x.peers?.rus.length ? [["O-RU", x.peers.rus.join(", ")]] : x.peers?.sdr ? [["Radio", x.peers.sdr === "rfsimulator" ? "RF simulator" : x.peers.sdr]] : []);
    const facts = (x: Proc, more: Fact[] = []): Fact[] => [["Process", base(x.binary)], ["Config", base(x.config)], ...more, ...radio(x), ["Server", server || "not known"]];
    let at = y + 12;
    const first: TNode[] = [];
    if (!groups.length) {
      const st: PartState = !read ? "unknown" : "absent";
      const g = node({ id: `${p}gnb`, label: "gNB", sub: st === "absent" ? "No gNB running" : undefined, kind: "box", area: "ran", state: st, x: X.gnb, y: at + ROW / 2, w: WID.gnb, h: BOX, href: "/ran/deploy",
        facts: [["State", st === "absent" ? "No gNB, CU or DU is running" : "TOSSI RAN does not answer"]] });
      first.push(g), cus.push({ node: g, address: server });
      at += ROW;
    }
    groups.forEach((g, gi) => {
      const rows = Math.max(g.cells.length, g.dus.length, 1);
      const top = at;
      const mid = top + (rows * ROW) / 2;
      const rowY = (i: number) => top + i * ROW + ROW / 2;
      const tag = `${p}g${gi}`;
      let cuNode: TNode;
      const duNodes: TNode[] = [];
      if (g.gnb) {
        const x = g.gnb;
        cuNode = node({
          id: `${p}gnb-${x.id}`, label: nameOf(x), sub: "CU and DU in one", kind: "box", area: "ran", state: procState(x), x: X.gnb, y: mid, w: WID.gnb, h: BOX, href: "/ran/overview",
          word: failedWord(x),
          facts: facts(x, [["Remote control", x.endpoint ?? "off"], ["AMF", x.peers?.amf ?? "not set"]]),
        });
        duNodes.push(cuNode);
      } else {
        const cu = g.cus[0];
        cuNode = node({
          id: cu ? `${p}cu-${cu.id}` : `${tag}-cu`, label: cu ? nameOf(cu) : "CU", sub: cu ? plural(g.dus.length, "DU") : "Not running", kind: "box", area: "ran", state: cu ? procState(cu) : "absent", x: X.cu, y: mid, w: WID.cu, h: BOX,
          href: "/ran/overview", facts: cu ? facts(cu, [["AMF", cu.peers?.amf ?? "not set"]]) : [],
        });
        const dus = g.dus.length ? g.dus : [undefined];
        dus.forEach((d, i) => {
          const dn = node({
            id: d ? `${p}du-${d.id}` : `${tag}-du`, label: d ? nameOf(d) : "DU", sub: d ? plural(g.cells.filter((c) => c.endpoint === d.endpoint).length || (dus.length === 1 ? g.cells.length : 0), "cell") : "Not running", kind: "box", area: "ran", state: d ? procState(d) : "absent",
            x: X.du, y: dus.length === 1 ? mid : rowY(i), w: WID.du, h: BOX, href: "/ran/overview",
            facts: d ? facts(d, [["Remote control", d.endpoint ?? "off"]]) : [],
          });
          duNodes.push(dn);
          link({ a: dn.id, b: cuNode.id, iface: "F1", state: linkState(dn.state, cuNode.state, null), how: BOTH, points: elbow(R(dn), L(cuNode)) });
        });
      }
      cus.push({ node: cuNode, address: server });
      if (gi === 0) first.push(...(g.gnb ? [cuNode] : [cuNode, ...duNodes]));
      const duIn = (i: number) => (g.gnb ? cuNode : duNodes[Math.min(i, duNodes.length - 1)]);
      // a cell's DU: the one whose remote control reports it, else by its row
      const duOf = (c: Cell, i: number) => (g.gnb ? cuNode : duNodes[g.dus.findIndex((d) => d.endpoint === c.endpoint)] ?? duIn(i));
      // the cells and their UEs
      g.cells.forEach((c, i) => {
        const cy = rowY(i);
        const cfg = c.config;
        const cell = node({
          id: `${p}cell-${c.endpoint}-${c.pci}`, label: `PCI ${c.pci}`, sub: cellSub(c), kind: "cell", area: "ran", state: c.stale ? "down" : "up",
          word: c.stale ? "Not reporting" : "On air", x: X.cell, y: cy, w: WID.cell, h: BOX, href: `/ran/cells?ep=${encodeURIComponent(c.endpoint)}&pci=${c.pci}`,
          facts: [["Downlink", mbit(c.dl_bps)], ["Uplink", mbit(c.ul_bps)], ["UEs", String(c.ues.length)], ...(cfg ? ([["Band", `n${cfg.band}, ${cfg.bw_mhz} MHz`]] as Fact[]) : []), ["Server", server || "not known"]],
        });
        const ue = node({
          id: `${p}ues-${c.endpoint}-${c.pci}`, label: plural(c.ues.length, "UE"), kind: "ue", area: "ran", state: c.ues.length ? "up" : c.stale ? "down" : "absent",
          word: c.ues.length ? "Connected" : "None", x: X.ue, y: cy, w: WID.ue, h: 20, href: `/ran/ues`,
          facts: c.ues.map((u) => [`RNTI ${hex(u.rnti)}`, `${mbit(u.dl_brate ?? 0)} down, ${mbit(u.ul_brate ?? 0)} up`] as Fact),
        });
        link({ a: ue.id, b: cell.id, iface: "Uu", state: c.stale ? "down" : c.ues.length ? "up" : "none", how: "From the cell's scheduler reports: the UEs it serves.", points: [R(ue), L(cell)] });
        const to = duOf(c, i);
        link({ a: cell.id, b: to.id, iface: "", state: c.stale ? "down" : linkState(cell.state, to.state, null), how: "The cell is configured on this DU.", points: elbow(R(cell), L(to)) });
      });
      at = top + rows * ROW + 8;
    });
    return { first, bottom: at + 18 };
  }

  const all: { label: string; where: string; read: boolean; note?: string; draw: (p: string) => { first: TNode[]; bottom: number } }[] = [
    { label: ran.stack ? `TOSSI RAN, ${ran.stack}` : "TOSSI RAN", where: ran.server, read: ran.read, draw: (p) => drawRan(p, ran.server, ran.read, ran.procs, ran.cells) },
    ...(ran.others ?? []).map((o) => ({
      label: `TOSSI RAN, ${o.stack}`, where: o.address, read: true,
      note: o.detail ? undefined : "Cells and UEs not read: this NMS reads one RAN backend",
      draw: (p: string) => {
        if (o.detail) return drawRan(p, o.address, true, o.detail.procs, o.detail.cells);
        // only what the RAN deploy agent knows of it
        const up = o.state === "running";
        const g = node({
          id: `ran-${o.address}`, label: o.stack, sub: o.group, kind: "box", area: "ran", state: up ? "up" : "down", word: up ? undefined : o.state.charAt(0).toUpperCase() + o.state.slice(1),
          x: X.other, y: y + 12 + ROW / 2, w: WID.other, h: BOX, href: "/ran/deploy",
          facts: [["Stack", o.stack], ["Server", `${o.address}${o.server && o.server !== o.address ? ` (${o.server})` : ""}`], ["Read from", "The RAN deploy agent's list of running stacks"], ["Cells and UEs", "Not read: this NMS reads them from one RAN server"]],
        });
        cus.push({ node: g, address: o.address });
        return { first: [], bottom: y + 12 + ROW + 26 };
      },
    })),
  ];
  all.forEach((r, i) => {
    const top = y;
    const from = nodes.length;
    const { first, bottom } = r.draw(i ? `r${i}-` : "");
    // what runs on the RAN server (not the UEs: devices of their own)
    for (const n of nodes.slice(from)) if (n.kind !== "ue") n.server = r.where;
    if (i === 0) e2To = first;
    frames.push({ id: i ? `f-ran-${i}` : "f-ran", label: r.label, where: r.where, x: RAN.x, y: top, w: RAN.w, h: bottom - top, state: r.read ? "up" : "unknown", href: i ? "/ran/deploy" : "/ran/overview", note: r.note });
    y = bottom + 12;
  });
  const ranBottom = y - 12;

  // ---- TOSSI Core: its functions on the service bus; AMF, SMF and UPF ----
  const { core } = inp;
  const coreState = (nf: string): PartState | undefined => {
    const hit = core.nfs.find((x) => (UPF_NAMES.has(nf) ? UPF_NAMES.has(x.nf.toUpperCase()) : x.nf.toUpperCase() === nf));
    return hit?.state;
  };
  const absentCore: PartState = !core.read ? "unknown" : "absent";
  const st = (nf: string): PartState => (core.deployed ? coreState(nf) ?? "unknown" : absentCore);
  const chipW = 50, gap = 6, x0 = CORE.x + (CORE.w - (5 * chipW + 4 * gap)) / 2;
  const support = core.deployed ? SUPPORT.filter((n) => coreState(n)) : SUPPORT.slice(0, 5);
  const otherNfs = core.deployed ? core.nfs.map((x) => x.nf.toUpperCase()).filter((n) => !SUPPORT.includes(n) && !UPF_NAMES.has(n) && n !== "AMF" && n !== "SMF") : [];
  const nfs = [...support, ...otherNfs].slice(0, 10);
  // the bus under the rows of functions there are; AMF and SMF under it, the UPF under the SMF
  const busY = BODY + 27 + Math.ceil(nfs.length / 5) * 24;
  const amfY = busY + 42, upfY = amfY + 62;
  nfs.forEach((n, i) => {
    const s = st(n);
    const c = node({
      id: `nf-${n}`, label: n === "SENF" ? "SenF" : n, kind: "chip", area: "core", state: s, x: x0 + (i % 5) * (chipW + gap) + chipW / 2, y: BODY + 20 + Math.floor(i / 5) * 24, w: chipW, h: 18,
      href: "/core/components", facts: [["Network function", n], ["Server", core.server || "not known"]],
    });
    link({ a: c.id, b: "sbi", iface: "", bus: true, state: s === "up" ? "up" : s === "down" ? "down" : "none", how: "Its service port answers on the service-based interface.", points: [B(c), [c.x, busY]] });
  });
  const amf = node({
    id: "nf-AMF", label: "AMF", sub: "Mobility", kind: "box", area: "core", state: st("AMF"), x: CORE.x + 70, y: amfY, w: 92, h: BOX, href: "/core/components",
    facts: [["Server", core.server || "not known"], ["gNBs on N2", core.gnbsAtAmf == null ? "Not read" : String(core.gnbsAtAmf)]],
  });
  const smf = node({
    id: "nf-SMF", label: "SMF", sub: "Sessions", kind: "box", area: "core", state: st("SMF"), x: CORE.x + CORE.w - 70, y: amfY, w: 92, h: BOX, href: "/core/components",
    facts: [["Server", core.server || "not known"], ["PDU sessions", core.sessions == null ? "Not read" : String(core.sessions)]],
  });
  const upf = node({
    id: "nf-UPF", label: "UPF", sub: core.upf ? core.upf : "User plane", kind: "box", area: "core", state: st("UPF"), x: smf.x, y: upfY, w: cardW(92, 136, ["UPF"], [core.upf ?? ""]), h: BOX, href: "/core/components",
    facts: [["Server", core.server || "not known"], ...(core.upf ? ([["Type", core.upf]] as Fact[]) : [])],
  });
  for (const n of [amf, smf])
    link({ a: n.id, b: "sbi", iface: "", bus: true, state: n.state === "up" ? "up" : n.state === "down" ? "down" : "none", how: "Its service port answers on the service-based interface.", points: [T(n), [n.x, busY]] });
  for (const n of nodes) if (n.area === "core") n.server = core.server;
  link({ a: smf.id, b: upf.id, iface: "N4", state: linkState(smf.state, upf.state, null), how: BOTH, points: [B(smf), T(upf)] });

  // N2 and N3 from each CU (or gNB). N2 is up when the AMF lists a gNB from the RAN's address; by the AMF's count
  // where it gives no addresses. Their names sit beside the CU, where they leave.
  cus.forEach(({ node: cu, address }, i) => {
    const byAddr = core.gnbAt && address ? core.gnbAt.includes(address) : null;
    const n2up = byAddr ?? (core.gnbsAtAmf == null ? null : core.gnbsAtAmf > i);
    const how = byAddr != null ? (byAddr ? `From the AMF's own list of gNBs: one connects from ${address}.` : `The AMF lists no gNB from ${address}.`)
      : n2up === null ? BOTH : `From the AMF's own list of gNBs: ${plural(core.gnbsAtAmf ?? 0, "gNB")} on N2.`;
    const out = cu.x + cu.w / 2;
    link({ a: cu.id, b: amf.id, iface: "N2", state: linkState(cu.state, amf.state, n2up), how,
      points: elbow([out, cu.y - 6], L(amf), RAN.x + RAN.w + 14 + i * 5), at: [out + 15, cu.y - 6] });
    link({ a: cu.id, b: upf.id, iface: "N3", state: linkState(cu.state, upf.state, null), how: BOTH,
      points: elbow([out, cu.y + 6], L(upf), RAN.x + RAN.w + 52 + i * 5), at: [out + 15, cu.y + 6] });
  });

  // ---- the data network and MCX ----
  const dn = node({
    id: "dn", label: "Data network", sub: core.dnn || "internet", kind: "box", area: "dn", state: core.deployed ? "up" : absentCore, word: core.pool || undefined, x: DN.x + DN.w / 2, y: upf.y, w: cardW(120, DN.w - 16, ["Data network"], [core.dnn || "internet", core.pool ?? ""]), h: BOX,
    facts: [["Name", core.dnn || "internet"], ...(core.pool ? ([["UE pool", core.pool]] as Fact[]) : [])],
  });
  link({ a: upf.id, b: dn.id, iface: "N6", state: linkState(upf.state, dn.state, null), how: BOTH, points: [R(upf), L(dn)] });
  const mcx = inp.mcx;
  const mcxState: PartState = !mcx.read ? "unknown" : !mcx.deployed ? "absent" : mcx.running ? "up" : "down";
  const mc = node({
    id: "mcx", label: "MCX", sub: "Push to talk", kind: "box", area: "dn", state: mcxState, x: dn.x, y: amfY + 8, w: 120, h: BOX, href: "/core/mcx",
    facts: [["Server", mcx.server || "not known"]], server: mcx.server,
  });
  link({ a: upf.id, b: mc.id, iface: "N6", id: "upf~mcx", state: linkState(upf.state, mc.state, null), how: BOTH, points: elbow([upf.x + upf.w / 2, upf.y - 9], L(mc), (upf.x + upf.w / 2 + mc.x - mc.w / 2) / 2) });

  // ---- the Near-RT RIC and the SMO, above ----
  node({
    id: "ric", label: "Near-RT RIC", sub: ric.server || undefined, server: ric.server, mono: true, kind: "frame", area: "ric", state: ricState, x: RIC_F.x + RIC_F.w / 2, y: TOP + RIC_F.h / 2, w: RIC_F.w, h: RIC_F.h,
    word: ricState === "up" ? (ric.phase && ric.phase !== "healthy" ? ric.phase.charAt(0).toUpperCase() + ric.phase.slice(1) : undefined) : undefined,
    href: ricState === "absent" ? "/ric/deploy" : "/ric/overview", groups: ricGroups,
    facts: [["Server", ric.server || "not known"], ["xApps", ric.xapps.length ? ric.xapps.map((x) => x.name).join(", ") : "None installed"], ["E2 nodes", ric.e2 == null ? "Not read" : String(ric.e2.length)]],
  });
  const smoDown = smoParts.filter((x) => !x.up).length;
  // each group in the panel: how much of it runs, and what does not
  const fnFacts = smoFns.map((g): Fact => {
    const off = g.chips.filter((c) => !c.up).map((c) => c.label);
    return [g.title, off.length ? `${g.chips.length - off.length} of ${g.chips.length} running; not running: ${off.join(", ")}` : `${g.chips.length} of ${g.chips.length} running`];
  });
  node({
    id: "smo", label: "SMO", sub: smo.server || undefined, server: smo.server, mono: true, kind: "frame", area: "smo", state: smoState, x: SMO_F.x + SMO_F.w / 2, y: TOP + SMO_F.h / 2, w: SMO_F.w, h: SMO_F.h,
    word: smoState === "up" && smo.phase && smo.phase !== "healthy" ? smo.phase.charAt(0).toUpperCase() + smo.phase.slice(1) : undefined,
    href: smoState === "absent" ? "/smo/deploy" : "/smo/overview", groups: smoFns,
    facts: [["Server", smo.server || "not known"], ["Components", smoParts.length ? `${smoParts.length - smoDown} of ${smoParts.length} running` : "Not read"], ...fnFacts, ["RANs on O1", smo.o1 == null ? "Not read" : String(smo.o1)]],
  });
  // E2 from the RIC to the first RAN's CU and DU (or gNB): the RIC's list of E2 nodes does not say which RAN each is
  for (const n of e2To) {
    const part = n.id.startsWith("du") ? "DU" : n.id.startsWith("cu") ? "CU" : "";
    const known = ric.e2 ? ric.e2.filter((e) => !part || e.part.toUpperCase().startsWith(part)) : null;
    const up = ricState !== "up" ? null : known == null ? null : known.some((e) => e.up) ? true : known.length ? false : null;
    const state: LinkState = ricState !== "up" || n.state === "absent" ? "none" : up === null ? "none" : up ? "up" : "down";
    link({ a: "ric", b: n.id, iface: "E2", state, how: ricState === "absent" ? "The Near-RT RIC is not deployed." : known == null ? "The RIC's list of E2 nodes was not read." : known.length ? "From the RIC's list of E2 nodes." : "Not on the RIC's list of E2 nodes.",
      points: [[n.x, TOP + RIC_F.h], T(n)] });
  }
  link({ a: "smo", b: "ric", iface: "A1", state: smoState === "up" && ricState === "up" ? (smo.a1 ? "up" : smo.a1 === false ? "down" : "none") : "none",
    how: smoState !== "up" ? "The SMO is not deployed." : ricState !== "up" ? "The Near-RT RIC is not deployed." : "From the SMO's A1 policy service.", points: [[SMO_F.x, TOP + 28], [RIC_F.x + RIC_F.w, TOP + 28]] });
  const o1To = cus[0]?.node;
  if (o1To) {
    const ox = SMO_F.x + 24, oy = BODY - 14;
    link({ a: "smo", b: o1To.id, iface: "O1", state: smoState === "up" && o1To.state !== "absent" ? (smo.o1 ? "up" : "none") : "none",
      how: smoState !== "up" ? "The SMO is not deployed." : smo.o1 ? "From the O1 agent: the RAN's data path to the SMO." : "The O1 agent lists no RAN connected.",
      points: [[ox, TOP + SMO_F.h], [ox, oy], [RAN.x + RAN.w - 16, oy], [RAN.x + RAN.w - 16, BODY]] });
  }

  // ---- frames, named with the server each runs on: the core and the data network end under the UPF, their name below it ----
  const coreBottom = upf.y + BOX / 2 + 26;
  const dnTop = mc.y - BOX / 2 - 14;
  const H = Math.max(ranBottom, coreBottom) + 12;
  frames.push(
    { id: "f-core", label: "TOSSI Core", where: core.server, x: CORE.x, y: BODY, w: CORE.w, h: coreBottom - BODY, state: core.read ? (core.deployed ? "up" : "absent") : "unknown", href: "/core/components" },
    { id: "f-dn", label: "Data network", where: "", x: DN.x, y: dnTop, w: DN.w, h: coreBottom - dnTop, state: "up" },
  );
  return { nodes, links, frames, bus: { x1: CORE.x + 12, x2: CORE.x + CORE.w - 12, y: busY }, W, H };
}

/** what the page's summary counts */
export function tally(t: Topology) {
  const parts = t.nodes.filter((n) => n.kind !== "ue");
  return {
    up: parts.filter((n) => n.state === "up"),
    down: parts.filter((n) => n.state === "down"),
    absent: parts.filter((n) => n.state === "absent"),
    unknown: parts.filter((n) => n.state === "unknown"),
    linksDown: t.links.filter((l) => l.state === "down" && !l.bus),
    linksNone: t.links.filter((l) => l.state === "none" && !l.bus && l.iface),
  };
}
