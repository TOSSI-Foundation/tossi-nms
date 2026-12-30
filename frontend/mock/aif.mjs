// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

const PODS = {
  fabric: ["ca-securityorg", "ca-businessorg", "ca-auditorg", "orderer", "peer0-securityorg", "peer0-businessorg", "peer0-auditorg"],
  chaincode: ["cc-agentregistry", "cc-delegationchain", "cc-revocationmgr"],
  service: ["keycloak", "identity-service", "gateway", "aif-proxy"],
};
const TIERS = {
  "master-agent": ["namespace", "api"], "infra-agent": ["namespace", "api", "host-privileged"], "tossicore-cp-agent": ["namespace", "api"], "tossicore-upf-agent": ["namespace", "api"],
  "ran-layers-agent": ["namespace", "api"], "ran-deploy-agent": ["namespace"], "smo-ops-agent": ["namespace"],
};
const STEPS = {
  on: ["the installed TOSSI Agents know AIF", "there is memory for it", "an earlier NMS AIF taken away", "the release's AIF", "toolgateway's certificate", "its settings",
    "AIF on Kubernetes, its ledger, Keycloak, identity service and gateway", "the agents' identities", "toolgateway answers on 8443", "the agents get their credentials", "AIF lets the infra agent in",
    "toolgateway asks for AIF"],
  off: ["the host agents go without AIF", "toolgateway no longer asks for AIF", "the agents' credentials taken away", "the NMS AIF removed from Kubernetes"],
  stop: ["the running job ended", "the agents' credentials taken away", "toolgateway no longer asks for AIF", "no running agent has credentials left"],
  block: ["the agent's identity withdrawn", "AIF refuses it"],
  restore: ["a new identity for the agent", "the agent gets its credentials", "AIF lets it in"],
  restart: ["the ledger's pods", "the ledger's rules", "Keycloak, identity service and gateway", "the host agents' proxy"],
};
const KIND = { install: "on", redeploy: "on", remove: "off" };
const now = () => Date.now() / 1000;
const BOOT = now();
const FAILED = { id: "sample-1-aif", action: "on", state: "failed", started: BOOT - 7200, ended: BOOT - 7195,
  steps: [{ label: STEPS.on[0], state: "ok" }, { label: STEPS.on[1], state: "failed" }] };
const past = [FAILED];
const state = { on: false, since: 0, blocked: new Set(), minutes: 0, struck: null };
const BROKEN = !!process.env.MOCK_AIF_BROKEN;
const strike = () => { if (BROKEN && state.on && state.minutes) Object.assign(state, { on: false, struck: now(), blocked: new Set() }); };
const MB = 1024 * 1024;
const memory = (name) => (name === "keycloak" ? 540 : name.startsWith("peer0") ? 95 : name.startsWith("cc-") ? 12 : 45) * MB;

const steps = (job) => job.action === "test" ? Object.keys(TIERS).map((a) => `${a}: ${state.blocked.has(a) ? "refused, as it is blocked" : "accepted"}`)
  : [...STEPS[KIND[job.action] ?? job.action], ...(job.action === "stop" && !job.keep ? ["the NMS AIF removed from Kubernetes"] : [])];

function follow(job) {
  if (!job) return past.slice(0, 8);
  const id = `sample-${Math.floor(job.at * 1000)}-aif`;
  const names = steps(job);
  const at = Math.min(names.length - 1, Math.floor(((now() - job.at) / 8) * names.length));
  const running = job.state === "running";
  const i = past.findIndex((r) => r.id === id);
  if (i >= 0 && past[i].state !== "running") return past.slice(0, 8);
  const run = { id, action: KIND[job.action] ?? job.action, state: running ? "running" : "ok", started: job.at, ended: running ? null : job.at + 8, ...(job.agent ? { agent: job.agent } : {}),
    steps: names.slice(0, running ? at + 1 : undefined).map((l, n) => ({ label: l, state: running && n === at ? "running" : "ok" })) };
  if (i < 0) past.unshift(run);
  else past[i] = run;
  return past.slice(0, 8);
}

