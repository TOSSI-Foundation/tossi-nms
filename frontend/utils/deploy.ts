// The TOSSI deploy agent (deploy_agent/api.py), reached through the NMS
// backend at /api/deploy/* (TOSSI_DEPLOY_URL, with its token added there).
//   GET  /api/deploy/questions   the question schema and the test SIM presets
//   POST /api/deploy/check       {answers} -> problems, a verdict per UPF mode, the network plan, host steps
//   POST /api/deploy/apply       {answers, prepare} -> starts the deploy (admins)
//   GET  /api/deploy/status      deployed or not, progress lines, the last run (?target=)
//   GET  /api/deploy/workloads   the core's network functions on that server now (?target=)
//   GET  /api/deploy/targets     where TossiCore can go: this server and every server TossiAN reaches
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
}

export interface DeployOptions {
  defaults: DeployRequest;
  /** tbd: shown so operators see what is planned, never picked (TossiCore does not serve it yet) */
  dnns: { name: string; label: string; ue_pool: string; qos: DeployQos; tbd?: boolean }[];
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
  /** the server a deploy runs on now (any server), else null */
  busy_on?: string | null;
  lines: string[];
  last: { ok?: boolean; changed?: boolean; stopped_at?: string | null; why?: string };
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
  /** TossiAN has reached it over SSH (added on the Servers page) */
  connected: boolean;
  reachable: boolean | null;
  deployed: boolean;
  /** what was deployed there (PLMN, slice, DNN, UE pool, subscribers, UPF; never a key) */
  record?: Json | null;
}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

// `answer`: an ok:false reply that carries its reasons is an answer, not an error (the check: "not yet, because …")
async function call<T>(path: string, body?: Json, answer = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/deploy${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // a read the deploy agent does not answer in 15 s fails ("not answering"); an action (check, apply, destroy) may
      // take longer and is never cut off
      signal: body ? undefined : AbortSignal.timeout(15000),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error("The deploy agent did not answer in 15 s.");
    throw e;
  }
  const j: Json = await res.json().catch(() => ({}));
  if (!res.ok || (j.ok === false && !(answer && j.upf_modes))) {
    const why = Array.isArray(j.problems) && j.problems.length ? j.problems.join(" ") : j.why || j.error;
    throw new Error(String(why || `The deploy agent answered ${res.status}.`));
  }
  return j as T;
}

// theme package: dummy keys (the real NMS has its own presets); the NMS shows them so SIMs can be programmed
// with them, and sends them as ordinary blocks, so the agent's own preset list is not needed
const PRESETS = [
  { id: "set1", label: "Test SIMs · set 1", imsi: "001010000000101", key: "00112233445566778899aabbccddeeff", opc: "ffeeddccbbaa99887766554433221100" },
  { id: "set2", label: "Test SIMs · set 2", imsi: "001010000000001", key: "0f0e0d0c0b0a09080706050403020100", opc: "000102030405060708090a0b0c0d0e0f" },
];

// data networks the wizard offers (tbd: planned, shown as To be done and not selectable); the agent takes any DNN name. Each has a private pool of its own (RFC 1918), so none
// overlaps another and no default trips the wizard's own check for public address space.
const DNNS = [
  { name: "internet", label: "Internet", ue_pool: "10.45.0.0/16", qos: { five_qi: 9, arp: 6, uplink_mbps: 200, downlink_mbps: 1000 } },
  { name: "ims", label: "IMS (voice over NR)", ue_pool: "10.46.0.0/16", qos: { five_qi: 5, arp: 1, uplink_mbps: 50, downlink_mbps: 50 } },
  { name: "sos", label: "Emergency calls (SOS)", ue_pool: "10.47.0.0/16", qos: { five_qi: 5, arp: 1, uplink_mbps: 10, downlink_mbps: 10 }, tbd: true },
  { name: "mcx", label: "Mission-critical (MCX)", ue_pool: "10.48.0.0/16", qos: { five_qi: 7, arp: 1, uplink_mbps: 50, downlink_mbps: 50 }, tbd: true },
  { name: "iot", label: "IoT devices", ue_pool: "10.49.0.0/16", qos: { five_qi: 9, arp: 8, uplink_mbps: 10, downlink_mbps: 10 }, tbd: true },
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
export function toAnswers(req: DeployRequest, own: { first: Sim; count: number } | null, presets = PRESETS): Json {
  const plmn = req.plmn.mcc + req.plmn.mnc;
  const d = req.dnns[0] ?? DNNS[0];
  const blocks = [
    ...req.subscribers.sets
      .filter((x) => x.count > 0)
      .map((x) => {
        const p = presets.find((y) => y.id === x.preset)!;
        return { first_imsi: onPlmn(p.imsi, plmn), count: x.count, key: p.key, opc: p.opc };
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
  };
}

export const getQuestions = () => call<Json>("/questions");
export const getDeployOptions = async () => optionsFrom(await getQuestions());
export const getTargets = async () => (await call<{ targets: DeployTarget[] }>("/targets")).targets ?? [];
export const getDeployStatus = (target: string) => call<DeployStatus>(`/status?target=${encodeURIComponent(target)}`);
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
export const startDeploy = (answers: Json, prepare: boolean, target: string) => call<{ ok: boolean; started?: boolean; subscribers?: number }>("/apply", { answers, prepare, target });
/** without `confirm`: what would be removed (nothing changes); with it: removes TossiCore from that server */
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
    { v: 9, t: "9 · default internet (best effort)" },
    { v: 8, t: "8 · video, TCP (premium)" },
    { v: 7, t: "7 · voice, video (live), gaming" },
    { v: 6, t: "6 · video, TCP (buffered)" },
    { v: 5, t: "5 · IMS signalling" },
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
