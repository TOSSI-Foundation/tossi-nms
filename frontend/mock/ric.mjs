// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI NRT RIC sample: what the Near-RT RIC deploy agent (ric-agent/) answers under /api/ric/... A deploy is a timed simulation that
// installs nothing, so the pages can be walked through from the first click to the end.
//
//   GET  /flavours, /targets (POST {name}), /servers, /status, /registration, /jobs, /jobs/<id>?offset=
//   POST /check {target?, install_kubernetes?}, /deploy {same}, /accept, /reinstall {confirm: "reinstall"}, /stop {confirm: "stop"},
//        /jobs/<id>/cancel
//
// What is real here: the shapes (ric-agent/ric_agent/engine.py, preflight.py), the checks and their words, the steps of a deploy, the
// registration the SMO agent reads, the rule that the RAN never shares a server with the RIC. The servers, their pods and their timing are
// made up: this server (a cluster that already runs the SMO), a bare one, a RAN server (never), one with a RIC that is not the agent's, one
// too small, and one whose deploy ends with a pod that cannot start (to walk through "up with problems").

const PORTS = { kong_http: 32180, kong_tls: 32543, o1_netconf: 30830, e2term_sctp: 32222 };
const NEEDS = { cpu: 2, mem_gb: 2, pods: 20, disk_gb: 10, k8s: "1.30", helm_min: "3.0.0", helm_max: "4.0.0" };
const SHA = "d9298b0865b69847c2ed0885f5077e703e5a6638";
const RELEASES = ["infrastructure", "dbaas", "appmgr", "rtmgr", "e2mgr", "e2term", "a1mediator", "submgr", "vespamgr", "o1mediator", "alarmmanager"];
const FLAVOURS = [{
  name: "m-release", title: "Near-RT RIC, M release", heavy: false,
  desc: "The O-RAN SC Near-RT RIC platform (ric-plt/ric-dep m-release; the N release reuses it) with its own Kong (NodePorts 32180/32543, ingress class ric-kong) so that it can share a cluster with the SMO.",
  includes: RELEASES,
}];
const RAN_SIGNALS = ["the RAN deploy agent (tossi-ran-deploy.service) is installed", "RAN agents in the cluster: tossi-anaf/cu-agent, tossi-anaf/du-agent, tossi-nms/ran-agents, tossi-nms/ran-live", "a namespace tossi-o1 (the O1 pod of a RAN)"];

// the servers, as the agent sees them
const SERVERS = {
  host: { address: "", ip: "192.168.1.114", host: true, k8s: "v1.32.13", helm: "v3.18.6", cpu: 64, mem_gb: 251, disk_gb: 772, slots: 47, others: { pods: 82, namespaces: ["mariadb-operator", "nonrtric", "onap", "openebs", "smo", "strimzi-system"] } },
  "edge-bare": { address: "192.168.1.130", ip: "192.168.1.130", k8s: null, helm: null, cpu: 64, mem_gb: 251, disk_gb: 816, slots: 110 },
  "edge-flaky": { address: "192.168.1.131", ip: "192.168.1.131", k8s: "v1.32.8", helm: "v3.18.6", cpu: 32, mem_gb: 128, disk_gb: 400, slots: 100, flaky: true },
  "edge-tiny": { address: "192.168.1.132", ip: "192.168.1.132", k8s: "v1.32.8", helm: "v3.18.6", cpu: 1, mem_gb: 1, disk_gb: 6, slots: 12 },
  "lab-old": { address: "192.168.1.140", ip: "192.168.1.140", k8s: "v1.30.4", helm: "v3.14.4", cpu: 16, mem_gb: 64, disk_gb: 300, slots: 80, foreignRic: true, others: { pods: 20, namespaces: ["ricinfra", "ricplt", "ricxapp"] } },
  "ran-seven": { address: "192.168.1.117", ip: "192.168.1.117", k8s: "v1.36.6", helm: "v3.18.6", cpu: 18, mem_gb: 377, disk_gb: 57, slots: 80, ran: RAN_SIGNALS, others: { pods: 30, namespaces: ["monitoring", "tossi-anaf", "tossi-nms", "tossi-o1"] } },
};
const state = { selected: "host", ric: {}, jobs: [], seq: 0 };
const now = () => Date.now() / 1000;
const label = (t) => (t === "host" ? "this server" : t);
const regName = (t) => (t === "host" ? "nearrt-ric-m" : `nearrt-ric-m-${t}`);

