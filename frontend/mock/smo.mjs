// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI SMO sample: what the SMO deploy agent (smo-agent/) answers under /api/smo/... A deploy is a timed simulation that
// installs nothing, so the pages can be walked through from the first click to the end, and the end is the real one: with the
// common services chosen the SMO comes up with problems (MinIO's two images no longer exist upstream), and with them left out
// (the preselected choice) it comes up healthy.
//
//   GET  /flavours, /components, /targets (POST {name}), /servers, /status, /jobs, /jobs/<id>?offset=
//   POST /check {components?, install_kubernetes?}, /deploy {same}, /accept, /reinstall {confirm: "reinstall"},
//        /stop {confirm: "stop"}, /jobs/<id>/cancel
//
// What is real here: the components and their rules (smo-agent/smo_agent/components.py), the prerequisites, the steps, the
// words of a failed pod, the links. The cluster, its pods and their timing are made up.
import { ricsUp } from "./ric.mjs";

const COMPONENTS = [
  ["pms", "Policy Management Service", true], ["ics", "Information Coordinator Service", true], ["controlpanel", "Control Panel", true],
  ["gateway", "Non-RT RIC Gateway", true], ["kong", "Kong", true], ["a1sim", "A1 Simulator", true], ["a1controller", "A1 Controller", false],
  ["topology", "Topology", true], ["dmaap", "DMaaP Adapter Service", true], ["dme", "DME Participant", true], ["rappmanager", "rApp Manager", true],
  ["capif", "CAPIF Core", true], ["servicemanager", "Service Manager", true], ["ranpm", "RANPM", true],
  ["common", "Common services (Keycloak, MinIO, InfluxDB, OPA, ...)", true], ["teiv", "TEIV", true],
  ["onap", "ONAP components (SDNC, Policy, CPS, Strimzi Kafka, MariaDB, ...)", true],
].map(([key, name, def]) => ({ key, name, default: def }));
// FULL is smo-install's default flavour; what is preselected leaves out the common services (MinIO's images no longer exist upstream)
// and RANPM, whose components use MinIO
const FULL = Object.fromEntries(COMPONENTS.map((c) => [c.key, c.default]));
const PRESELECTED = { ...FULL, common: false, ranpm: false };

const FLAVOURS = [
  {
    name: "recommended", title: "Recommended SMO", heavy: true,
    desc: "The O-RAN SC SMO without its common services (MinIO's images no longer exist) and without RANPM, which needs them; or the components you choose.",
    includes: COMPONENTS.filter((c) => PRESELECTED[c.key]).map((c) => c.name), leaves_out: COMPONENTS.filter((c) => !PRESELECTED[c.key]).map((c) => c.name),
    note: "The docs show only part of the default's keys, so this list is what they state.",
  },
];
const NEEDS = { cpu: 20, mem_gb: 64, disk_gb: 100, k8s: "1.30", helm_min: "3.12.0", helm_max: "4.0.0" };

// the rules a choice must follow (components.py `problems`): the ones the source proves
function problems(sel) {
  const bad = [];
  if (!COMPONENTS.some((c) => !["common", "teiv", "onap"].includes(c.key) && sel[c.key])) bad.push("Choose at least one Non-RT RIC component.");
  if (sel.servicemanager && !(sel.kong && sel.capif)) bad.push("Service Manager needs Kong and CAPIF Core (the install stops without them).");
  if (sel.ranpm && !sel.common) bad.push("RANPM needs the common services (its components use MinIO).");
  if (!sel.onap) for (const k of ["dme", "ranpm", "topology", "common", "teiv"]) if (sel[k]) bad.push(`Without the ONAP components, ${COMPONENTS.find((c) => c.key === k).name} must be off too (the standalone flavour turns them off together).`);
  return bad;
}
const select = (given) => ({ ...PRESELECTED, ...Object.fromEntries(Object.entries(given || {}).filter(([k]) => k in FULL).map(([k, v]) => [k, !!v])) });

