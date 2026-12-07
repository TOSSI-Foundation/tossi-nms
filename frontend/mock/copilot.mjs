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

let n = 0;
// for trying the panel's other states: POST /api/copilot/_mode {mode: "" | "old" | "down"} (an older TOSSI Agents, or none
// answering), GET /api/copilot/_last (what the panel last sent: its page text, masked)
let mode = process.env.MOCK_COPILOT ?? "";
let last = null;
export function copilot(method, path, body) {
  if (path === "/api/copilot/_mode") { mode = String(body.mode ?? ""); return [200, { ok: true, mode }]; }
  if (path === "/api/copilot/_last") return [200, last ?? {}];
  if (method === "POST" && path === "/api/copilot") {
    last = body;
    if (mode === "old") return [200, { ok: false, code: "no-copilot", error: "TOSSI Agents on this site do not have the copilot yet: update TOSSI Agents to a release with it" }];
    if (mode === "down") return [200, { ok: false, code: "agents-down", error: "TOSSI Agents do not answer" }];
    const msg = String(body.message || "").trim();
    if (!msg) return [400, { ok: false, error: "a message is needed" }];
    const m = msg.match(/^(?:set|change|raise|lower)\s+the\s+(downlink|uplink)\s+bitrate\s+of\s+slice\s+(\S+)\s+to\s+(\d+(?:\.\d+)?)\s*(mbps|gbps|kbps)?/i);
    if (m) {
      return [200, { ok: true, session: body.session, view: { state: "done", steps: [], answer: "I can do that from here. Confirm it below.",
        proposals: [{ id: "rule", tool: "nms.slice_bitrate", runner: "nms", args: { slice: m[2], direction: m[1].toLowerCase(), mbps: +m[3] },
          label: `Set the ${m[1].toLowerCase()} bitrate of slice ${m[2]} to ${m[3]} Mbps (every device group of the slice)` }] } }];
    }
    const id = (++n).toString(16).padStart(8, "0") + Date.now().toString(16);
    const s = script(body);
    turns.set(id, { ...s, started: Date.now(), stopped: false, done: new Set(),
      proposals: (s.proposals || []).map((p, i) => ({ id: `${id}-${i}`, ...p })) });
    return [200, { ok: true, turn: id, session: body.session || `s-${id}` }];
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
    return [200, { ok: true, turn: tm[1], state: finished ? "done" : "running", steps, answer: finished ? (t.stopped ? "Stopped." : t.answer) : "",
      proposals: finished && !t.stopped ? t.proposals : [], took_s: Math.round(el / 100) / 10 }];
  }
  if (method === "POST" && path === "/api/copilot/apply") {
    if (body.tool === "core-deploy-agent.retry") { coreDeploy.failed = false; coreDeploy.retriedAt = Date.now() / 1000; }
    return [200, body.runner === "nms"
      ? { ok: false, error: "Sample data: nothing is changed. This NMS is not connected to a real core." }
      : { ok: true, done: body.tool === "core-deploy-agent.retry" ? "The deploy runs again from the images step." : "Done (sample data)." }];
  }
  return [404, { ok: false, error: "not found" }];
}
