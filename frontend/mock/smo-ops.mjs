// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI SMO ops agent sample: what the ops agent (smo-ops-agent/) answers under /api/smo-ops/... Nothing is changed anywhere: an
// "applied" fix only moves the sample incident along (applied, then resolved a few seconds later), so the page can be walked
// through. The shapes are the agent's own (smo-ops-agent/smo_ops_agent/engine.py: notifications(), view(), status()).
//
//   GET  /status, /notifications, /incidents[?all=1], /incidents/<id>, /activity, /learned, /governance, /llm
//   POST /incidents/<id>/approve|hold|reopen|revert|answer {choice, note?}, /governance {autonomy?, frozen?}, /llm, /llm/test, /llm/clear, /scan

const LEVELS = {
  L0: "Advisory: sees and tells, never changes anything and uses no model",
  L1: "Assisted: investigates with the model and proposes, never changes anything",
  L2: "Supervised: changes only what the operator approves",
  L3: "Conditional: a known fix proceeds after its notice has stood unanswered; an unknown issue is always asked first",
};
const GRACE = 600;
const now = () => Date.now() / 1000;
const state = {
  gov: { autonomy: "L1", frozen: false },
  llm: { provider: "openai", base_url: "http://model-server:8084/v1", model: "qwen3-coder-next", api_key: "sample-key-1234567890", source: "this agent's own connection" },
  activity: [], seq: 0, incidents: [],
};
const say = (inc, text, who = "agent") => {
  inc.log.push({ at: now(), who, text });
  state.activity.unshift({ at: now(), who, what: text, incident: inc.id, key: inc.key });
};