function report(target, installK8s) {
  const c = SERVERS[target];
  const mk = (name, need, found, ok, fix, fixable = false) => ({ name, need, found, ok, ...(fix ? { fix } : {}), ...(fixable && !ok ? { fixable: true } : {}) });
  const noK8s = !c.k8s;
  const ours = state.ric[target] && state.ric[target].phase && state.ric[target].phase !== "idle";
  const checks = [
    mk("sudo without a password", "yes (the scripts call sudo)", "yes", true),
    mk("Kubernetes", "v1.30 or newer", c.k8s || "no cluster reached", !!c.k8s,
      noK8s && installK8s ? "The deploy installs Kubernetes 1.32.8 here (it/dep's setup_k8s.sh: containerd, kubeadm, Calico; swap is turned off)." : "Install Kubernetes and point the agent at it, or ask the deploy to install it on this server.", noK8s && installK8s),
    mk("CPUs", String(NEEDS.cpu), String(c.cpu), c.cpu >= NEEDS.cpu, "The server is too small for the RIC."),
    mk("Memory", `${NEEDS.mem_gb} GB`, `${c.mem_gb} GB`, c.mem_gb >= NEEDS.mem_gb, "The server is too small for the RIC."),
    mk("Disk", `${NEEDS.disk_gb} GB free`, `${c.disk_gb} GB`, c.disk_gb >= NEEDS.disk_gb, "Free disk space where the images and volumes go."),
    mk("Helm", "3.x (below 4.0.0)", c.helm || "not installed", !!c.helm, "The deploy installs Helm 3.18.6 from get.helm.sh.", true),
    ...["git", "curl", "python3"].map((t) => mk(t, "installed", "installed", true)),
    mk("Reach the ric-dep repository", "gerrit.o-ran-sc.org or github.com", "reachable", true),
    ...["nexus3.o-ran-sc.org:10002", "registry-1.docker.io", "ghcr.io"].map((h) => mk(`Registry ${h}`, "reachable (the RIC's images are pulled from it)", "reachable", true)),
    mk("Images exist", "every image of the m-release recipe is in its registry", "all there", true),
    mk("No RAN on this server", "no RAN software or RAN agent on this server: the RIC never shares a server with the RAN (the SMO and the RIC may share one)", c.ran ? c.ran.join("; ") : "none", !c.ran,
      "Use a server of its own for the RIC, or the SMO's server. The RAN stays on its own server."),
    ...(c.k8s ? [
      mk("No RIC already on this cluster", "none of ricplt, ricinfra, ricxapp exist", c.foreignRic ? "ricplt, ricinfra, ricxapp exist" : "none", !!ours || !c.foreignRic, "Another RIC is here that this agent did not install: it never takes one over."),
      mk("Cluster-admin rights", "yes (the RIC creates namespaces, cluster roles, an ingress class, a webhook and volumes)", "yes", true),
      mk("Nodes under pressure", "none (disk, memory, PIDs)", "none", true),
      mk("Cluster DNS", "a CoreDNS pod running (the RIC's components find each other by name)", "2 of 2 running", true),
      mk("Pod slots", `${NEEDS.pods} free (the RIC is 14 pods)`, `${c.slots} free of 110`, c.slots >= NEEDS.pods, "Raise the kubelet's maxPods or add a node."),
      mk("The RIC's NodePorts free", "32180 (Kong HTTP), 32543 (Kong TLS), 30830 (o1mediator NETCONF), 32222 (e2term SCTP)", "free", true),
      mk("Ingress class free", "no IngressClass ric-kong", "none", true),
    ] : []),
  ];
  const blocks = checks.filter((x) => !x.ok && !x.fixable);
  const prep = checks.filter((x) => x.fixable);
  const cluster = c.k8s ? {
    exists: true, nodes: 1, ready: 1, cpu: c.cpu, mem_gb: c.mem_gb, free_cpu: Math.max(0, c.cpu - 2), free_mem_gb: Math.max(0, c.mem_gb - 5), pod_slots_free: c.slots,
    other_namespaces: c.others ? c.others.namespaces : [], other_pods: c.others ? c.others.pods : 0, shared: !!c.others,
    adds: ["namespaces ricplt, ricinfra, ricxapp (14 pods)", "NodePorts 32180, 32543 (its Kong), 30830 (o1mediator), 32222 (e2term SCTP)", "IngressClass ric-kong",
      "cluster roles r4-infrastructure-kong, r4-infrastructure-prometheus-server, r4-infrastructure-prometheus-alertmanager, svcacct-ricplt-appmgr-ricxapp-access, svcacct-ricplt-appmgr-ricxapp-getappconfig",
      "webhook r4-infrastructure-kong-validations", "volumes pv-ricplt-e2term-alpha and pv-ricplt-alarmmanager (/mnt on the node)"],
    shares: "the Kong CRDs (*.configuration.konghq.com) that are already there: used as they are, never changed or removed",
    leaves: c.others ? `every other namespace, workload, volume, ingress class and the cluster's own settings: ${c.others.namespaces.join(", ")}` : "nothing else runs here",
  } : { exists: false };
  return {
    release: "m-release", sha: SHA, target, t: now(), checks, cluster, ran: c.ran || [],
    verdict: blocks.length ? "incompatible" : prep.length ? "prepare" : "ready",
    problems: blocks.map((x) => ({ level: "block", text: `${x.name}: needs ${x.need}; found: ${x.found}.`, fix: x.fix || "" })),
    prepare: prep.map((x) => `${x.name}: ${x.fix}`),
  };
}

