// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The TOSSI deploy agent (deploy_agent/api.py), reached through the NMS
// backend at /api/deploy/* (TOSSI_DEPLOY_URL, with its token added there).
//   GET  /api/deploy/questions   the question schema and the test SIM presets
//   POST /api/deploy/check       {answers} -> problems, a verdict per UPF mode, the network plan, host steps
//   POST /api/deploy/apply       {answers, prepare} -> starts the deploy (admins)
//   GET  /api/deploy/status      deployed or not, progress lines, the last run (?target=)
//   GET  /api/deploy/workloads   the core's network functions on that server now (?target=)
//   GET  /api/deploy/targets     where TOSSI Core can go: this server and every server TOSSI ANAF reaches
//   POST /api/deploy/destroy     {target} -> what would be removed; {target, confirm: "destroy"} -> removes it
// Every call names its server ("target"); check / apply / destroy in the body.
// The wizard keeps its own form (DeployRequest); toAnswers() turns it into the
// agent's answers.

type Json = Record<string, any>;

export type UpfMode = "af_packet" | "dpdk" | "af_xdp" | "cndp";
/** the user-plane function: BESS (four packet-I/O modes) or the eUPF (eBPF/XDP: native or generic attach) */
export type UpfType = "bess" | "eupf";
/** the modes each user plane runs; the eUPF's af_xdp = native XDP, af_packet = generic XDP */
export const UPF_TYPE_MODES: Record<UpfType, UpfMode[]> = { bess: ["af_packet", "af_xdp", "dpdk", "cndp"], eupf: ["af_xdp", "af_packet"] };
export const EUPF_MODE_LABEL: Partial<Record<UpfMode, string>> = { af_xdp: "Native XDP", af_packet: "Generic XDP" };
/** a request kept from before the user plane had a type: AF_XDP then meant the eUPF, every other mode BESS */
export function withUpfType<T extends { upf?: { type?: UpfType; mode?: UpfMode } }>(r: T): T {
  const u = r.upf ?? {};
  return u.type ? r : { ...r, upf: { type: u.mode === "af_xdp" ? "eupf" : "bess", mode: u.mode ?? "af_packet" } };
}

export interface DeployQos {
  five_qi: number;
  arp: number;
  uplink_mbps: number;
  downlink_mbps: number;
}

export interface DeployDnn {
  name: string;
  ue_pool: string;
  qos: DeployQos;
}

export interface Sim {
  imsi: string;
  key: string;
  opc: string;
}

export interface DeployRequest {
  plmn: { mcc: string; mnc: string };
  tac: number;
  upf: { type: UpfType; mode: UpfMode };
  /** the deploy agent sets up one data network per deploy */
  dnns: DeployDnn[];
  subscribers: {
    /** public test-SIM sets: `count` SIMs from the set's first IMSI, counting up, same key and OPc */
    sets: { preset: string; count: number }[];
    /** SIMs with their own IMSI, key and OPc, added as given */
    extra: Sim[];
  };
  /** also install the CU and DU agents for a RAN */
  ran: boolean;
  /** the router on the UPF's core link, asked only when the UPF takes whole NICs */
  core_gateway: string;
  /** our IMS (Kamailio + SETU) deployed with the core, with the ims data network (Q177) */
  ims_stack?: boolean;
  /** TOSSI Core MCX turned on with the core (Q241) */
  mcx?: boolean;
}

export interface DeployOptions {
  defaults: DeployRequest;
  /** tbd: shown so operators see what is planned, never picked (TOSSI Core does not serve it yet) */
  dnns: { name: string; label: string; ue_pool: string; qos: DeployQos; tbd?: boolean; why?: string }[];
  upf_modes: { mode: UpfMode; label: string; needs: string }[];
  five_qi: { v: number; t: string }[];
  presets: { id: string; label: string; imsi: string; key: string; opc: string }[];
  max_subscribers: number;
  max_custom: number;
  /** the deploy agent sets up every network in `dnns`; false = only the first */
  multi_dnn: boolean;
}

export type CheckVerdict = "ready" | "prepare" | "incompatible";

