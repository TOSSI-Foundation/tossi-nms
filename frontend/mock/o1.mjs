// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI O1 sample: what the O1 integration agent (o1-agent/) answers under /api/o1/... A deploy is a timed simulation that touches
// nothing, so the pages can be walked through from adding a RAN to a healthy data path, and to a broken one.
//
//   GET  /config, /rans, /rans/<name>/status, /jobs, /jobs/<id>?offset=
//   POST /rans {name, kubeconfig, node_ip, ws_host, ws_port?, pm_target?, netconf_node_port?}, PUT /rans/<name>, DELETE /rans/<name>
//   POST /rans/<name>/check, /deploy, /verify {deep?}, /pm {target}, /stop {confirm: "stop"}, /jobs/<id>/cancel
//
// What is real here: the shapes (o1-agent/o1_agent/api.py, engine.py, hops.py, preflight.py), the seven links of the data path and their
// words, the heal-the-first-time rule. The RANs and their timing are made up: `ran-seven` is healthy, `ran-lab` is not deployed yet
// (its deploy ends with a broken link that the RAN's operator has to fix: the gNB's WebSocket does not answer).
// A kubeconfig is never in an answer, as in the real agent.

const NAME = /^[a-z][a-z0-9-]{1,30}$/;
const IP = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const now = () => Date.now() / 1000;
const TITLES = { ran: "RAN (gNB)", pod: "O1 pod on the RAN", adapter: "O1 adapter", mount: "Registration in SDNC", cm: "Configuration (CM)", fm: "Faults and registration (FM, VES)", pm: "Performance data (PM)" };
const ORDER = Object.keys(TITLES);
const hop = (id, state, found = "", expected = "", diag = {}) => ({ id, title: TITLES[id], state, found, expected, evidence: "", note: "", cause: "", fix: "", who: "", ...diag });
const GOOD = () => [
  hop("ran", "ok", "the gNB answers and sends metrics", "the gNB answers and sends metrics"),
  hop("pod", "ok", "o1-ran1 is Running, 2 of 2 containers ready", "the O1 pod is Running"),
  hop("adapter", "ok", "NETCONF and gNB connections are up", "the adapter is connected to the NETCONF server and the gNB"),
  hop("mount", "ok", "connected, 152 capabilities", "SDNC shows the node as connected"),
  hop("cm", "ok", "a change written through SDNC reached the gNB and was put back", "the gNB acknowledges a configuration change"),
  hop("fm", "ok", "PNF registration and alarms reach the VES collector", "the VES collector receives the adapter's events"),
  hop("pm", "ok", "412 envelopes delivered", "the PM consumer receives one envelope per second"),
];
const BROKEN_RAN = () => [
  hop("ran", "problem", "192.168.1.150:8001: connection refused", "the gNB answers and sends metrics", {
    cause: "Nothing answers on the gNB's remote-control port.", fix: "Start the gNB with remote_control enabled (port 8001), reachable from this server and from the RAN's cluster.", who: "ran",
  }),
  hop("pod", "ok", "o1-ran-lab is Running, 2 of 2 containers ready", "the O1 pod is Running"),
  hop("adapter", "warn", "NETCONF is up; the gNB connection is down", "the adapter is connected to the NETCONF server and the gNB"),
  hop("mount", "ok", "connected, 152 capabilities", "SDNC shows the node as connected"),
  hop("cm", "skipped", "", "the gNB acknowledges a configuration change"),
  hop("fm", "ok", "PNF registration and alarms reach the VES collector", "the VES collector receives the adapter's events"),
  hop("pm", "skipped", "", "the PM consumer receives one envelope per second"),
];