// what the agent's survey says of a server: its kind, whether the RIC fits, and why not
function look(name) {
  const c = SERVERS[name];
  const rep = report(name, true);
  const blocks = rep.problems.map((p) => p.text);
  const s = state.ric[name];
  const ours = s && s.phase && s.phase !== "idle";
  const kind = ours ? "ours" : c.ran ? "has-ran" : c.foreignRic ? "has-ric" : !c.k8s ? "empty" : c.others ? "shared" : "cluster";
  const fits = !blocks.length && !["has-ran", "has-ric"].includes(kind);
  const cl = rep.cluster;
  const summary = {
    ours: `The RIC this agent installed here (${(s || {}).phase}).`,
    "has-ric": "A Near-RT RIC (or what is left of one) that this agent did not install: it is never taken over or removed.",
    "has-ran": `This server runs the RAN (${(c.ran || []).slice(0, 3).join("; ")}). The RIC and the SMO are never installed on a RAN server.`,
    shared: `A cluster that already runs ${c.others ? c.others.pods : 0} other pods (${c.others ? c.others.namespaces.slice(0, 4).join(", ") : ""}): the RIC would share it, in namespaces and on ports of its own.`,
    cluster: "A cluster with nothing else on it.",
    empty: "No Kubernetes: the deploy can install it here, if you ask it to (a server of its own).",
  }[kind];
  return { name, address: c.address, host: !!c.host, kind, fits, recommended: fits && ["empty", "cluster"].includes(kind), summary, blocks, fixes: rep.problems.map((p) => p.fix).filter(Boolean), warns: [],
    facts: { kubernetes: c.k8s || "no cluster reached", cpu: String(c.cpu), memory: `${c.mem_gb} GB`, cluster: cl, phase: ours ? s.phase : "" }, t: now() };
}