export interface DeployCheck {
  ok: boolean;
  problems: string[];
  upf_modes: Record<string, { verdict: CheckVerdict; summary: string; ports: string[] }>;
  upf?: { verdict: CheckVerdict; summary: string; ports: string[] };   // the chosen mode's verdict
  network: { ok: boolean; why?: string; needs?: string[]; kind?: string; ports?: string[]; warn?: string } | null;
  // the chosen mode cannot run on this server: the deploy runs this mode instead, for this reason
  upf_fallback?: { wanted: string; mode: string; why: string } | null;
  summary?: string[];
  subscribers?: { count: number; first: string | null; last: string | null };
  plan?: { step: string; title: string; status: string; detail?: string }[];
  host_steps?: string[];
}

export interface DeployStatus {
  /** a deploy runs on this server now */
  running: boolean;
  /** the server this status is of (the deploy agent says it) */
  target?: string;
  /** the server a deploy runs on now (any server), else null */
  busy_on?: string | null;
  lines: string[];
  /** what runs on this server now, or ran last: a deploy or a destroy */
  action?: "deploy" | "destroy" | "kubernetes" | null;
  /** when the running job started (epoch seconds, the light status); null when none runs */
  started_at?: number | null;
  /** ended_at: when the last one ended (epoch seconds), for saying so for a while after */
  last: { ok?: boolean; changed?: boolean; stopped_at?: string | null; why?: string; action?: "deploy" | "destroy" | "kubernetes"; ended_at?: number };
  deployed: boolean;
  record?: Json | null;
  plan?: { step: string; title: string; status: string; detail?: string }[];
  /** the stacks the deploy agent installed, which the agents always watch (when the agent reports them) */
  deployed_on?: { server: string; stack: string }[];
}

export interface DeployTarget {
  name: string;
  address: string;
  user: string;
  /** the server the deploy agent and the NMS run on */
  host: boolean;
  /** TOSSI ANAF has reached it over SSH (added on the Servers page) */
  connected: boolean;
  reachable: boolean | null;
  deployed: boolean;
  /** what was deployed there (PLMN, slice, DNN, UE pool, subscribers, UPF; never a key) */
  record?: Json | null;
  /** the answers the deployed core was made from (every data network with its QoS, PLMN, TAC, user plane; never a
   * subscriber or key): kept by its last deploy, or read back from its record and this NMS. null: not deployed or not
   * readable */
  answers?: Json | null;
}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

// `answer`: an ok:false reply that carries its reasons is an answer, not an error (the check: "not yet, because …")
async function call<T>(path: string, body?: Json, answer = false, timeoutMs = 15000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/deploy${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // a read the deploy agent does not answer in 15 s fails ("not answering"); an action (check, apply, destroy) may
      // take longer and is never cut off
      signal: body ? undefined : AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error(`The deploy agent did not answer in ${timeoutMs / 1000} s.`);
    throw e;
  }
  const j: Json = await res.json().catch(() => ({}));
  if (!res.ok || (j.ok === false && !(answer && j.upf_modes))) {
    const why = Array.isArray(j.problems) && j.problems.length ? j.problems.join(" ") : j.why || j.error;
    throw new Error(String(why || `The deploy agent answered ${res.status}.`));
  }
  return j as T;
}

// test SIM sets the wizard offers (operator 2026-11-14: "you removed my test sims option"); set 1 starts at the
// operator's own test SIMs, IMSI 001010100007487 with the core's sample K and OPc (as his core had them, 2026-11-14)
const PRESETS = [
  { id: "set1", label: "Test SIMs, set 1", imsi: "001010100007487", key: "5122250214c33e723a5dd523fc145fc0", opc: "981d464c7c52eb6e5036234984ad0bcf" },
  { id: "set2", label: "Test SIMs, set 2", imsi: "001010000000001", key: "0f0e0d0c0b0a09080706050403020100", opc: "000102030405060708090a0b0c0d0e0f" },
];
/** the two test SIM sets, for the Deploy page too (Q165: Test SIM 1 = set 1, Test SIM 2 = set 2, K and OPc shown) */
export const TEST_SIMS = PRESETS;