const rans = {
  "ran-seven": { name: "ran-seven", node_ip: "192.0.2.117", ws_host: "192.0.2.117", ws_port: 8001, pm_target: "http://192.0.2.50:8080/pm", netconf_node_port: 30830, created: now() - 86400 },
  "ran-lab": { name: "ran-lab", node_ip: "192.168.1.150", ws_host: "192.168.1.150", ws_port: 8001, pm_target: "", netconf_node_port: 30831, created: now() - 3600 },
};
const st = {
  "ran-seven": { phase: "healthy", since: now() - 7200, reason: "", fix: "", healthy_once: true, attempts: [{ n: 1, ok: true, problem: null }], hops: GOOD(), hops_at: now() - 20, events: [{ t: now() - 7200, kind: "info", text: "deploy started by admin (2 attempt(s))" }, { t: now() - 7100, kind: "info", text: "every check passes: the RAN is healthy" }] },
  "ran-lab": { phase: "idle", since: null, reason: "", fix: "", healthy_once: false, attempts: [], hops: [], hops_at: null, events: [{ t: now() - 3600, kind: "info", text: "RAN added by admin" }] },
};
const state = { jobs: [], seq: 0 };
// GET /discover: the gNBs the RAN deploy agent sees (o1-agent discover.py), one usable, one already added, one on the host network
const PM = { url: "http://192.0.2.111:30892/pm", rapp: "congestion-rapp" };
const GNBS = [
  { name: "rfsim-gnb", server: "kubernetes-admin@kubernetes", stack: "rfsim-gnb", pod: "rfsim-gnb-0", node_ip: "192.0.2.111", ws_host: "10.42.166.50", ws_port: 8001, ws_in_cluster: true, usable: true, why: "" },
  { name: "ran-seven", server: "ran7", stack: "split8-b210", pod: "b210-gnb-0", node_ip: "192.0.2.117", ws_host: "192.0.2.117", ws_port: 8001, ws_in_cluster: false, usable: true, why: "" },
  { name: "split8-x310", server: "ran9", stack: "split8-x310", pod: "x310-gnb-0", node_ip: "192.0.2.119", ws_host: "192.0.2.119", ws_port: 8001, ws_in_cluster: false, usable: false, why: "the gNB is on the host network and keeps its remote control on the node's loopback (no login there), so the O1 pod cannot reach it" },
];
function discover() {
  let port = Math.max(30829, ...Object.values(rans).map((x) => x.netconf_node_port));
  const out = GNBS.map((g) => {
    const have = Object.values(rans).find((r) => r.ws_host === g.ws_host && r.ws_port === g.ws_port);
    const usable = g.usable && !have;
    return { ...g, usable, added_as: have ? have.name : "", netconf_node_port: usable ? ++port : null, pm_target: PM.url, why: g.usable ? "" : g.why };
  });
  return { available: true, why: "", rans: out.sort((a, b) => Number(b.usable) - Number(a.usable)), pm: PM };
}
const IMAGES = { adapter: "docker.io/tossifoundation/ocudu-o1-adapter:0.1.0-62906ab", netconf: "docker.io/tossifoundation/ocudu-netconf:0.1.0-c3e17d3" };

const view = (j, offset) => {
  const v = { id: j.id, action: j.action, ran: j.ran, user: j.user, state: j.state, rc: j.rc, started: j.started, ended: j.ended, steps: j.steps.map((s) => ({ ...s })) };
  if (offset !== undefined) { const text = j.logText; return { ...v, log: text.slice(offset), offset: text.length }; }
  return v;
};
const log = (j, t) => { j.logText += t.endsWith("\n") ? t : t + "\n"; };
const step = (j, label) => { j.steps.forEach((s) => { if (s.state === "current") s.state = "done"; }); j.steps.push({ label, state: "current" }); log(j, `== ${label}`); };

function start(action, ran, user) {
  const j = { id: new Date().toISOString().replace(/\D/g, "").slice(0, 14) + "-" + (++state.seq).toString(16).padStart(6, "0"), action, ran, user: String(user || "admin").slice(0, 40), state: "running", rc: null, started: now(), ended: null, steps: [], logText: "" };
  state.jobs.unshift(j);
  log(j, `$ ${action} ${ran}  by ${j.user}`);
  const at = (ms, fn) => setTimeout(() => { if (j.state === "running") fn(); }, ms);
  const finish = (ok, fn) => { j.state = ok ? "ok" : "failed"; j.rc = ok ? 0 : 1; j.ended = now(); j.steps.forEach((s) => { if (s.state === "current") s.state = ok ? "done" : "failed"; }); log(j, `\n[${j.state}]`); fn && fn(); };
  if (action === "deploy") {
    st[ran] = { ...st[ran], phase: "deploying", since: now(), hops: [] };
    step(j, "Check");
    at(1200, () => { log(j, "  [ok     ] The RAN's cluster: reachable, namespace tossi-o1 usable"); log(j, "  [ok     ] SDNC (RESTCONF): answers, the agent's login works"); step(j, "Apply: the NETCONF server and the O1 adapter on the RAN's cluster"); });
    at(3000, () => { log(j, "deployment.apps/o1-" + ran + " created"); step(j, "Wait for the pod"); });
    at(5000, () => { log(j, "the pod is Running, 2 of 2 containers ready"); step(j, "Register the RAN in SDNC"); });
    at(6500, () => { log(j, `PUT node ${ran} -> 201`); step(j, "Verify: every check along the data path"); });
    at(8500, () => {
      if (ran === "ran-lab") {
        const h = BROKEN_RAN();
        st[ran] = { ...st[ran], phase: "failing", reason: "RAN (gNB): 192.168.1.150:8001: connection refused", fix: "Start the gNB with remote_control enabled (port 8001), reachable from this server and from the RAN's cluster.", hops: h, hops_at: now(), attempts: [{ n: 1, ok: false, problem: { id: "ran", title: TITLES.ran, found: h[0].found, cause: h[0].cause, fix: h[0].fix, who: "ran" } }] };
        st[ran].events.push({ t: now(), kind: "problem", text: "failed: RAN (gNB): 192.168.1.150:8001: connection refused" });
        log(j, "\nattempt 1: RAN (gNB): 192.168.1.150:8001: connection refused\n  cause: " + h[0].cause + "\n  fix:   " + h[0].fix + "  [ran]\n(a failure that is the RAN's to fix is not healed: nothing more is tried)");
        return finish(false);
      }
      st[ran] = { ...st[ran], phase: "healthy", since: now(), reason: "", fix: "", healthy_once: true, hops: GOOD(), hops_at: now(), attempts: [{ n: 1, ok: true, problem: null }] };
      st[ran].events.push({ t: now(), kind: "info", text: "every check passes: the RAN is healthy" });
      log(j, "\nthe RAN is registered in the SMO, and every check passed");
      finish(true);
    });
  } else {
    step(j, "Remove the node from SDNC");
    at(1500, () => { log(j, `DELETE node ${ran} -> 204`); step(j, "Remove the O1 pod from the RAN's cluster"); });
    at(3500, () => { log(j, "deployment.apps o1-" + ran + " deleted"); finish(true, () => { st[ran] = { ...st[ran], phase: "idle", since: null, hops: [], hops_at: null, healthy_once: false }; }); });
  }
  return [200, view(j)];
}