function seed() {
  const t = now();
  const mk = (o) => ({ attempts: 0, data: false, healthy_pods: 1, log: [], applied: null, investigation: null, known: false, ...o, id: `s${++state.seq}0a1b2c3d`.slice(0, 10) });
  const notice = mk({
    key: "onap/deployment/onap-policy-clamp-ac-pf-ppnt:dead-leftover", namespace: "onap", kind: "deployment", workload: "onap-policy-clamp-ac-pf-ppnt", cause: "dead-leftover",
    status: "asked", known: false, opened: t - 60, detail: 'Evicted: Usage of EmptyDir volume "logs" exceeds the limit "500Mi".',
    pods: ["onap-policy-clamp-ac-pf-ppnt-d69dcc66d-pspd6", "onap-policy-clamp-ac-pf-ppnt-d69dcc66d-z2jj4"],
    proposal: {
      action: "clear_failed_pods", cls: "safe", ask_first: true, namespace: "onap", workload: "onap-policy-clamp-ac-pf-ppnt", kind: "deployment", label: "remove 2 dead pod(s) of onap-policy-clamp-ac-pf-ppnt in onap (cleanup only: it recovers nothing)",
      why: "These pods are dead (phase Failed: every container in them has terminated and will not run again). Removing them only tidies the list; the workload recovers by its replacement pod.",
      note: "The pods were evicted because the emptyDir volume 'logs' passed its limit (500Mi). Clearing them removes the corpses only; the new pod will pass the limit again, and the limit is a chart value for a person to raise.",
    },
  });
  say(notice, "found: dead-leftover on deployment onap-policy-clamp-ac-pf-ppnt in onap");
  notice.question = {
    text: "Unknown issue on deployment onap-policy-clamp-ac-pf-ppnt (onap): dead-leftover. Evicted: Usage of EmptyDir volume \"logs\" exceeds the limit \"500Mi\".",
    verdict: "UNVERIFIED", quotes: [], quotes_dropped: 0, not_established: "No model was available. Nothing was investigated, so nothing is recovered: the only thing the rules can do for dead pods is tidy them away.",
    proposal: notice.proposal.label, why: notice.proposal.why,
    options: [{ id: "apply", label: `Apply: ${notice.proposal.label}` }, { id: "skip", label: "Understood, leave it" }, { id: "ask", label: "Ask the model to investigate (once it is available)" }],
  };
  say(notice, "unknown issue; asking the operator. No model was available.");
  // a fix the model FOUND (evidence matched): a known issue now; at L3 it runs after its 10-minute notice, at L1 it is only shown
  const found = mk({
    key: "onap/deployment/onap-policy-clamp-ac-k8s-ppnt:dead-leftover", namespace: "onap", kind: "deployment", workload: "onap-policy-clamp-ac-k8s-ppnt", cause: "dead-leftover",
    status: "noticed", known: true, source: "the model's investigation", opened: t - 120, due: t + GRACE - 30, detail: 'Evicted: Usage of EmptyDir volume "logs" exceeds the limit "500Mi".',
    pods: ["onap-policy-clamp-ac-k8s-ppnt-78fb99b7db-lcd8w"],
    proposal: { action: "set_emptydir_limit", cls: "guarded", namespace: "onap", workload: "onap-policy-clamp-ac-k8s-ppnt", kind: "deployment", volume: "logs", size: "1Gi",
      label: "raise the emptyDir 'logs' limit of deployment onap-policy-clamp-ac-k8s-ppnt to 1Gi", why: "The pods are evicted for passing the 500Mi limit of the logs volume; the replacement will pass it again.",
      note: "Helm resets this at its next upgrade: the chart value has to be changed by a person for it to last.",
      evidence_ok: ['Message: Usage of EmptyDir volume "logs" exceeds the limit "500Mi".', "SizeLimit: 500Mi"], evidence_bad: [] },
  });
  say(found, "the model found the cause and a fix: raise the emptyDir 'logs' limit to 1Gi (evidence: Message: Usage of EmptyDir volume \"logs\" exceeds the limit \"500Mi\".; SizeLimit: 500Mi). If nobody answers in 10 min it proceeds.");
  // running is not answering: a component whose API does not answer although its pod is ready
  const api = mk({
    key: "smo/deployment/focom-to-teiv-adapter:api-down", namespace: "smo", kind: "deployment", workload: "focom-to-teiv-adapter", cause: "api-down", status: "asked", opened: t - 200,
    detail: "service focom-to-teiv-adapter port 8080 does not accept connections ([Errno 111] Connection refused)", pods: ["focom-to-teiv-adapter-6ffc7446c8-pj9x6"],
    investigation: { summary: "The pod runs but nothing listens on 8080: the adapter cannot reach its FOCOM cluster.", verdict: "EVIDENCED",
      quotes_ok: ["java.net.UnknownHostException: focom-cluster-control-plane", "port 8080: does not accept connections ([Errno 111] Connection refused)"], quotes_bad: [], not_established: "", turns: 9,
      recovered: false, person_must: "Point the adapter at an existing FOCOM cluster in its chart values, or turn the adapter off." },
    proposal: { action: "manual", cls: "manual", namespace: "smo", workload: "focom-to-teiv-adapter", kind: "deployment", label: "a person has to act", why: "A restart does not fix a missing upstream host.", note: "" },
    question: {
      text: "deployment focom-to-teiv-adapter (smo): The pod runs but nothing listens on 8080: the adapter cannot reach its FOCOM cluster. A person must still: Point the adapter at an existing FOCOM cluster in its chart values, or turn the adapter off.",
      verdict: "EVIDENCED", quotes: ["java.net.UnknownHostException: focom-cluster-control-plane", "port 8080: does not accept connections ([Errno 111] Connection refused)"], quotes_dropped: 0, not_established: "",
      proposal: "a person has to act", why: "A restart does not fix a missing upstream host.",
      options: [{ id: "skip", label: "Leave it as it is" }, { id: "ask", label: "Tell the model something and ask again" }],
    },
  });
  say(api, "found: api-down on deployment focom-to-teiv-adapter in smo: service focom-to-teiv-adapter port 8080 does not accept connections");
  const question = mk({
    key: "nonrtric/statefulset/policymanagementservice:crash-loop", namespace: "nonrtric", kind: "statefulset", workload: "policymanagementservice", cause: "crash-loop", status: "asked",
    opened: t - 400, detail: "container policymanagementservice: CrashLoopBackOff (restarts 7)", pods: ["policymanagementservice-0"], healthy_pods: 0,
    investigation: { summary: "It loses its database connection at start: the log says the PostgreSQL service refuses the connection.", verdict: "EVIDENCED", quotes_ok: ["Connection to oran-nonrtric-postgresql:5432 refused"], quotes_bad: [], not_established: "Whether the database pod itself restarted in the last hour (its events have expired).", turns: 4 },
    proposal: { action: "restart_workload", cls: "guarded", namespace: "nonrtric", workload: "policymanagementservice", kind: "statefulset", label: "restart statefulset policymanagementservice", why: "The database is up again (its pod is Ready), so a restart should let it connect.", note: "" },
    question: {
      text: "Unknown issue on statefulset policymanagementservice (nonrtric): It loses its database connection at start: the log says the PostgreSQL service refuses the connection.",
      verdict: "EVIDENCED", quotes: ["Connection to oran-nonrtric-postgresql:5432 refused"], quotes_dropped: 0, not_established: "Whether the database pod itself restarted in the last hour (its events have expired).",
      proposal: "restart statefulset policymanagementservice", why: "The database is up again (its pod is Ready), so a restart should let it connect.",
      options: [{ id: "apply", label: "Apply: restart statefulset policymanagementservice" }, { id: "skip", label: "Leave it as it is" }, { id: "ask", label: "Tell the model something and ask again" }],
    },
  });
  say(question, "found: crash-loop on statefulset policymanagementservice in nonrtric");
  say(question, "the rules have no fix for this: the model is debugging it");
  say(question, "investigated (EVIDENCED): it loses its database connection at start. Proposes: restart statefulset policymanagementservice. Waiting for the operator.");
  const info = mk({
    key: "smo/deployment/minio:image-pull", namespace: "smo", kind: "deployment", workload: "minio", cause: "image-pull", status: "info", known: true, source: "the catalogue", opened: t - 900,
    detail: "container minio: ImagePullBackOff", pods: ["minio-7c9f6b5c8-abcde"], healthy_pods: 0,
    proposal: { action: "none", cls: "none", namespace: "smo", workload: "minio", kind: "deployment", label: "minio: its image does not exist in the registry", why: "The image the chart names cannot be found in its registry (it was removed or the tag is wrong). No restart can fix it.", note: "A person must change the image reference in the chart values, or restore the image in the registry." },
  });
  say(info, "known issue, nothing to do from here: The image the chart names cannot be found in its registry.");
  const held = mk({
    key: "onap/deployment/onap-ncmp-dmi-plugin:not-ready", namespace: "onap", kind: "deployment", workload: "onap-ncmp-dmi-plugin", cause: "not-ready", status: "held", opened: t - 3000,
    detail: "running for 50 min but not ready: onap-ncmp-dmi-plugin", pods: ["onap-ncmp-dmi-plugin-664784d768-hs8tf"],
  });
  say(held, "held: leave it as it is (the agent will not touch this until it clears or a person reopens it)", "ann");
  state.incidents = [found, notice, api, question, info, held];
}
seed();