// data networks the wizard offers (tbd: planned, shown as To be done and not selectable); the agent takes any DNN name. Each has a private pool of its own (RFC 1918), so none
// overlaps another and no default trips the wizard's own check for public address space.
const DNNS = [
  { name: "internet", label: "Internet", ue_pool: "10.45.0.0/16", qos: { five_qi: 9, arp: 6, uplink_mbps: 200, downlink_mbps: 1000 } },
  { name: "ims", label: "IMS (voice over NR)", ue_pool: "10.46.0.0/16", qos: { five_qi: 5, arp: 1, uplink_mbps: 50, downlink_mbps: 50 } },
  // emergency calls: real (an emergency DNN set in the AMF and SMF; the phone names none, TS 23.502), but it needs IMS
  // emergency calling (emergency registration, an E-CSCF and a PSAP) that TOSSI Core does not have yet
  { name: "sos", label: "Emergency calls (SOS)", ue_pool: "10.47.0.0/16", qos: { five_qi: 5, arp: 1, uplink_mbps: 10, downlink_mbps: 10 }, tbd: true,
    why: "Needs IMS emergency calling (emergency registration, E-CSCF, a PSAP), not in TOSSI Core yet." },
  // (no "mcx" network: TOSSI Core MCX runs on ims or internet, as 3GPP allows (TS 23.280 5.2.7) and FirstNet does; its
  // QoS comes per call over N5 (signalling 69, voice 65, video 67), not from a data network)
  // IoT: real (operators give IoT devices a private APN of their own: isolation, own pool, own QoS); here it waits for
  // the UPF to give each data network its own address pool, without which it would isolate nothing
  { name: "iot", label: "IoT devices", ue_pool: "10.49.0.0/16", qos: { five_qi: 9, arp: 8, uplink_mbps: 10, downlink_mbps: 10 }, tbd: true,
    why: "Comes once the user plane gives each data network its own address pool (its isolation)." },
];

const UPF_NEEDS: Record<string, string> = {
  af_packet: "Works on any server. No preparation.",
  af_xdp: "Faster. Needs two spare network cards with native XDP (the UPF takes them whole).",
  dpdk: "Fastest. Needs a spare network card, an IOMMU, vfio-pci and hugepages.",
  cndp: "AF_XDP with hugepages. Needs two spare XDP-capable cards.",
};

/** the deploy agent's question schema turned into the wizard's options and defaults */
export function optionsFrom(q: Json): DeployOptions {
  const by: Record<string, Json> = Object.fromEntries((q.schema || []).map((x: Json) => [x.id, x]));
  const d = (id: string, fallback: any) => by[id]?.default ?? fallback;
  const plmn = String(d("plmn", "00101"));
  const modes = (by.upf_mode?.options || []).map((o: Json) => ({
    mode: o.value as UpfMode,
    label: String(o.label || o.value).split(/\s+[—-]\s+/)[0].toUpperCase().replace(/^AF_/, "AF_"),
    needs: UPF_NEEDS[o.value] ?? String(o.label || "").split(/\s+[—-]\s+/)[1] ?? "",
  }));
  const fiveQi = (by.five_qi?.options || []).map((o: Json) => ({ v: Number(o.value), t: String(o.label).replace(/\s+[—-]\s+/, " · ") }));
  const dnn = String(d("dnn", "internet"));
  const base = DNNS.find((x) => x.name === dnn) ?? DNNS[0];
  return {
    defaults: {
      plmn: { mcc: plmn.slice(0, 3), mnc: plmn.slice(3) },
      tac: Number(d("tac", 1)),
      upf: { type: d("upf_type", "bess") as UpfType, mode: d("upf_mode", "af_packet") as UpfMode },
      dnns: [{ name: dnn, ue_pool: String(d("ue_pool", base.ue_pool)), qos: { five_qi: Number(d("five_qi", 9)), arp: Number(d("arp", 6)), uplink_mbps: Number(d("ambr_ul_mbps", 200)), downlink_mbps: Number(d("ambr_dl_mbps", 1000)) } }],
      subscribers: { sets: [], extra: [] },
      ran: d("ran", "no") === "yes",
      core_gateway: String(d("core_gateway", "")),
    },
    dnns: DNNS,
    upf_modes: modes.length ? modes : FALLBACK.upf_modes,
    five_qi: fiveQi.length ? fiveQi : FALLBACK.five_qi,
    presets: PRESETS,
    max_subscribers: Number(q.max_subscribers || 5000),
    max_custom: Number(q.max_custom || 5),
    multi_dnn: !!by.dnns,
  };
}