// three sample servers, as the agent sees them: this one (a cluster with room and other things on it), a bare one like a fresh machine
// (the deploy can install Kubernetes), and one that is too small for the SMO
const CLUSTERS = {
  host: { address: "", host: true, k8s: "v1.32.8", helm: "v3.18.6", cpu: 64, mem_gb: 251, disk_gb: 780, tools: ["yq", "jq", "git"], plugins: ["deploy", "undeploy", "cm-push"],
          others: { pods: 15, namespaces: ["openebs", "ricinfra", "ricplt"] } },
  "edge-bare": { address: "192.168.1.130", k8s: null, helm: null, cpu: 64, mem_gb: 251, disk_gb: 816, tools: ["git"], plugins: [] },
  "ran-host": { address: "192.0.2.117", k8s: "v1.32.0", helm: "v3.18.6", cpu: 18, mem_gb: 275, disk_gb: 57, tools: ["git", "jq"], plugins: [],
                others: { pods: 12, namespaces: ["monitoring", "tossi-anaf", "tossi-nms", "tossi-o1"] } },
};
const state = { selected: "host", smo: {}, jobs: [], seq: 0 };

// what the agent's survey says of a server (engine.survey): its kind, whether the SMO fits, and why not
function look(name) {
  const c = CLUSTERS[name];
  const rep = report(select({}), name, true);
  const blocks = rep.problems.filter((p) => p.level === "block").map((p) => p.text);
  const ours = state.smo[name] && state.smo[name].phase && state.smo[name].phase !== "idle";
  const kind = ours ? "ours" : !c.k8s ? "empty" : c.others ? "shared" : "cluster";
  const fits = !blocks.length;
  const cl = c.k8s ? { exists: true, nodes: 1, ready: 1, cpu: c.cpu, mem_gb: c.mem_gb, free_cpu: Math.max(0, c.cpu - 2), free_mem_gb: c.mem_gb - 5, other_namespaces: c.others ? c.others.namespaces : [],
    other_pods: c.others ? c.others.pods : 0, shared: !!c.others, ...(rep.cluster || {}) } : { exists: false };
  const summary = { ours: `The SMO this agent installed here (${(state.smo[name] || {}).phase}).`, shared: `A cluster that already runs ${c.others ? c.others.pods : 0} other pods (${c.others ? c.others.namespaces.join(", ") : ""}): the SMO would share it.`,
    cluster: "A cluster with nothing else on it.", empty: "No Kubernetes: the deploy can install it here (a dedicated server)." }[kind];
  return { name, address: c.address, host: !!c.host, kind, fits, recommended: fits && ["empty", "cluster"].includes(kind), summary, blocks, warns: [],
    facts: { kubernetes: c.k8s || "no cluster reached", cpu: String(c.cpu), memory: `${c.mem_gb} GB`, cluster: cl, phase: ours ? state.smo[name].phase : "" }, t: now() };
}
const now = () => Date.now() / 1000;

function report(sel, target, installK8s) {
  const c = CLUSTERS[target];
  const mk = (name, need, found, ok, fix, fixable = false) => ({ name, need, found, ok, ...(fix ? { fix } : {}), ...(fixable && !ok ? { fixable: true } : {}) });
  const noK8s = !c.k8s;
  const checks = [
    mk("sudo without a password", "yes (the scripts call sudo)", "yes", true),
    mk("Kubernetes", "v1.30 or newer", c.k8s || "no cluster reached", !!c.k8s,
      noK8s && installK8s ? "The deploy installs Kubernetes 1.32.8 here (it/dep's setup_k8s.sh: containerd, kubeadm, Calico; swap is turned off)." : "Install Kubernetes and point the agent at it, or ask the deploy to install it on this server.", noK8s && installK8s),
    mk("CPUs", String(NEEDS.cpu), String(c.cpu), c.cpu >= NEEDS.cpu, "The cluster is too small for the SMO."),
    mk("Memory", `${NEEDS.mem_gb} GB`, `${c.mem_gb} GB`, c.mem_gb >= NEEDS.mem_gb, "The cluster is too small for the SMO."),
    mk("Disk", `${NEEDS.disk_gb} GB free`, `${c.disk_gb} GB`, c.disk_gb >= NEEDS.disk_gb, "Free disk space where /dockerdata-nfs lives."),
    mk("Operating system", "Ubuntu on x86_64 (the scripts use apt-get and amd64 downloads)", "Ubuntu 22.04.5 LTS, x86_64", true),
    mk("Helm", "3.12.0 or newer, below 4.0.0", c.helm || "not installed", !!c.helm, "layer-0/0-setup-helm3.sh installs Helm 3.12.3.", true),
    ...["git", "make", "yq", "jq"].map((t) => mk(t, "installed", c.tools.includes(t) || t === "make" ? "installed" : "missing", c.tools.includes(t) || t === "make", "The smo-install scripts install it.", true)),
    ...["deploy", "undeploy", "cm-push"].map((p) => mk(`Helm plugin ${p}`, "installed", c.plugins.includes(p) ? "installed" : "missing", c.plugins.includes(p), "layer-0/0-setup-helm3.sh installs it.", true)),
    ...["gerrit.o-ran-sc.org", "nexus3.o-ran-sc.org", "strimzi.io", "github.com", "get.helm.sh", "openebs.github.io", "helm.mariadb.com"].map((h) => mk(`Reach ${h}`, "reachable", "reachable", true)),
  ];
  const bad = problems(sel);
  const blocks = checks.filter((x) => !x.ok && !x.fixable);
  const prep = checks.filter((x) => x.fixable);
  const cluster = c.k8s ? { exists: true, nodes: 1, ready: 1, cpu: c.cpu, mem_gb: c.mem_gb, free_cpu: c.cpu - 2, free_mem_gb: c.mem_gb - 5, shared: !!c.others,
    other_namespaces: c.others ? c.others.namespaces : [], other_pods: c.others ? c.others.pods : 0,
    adds: ["namespaces onap, nonrtric, smo, strimzi-system, mariadb-operator", "14 NodePorts (30091-32081)", "storage class smo-storage and OpenEBS (volumes under /dockerdata)", "the CRDs of Strimzi and the MariaDB operator"],
    leaves: c.others ? `every other namespace, workload, volume and the cluster's own settings: ${c.others.namespaces.join(", ")}` : "nothing else runs here" } : { exists: false };
  return {
    flavour: "default", target, t: now(), selection: sel, checks, cluster,
    verdict: blocks.length || bad.length ? "incompatible" : prep.length ? "prepare" : "ready",
    problems: [...bad.map((text) => ({ level: "block", text, fix: "" })), ...blocks.map((x) => ({ level: "block", text: `${x.name}: needs ${x.need}; found: ${x.found}.`, fix: x.fix || "" }))],
    prepare: prep.map((x) => `${x.name}: ${x.fix}`),
  };
}