// the sample RIC's pods: [namespace, name]; one pod of the flaky server cannot start (its image no longer exists)
const PODS = [
  ["ricplt", "deployment-ricplt-appmgr"], ["ricplt", "deployment-ricplt-rtmgr"], ["ricplt", "deployment-ricplt-e2mgr"], ["ricplt", "deployment-ricplt-e2term-alpha"],
  ["ricplt", "deployment-ricplt-a1mediator"], ["ricplt", "deployment-ricplt-submgr"], ["ricplt", "deployment-ricplt-vespamgr"], ["ricplt", "deployment-ricplt-o1mediator"],
  ["ricplt", "deployment-ricplt-alarmmanager"], ["ricplt", "statefulset-ricplt-dbaas-server-0"], ["ricplt", "r4-infrastructure-kong"],
  ["ricplt", "r4-infrastructure-prometheus-server"], ["ricplt", "r4-infrastructure-prometheus-alertmanager"], ["ricinfra", "deployment-tiller-ricxapp"], ["ricinfra", "tiller-secret-generator"],
];
const BADIMG = "nexus3.o-ran-sc.org:10002/o-ran-sc/ric-plt-submgr:0.10.4";
function podsFor(fraction, flaky) {
  const byNs = {};
  PODS.forEach(([ns, n], i) => {
    const bad = flaky && fraction >= 1 && n.includes("submgr");
    const done = n === "tiller-secret-generator";
    const up = !bad && i / PODS.length < fraction;
    const name = n.startsWith("statefulset") || done ? (done ? `${n}-np5hs` : n) : `${n}-${["7d9f8", "549d4", "f4888", "6fb8f", "668f8"][i % 5]}6c9-${["zxsdp", "gnb7z", "228zp", "l77cv", "4tnn7"][i % 5]}`;
    (byNs[ns] ||= []).push({ name, ready: up || done ? (done ? "0/1" : "1/1") : "0/1", state: bad ? "failed" : done ? (fraction > 0.3 ? "completed" : "pending") : up ? "running" : "pending", restarts: 0,
      why: bad ? "submgr: ImagePullBackOff" : "" });
  });
  return Object.entries(byNs).map(([name, pods]) => ({ name, pods }));
}
const COMPONENT_OF = (pod) => pod.replace(/(-[a-f0-9]{8,10}-[a-z0-9]{5}|-[a-z0-9]{5,10}-[a-z0-9]{5}|-\d+|-[a-z0-9]{5})$/, "");
function components(namespaces) {
  const by = new Map();
  for (const n of namespaces) for (const p of n.pods) {
    const k = `${n.name}/${COMPONENT_OF(p.name)}`;
    const c = by.get(k) || { name: COMPONENT_OF(p.name), namespace: n.name, up: 0, total: 0, state: "running" };
    c.total += 1; c.up += p.state === "running" || p.state === "completed" ? 1 : 0;
    if (p.state === "failed") c.state = "failed"; else if (p.state === "pending" && c.state !== "failed") c.state = "starting";
    by.set(k, c);
  }
  return [...by.values()].sort((a, b) => (a.namespace + a.name).localeCompare(b.namespace + b.name));
}

const STEPS = ["Install the prerequisites", "Fetch ric-dep", "Patch the ingress charts", "Write the recipe", "Install the RIC (attempt 1 of 2)", "Wait for the pods (attempt 1)", "Check that the RIC answers (attempt 1)"];
const T = [2, 2, 1, 1, 7, 8, 3];
const MSG = {
  "Install the prerequisites": "helm v3.18.6 is installed; git, curl and python3 are there",
  "Fetch ric-dep": "git clone -b m-release https://gerrit.o-ran-sc.org/r/ric-plt/ric-dep ; git checkout d9298b08",
  "Patch the ingress charts": "git apply ric-dep-m-release-ingress.patch",
  "Write the recipe": "the recipe: Kong 32180/32543, ingress class ric-kong, Kong Manager inside the cluster",
  "Install the RIC (attempt 1 of 2)": "bin/install -f recipe.yaml   (11 releases r4-*)",
  "Wait for the pods (attempt 1)": "pods: waiting for the deployment to settle",
  "Check that the RIC answers (attempt 1)": "Kong answers: appmgr 200, A1 mediator health 200, A1 mediator policy types 200, e2mgr 200",
  "Install Kubernetes": "Kubernetes 1.32.8: swap is turned off, /etc/fstab and sysctl are edited, containerd, kubeadm and Calico are installed",
  "Clean up what an earlier deploy left": "helm delete r4-* ; kubectl delete ns ricxapp ricinfra ricplt",
  "Remove the RIC": "helm delete r4-* ; kubectl delete ns ricxapp ricinfra ricplt ; kubectl delete pv pv-ricplt-*",
};
const log = (j, text) => { j.log += text.endsWith("\n") ? text : text + "\n"; };
const view = (j, offset = null) => {
  const v = { id: j.id, action: j.action, flavour: "m-release", target: j.target, user: j.user, state: j.state, rc: j.rc, started: j.started, ended: j.ended, steps: j.steps };
  return offset === null ? v : { ...v, log: j.log.slice(offset), offset: j.log.length };
};