const publicRan = (r) => ({ ...r });
const validate = (b, base = {}) => {
  const r = { ...base };
  for (const k of ["name", "node_ip", "ws_host", "ws_port", "pm_target"]) if (k in b && b[k] !== null && b[k] !== "") r[k] = b[k];
  if ("pm_target" in b && !b.pm_target) r.pm_target = "";
  if (!NAME.test(String(r.name || ""))) throw new Error("the name: 2 to 31 characters, lower-case letters, digits and dashes, starting with a letter");
  for (const k of ["node_ip", "ws_host"]) { const m = IP.exec(String(r[k] || "")); if (!m || m.slice(1).some((g) => Number(g) > 255)) throw new Error(`${k}: an IPv4 address`); }
  r.ws_port = Number(r.ws_port || 8001);
  if (!(r.ws_port >= 1 && r.ws_port <= 65535)) throw new Error("ws_port: 1-65535");
  if (r.pm_target && !/^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?(\/[A-Za-z0-9._~/%\-]*)?$/.test(r.pm_target)) throw new Error("pm_target: an http(s) address without a login, for example http://192.0.2.50:8080/pm");
  return r;
};

export function o1(method, path, q, body) {
  let m;
  const user = String(body.user || "admin");
  try {
    if (method === "GET" && path === "/config") return [200, { images: IMAGES, namespace: "tossi-o1", pm_example: "http://192.0.2.50:8080/pm", pm_help: "The address an rApp (or any consumer) listens on for the RAN's performance data: it must be reachable from the RAN's cluster. Leave it empty to set none: PM is then off.", needs: ["the RAN's gNB with remote_control enabled (port 8001), reachable from this server and from the RAN's cluster", "a kubeconfig for the RAN's cluster, made by the onboarding script (tools/onboard-ran.sh)", "the node's IP: the address SDNC reaches the RAN by"], discover: true }];
    if (method === "GET" && path === "/discover") return [200, discover()];
    if (method === "GET" && path === "/rans") return [200, Object.values(rans).map((r) => ({ ...publicRan(r), phase: st[r.name].phase, reason: st[r.name].reason, since: st[r.name].since }))];
    if (method === "POST" && path === "/rans") {
      const r = validate(body);
      if (rans[r.name]) return [400, { detail: "a RAN of that name exists" }];
      if (!String(body.kubeconfig || "").trim() && !body.server) return [400, { detail: "the RAN's kubeconfig is needed (what the onboarding script prints)" }];
      r.netconf_node_port = Number(body.netconf_node_port) || Math.max(30829, ...Object.values(rans).map((x) => x.netconf_node_port)) + 1; r.created = now();
      rans[r.name] = r;
      st[r.name] = { phase: "idle", since: null, reason: "", fix: "", healthy_once: false, attempts: [], hops: [], hops_at: null, events: [{ t: now(), kind: "info", text: `RAN added by ${user}` }] };
      return [201, publicRan(r)];
    }
    if (method === "GET" && path === "/jobs") return [200, state.jobs.map((j) => view(j))];
    if ((m = path.match(/^\/jobs\/([\w-]+)$/)) && method === "GET") { const j = state.jobs.find((x) => x.id === m[1]); return j ? [200, view(j, Number(q.get("offset") || 0))] : [404, { detail: "no such job" }]; }
    if ((m = path.match(/^\/jobs\/([\w-]+)\/cancel$/)) && method === "POST") {
      const j = state.jobs.find((x) => x.id === m[1] && x.state === "running");
      if (!j) return [404, { detail: "no running job with that id" }];
      j.state = "cancelled"; j.ended = now(); log(j, "\n[cancelled]"); st[j.ran].phase = "failing"; st[j.ran].reason = "cancelled";
      return [200, view(j)];
    }
    if ((m = path.match(/^\/rans\/([a-z][a-z0-9-]{1,30})(?:\/(\w+))?$/))) {
      const [, name, act] = m;
      if (!rans[name]) return [400, { detail: "no such RAN" }];
      const running = state.jobs.find((j) => j.state === "running");
      if (method === "PUT" && !act) { rans[name] = validate({ ...body, name }, rans[name]); return [200, publicRan(rans[name])]; }
      if (method === "DELETE" && !act) {
        if (!["idle", "failing"].includes(st[name].phase)) return [409, { detail: "stop the RAN first" }];
        delete rans[name]; delete st[name]; return [200, { removed: name }];
      }
      if (method === "GET" && act === "status") {
        const s = st[name]; const hp = s.hops.find((h) => h.state === "problem");
        return [200, { ran: publicRan(rans[name]), phase: s.phase, since: s.since, reason: s.reason, fix: s.fix, healthy_once: s.healthy_once, attempts: s.attempts, hops: s.hops, hops_at: s.hops_at, first_problem: hp ? hp.id : null, events: s.events.slice(-40), job: running && running.ran === name ? running.id : null, images: IMAGES }];
      }
      if (method === "POST" && act === "check") {
        const r = rans[name]; const bad = name === "ran-lab";
        const c = (id, title, state, found, expected, fix = "") => ({ id, title, state, found, expected, fix });
        const checks = [c("cluster", "The RAN's cluster", "ok", "reachable, namespace tossi-o1 usable", "reachable"), c("rbac", "The agent's permissions on that cluster", "ok", "can create deployments and services", "the permissions of the onboarding account"),
          c("gnb", "The gNB is running", bad ? "problem" : "ok", bad ? `${r.ws_host}:${r.ws_port}: connection refused` : `${r.ws_host}:${r.ws_port} sends metrics`, "the gNB answers on its remote-control WebSocket and sends metrics", bad ? "Start the gNB with remote_control enabled." : ""),
          c("sdnc", "SDNC (RESTCONF)", "ok", "answers, the agent's login works", "answers"), c("ves", "The VES collector", "ok", "192.168.1.114: answers 200", "an address of this server that the RAN's cluster can route to"),
          c("port", "The NETCONF NodePort", "ok", String(r.netconf_node_port), "free on the RAN's cluster"), c("images", "The images", "ok", "ocudu-netconf, ocudu-o1-adapter", "pinned by the release")];
        const blockers = checks.filter((x) => x.state === "problem").map((x) => x.id);
        return [200, { ok: !blockers.length, blockers, checks }];
      }
      if (method === "POST" && act === "deploy") { if (running) return [409, { detail: `${running.action} ${running.ran} is still running` }]; return start("deploy", name, user); }
      if (method === "POST" && act === "verify") {
        if (running && running.ran === name) return [409, { detail: "a job is running for this RAN" }];
        if (st[name].phase !== "idle") { st[name].hops_at = now(); st[name].events.push({ t: now(), kind: "info", text: `deep verify by ${user}: a change reached the gNB and was put back` }); }
        const s = st[name]; const hp = s.hops.find((h) => h.state === "problem");
        return [200, { ran: publicRan(rans[name]), phase: s.phase, since: s.since, reason: s.reason, fix: s.fix, healthy_once: s.healthy_once, attempts: s.attempts, hops: s.hops, hops_at: s.hops_at, first_problem: hp ? hp.id : null, events: s.events.slice(-40), job: null, images: IMAGES }];
      }
      if (method === "POST" && act === "pm") {
        rans[name] = validate({ pm_target: String(body.target || "") }, rans[name]);
        const up = ["healthy", "degraded"].includes(st[name].phase);
        return [200, { ran: publicRan(rans[name]), applied: up ? { status: 200, ok: true, detail: "" } : null }];
      }
      if (method === "POST" && act === "stop") {
        if (body.confirm !== "stop") return [200, { ok: true, would_remove: ["the node in SDNC", "the O1 pod (NETCONF server and adapter) and its NodePort on the RAN's cluster"], note: "The RAN itself is not touched: the gNB keeps running." }];
        if (running) return [409, { detail: `${running.action} ${running.ran} is still running` }];
        return start("stop", name, user);
      }
    }
  } catch (e) {
    return [400, { detail: e.message }];
  }
  return [404, { detail: `cannot ${method} ${path}` }];
}