// the sample SMO's pods, by namespace: [name, pods...]. With the common services on, MinIO is in the smo namespace and fails.
const PODS = {
  onap: ["onap-sdnc", "onap-policy-api", "onap-policy-pap", "onap-cps-core", "onap-strimzi-kafka", "mariadb-galera", "onap-postgres"],
  nonrtric: ["controlpanel", "policymanagementservice", "informationservice", "nonrtricgateway", "oran-nonrtric-kong", "a1-sim-osc-0", "a1-sim-osc-1", "dmaapadapterservice", "rappmanager", "servicemanager", "capifcore"],
  smo: ["dfc", "pmlog", "bundle-server", "influxdb2", "keycloak", "oran-smo-postgresql", "topology-exposure", "minio", "minio-client"],
};
const MINIO = ["minio", "minio-client"];
const BADIMG = {
  minio: "nexus3.o-ran-sc.org:10001/minio/minio:RELEASE.2025-06-13T11-33-47Z",
  "minio-client": "nexus3.o-ran-sc.org:10001/minio/mc:RELEASE.2025-08-13T08-35-41Z",
};

function podsFor(sel, fraction) {
  const out = [];
  for (const [ns, names] of Object.entries(PODS)) {
    if (ns === "onap" && !sel.onap) continue;
    const list = names.filter((n) => !(MINIO.includes(n) && !sel.common));
    const pods = list.map((n, i) => {
      const bad = MINIO.includes(n) && fraction >= 1;
      const up = !bad && i / Math.max(1, list.length) < fraction;
      const name = n === "minio" ? "minio-0" : n === "minio-client" ? n : `${n}-5d8c9f7b1-abcde`;
      return { name, ready: up ? "1/1" : "0/1", state: bad ? "failed" : up ? "running" : "pending", restarts: 0,
        why: bad ? `${n === "minio" ? "minio" : "mc-client"}: ImagePullBackOff` : "" };
    });
    out.push({ name: ns, pods });
  }
  return out;
}

const STEPS = ["Check the cluster", "Fetch it/dep", "Install the prerequisites", "Install the SMO (attempt 1 of 2)", "Wait for the pods (attempt 1)"];
const T = [2, 3, 3, 8, 8]; // seconds each step takes in the simulation
const log = (j, text) => { j.log += text.endsWith("\n") ? text : text + "\n"; };