function start(action, target, user = "admin", installK8s = false) {
  const running = state.jobs.find((j) => j.state === "running");
  if (running) return [409, { detail: `${running.action} m-release is still running (${running.id})` }];
  const id = `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${(++state.seq).toString(16).padStart(6, "0")}`;
  const check = `Check ${target}`;
  const k8s = installK8s && !SERVERS[target].k8s ? ["Install Kubernetes"] : [];
  const plan = action === "stop" ? ["Remove the RIC"] : action === "reinstall" ? [check, "Clean up what an earlier deploy left", ...STEPS] : [check, ...k8s, ...STEPS];
  const secs = action === "stop" ? [5] : action === "reinstall" ? [2, 4, ...T] : [2, ...k8s.map(() => 8), ...T];
  const j = { id, action, target, user, state: "running", rc: null, started: now(), ended: null, log: `$ ${action} m-release  [${target}]  by ${user}\n`,
    steps: plan.map((label, i) => ({ label, state: i ? "todo" : "current" })), at: 0, t0: now(), secs };
  state.jobs.unshift(j);
  state.ric[target] = { ...(state.ric[target] || {}), phase: "deploying", since: now(), job: id, cycle: 1 };
  return [200, view(j, 0)];
}

// the simulation advances when it is read
function tick(j) {
  if (j.state !== "running") return;
  let acc = 0, cur = j.secs.length;
  j.secs.forEach((s, i) => { if (cur === j.secs.length && now() - j.t0 < acc + s) cur = i; acc += s; });
  j.steps.forEach((s, i) => (s.state = i < cur ? "done" : i === cur ? "current" : "todo"));
  for (let i = j.at; i <= Math.min(cur, j.secs.length - 1); i++) log(j, `== ${j.steps[i].label}\n${MSG[j.steps[i].label] || (j.steps[i].label.startsWith("Check ") ? `  ok  checks of ${j.target} passed` : "")}`);
  j.at = Math.max(j.at, Math.min(cur, j.secs.length - 1) + 1);
  if (cur < j.secs.length) return;
  j.state = "ok"; j.rc = 0; j.ended = now();
  const s = state.ric[j.target] || {};
  if (j.action === "stop") { state.ric[j.target] = { phase: "idle" }; log(j, "\n[ok]"); return; }
  if (SERVERS[j.target].flaky) {
    log(j, `!! attempt 1 failed: deployment-ricplt-submgr (submgr: ImagePullBackOff)\n!! every pod still failing has a cause a reinstall cannot fix (see above): no second attempt, it would change nothing\nThe RIC is up with problems: 14 of 15 pods are up. Keep it as it is, or reinstall (all data is wiped).`);
    state.ric[j.target] = { ...s, phase: "partial", since: now(), reason: "every pod still failing has a cause a reinstall cannot fix: deployment-ricplt-submgr (submgr: ImagePullBackOff)" };
  } else {
    log(j, "The RIC is up: every pod is running and Kong answers for appmgr, the A1 mediator and e2mgr.");
    state.ric[j.target] = { ...s, phase: "healthy", since: now(), reason: "" };
  }
  log(j, "\n[ok]");
}

function registration(target) {
  const s = state.ric[target];
  if (!s || !["healthy", "degraded", "partial"].includes(s.phase)) return null;
  const c = SERVERS[target];
  return { name: regName(target), target, phase: s.phase, available: s.phase === "healthy", release: "m-release", sha: SHA,
    cluster_uid: `uid-${target}`, cluster_server: `https://${c.ip}:6443`,
    a1: { in_cluster_url: "http://service-ricplt-a1mediator-http.ricplt:10000", external_url: `http://${c.ip}:${PORTS.kong_http}/a1mediator`,
      adapter_class: "org.onap.ccsdk.oran.a1policymanagementservice.clients.A1MediatorAdapterI$Factory" }, ports: PORTS };
}

