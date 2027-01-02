// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Sample TOSSI Core answers the NMS backend and the core deploy agent give (mock/server.mjs routes them): the NMS's own
// read of the core's network functions (GET /api/core/status), the sensing gNBs (GET /api/sensing/gnbs), the SenF's site
// settings and its test (/api/deploy/senf, /api/deploy/senf/test), TOSSI Core MCX (/api/deploy/mcx) and TOSSI Agent
// Control (/api/agent-control). The gNB and session counts follow the simulated RAN, as the KPI pages do. Settings and
// MCX users are kept in memory until the server stops; nothing is deployed, started or stopped.
import { RAN_SERVERS } from "./ran.mjs";

const SAMPLE = "Sample data: nothing is changed. This NMS is not connected to a real TOSSI Core.";
const AREA = { lat: 12.97194, lon: 77.59369, radius_m: 3000 };

// the AMF's N2 associations as its /metrics reports them: the recorded gNB while the simulated one runs
// `captured`: the sample's capture time (epoch s); every time the mock serves is moved from it to now
export function coreStatus(sim, recorded, captured) {
  // the recorded gNB from the sample RAN server's address, and the gNBs of the two other RAN servers
  const port = (a) => (a.match(/:\d+$/) || [""])[0];
  const gnbs = [
    ...(sim.gnbs.length ? (recorded?.gnbs ?? []).map((g) => ({ id: g.name, address: `${RAN_SERVERS[0].address}${port(g.addr)}`, tac: g.tac })) : []),
    ...RAN_SERVERS.slice(1).map((r, i) => ({ id: r.gnb, address: `${r.address}:${38500 + i}`, tac: "1" })),
  ];
  const nf = (n, kpis) => ({ nf: n, kind: "metrics", answers: true, ...(kpis ? { kpis } : { kpis: {} }) });
  const nfs = [
    nf("amf", { gnbs_connected: gnbs.length, gnbs }),
    nf("smf", { pdu_sessions: sim.sessions, upf_unrestored_sessions: 0 }),
    nf("nrf"), nf("ausf"), nf("udm"), nf("udr"), nf("pcf"), nf("nssf"),
    nf("nwdaf", { nrf_registered: 1, analytics_subscriptions: 2 }),
    nf("senf", { gnbs: 1, measurements: senf.test.notifications.length ? 18 : 0, subscriptions: 0 }),
    { nf: "nef", kind: "port", answers: true },
    { nf: "lmf", kind: "port", answers: false, why: "not deployed" },
  ];
  const deployed = nfs.filter((n) => n.why !== "not deployed");
  return {
    namespace: "tossi-core", at: new Date(captured * 1000).toISOString(), nfs,
    summary: { nfs: deployed.length, answering: deployed.filter((n) => n.answers).length, gnbs_connected: gnbs.length, pdu_sessions: sim.sessions },
  };
}

// ---- sensing -------------------------------------------------------------------------------------------------------
const point = (a) => ({ lat: a.lat, lon: a.lon });
const senf = {
  service_area: [{ point: point(AREA), uncertainty: AREA.radius_m }],
  afs: [{ afId: "utm-1", sensingTypes: ["OBJECT_DETECTION", "OBJECT_TRACKING"], allowedAreas: [{ targetArea: { point: point(AREA) } }] }],
  roll: { state: "done" },
  // the last test, ended: its notifications as the test AF received them (times relative to the capture, moved to now)
  test: {
    ok: true, state: "done", server: "10-10-1-111", started: "2026-10-30T05:52:40Z", subscribed: true, answer: "201 Created",
    notifications: [
      { at: "2026-10-30T05:53:10Z", objects: 1, report: "periodic", terminated: null, positions: [{ obj: "obj-1", lat: 12.97301, lon: 77.59212, alt: 42, speed_kmh: 31, heading_deg: 74 }] },
      { at: "2026-10-30T05:53:40Z", objects: 2, report: "periodic", terminated: null, positions: [
        { obj: "obj-1", lat: 12.97342, lon: 77.59377, alt: 44, speed_kmh: 29, heading_deg: 81 },
        { obj: "obj-2", lat: 12.96988, lon: 77.59630, alt: 61, speed_kmh: 12, heading_deg: 203 },
      ] },
      { at: "2026-10-30T05:55:10Z", objects: 2, report: "periodic", terminated: null, positions: [
        { obj: "obj-1", lat: 12.97410, lon: 77.59655, alt: 45, speed_kmh: 30, heading_deg: 85 },
        { obj: "obj-2", lat: 12.96902, lon: 77.59571, alt: 60, speed_kmh: 11, heading_deg: 210 },
      ] },
    ],
    ended: "Ended after 3 minutes. The test AF was removed.",
    errors: [],
  },
};

