// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The copilot as sample data (POST /api/copilot, GET /api/copilot/turn/:id, POST .../stop, POST /api/copilot/apply): a
// scripted stand-in for TOSSI Agents' copilot (master_agent/copilot.py), so the panel can be tried without them. Its steps
// arrive over a few seconds, as the real ones do. MOCK_DEPLOY_FAILED=1 makes the core's last deploy a failed one, which
// the copilot then reads and retries (the Deploy page shows it go through).

const turns = new Map();
export const coreDeploy = { failed: !!process.env.MOCK_DEPLOY_FAILED, retriedAt: 0 };

/** the core deploy agent's status with the sample failure, while it lasts; then the retry running, then through */
export function coreStatus(base) {
  const now = Date.now() / 1000;
  if (coreDeploy.retriedAt && now - coreDeploy.retriedAt < 20) {
    return { ...base, running: true, action: "deploy", started_at: coreDeploy.retriedAt, last: {},
      lines: [...(base.lines ?? []).slice(-6), `${hms(coreDeploy.retriedAt)} deploying TossiCore on this host (retry, same settings)`, `${hms(coreDeploy.retriedAt + 3)} images …`] };
  }
  if (coreDeploy.retriedAt) return { ...base, running: false, last: { ok: true, action: "deploy", ended_at: coreDeploy.retriedAt + 20 } };
  if (!coreDeploy.failed) return base;
  return { ...base, running: false, deployed: false, action: "deploy",
    last: { ok: false, action: "deploy", stopped_at: "images", ended_at: now - 300,
      why: "The images step failed: docker.io/tossifoundation/amf:1.0.0 could not be pulled (registry timeout)." },
    lines: ["10:00:01 deploying TossiCore on this host", "10:00:02 images …", "10:02:11   pulling docker.io/tossifoundation/amf:1.0.0",
      "10:04:11 stopped: images: amf:1.0.0 could not be pulled (registry timeout)"] };
}
const hms = (t) => new Date(t * 1000).toISOString().slice(11, 19);

const read = (tool, label, ms) => ({ at: ms, step: { kind: "read", tool, label, state: "ok" } });