function status(target) {
  const s = state.ric[target] || { phase: "idle" };
  const c = SERVERS[target];
  const base = { target, host: !!c.host, address: c.address, phase: s.phase, deployed: false, deploying: false, flavour: null, since: s.since, cycle: s.cycle || 0, max_cycles: 2, reason: s.reason || "",
    healthy_once: s.phase === "healthy", attempts: [], namespaces: [], problems: [], accepted: !!s.accepted, components: [], release: "m-release", sha: SHA, ports: PORTS, a1_ok: s.phase === "healthy",
    smo_url: "http://192.168.1.114:8097", can_accept: false, registration: null };
  if (s.phase === "idle") return base;
  if (s.phase === "deploying") {
    const j = state.jobs.find((x) => x.id === s.job);
    const age = j ? now() - j.t0 : 0;
    const before = j ? j.secs.slice(0, j.steps.findIndex((x) => x.label.startsWith("Install the RIC")) + 1).reduce((a, b) => a + b, 0) : 0;
    const frac = age < before ? 0 : Math.min(1, (age - before) / 8);
    const ns = frac === 0 ? [] : podsFor(frac >= 1 ? 0.99 : frac, false).map((n) => ({ ...n, pods: n.pods.map((p) => ({ ...p, state: p.state === "failed" ? "pending" : p.state, why: "" })) }));
    return { ...base, deploying: true, flavour: "m-release", namespaces: ns, components: components(ns) };
  }
  const ns = podsFor(1, !!c.flaky && s.phase !== "healthy");
  const bad = ns.flatMap((n) => n.pods).filter((p) => p.state === "failed").map((p) => ({ name: p.name, namespace: "ricplt", why: p.why, image: BADIMG, reinstall_helps: false,
    hint: `Its image ${BADIMG} does not exist in the registry (it was removed upstream). A reinstall cannot fix this.` }));
  return { ...base, deployed: ["healthy", "degraded"].includes(s.phase), flavour: "m-release", namespaces: ns, components: components(ns), problems: s.phase === "healthy" ? [] : bad,
    can_accept: s.phase === "partial" && bad.length > 0, attempts: [{ n: 1, result: s.phase === "healthy" ? "healthy" : "failed" }], registration: registration(target) };
}

const WOULD_REMOVE = (t) => [`on ${t}: the Helm releases r4-* and the namespaces ricplt, ricinfra, ricxapp`,
  "the RIC's persistent volumes (pv-ricplt-*), its IngressClass ric-kong and the folders /mnt/pv-ricplt-* (only on a node of that cluster)",
  "nothing of the SMO or of anything else: other namespaces, volumes, the Kong CRDs and the class `kong` are never touched; nor Kubernetes"];