const left = (i) => (i.status === "noticed" && !i.data && !i.proposal?.ask_first && state.gov.autonomy === "L3" ? Math.max(0, Math.round(i.due - now())) : null);

function tick() {
  const t = now();
  for (const i of state.incidents) {
    if (i.status === "noticed" && !i.proposal?.ask_first && state.gov.autonomy === "L3" && !state.gov.frozen && t >= i.due) apply(i, "agent (the notice was not answered)");
    if (i.status === "verifying" && t >= i.verify_at) {
      i.status = "resolved"; i.closed = t; say(i, "resolved: the cause is gone and the workload has no pod in that state");
    }
  }
}
function apply(i, who) {
  i.status = "verifying"; i.verify_at = now() + 6; i.attempts += 1;
  const did = { clear_failed_pods: "removed 2 dead pod(s)", set_emptydir_limit: `raised the emptyDir 'logs' limit of ${i.kind} ${i.workload} from 500Mi to 1Gi` }[i.proposal.action] || `restarted ${i.kind} ${i.workload}`;
  i.applied = { ok: true, did, detail: "VERDICT: 1 of 1 pod(s) are running and ready. (sample: nothing was changed)",
    undo: i.proposal.action === "set_emptydir_limit" ? { action: "set_emptydir_limit", was: "500Mi", now: "1Gi" } : null };
  say(i, `applied by ${who}: ${i.applied.did}. ${i.applied.detail}`, who);
}