/** the wizard's form as the deploy agent's answers */
/** The form for the answers a deployed core was made from (DeployTarget.answers), on top of `base` (its subscribers
 * and RAN choice are kept: the answers never hold them). The inverse of toAnswers. */
export function fromAnswers(a: Json, base: DeployRequest): DeployRequest {
  const plmn = String(a.plmn ?? "");
  const dnns: DeployDnn[] = (Array.isArray(a.dnns) ? a.dnns : []).map((x: Json) => ({
    name: String(x.dnn),
    ue_pool: String(x.ue_pool),
    qos: { five_qi: Number(x.five_qi), arp: Number(x.arp), uplink_mbps: Number(x.ambr_ul_mbps), downlink_mbps: Number(x.ambr_dl_mbps) },
  }));
  return {
    ...base,
    plmn: /^\d{5,6}$/.test(plmn) ? { mcc: plmn.slice(0, 3), mnc: plmn.slice(3) } : base.plmn,
    tac: Number.isInteger(Number(a.tac)) && Number(a.tac) > 0 ? Number(a.tac) : base.tac,
    upf: a.upf_mode ? { type: a.upf_type === "eupf" ? "eupf" : "bess", mode: a.upf_mode as UpfMode } : base.upf,
    dnns: dnns.length ? dnns : base.dnns,
    ims_stack: a.ims_stack === "yes",
    mcx: a.mcx === "yes",
    core_gateway: String(a.core_gateway ?? base.core_gateway ?? ""),
  };
}

export function toAnswers(req: DeployRequest, own: { first: Sim; count: number } | null, presets = PRESETS): Json {
  const plmn = req.plmn.mcc + req.plmn.mnc;
  const d = req.dnns[0] ?? DNNS[0];
  const blocks = [
    // a set kept in an older form whose preset is gone (the NMS's own test presets were removed) is left out: never a
    // crash on a saved draft (live 2026-11-13: "reading 'imsi'" took the Deploy page down)
    ...req.subscribers.sets
      .filter((x) => x.count > 0)
      .flatMap((x) => {
        const p = presets.find((y) => y.id === x.preset);
        return p ? [{ first_imsi: onPlmn(p.imsi, plmn), count: x.count, key: p.key, opc: p.opc }] : [];
      }),
    ...(own && own.count > 0 ? [{ first_imsi: own.first.imsi, count: own.count, key: own.first.key, opc: own.first.opc }] : []),
  ];
  return {
    plmn,
    tac: req.tac,
    upf_type: req.upf.type,
    upf_mode: req.upf.mode,
    ran: "no", // the NMS deploys the core only
    core_gateway: req.core_gateway || "",
    dnn: d.name,
    ue_pool: d.ue_pool,
    five_qi: d.qos.five_qi,
    arp: d.qos.arp,
    ambr_dl_mbps: d.qos.downlink_mbps,
    ambr_ul_mbps: d.qos.uplink_mbps,
    dnns: req.dnns.map((x) => ({ dnn: x.name, ue_pool: x.ue_pool, five_qi: x.qos.five_qi, arp: x.qos.arp, ambr_dl_mbps: x.qos.downlink_mbps, ambr_ul_mbps: x.qos.uplink_mbps })),
    subscribers: { blocks, custom: req.subscribers.extra.map((s) => ({ imsi: s.imsi, key: s.key, opc: s.opc })), preset: null },
    ims_stack: req.ims_stack && req.dnns.some((x) => x.name === "ims") ? "yes" : "no",
    ...(req.mcx ? { mcx: "yes" } : {}),
  };
}