/** the RICs running here, for the SMO sample's A1 */
export const ricsUp = () => Object.keys(SERVERS).filter((t) => ["healthy", "degraded", "partial"].includes((state.ric[t] || {}).phase)).map((t) => ({ name: regName(t), server: t, address: SERVERS[t].ip }));
const XAPPS = [
  { name: "kpimon", title: "KPI monitor", what: "Reads the cells' KPIs over E2", image: "kpimon-go:1.0.1", a1_types: [], chart: "kpimon-go", pods: 1 },
  { name: "ts", title: "Traffic steering", what: "Steers UEs between cells by A1 policy", image: "ts:1.2.4", a1_types: [20008], chart: "trafficxapp", pods: 1 },
];
export function ric(method, path, q, body) {
  const target = (body && body.target) || q.get("target") || state.selected;
  state.jobs.forEach(tick);
  if (method === "GET" && path === "/flavours") return [200, { flavours: FLAVOURS, needs: NEEDS, ref: "m-release", sha: SHA, ports: PORTS, ingress_class: "ric-kong" }];
  if (method === "GET" && path === "/targets") return [200, { targets: Object.keys(SERVERS), selected: state.selected }];
  if (method === "GET" && path === "/servers") return [200, { servers: Object.keys(SERVERS).map(look), selected: state.selected }];
  if (method === "POST" && path === "/targets") {
    if (!SERVERS[body.name]) return [400, { detail: `${body.name} is not a server the agents reach: add it on the NMS Servers page first` }];
    state.selected = body.name;
    return [200, { selected: body.name }];
  }
  if (method === "GET" && path === "/registration") return [200, { rics: Object.keys(SERVERS).map(registration).filter(Boolean) }];
  if (method === "POST" && path === "/check") {
    if (!SERVERS[target]) return [400, { detail: `${target} is not a server the agents reach: add it on the NMS Servers page first` }];
    return [200, report(target, !!body.install_kubernetes)];
  }
  if (method === "POST" && path === "/deploy") {
    if (!SERVERS[target]) return [400, { detail: `${target} is not a server the agents reach: add it on the NMS Servers page first` }];
    const rep = report(target, !!body.install_kubernetes);
    const cur = (state.ric[target] || {}).phase;
    if (["healthy", "degraded", "deploying"].includes(cur)) return [409, { detail: `a RIC is ${cur === "deploying" ? "being deployed" : "deployed"} here: reinstall or stop it first` }];
    if (rep.verdict === "incompatible") return [400, { detail: `Cannot deploy: ${rep.problems.map((p) => p.text).join(" ")}` }];
    return start("deploy", target, body.user, !!body.install_kubernetes);
  }
  if (method === "POST" && path === "/accept") {
    const s = state.ric[target] || {};
    if (!["partial", "failing"].includes(s.phase)) return [400, { detail: "there is no RIC up with problems to keep" }];
    state.ric[target] = { ...s, phase: "degraded", accepted: true };
    return [200, status(target)];
  }
  if (method === "POST" && path === "/reinstall") {
    const s = state.ric[target] || {};
    if (body.confirm !== "reinstall") return [200, { ok: true, would_remove: WOULD_REMOVE(target), warning: "A reinstall removes the RIC first: everything in it (xApps, A1 policies, data) is wiped." }];
    if (!["partial", "degraded", "healthy", "failing"].includes(s.phase)) return [400, { detail: "this agent installed no RIC here (it never removes one it did not install)" }];
    return start("reinstall", target, body.user);
  }
  if (method === "POST" && path === "/stop") {
    const s = state.ric[target] || {};
    if (!s.phase || s.phase === "idle") return [400, { detail: "this agent installed no RIC here (it never removes one it did not install)" }];
    if (body.confirm !== "stop") return [200, { ok: true, would_remove: WOULD_REMOVE(target) }];
    return start("stop", target, body.user);
  }
  if (method === "GET" && path === "/status") return SERVERS[target] ? [200, status(target)] : [400, { detail: `${target} is not a server the agents reach: add it on the NMS Servers page first` }];
  if (method === "GET" && path === "/jobs") return [200, state.jobs.map((j) => view(j))];
  // what a running RIC reports: the sample gNB on E2, two xApps
  if (method === "GET" && path === "/e2/nodes")
    return [200, ricsUp().length ? { ok: true, nodes: [{ name: "gnb_001_001_00019b", status: "CONNECTED", part: "gnb", gnb: "411" }] } : { ok: false, why: "no Near-RT RIC is running", nodes: [] }];
  if (method === "GET" && path === "/xapps") {
    const up = ricsUp().length > 0;
    return [200, { ok: true, xapps: XAPPS.map((x) => ({ ...x, installed: up, release_status: up ? "deployed" : "", ready: up ? x.pods : 0, pods: up ? x.pods : 0 })) }];
  }
  let m;
  if ((m = path.match(/^\/jobs\/([\w-]+)$/)) && method === "GET") {
    const j = state.jobs.find((x) => x.id === m[1]);
    return j ? [200, view(j, Number(q.get("offset") || 0))] : [404, { detail: "no such job" }];
  }
  if ((m = path.match(/^\/jobs\/([\w-]+)\/cancel$/)) && method === "POST") {
    const j = state.jobs.find((x) => x.id === m[1] && x.state === "running");
    if (!j) return [404, { detail: "no running job with that id" }];
    j.state = "cancelled"; j.ended = now(); log(j, "\n[cancelled]");
    state.ric[j.target] = { phase: "failing", reason: "cancelled" };
    return [200, view(j)];
  }
  return [404, { detail: "not found" }];
}