export function aifRefuses(action, body, job) {
  if (action === "fallback") {
    if (![0, 10, 30, 60].includes(body.minutes)) return [400, { ok: false, why: "minutes is 0, 10, 30 or 60" }];
    state.minutes = body.minutes;
    return [200, { ok: true }];
  }
  const busy = job?.state === "running";
  if (!["install", "redeploy", "remove", "restart", "stop", "block", "restore", "test"].includes(action)) return [400, { ok: false, why: "that is not an action for AIF" }];
  if (action === "stop") {
    if (!["job", "disconnect", "remove"].includes(body.kind)) return [400, { ok: false, why: "kind is job, disconnect or remove" }];
    if (body.kind === "job" && !(busy && ["install", "redeploy", "restart"].includes(job.action))) return [409, { ok: false, why: "no job runs that can be undone" }];
    return null;
  }
  if (busy) return [200, { ok: true, said: "already running" }];
  if (["restart", "block", "restore", "test"].includes(action) && !state.on) return [409, { ok: false, why: "AIF is off: turn it on first" }];
  if (["block", "restore"].includes(action) && !TIERS[body.agent]) return [400, { ok: false, why: "agent is not one of the agents AIF knows" }];
  return null;
}

export function aifJob(action, body, job) {
  if (action === "stop" && job?.state === "running") {
    const run = follow(job)[0];
    Object.assign(run, { state: "failed", ended: now(), steps: run.steps.map((s) => (s.state === "running" ? { ...s, state: "failed" } : s)) });
    if (!state.since) state.since = job.at;
  }
  const keep = body.kind === "disconnect" || (body.kind === "job" && job.action === "restart");
  return { state: "running", action, why: "", at: now(), ...(action === "stop" ? { keep } : {}), ...(body.agent ? { agent: body.agent } : {}) };
}

export function aifEnded(job) {
  if (["install", "redeploy"].includes(job.action)) Object.assign(state, { on: true, since: job.at, struck: null });
  if (["remove", "stop"].includes(job.action)) Object.assign(state, { on: false, since: job.keep ? state.since : 0, blocked: new Set(), struck: null });
  if (job.action === "block") state.blocked.add(job.agent);
  if (job.action === "restore") state.blocked.delete(job.agent);
}

export function aifAlarms() {
  strike();
  const alarm = (key, severity, object, problem) => ({ key, severity, object, problem, since: state.struck ?? now() - 300 });
  if (state.struck) return [alarm("aif-fallback", "major", "AIF for TOSSI Agents", "The agents work without AIF, because it stopped working")];
  return BROKEN && state.on ? [alarm("aif-down", "major", "AIF for TOSSI Agents", "It does not let the agents' tool calls through")] : [];
}

export const aifRow = () => (strike(), state.on ? { status: "done", expires: state.since + 364 * 86400 } : { status: "not-wanted" });

export function aifView(job) {
  strike();
  const runs = follow(job);
  const fallback = { minutes: state.minutes, since: state.struck };
  if (!state.since) return { ok: true, installed: false, gateway: "off", containers: [], agents: [], checks: [], runs, fallback, memory: null };
  const t = now();
  const names = Object.keys(TIERS);
  return {
    ok: true, installed: true, gateway: state.on ? "enforced" : "off", runs, fallback, memory: Object.values(PODS).flat().reduce((n, x) => n + memory(x), 0),
    containers: Object.entries(PODS).flatMap(([group, pods]) => pods.map((name) => ({ name, group, memory: memory(name), state: "running", status: `Up ${Math.max(1, Math.floor((t - state.since) / 60))} minutes` }))),
    agents: names.map((name, i) => ({ name, did: `did:fabric:agent:${i}c41f0e2-7b5d-4c1e-9a64-0d2f6b83e5a${i}`, tiers: TIERS[name], issued: state.since, expires: state.since + 8760 * 3600,
      state: state.blocked.has(name) ? "blocked" : "active" })),
    checks: Array.from({ length: 24 }, (_, i) => {
      const agent = names[(i * 3) % names.length];
      const bad = i === 4 ? "opa" : i === 14 ? "dpop" : state.blocked.has(agent) && i < 7 ? "fabric" : "";
      return { at: t - i * 47 - 3, agent, tier: i === 4 ? "api" : TIERS[agent][i % TIERS[agent].length], decision: bad ? "deny" : "allow", failed: bad };
    }),
  };
}

export function aifLogs(src, job) {
  const run = follow(job).find((r) => r.id === src);
  if (run) {
    const failed = src === FAILED.id ? "1.2 GB of memory is free, 2 GB is needed" : "stopped";
    const text = run.steps.flatMap((s) => [`TASK [${s.label}] ****`, s.state === "failed" ? `fatal: [localhost]: FAILED! => {"msg": "${failed}"}` : s.state === "running" ? "" : "ok: [localhost]", ""]).join("\n");
    return [200, { src, text }];
  }
  if (!state.since || !Object.values(PODS).flat().includes(src)) return [400, { ok: false, why: "no such container or run" }];
  return [200, { src, text: Array.from({ length: 12 }, (_, i) => `${new Date((state.since + i) * 1000).toISOString()} INFO ${src}: sample line ${i + 1}`).join("\n") }];
}