function script(body) {
  const q = String(body.message || "").toLowerCase();
  const page = body.page || {};
  const auto = body.auto !== false;
  if (q.startsWith("i confirmed:")) {
    return { steps: [read("core-deploy-agent.status", "TOSSI Core status", 1500)],
      answer: "It went through: the change is in place, and nothing else needs fixing on this page.", proposals: [] };
  }
  if (/fail|fix|stopped|retry|why did|went wrong/.test(q) && (coreDeploy.failed || /deploy/.test(page.path || ""))) {
    const steps = [read("core-deploy-agent.status", "TOSSI Core status, with its last lines", 1400),
      read("agents.incidents", "Open and recent incidents", 2600)];
    if (!coreDeploy.failed) {
      return { steps, proposals: [], answer: "The last TossiCore deploy went through, and no incident is open. Nothing needs fixing here." };
    }
    if (auto) {
      steps.push({ at: 4200, step: { kind: "auto", tool: "core-deploy-agent.retry", label: "Retry the failed TOSSI Core deploy", state: "ok" },
        effect: () => { coreDeploy.failed = false; coreDeploy.retriedAt = Date.now() / 1000; } });
      return { steps, proposals: [], answer: "The deploy stopped at the **images** step: the AMF image could not be pulled because "
        + "the registry did not answer in time. Nothing in the settings was wrong, so I retried the deploy with the same settings.\n"
        + "- It goes on from the images step; what was done stays.\n- If the registry times out again, check this server's access to "
        + "docker.io, or load the images from the bundle." };
    }
    return { steps, answer: "The deploy stopped at the **images** step: the AMF image could not be pulled (registry timeout). A retry "
      + "with the same settings is the usual fix.", proposals: [{ tool: "core-deploy-agent.retry", runner: "agents", args: {},
      label: "Retry the failed TOSSI Core deploy", why: "A registry timeout is usually passing.", note: "automatic fixes are off in this conversation" }] };
  }
  if (/stop|restart|remove/.test(q)) {
    return { steps: [read("core-deploy-agent.status", "TOSSI Core status", 1300)], answer: "I can do that; it changes the network, so it waits for you.",
      proposals: [{ tool: "core-deploy-agent.cancel", runner: "agents", args: { confirm: "stop" }, label: "Stop the running TOSSI Core deploy",
        why: "You asked to stop it." }] };
  }
  if (/health|attention|incident|repair/.test(q)) {
    return { steps: [read("agents.services", "Each service's health now", 1300), read("agents.incidents", "Open and recent incidents", 2300),
      read("agents.repairs-waiting", "Repairs waiting for an operator", 3000)],
      answer: "The network is serving: the core, the user plane and the RAN all report healthy.\n- 2 major alarms are open on the TOSSI "
        + "Agents host (disk 91 % full, an SMF check failing).\n- No repair is waiting for you.", proposals: [] };
  }
  if (/what can you|what do you do|help me|how can you help|what are you/.test(q)) {
    return { steps: [], proposals: [], answer: "I work with TOSSI Agents on this network. I can:\n"
      + "- Explain what a page shows, and why a part is degraded or down.\n"
      + "- Look into a problem: I read each service's health, the alarms and incidents, and the last deploys.\n"
      + "- Fix what I find. Safe fixes run on their own when automatic fixes are on; anything that changes the network waits for you.\n"
      + "Try: \"Why is TOSSI Core degraded?\" or \"Why did the last deploy fail?\"\n"
      + "Sample data: this NMS is not connected to TOSSI Agents, so the answer is a scripted one." };
  }
  const lines = String(page.text || "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4);
  return { steps: [], answer: `This page is **${page.title || page.path || "this page"}**. ${lines.length ? `It shows: ${lines.join(". ").slice(0, 300)}.` : ""}\n`
    + "Sample data: this NMS is not connected to TOSSI Agents, so the answer is a scripted one.", proposals: [] };
}

// ---- the kept conversations (sample): the NMS's copilot history (backend copilot_history.go), in memory ----
// The signed-in sample user is "admin" (an admin: reads everyone's). Times are made at "now" (these routes skip fresh()).
const ME = "admin";
const convs = new Map();
const msgs = new Map();
const turnMsg = new Map(); // a running turn -> its answer's id
let seq = 0;
const mid = () => `m-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const putMsg = (m) => (msgs.set(m.id, { seq: ++seq, ...m }), m);
const msgsOf = (id) => [...msgs.values()].filter((m) => m.conversation === id).sort((a, b) => a.seq - b.seq);
function seedHistory() {
  const H = 3600_000, now = Date.now();
  const conv = (id, owner, title, ago, extra = {}) => convs.set(id, { id, owner, title, title_set: false, pinned: false, created: now - ago - 6 * 60_000,
    updated: now - ago, questions: 1, changes: 0, pages: [], running: false, ...extra });
  conv("c0ffee01-0000-4000-8000-000000000001", ME, "Why did the TOSSI Core deploy fail?", 26 * H, { questions: 2, changes: 2, pages: ["TOSSI Core Deploy"] });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000001", role: "user", text: "Why did the TOSSI Core deploy fail?", at: now - 26 * H - 6 * 60_000, page: "TOSSI Core Deploy", path: "/core/deploy" });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000001", role: "assistant", state: "done", at: now - 26 * H - 5 * 60_000,
    text: "The deploy stopped at the images step: the registry did not answer within 5 minutes (a network hiccup, it answers now).\n- I retried the deploy from the images step.\n- It went through: every network function is running.",
    view: { state: "done", took_s: 48, answer: "", proposals: [], steps: [
      { kind: "read", tool: "core-deploy-agent.status", label: "Read the core deploy agent's status", state: "ok" },
      { kind: "read", tool: "core-deploy-agent.log", label: "Read the last deploy's log", state: "ok" },
      { kind: "auto", tool: "core-deploy-agent.retry", label: "Retried the deploy from the images step", state: "ok" }] },
    feedback: { up: true, by: ME, at: now - 26 * H } });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000001", role: "user", text: "Raise the downlink bitrate of slice tossi-slice to 80 Mbps", at: now - 26 * H - 2 * 60_000, page: "TOSSI Core Deploy", path: "/core/deploy" });
  const p1 = { id: "rule", tool: "nms.slice_bitrate", runner: "nms", args: { slice: "tossi-slice", direction: "downlink", mbps: 80 }, label: "Set the downlink bitrate of slice tossi-slice to 80 Mbps (every device group of the slice)" };
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000001", role: "assistant", state: "done", at: now - 26 * H - 2 * 60_000 + 900,
    text: "I can do that from here. Confirm it below.", view: { state: "done", steps: [], answer: "", proposals: [p1] },
    decided: { rule: { ok: true, text: "slice tossi-slice: downlink 80 Mbps", by: ME, at: now - 26 * H } } });

  conv("c0ffee01-0000-4000-8000-000000000002", ME, "Is the RAN healthy?", 3 * 24 * H, { pinned: true, pages: ["Overview"] });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000002", role: "user", text: "Is the RAN healthy?", at: now - 3 * 24 * H - 60_000, page: "Overview", path: "/overview" });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000002", role: "assistant", state: "done", at: now - 3 * 24 * H,
    text: "Mostly. The gNB runs with 2 cells on air and 6 UEs attached, but PCI 2 has a high uplink error rate (16 % BLER).\n- The RAN layers agent is watching it.\n- Nothing waits for you.",
    view: { state: "done", took_s: 12, answer: "", proposals: [], steps: [{ kind: "read", tool: "agents.services", label: "Each service's health now", state: "ok" }] } });

  conv("c0ffee01-0000-4000-8000-000000000003", "ops", "Explain the open incidents", 2 * H, { pages: ["Incidents"] });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000003", role: "user", text: "Explain the open incidents", at: now - 2 * H - 60_000, page: "Incidents", path: "/agents/incidents" });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000003", role: "assistant", state: "done", at: now - 2 * H,
    text: "Two incidents are open: the TOSSI Agents host disk is 91 % full, and an SMF check is failing since 10:42.",
    view: { state: "done", took_s: 9, answer: "", steps: [{ kind: "read", tool: "agents.incidents", label: "Open and recent incidents", state: "ok" }],
      proposals: [{ id: "p-1", tool: "agents.repair", runner: "agents", args: { fault: "disk" }, label: "Remove old logs on the TOSSI Agents host (frees about 12 GB)" }] },
    decided: { "p-1": { dismissed: true, by: "ops", at: now - 2 * H + 60_000 } } });

  conv("c0ffee01-0000-4000-8000-000000000004", "vi", "What does the Topology page show?", 10 * 24 * H, { pages: ["Topology"] });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000004", role: "user", text: "What does the Topology page show?", at: now - 10 * 24 * H - 30_000, page: "Topology", path: "/topology" });
  putMsg({ id: mid(), conversation: "c0ffee01-0000-4000-8000-000000000004", role: "assistant", state: "done", at: now - 10 * 24 * H,
    text: "Every part of the network and the links between them: UEs, cells, the gNB, the core's functions and the data network.", view: { state: "done", steps: [], answer: "", proposals: [] } });
}
seedHistory();
const touch = (id, f) => { const c = convs.get(id); if (c) { f(c); c.updated = Date.now(); } };
function md(c) {
  const at = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  let out = `# ${c.title}\n\nTOSSI Copilot conversation of ${c.owner}, started ${at(c.created)}. ${c.questions} questions, ${c.changes} changes made.\n\n`;
  for (const m of msgsOf(c.id)) out += m.role === "user" ? `## ${c.owner} asked${m.page ? ` on ${m.page}` : ""} (${at(m.at)})\n\n${m.text}\n\n` : `### TOSSI Copilot\n\n${m.text}\n\n`;
  return out;
}
function history(method, path, body, q) {
  const one = path.match(/^\/api\/copilot\/conversations\/([\w-]+)(\/export)?$/);
  if (method === "GET" && path === "/api/copilot/conversations") {
    const owner = q.get("owner") ?? "", words = (q.get("q") ?? "").toLowerCase(), from = Number(q.get("from") || 0), changes = q.get("changes") === "1";
    const all = [...convs.values()].filter((c) => (!owner || c.owner === owner) && (!from || c.updated >= from) && (!changes || c.changes > 0)
      && (!words || c.title.toLowerCase().includes(words) || msgsOf(c.id).some((m) => m.text.toLowerCase().includes(words))))
      .sort((a, b) => b.updated - a.updated);
    const pinned = q.get("before") ? [] : all.filter((c) => c.pinned && c.owner === ME);
    return [200, { ok: true, pinned, items: all.filter((c) => !pinned.includes(c)), next: null, owners: [...new Set([...convs.values()].map((c) => c.owner))].sort() }];
  }
  if (one) {
    const c = convs.get(one[1]);
    if (!c) return [404, { ok: false, code: "none", error: "No such conversation" }];
    if (one[2]) return q.get("format") === "json" ? [200, { conversation: c, messages: msgsOf(c.id) }, "tossi-copilot.json"] : [200, md(c), "tossi-copilot.md"];
    if (method === "GET") return [200, { ok: true, conversation: c, messages: msgsOf(c.id), mine: c.owner === ME }];
    if (method === "PATCH") {
      if (c.owner !== ME) return [403, { ok: false, error: "Only its owner renames or pins a conversation" }];
      if (typeof body.title === "string") Object.assign(c, { title: body.title.trim().slice(0, 120), title_set: true });
      if (typeof body.pinned === "boolean") c.pinned = body.pinned;
      return [200, { ok: true, conversation: c }];
    }
    if (method === "DELETE") {
      convs.delete(c.id);
      for (const m of msgsOf(c.id)) msgs.delete(m.id);
      return [200, { ok: true }];
    }
  }
  if (method === "POST" && path === "/api/copilot/import") {
    if (convs.has(body.session)) return [200, { ok: true, already: true }];
    const first = (body.messages ?? []).find((m) => m.role === "user");
    convs.set(body.session, { id: body.session, owner: ME, title: first?.text?.slice(0, 80) || "Earlier conversation", pinned: false, created: Date.now(), updated: Date.now(),
      questions: (body.messages ?? []).filter((m) => m.role === "user").length, changes: 0, pages: [], running: false, imported: true });
    for (const m of body.messages ?? []) putMsg({ id: mid(), conversation: body.session, role: m.role, text: m.text || "", at: m.at || Date.now(), page: m.page, view: m.view, state: m.role === "assistant" ? "done" : undefined });
    return [200, { ok: true, conversation: convs.get(body.session) }];
  }
  if (method === "POST" && (path === "/api/copilot/dismiss" || path === "/api/copilot/feedback")) {
    const m = msgs.get(body.message);
    if (!m) return [404, { ok: false, error: "No such answer" }];
    if (path.endsWith("dismiss")) m.decided = { ...(m.decided ?? {}), [body.proposal]: { dismissed: true, by: ME, at: Date.now() } };
    else m.feedback = body.up === null ? null : { up: !!body.up, by: ME, at: Date.now() };
    return [200, { ok: true, feedback: m.feedback }];
  }
  return null;
}