function view(j, offset = null) {
  const v = { id: j.id, action: j.action, flavour: j.flavour, target: j.target, user: j.user, state: j.state, rc: j.rc, started: j.started, ended: j.ended, steps: j.steps };
  return offset === null ? v : { ...v, log: j.log.slice(offset), offset: j.log.length };
}

function start(action, sel, target, user = "admin", installK8s = false) {
  const running = state.jobs.find((j) => j.state === "running");
  if (running) return [409, { detail: `${running.action} default is still running (${running.id})` }];
  const id = `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${(++state.seq).toString(16).padStart(6, "0")}`;
  const steps = action === "stop" ? ["Remove the SMO"] : action === "reinstall" ? ["Check the cluster", "Clean up what an earlier deploy left", ...STEPS.slice(1)] : STEPS;
  const j = { id, action, flavour: "default", target, user, sel, state: "running", rc: null, started: now(), ended: null, log: `$ ${action} default  [${target}]  by ${user}\n`,
    steps: steps.map((label, i) => ({ label, state: i ? "todo" : "current" })), at: 0, t0: now(), plan: steps };
  state.jobs.unshift(j);
  state.smo[target] = { ...(state.smo[target] || {}), phase: "deploying", sel, since: now(), job: id, cycle: 1, installK8s };
  return [200, view(j, 0)];
}

const MSG = {
  "Check the cluster": "  ok  Kubernetes: needs v1.30 or newer; found v1.32.8",
  "Fetch it/dep": "git clone --recursive -b n-release https://gerrit.o-ran-sc.org/r/it/dep",
  "Install the prerequisites": "bash layer-0/0-setup-helm3.sh",
  "Install the SMO (attempt 1 of 2)": "bash layer-2/2-install-oran.sh default",
  "Wait for the pods (attempt 1)": "pods: waiting for the deployment to settle",
  "Clean up what an earlier deploy left": "bash ./sub-scripts/uninstall-onap.sh",
  "Remove the SMO": "bash ./sub-scripts/uninstall-onap.sh",
};

// the simulation advances when it is read
function tick(j) {
  if (j.state !== "running") return;
  const per = j.action === "stop" ? [5] : j.action === "reinstall" ? [2, 4, 3, 3, 8, 8] : T;
  let acc = 0, cur = per.length;
  per.forEach((s, i) => { if (cur === per.length && now() - j.t0 < acc + s) cur = i; acc += s; });
  j.steps.forEach((s, i) => (s.state = i < cur ? "done" : i === cur ? "current" : "todo"));
  for (let i = j.at; i <= Math.min(cur, per.length - 1); i++) log(j, `== ${j.steps[i].label}\n${MSG[j.steps[i].label] || ""}`);
  j.at = Math.max(j.at, Math.min(cur, per.length - 1) + 1);
  if (cur < per.length) return;
  j.state = "ok"; j.rc = 0; j.ended = now();
  const s = state.smo[j.target] || {};
  if (j.action === "stop") { state.smo[j.target] = { phase: "idle" }; log(j, "\n[ok]"); return; }
  // the end of a deploy: with the MinIO images in it the SMO is up with problems; without them it is healthy
  if (s.sel && s.sel.common) {
    log(j, "!! attempt 1 failed: minio-0 (minio: ImagePullBackOff); minio-client (mc-client: ImagePullBackOff)\n!! every pod still failing has a cause a reinstall cannot fix (see above): no second attempt, it would change nothing\nThe SMO is up with problems: 76 of 78 pods are up. Keep it as it is, or reinstall (all data is wiped).");
    state.smo[j.target] = { ...s, phase: "partial", since: now(), reason: "every pod still failing has a cause a reinstall cannot fix: minio-0 (minio: ImagePullBackOff); minio-client (mc-client: ImagePullBackOff)" };
  } else {
    log(j, "The SMO is up: every pod is running.");
    state.smo[j.target] = { ...s, phase: "healthy", since: now(), reason: "" };
  }
  log(j, "\n[ok]");
}

const COMPONENT_OF = (pod) => pod.replace(/(-[a-f0-9]{8,10}-[a-z0-9]{5}|-\d+|-[a-z0-9]{5})$/, "");
function components(namespaces) {
  const by = new Map();
  for (const n of namespaces) for (const p of n.pods) {
    const k = `${n.name}/${COMPONENT_OF(p.name)}`;
    const c = by.get(k) || { name: COMPONENT_OF(p.name), namespace: n.name, up: 0, total: 0, state: "running" };
    c.total += 1; c.up += p.state === "running" ? 1 : 0;
    if (p.state === "failed") c.state = "failed"; else if (p.state === "pending" && c.state !== "failed") c.state = "starting";
    by.set(k, c);
  }
  return [...by.values()].sort((a, b) => (a.namespace + a.name).localeCompare(b.namespace + b.name));
}