export function sensing(method, path, body) {
  if (method === "GET" && path === "/api/sensing/gnbs") return [200, { ok: true, gnbs: [{ id: "000001", name: "isac-gnb-1", areas: [AREA] }] }];
  if (method === "GET" && path === "/api/deploy/senf") return [200, { service_area: senf.service_area, afs: senf.afs, roll: senf.roll }];
  if (method === "POST" && path === "/api/deploy/senf") {
    const areas = (body.areas ?? []).map((a) => ({ point: { lat: Number(a.lat), lon: Number(a.lon) }, uncertainty: Number(a.radius_m) || 3000 }));
    senf.service_area = areas;
    senf.afs = (body.afs ?? []).map((a) => ({ afId: a.afId, sensingTypes: a.sensingTypes ?? [], allowedAreas: (a.areas ?? []).map((i) => areas[i]).filter(Boolean).map((x) => ({ targetArea: { point: x.point } })) }));
    return [200, { ok: true, note: "Saved. Sample data: no SenF restarts." }];
  }
  if (method === "GET" && path === "/api/deploy/senf/test") return [200, senf.test];
  if (method === "POST" && path === "/api/deploy/senf/test") return [200, { ok: false, why: SAMPLE }];
  return null;
}

// ---- MCX -----------------------------------------------------------------------------------------------------------
const DOMAIN = "mcx.tossi.local";
const mcxUsers = [
  { username: "alice", mcpttId: `sip:001010000000001@${DOMAIN}` },
  { username: "bob", mcpttId: `sip:001010000000002@${DOMAIN}` },
];
const mcxGroups = [{ id: `sip:demo@${DOMAIN}`, name: "Demo", members: mcxUsers.map((u) => u.mcpttId) }];
const SETUP = Buffer.from(JSON.stringify({ v: 1, server: "10.10.1.111", domain: DOMAIN, ca: "sample" })).toString("base64url");

export function mcx(method, path, body) {
  if (method === "GET" && path === "/api/deploy/mcx")
    return [200, {
      ok: true, server: "10-10-1-111", enabled: true, running: true,
      access: { server: "10.10.1.111", sign_in: "https://10.10.1.111:8443/idms", sip_tls: "sips:10.10.1.111:5061", sip_udp: "sip:10.10.1.111:5060", domain: DOMAIN },
      users: mcxUsers, groups: mcxGroups, job: { state: "done", want: "on" },
      setup: { code: SETUP, link: `tossimcx://setup?c=${SETUP}`, server: "10.10.1.111" },
    }];
  if (method === "POST" && path === "/api/deploy/mcx") return [200, { ok: false, why: SAMPLE }];
  if (method === "POST" && path === "/api/deploy/mcx/users") {
    const u = String(body.username ?? "");
    const at = mcxUsers.findIndex((x) => x.username === u);
    const password = `sample-${Math.random().toString(36).slice(2, 10)}`;
    if (body.action === "add") {
      if (!/^[a-z][a-z0-9._-]{1,31}$/.test(u)) return [200, { ok: false, why: "A username is 2 to 32 lower-case letters, digits, dots, dashes or underscores, starting with a letter." }];
      if (at >= 0) return [200, { ok: false, why: `${u} already exists.` }];
      mcxUsers.push({ username: u, mcpttId: `sip:${body.imsi}@${DOMAIN}` });
      return [200, { ok: true, username: u, password }];
    }
    if (at < 0) return [200, { ok: false, why: `${u} does not exist.` }];
    if (body.action === "remove") { mcxUsers.splice(at, 1); return [200, { ok: true }]; }
    return [200, { ok: true, username: u, password }];
  }
  if (method === "POST" && path === "/api/deploy/mcx/groups") {
    const id = body.action === "create" ? `sip:${String(body.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${DOMAIN}` : body.group;
    const at = mcxGroups.findIndex((g) => g.id === id);
    if (body.action === "create") {
      if (at >= 0) return [200, { ok: false, why: `${id} exists already` }];
      mcxGroups.push({ id, name: body.name, members: body.imsis.map((i) => `sip:${i}@${DOMAIN}`) });
    } else if (at < 0) return [200, { ok: false, why: `no group ${id}` }];
    else if (body.action === "delete") mcxGroups.splice(at, 1);
    return [200, { ok: true, group: id }];
  }
  return null;
}

// ---- TOSSI Agent Control -------------------------------------------------------------------------------------------
const UNITS = [["tossi-deploy", true], ["tossi-ran-deploy", true], ["tossi-smo-deploy", false], ["tossi-smo-ops", false],
  ["tossi-ric-deploy", false], ["tossi-xapp-deploy", false], ["tossi-ric-ops", false], ["tossi-o1-agent", false]];
// the agents in Kubernetes as Agent Control lists them (sample): the base ones run, the per-stack ones wait for a stack
const AGENT_DEPLOYS = [
  ["master-agent", true], ["infra-agent", true], ["toolgateway", true], ["tossi-anaf-registry", true], ["tossi-anaf-orchestration", true],
  ["tossicore-cp-agent", true, true], ["tossicore-upf-agent", true, true], ["ran-layers-agent", true, true],
  ["tossi-anaf-sandbox", false], ["tei-embed", true],
].map(([n, on, fleet]) => ({ name: `tossi-anaf/${n}`, on, wanted: on ? 1 : 0, ready: on ? 1 : 0, state: on ? "running" : "off", why: "", fleet: !!fleet }));
export function agentControl(method) {
  if (method === "GET") return [200, { services: UNITS.map(([name, on]) => ({ name: `${name}.service`, on, state: on ? "active" : "inactive" })), agents: AGENT_DEPLOYS }];
  return [200, { ok: false, why: SAMPLE }];
}