export const getQuestions = () => call<Json>("/questions");
export const getDeployOptions = async () => optionsFrom(await getQuestions());
export const getTargets = async () => (await call<{ targets: DeployTarget[] }>("/targets")).targets ?? [];
export const getDeployStatus = (target: string) => call<DeployStatus>(`/status?target=${encodeURIComponent(target)}`);
// Kubernetes only, on a server TOSSI RAN cannot use yet: the TOSSI Core deploy's own checks and kubeadm step (the user's yes
// = prepare: swap off, kernel modules and settings); its progress is that server's getDeployStatus
// only what runs on that server and how its last run ended (no plan: nothing read over SSH), polled while a step runs
export const getDeployProgress = (target: string) =>
  call<DeployStatus>(`/status?target=${encodeURIComponent(target)}&light=1`, undefined, false, 30000);
export const installKubernetes = (target: string) =>
  call<{ ok: boolean; started?: boolean; target?: string; why?: string }>("/kubernetes", { target, prepare: true });
// the core's network functions on a server now (its pods): ready or not, restarts, since when, version
export interface LiveNf {
  nf: string;
  pod: string;
  ready: number;
  containers: number;
  phase: string;
  reason: string;
  restarts: number;
  since?: string | null;
  version: string;
  image: string;
}
export interface Workloads {
  ok: boolean;
  why?: string;
  namespace: string;
  target: string;
  nfs: LiveNf[];
}
export const getWorkloads = (target: string) => call<Workloads>(`/workloads?target=${encodeURIComponent(target)}`);
export const checkDeploy = (answers: Json, target: string) => call<DeployCheck>("/check", { answers, target }, true);
/** Stop the running TOSSI Core deploy (Q260): as Ctrl+C, the running step ends, no further one starts, what is done stays */
export const stopDeploy = () => call<{ ok: boolean; said?: string }>("/cancel", { confirm: "stop" });
export const startDeploy = (answers: Json, prepare: boolean, target: string) => call<{ ok: boolean; started?: boolean; subscribers?: number }>("/apply", { answers, prepare, target });
/** without `confirm`: what would be removed (nothing changes); with it: removes TOSSI Core from that server */
export const removeDeploy = (target: string, confirm: boolean) => call<{ ok: boolean; would_remove?: string[]; why?: string }>("/destroy", { target, confirm: confirm ? "destroy" : "" });

// The deploy agent's own defaults (deploy_agent/questions.py), used to fill the
// form until the agent answers; nothing is deployed from them.
export const FALLBACK: DeployOptions = {
  defaults: {
    plmn: { mcc: "001", mnc: "01" },
    tac: 1,
    upf: { type: "bess", mode: "af_packet" },
    dnns: [{ name: "internet", ue_pool: "10.45.0.0/16", qos: { five_qi: 9, arp: 6, uplink_mbps: 200, downlink_mbps: 1000 } }],
    subscribers: { sets: [], extra: [] },
    ran: false,
    core_gateway: "",
  },
  dnns: DNNS,
  upf_modes: [
    { mode: "af_packet", label: "AF_PACKET", needs: UPF_NEEDS.af_packet },
    { mode: "af_xdp", label: "AF_XDP", needs: UPF_NEEDS.af_xdp },
    { mode: "dpdk", label: "DPDK", needs: UPF_NEEDS.dpdk },
    { mode: "cndp", label: "CNDP", needs: UPF_NEEDS.cndp },
  ],
  five_qi: [
    { v: 9, t: "9: default internet (best effort)" },
    { v: 8, t: "8: video, TCP (premium)" },
    { v: 7, t: "7: voice, video (live), gaming" },
    { v: 6, t: "6: video, TCP (buffered)" },
    { v: 5, t: "5: IMS signalling" },
  ],
  presets: PRESETS,
  max_subscribers: 5000,
  max_custom: 5,
  multi_dnn: false,
};

/** a test SIM's IMSI moved onto another PLMN: the PLMN digits change, the subscriber part stays (15 digits) */
export function onPlmn(imsi: string, plmn: string): string {
  if (!/^\d{15}$/.test(imsi) || !/^\d{5,6}$/.test(plmn)) return imsi;
  const msin = imsi.slice(5);
  return plmn + msin.slice(msin.length - (15 - plmn.length));
}