const LINKS = {
  node_ip: "192.168.1.114",
  host_ips: ["192.168.1.114", "10.8.0.28", "100.64.0.10"],
  links: [{ label: "NONRTRIC Control Panel", url: "http://192.168.1.114:30091/", service: "controlpanel", namespace: "nonrtric" },
    { label: "SDNR Web", url: "http://192.168.1.114:30205/odlux/index.html", service: "sdnc-web", namespace: "onap" }],
  other: [{ service: "controlpanel", namespace: "nonrtric", port: 8082, node_port: 30092 }, { service: "policymanagementservice", namespace: "nonrtric", port: 8081, node_port: 30094 },
    { service: "oran-nonrtric-kong-admin", namespace: "nonrtric", port: 8001, node_port: 32081 }, { service: "sdnc", namespace: "onap", port: 8282, node_port: 30267 }],
};

function status(target) {
  const s = state.smo[target] || { phase: "idle" };
  const base = { target, phase: s.phase, cycle: s.cycle || 0, max_cycles: 2, reason: s.reason || "", accepted: !!s.accepted, attempts: [], namespaces: [], components: [], problems: [], can_accept: false,
    links: { node_ip: "", links: [], other: [] }, deployed: false, deploying: false, since: s.since, selection: s.sel };
  if (s.phase === "idle") return base;
  if (s.phase === "deploying") {
    const j = state.jobs.find((x) => x.id === s.job);
    const age = j ? now() - j.t0 : 0;
    const before = T[0] + T[1] + T[2];
    const frac = age < before ? 0 : Math.min(1, (age - before) / (T[3] + T[4]));
    const ns = age < before ? [] : podsFor(s.sel, frac >= 1 ? 0.99 : frac).map((n) => ({ ...n, pods: n.pods.map((p) => ({ ...p, state: p.state === "failed" ? "pending" : p.state, why: "" })) }));
    return { ...base, deploying: true, flavour: "default", namespaces: ns, components: components(ns) };
  }
  const ns = podsFor(s.sel || PRESELECTED, 1);
  const comps = components(ns);
  const problems = ns.flatMap((n) => n.pods).filter((p) => p.state === "failed").map((p) => {
    const c = COMPONENT_OF(p.name);
    return { name: p.name, namespace: "smo", why: p.why, image: BADIMG[c] || "", reinstall_helps: false,
      hint: `Its image ${BADIMG[c] || ""} does not exist in the registry (it was removed upstream). A reinstall cannot fix this.` };
  });
  const bad = s.phase === "healthy" ? [] : problems;
  return { ...base, deployed: s.phase !== "failing", flavour: "default", namespaces: ns, components: comps, problems: bad, can_accept: s.phase === "partial" && bad.length > 0,
    attempts: [{ n: 1, result: s.phase === "healthy" ? "healthy" : "failed" }], links: LINKS };
}

const UNMS_AIF = process.env.MOCK_UNMS_AIF;
const unms = () => ({
  target: state.selected, installed: true, ready: true, url: "http://localhost:3000", image: "unms:sample", aif: true, aif_containers: 1, outside: { unms_units: [], aif: null },
  aif_info: { home: "/var/lib/tossi-aif/AgentIdentityFabric", installed: true, expires: now() + 20 * 86400, hours: 720, containers: [{ name: "gateway", state: "running", status: "Up 3 days", group: "service" }],
    passwords: UNMS_AIF === "changed" ? { default: false, changed: now() - 10 * 86400 } : { default: true, changed: null } },
});