let n = 0;
// for trying the panel's other states: POST /api/copilot/_mode {mode: "" | "old" | "down"} (an older TOSSI Agents, or none
// answering), GET /api/copilot/_last (what the panel last sent: its page text, masked)
let mode = process.env.MOCK_COPILOT ?? "";
let last = null;
export function copilot(method, path, body, q = new URLSearchParams()) {
  const h = history(method, path, body, q);
  if (h) return h;
  if (path === "/api/copilot/_mode") { mode = String(body.mode ?? ""); return [200, { ok: true, mode }]; }
  if (path === "/api/copilot/_last") return [200, last ?? {}];
  if (method === "POST" && path === "/api/copilot") {
    last = body;
    if (mode === "old") return [200, { ok: false, code: "no-copilot", error: "TOSSI Agents on this site do not have the copilot yet: update TOSSI Agents to a release with it" }];
    if (mode === "down") return [200, { ok: false, code: "agents-down", error: "TOSSI Agents do not answer" }];
    const msg = String(body.message || "").trim();
    if (!msg) return [400, { ok: false, error: "a message is needed" }];
    const m = msg.match(/^(?:set|change|raise|lower)\s+the\s+(downlink|uplink)\s+bitrate\s+of\s+slice\s+(\S+)\s+to\s+(\d+(?:\.\d+)?)\s*(mbps|gbps|kbps)?/i);
    // the conversation, kept: made when new, the question and the answer under ids the panel is told
    const session = /^[\w-]{8,64}$/.test(body.session || "") ? body.session : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (!convs.has(session)) convs.set(session, { id: session, owner: ME, title: msg.split("\n")[0].slice(0, 80), title_set: false, pinned: false, created: Date.now(), updated: Date.now(), questions: 0, changes: 0, pages: [], running: false });
    if (convs.get(session).owner !== ME) return [403, { ok: false, code: "not-yours", error: "This conversation is someone else's: start a new one" }];
    const page = body.page?.title || body.page?.path || "";
    touch(session, (c) => { c.questions++; c.running = true; if (page && !c.pages.includes(page) && c.pages.length < 10) c.pages.push(page); });
    const question = putMsg({ id: mid(), conversation: session, role: "user", text: msg, at: Date.now(), page, path: body.page?.path });
    const answer = putMsg({ id: mid(), conversation: session, role: "assistant", text: "", at: Date.now(), state: "running" });
    const kept = { kept: true, session, messages: { question: question.id, answer: answer.id } };
    if (m) {
      const view = { state: "done", steps: [], answer: "I can do that from here. Confirm it below.",
        proposals: [{ id: "rule", tool: "nms.slice_bitrate", runner: "nms", args: { slice: m[2], direction: m[1].toLowerCase(), mbps: +m[3] },
          label: `Set the ${m[1].toLowerCase()} bitrate of slice ${m[2]} to ${m[3]} Mbps (every device group of the slice)` }] };
      Object.assign(answer, { state: "done", text: view.answer, view });
      touch(session, (c) => { c.running = false; });
      return [200, { ok: true, view, ...kept }];
    }
    const id = (++n).toString(16).padStart(8, "0") + Date.now().toString(16);
    const s = script(body);
    turns.set(id, { ...s, started: Date.now(), stopped: false, done: new Set(),
      proposals: (s.proposals || []).map((p, i) => ({ id: `${id}-${i}`, ...p })) });
    answer.turn = id;
    turnMsg.set(id, answer.id);
    return [200, { ok: true, turn: id, ...kept }];
  }
  const tm = path.match(/^\/api\/copilot\/turn\/([a-f0-9]+)(\/stop)?$/);
  if (tm) {
    const t = turns.get(tm[1]);
    if (!t) return [200, { ok: false, code: "gone", error: "TOSSI Agents no longer have this turn (they restarted): ask again" }];
    if (tm[2]) {
      t.stopped = true;
      return [200, { ok: true }];
    }
    const el = Date.now() - t.started;
    const steps = [];
    for (const [i, x] of t.steps.entries()) {
      if (el >= x.at) {
        if (x.effect && !t.done.has(i)) { t.done.add(i); x.effect(); }
        steps.push(x.step);
      } else if (el >= x.at - 1100) steps.push({ ...x.step, state: "running" });
    }
    const end = (t.steps.at(-1)?.at ?? 0) + 1200;
    const finished = t.stopped || el >= end;
    const view = { ok: true, turn: tm[1], state: finished ? "done" : "running", steps, answer: finished ? (t.stopped ? "Stopped." : t.answer) : "",
      proposals: finished && !t.stopped ? t.proposals : [], took_s: Math.round(el / 100) / 10 };
    // the NMS keeps the answer as it ends (the real one follows it itself, whether or not a browser looks)
    const a = msgs.get(turnMsg.get(tm[1]));
    if (a && finished && a.state === "running") {
      Object.assign(a, { state: "done", text: view.answer, view: { ...view, ok: undefined } });
      touch(a.conversation, (c) => { c.running = false; c.changes += steps.filter((x) => x.kind === "auto" && x.state === "ok").length; });
    }
    return [200, view];
  }
  if (method === "POST" && path === "/api/copilot/apply") {
    const a = msgs.get(body.message);
    const ok = body.runner !== "nms";
    if (a) {
      a.decided = { ...(a.decided ?? {}), [body.proposal]: { ok, text: ok ? "Done (sample data)." : "Sample data: nothing is changed.", by: ME, at: Date.now() } };
      if (ok) touch(a.conversation, (c) => { c.changes++; });
    }
    if (body.tool === "core-deploy-agent.retry") { coreDeploy.failed = false; coreDeploy.retriedAt = Date.now() / 1000; }
    return [200, body.runner === "nms"
      ? { ok: false, error: "Sample data: nothing is changed. This NMS is not connected to a real core." }
      : { ok: true, done: body.tool === "core-deploy-agent.retry" ? "The deploy runs again from the images step." : "Done (sample data)." }];
  }
  return [404, { ok: false, error: "not found" }];
}