const view = (i, full) => {
  const o = {
    id: i.id, key: i.key, namespace: i.namespace, kind: i.kind, workload: i.workload, cause: i.cause, status: i.status, known: i.known, source: i.source, detail: i.detail, opened: i.opened,
    closed: i.closed, attempts: i.attempts, data: i.data, healthy_pods: i.healthy_pods, proposal: i.proposal ?? null, question: i.question ?? null, pods: i.pods,
  };
  if (i.status === "noticed") { o.countdown_s = left(i); o.waits_for_operator = o.countdown_s === null; }
  o.can_revert = !!i.applied?.undo;
  if (full) { o.log = i.log; o.investigation = i.investigation; o.applied = i.applied; }
  return o;
};
const open = (i) => ["new", "noticed", "investigating", "asked", "info", "verifying"].includes(i.status) || i.status === "held";

function notifications() {
  return state.incidents.filter((i) => ["noticed", "asked", "info"].includes(i.status)).sort((a, b) => b.opened - a.opened).map((i) => {
    const kind = i.status === "noticed" && ["L0", "L1"].includes(state.gov.autonomy) ? "info" : { noticed: "notice", asked: "question", info: "info" }[i.status];
    const c = left(i);
    return {
      id: i.id, kind, namespace: i.namespace, workload: i.workload, cause: i.cause,
      title: kind === "notice" ? i.proposal.label : (i.question?.text ?? i.proposal?.label ?? i.cause), detail: kind !== "question" ? (i.proposal?.why ?? "") : "", note: i.proposal?.note ?? "",
      countdown_s: i.status === "noticed" ? c : undefined, waits_for_operator: i.status === "noticed" ? c === null : undefined, question: i.question ?? null, opened: i.opened,
    };
  });
}

function status() {
  const o = state.incidents.filter((i) => ["new", "noticed", "investigating", "asked", "info", "verifying"].includes(i.status));
  const m = state.llm;
  return {
    gate: { may_act: true, why: "the deploy agent is idle and the SMO has been up before", deploy_phase: "degraded", quiet: false },
    governance: { ...state.gov, label: LEVELS[state.gov.autonomy], levels: LEVELS },
    model: m ? { configured: true, provider: m.provider, base_url: m.base_url, model: m.model, source: m.source, key_set: !!m.api_key, key_hint: m.api_key ? `…${m.api_key.slice(-4)}` : "", breaker_open: false } : { configured: false, source: "", breaker_open: false },
    scan: { at: now(), pods: 64, counts: { ok: 49, completed: 0, dead: 2, bad: 1, starting: 0 } }, error: "", namespaces: ["onap", "nonrtric", "smo"], grace_s: GRACE,
    incidents: { open: o.length, waiting_for_operator: o.filter((i) => i.status === "asked" || i.status === "noticed").length, held: state.incidents.filter((i) => i.status === "held").length }, learned: 1,
  };
}

const bad = (detail, code = 400) => [code, { detail }];