export function smo(method, path, q, body) {
  const target = (body && body.target) || q.get("target") || state.selected;
  state.jobs.forEach(tick);
  if (method === "GET" && path === "/flavours") return [200, { flavours: FLAVOURS, needs: NEEDS }];
  if (method === "GET" && path === "/components") return [200, { components: COMPONENTS.map((c) => ({ ...c, default: PRESELECTED[c.key], in_default_flavour: c.default })), ref: "n-release", sha: "8f797d67cc00e1130b60be582393cbaabebd93fe" }];
  if (method === "GET" && path === "/targets") return [200, { targets: Object.keys(CLUSTERS), selected: state.selected, servers: Object.entries(CLUSTERS).map(([name, c]) => ({ name, address: c.address, host: !!c.host })) }];
  if (method === "GET" && path === "/servers") return [200, { servers: Object.keys(CLUSTERS).map(look), selected: state.selected }];
  if (method === "POST" && path === "/targets") {
    if (!CLUSTERS[body.name]) return [400, { detail: `${body.name} is not a server the agents reach: add it on the NMS Servers page first` }];
    state.selected = body.name;
    return [200, { selected: body.name }];
  }
  if (method === "POST" && path === "/check") {
    if (!CLUSTERS[target]) return [400, { detail: "no such cluster" }];
    try { return [200, report(select(body.components), target, !!body.install_kubernetes)]; } catch (e) { return [400, { detail: String(e) }]; }
  }
  if (method === "POST" && path === "/deploy") {
    if (!CLUSTERS[target]) return [400, { detail: "no such cluster" }];
    const sel = select(body.components);
    const bad = problems(sel);
    if (bad.length) return [400, { detail: `not deployable: ${bad.join(" ")}` }];
    const cur = (state.smo[target] || {}).phase;
    if (["healthy", "degraded", "deploying"].includes(cur)) return [409, { detail: `an SMO is ${cur === "deploying" ? "being deployed" : "deployed"} here: reinstall or stop it first` }];
    return start("deploy", sel, target, body.user, !!body.install_kubernetes);
  }
  if (method === "POST" && path === "/accept") {
    const s = state.smo[target] || {};
    if (!["partial", "failing"].includes(s.phase)) return [400, { detail: "there is no SMO up with problems to keep" }];
    state.smo[target] = { ...s, phase: "degraded", accepted: true };
    return [200, status(target)];
  }
  if (method === "POST" && path === "/reinstall") {
    const s = state.smo[target] || {};
    if (body.confirm !== "reinstall") return [200, { ok: true, would_remove: ["the Helm releases and namespaces of the SMO (onap, nonrtric, smo, strimzi-system, mariadb-operator)", "the SMO's persistent volumes (storage class smo-storage) and the folders /dockerdata-nfs and /dockerdata", "no other PersistentVolume of this cluster (a shared cluster: only the SMO's are deleted)"], warning: "A reinstall removes the SMO first: everything in it (policies, rApps, data) is wiped." }];
    if (!["partial", "degraded", "healthy", "failing"].includes(s.phase)) return [400, { detail: "this agent installed no SMO here (it never removes one it did not install)" }];
    return start("reinstall", body.components ? select(body.components) : s.sel || PRESELECTED, target, body.user);
  }
  if (method === "POST" && path === "/stop") {
    const s = state.smo[target] || {};
    if (!s.phase || s.phase === "idle") return [400, { detail: "this agent installed no SMO here (it never removes one it did not install)" }];
    if (body.confirm !== "stop") return [200, { ok: true, would_remove: ["the Helm releases and namespaces of the SMO", "no other PersistentVolume of this cluster"] }];
    return start("stop", s.sel || PRESELECTED, target, body.user);
  }
  if (method === "GET" && path === "/status") return [200, status(target)];
  if (method === "GET" && path === "/unms" && UNMS_AIF) return [200, unms()];
  // A1: a running SMO controls each running RIC
  if (method === "GET" && path === "/a1") {
    const ours = ["healthy", "partial"].includes((state.smo[target] || {}).phase);
    return [200, { smo: target, installed: ours, smos: [], rics: ricsUp().map((r) => ({ ...r, available: true, chosen: ours, held_by: [] })) }];
  }
  if (method === "GET" && path === "/jobs") return [200, state.jobs.map((j) => view(j))];
  let m;
  if ((m = path.match(/^\/jobs\/([\w-]+)$/)) && method === "GET") {
    const j = state.jobs.find((x) => x.id === m[1]);
    return j ? [200, view(j, Number(q.get("offset") || 0))] : [404, { detail: "no such job" }];
  }
  if ((m = path.match(/^\/jobs\/([\w-]+)\/cancel$/)) && method === "POST") {
    const j = state.jobs.find((x) => x.id === m[1] && x.state === "running");
    if (!j) return [404, { detail: "no running job with that id" }];
    j.state = "cancelled"; j.ended = now(); log(j, "\n[cancelled]");
    state.smo[j.target] = { phase: "failing", reason: "cancelled" };
    return [200, view(j)];
  }
  return [404, { detail: "not found" }];
}