/** the IMSI `n` places after `imsi`, keeping its length */
export function imsiPlus(imsi: string, n: number): string {
  if (!/^\d{5,15}$/.test(imsi)) return "";
  const v = (BigInt(imsi) + BigInt(n)).toString();
  return v.length > imsi.length ? "" : v.padStart(imsi.length, "0");
}

// ---- TOSSI Core and TOSSI RAN connected (the deploy agent's ranlink.py) ----
/** one thing connecting changes: the setting, what it is in plain words, its value now and after */
export interface LinkRow { what: string; about: string; now: string; new: string; same: boolean }
/** one RAN stack (on a server) and one TOSSI Core: connected or not, and what connecting them does */
export interface LinkOffer {
  id: string;
  /** linked: already uses this core | differs: this core's AMF, other settings | other-core: no core or another one | unknown: its gNB config not readable */
  status: "linked" | "differs" | "other-core" | "unknown";
  why: string;
  ran: { server: string; where: string; stack: string | null; desc: string; foreign: boolean; ue_only?: boolean; releases: string[]; candidates: string[] };
  core: { server: string; where: string; amf: string; amf_from?: string; upf_n3: string; plmn: string; tac: string };
  changes: { ran: LinkRow[]; network: LinkRow[]; core: LinkRow[] };
  impact: string;
  checks: string[];
  can_apply: boolean;
  cannot: string;
}
/** how the RAN agents on this server reach one server: through its Kubernetes API, or why not and the fix */
export interface LinkAccess {
  server: string; where: string; ok: boolean; how: string; why: string; fix: string;
  /** no Kubernetes there: the deploy agent can install it (installKubernetes) */
  install?: boolean;
}
export interface LinkJob { id: string; state: "running" | "ok" | "failed" | "cancelled"; lines: string[]; started: number; ended?: number }
export interface LinksView {
  offers: LinkOffer[];
  access?: LinkAccess[];
  /** one line when there is nothing to pair (only a core, only a RAN, or neither) */
  summary: string;
  errors: string[];
  job: LinkJob | null;
  links: Record<string, { at: number; core: string; ran: string; stack: string }>;
  read_at?: number;
}
// the read asks every server's Helm: up to 90 s the first time (the deploy agent keeps it 20 s)
export const getLinks = (fresh = false) => call<LinksView>(`/links${fresh ? "?fresh=1" : ""}`, undefined, false, 90000);

// TOSSI KB on this server (the deploy agent's kb_local): the packs it needs follow the stacks it runs
export type KbPack = { name: string; about: string; bytes: number | null; pieces: number | null; wanted: boolean; loaded: boolean };
export type KbJob = { state: "running" | "ok" | "failed"; lines: string[]; started: number; ended?: number };
export type KbLocalView = {
  source: string;
  version: string;
  manifest_error: string;
  stacks: string[];
  packs: KbPack[];
  why: string;
  running: boolean;
  loaded: { version?: string; packs?: string[]; pieces?: number; at?: number; source?: string };
  job: KbJob | null;
};
export const connectLink = (id: string) => call<{ ok: boolean; job: LinkJob }>("/links/connect", { id });
// stop the running RAN link job (Connect / Set up): it ends at its next pause; what it already did stays
export const stopLink = () => call<{ ok: boolean; job: LinkJob }>("/links/cancel", { confirm: "stop" });
// a RAN stack set up for a deployed TOSSI Core before its deploy (ranlink prepare): the cores it can use, the values each
// gives it (never a key), and whether its saved settings already reach one
export type PrepareCore = { server: string; where: string; settings: Record<string, string>; same_server: boolean; matches: boolean };
export type PrepareView = { stack: string; server: string; cores: PrepareCore[]; saved: Record<string, string>; errors: string[]; job: LinkJob | null };
export const getLinkPrepare = (stack: string, server: string) =>
  call<PrepareView>(`/links/prepare?stack=${encodeURIComponent(stack)}&server=${encodeURIComponent(server)}`, undefined, false, 60000);
export const runLinkPrepare = (core: string, server: string, stack: string) =>
  call<{ ok: boolean; job: LinkJob }>("/links/prepare", { core, server, stack });