export function smoOps(method, path, q, body) {
  tick();
  let m;
  if (method === "GET") {
    if (path === "/status") return [200, status()];
    if (path === "/notifications") return [200, notifications()];
    if (path === "/incidents") return [200, state.incidents.filter((i) => q.get("all") === "1" || open(i)).sort((a, b) => b.opened - a.opened).map((i) => view(i))];
    if ((m = path.match(/^\/incidents\/(\w+)$/))) { const i = state.incidents.find((x) => x.id === m[1]); return i ? [200, view(i, true)] : bad("no such incident", 404); }
    if (path === "/activity") return [200, state.activity.slice(0, 200)];
    if (path === "/learned") return [200, [{ cause: "crash-loop", workload: "onap-sdnc-web", namespace: "onap", action: "restart_workload", ok: 2, fail: 0, since: now() - 86400 }]];
    if (path === "/governance") return [200, { ...state.gov, label: LEVELS[state.gov.autonomy], levels: LEVELS }];
    if (path === "/llm") return [200, status().model];
  }
  if (method === "POST") {
    if ((m = path.match(/^\/incidents\/(\w+)\/(approve|hold|reopen|answer|revert)$/))) {
      const i = state.incidents.find((x) => x.id === m[1]);
      if (!i) return bad("no such incident", 404);
      const by = String(body?.user || "admin");
      let op = m[2];
      if (op === "revert") {
        if (!i.applied?.undo) return bad("this incident has no change that can be undone (a restart or a removed pod leaves nothing to put back)");
        const u = i.applied.undo;
        i.applied = { ...i.applied, undo: null, reverted: { did: `put the emptyDir 'logs' limit back to ${u.was}` } };
        say(i, `undone by ${by}: put the emptyDir 'logs' limit back to ${u.was} (sample: nothing was changed)`, by);
        return [200, view(i, true)];
      }
      if (op === "answer") {
        const c = body?.choice;
        if (c === "apply") op = "approve"; else if (c === "skip") op = "hold";
        else if (c === "ask") {
          if (i.status !== "asked") return bad("this incident is not waiting for an answer");
          say(i, `asked the model again. Operator's note: ${String(body?.note || "(none)").slice(0, 300)}`, by);
          return [200, view(i)];
        } else return bad("choice is apply, skip or ask");
      }
      if (op === "approve") {
        if (!["noticed", "asked"].includes(i.status) || !i.proposal || !["clear_failed_pods", "delete_pod", "restart_workload", "set_emptydir_limit", "clear_rapp_leftovers", "release_acm_instance"].includes(i.proposal.action)) return bad("there is nothing to apply for this incident");
        if (["L0", "L1"].includes(state.gov.autonomy)) return bad(`autonomy is ${state.gov.autonomy}: the agent changes nothing at this level`);
        say(i, "approved: apply now", by); apply(i, by); return [200, view(i)];
      }
      if (op === "hold") {
        if (!["noticed", "asked", "info", "new", "investigating"].includes(i.status)) return bad("this incident is not waiting for an answer");
        i.status = "held"; say(i, "held: leave it as it is (the agent will not touch this until it clears or a person reopens it)", by); return [200, view(i)];
      }
      if (i.status !== "held") return bad("only a held incident can be reopened");
      i.status = i.known ? "noticed" : "asked"; i.due = now() + GRACE; say(i, "reopened", by); return [200, view(i)];
    }
    if (path === "/governance") {
      if (body?.autonomy !== undefined) { if (!LEVELS[body.autonomy]) return bad(`unknown autonomy level '${body.autonomy}'`); state.gov.autonomy = body.autonomy; }
      if (body?.frozen !== undefined) state.gov.frozen = !!body.frozen;
      state.activity.unshift({ at: now(), who: String(body?.user || "admin"), what: "governance", ...state.gov });
      return [200, { ...state.gov, label: LEVELS[state.gov.autonomy], levels: LEVELS }];
    }
    if (path === "/llm") {
      if ((body?.provider || "openai") !== "openai") return bad("only an OpenAI-compatible server is supported (vLLM, Ollama, llama.cpp, ...): give its address, model and key");
      if (!/^https?:\/\//.test(body?.base_url || "")) return bad("base_url must be the server's http(s) address, e.g. http://host:8084/v1");
      if (!String(body?.model || "").trim()) return bad("model is needed");
      state.llm = { provider: "openai", base_url: body.base_url || "", model: body.model.trim(), api_key: body.api_key || state.llm?.api_key || "", source: "this agent's own connection" };
      return [200, status().model];
    }
    if (path === "/llm/test") return state.llm ? [200, { ok: true, reply: "ok" }] : [502, { detail: "no model is set: PUT /api/smo-ops/llm, or save one on the NMS AI model page" }];
    if (path === "/llm/clear") { state.llm = null; return [200, status().model]; }
    if (path === "/scan") return [200, { ok: true }];
  }
  return [404, { detail: "not found" }];
}
