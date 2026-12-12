// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Reads the TOSSI Agents master API through the NMS backend (/api/agents/...)
// and turns it into the shapes the NMS pages use. Read-only.

import type { Agent, AgentsPolicy, AgentsSnapshot, ApprovalRequest, ChangeDetail, LanScan, ChangeRecord, ChangeStatus, Domain, Incident, IncidentStatus, JournalEntry, KpiGroup, LearnedFix, KpiReading, NeedsYou, PartUnread, Severity, Site, SiteCause, SiteStack, TimelineEntry } from "./types";

type Json = Record<string, any>;

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

// a read TOSSI Agents do not answer in 15 s fails, so pages say "not answering" instead of reading for ever or showing
// the last answer as now (a hung API holds the request open)
const READ_TIMEOUT_S = 15;
async function get(path: string): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(`/api/agents/api/v1/agents/${path}`, { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(READ_TIMEOUT_S * 1000) });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error(`agents ${path}: no answer in ${READ_TIMEOUT_S} s`);
    throw e;
  }
  if (!res.ok) throw new Error(`agents ${path}: ${res.status}`);
  let j: Json;
  try {
    j = await res.json();           // the time limit covers the whole answer, not only its start (live 12-10)
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error(`agents ${path}: no full answer in ${READ_TIMEOUT_S} s`);
    throw new Error(`agents ${path}: the answer was cut off or not JSON`);
  }
  markLastKnown(j && typeof j._last_known === "string" ? j._last_known : null);
  return j;
}

// The NMS gives the agents' last known answer when they do not answer, marked "_last_known" (operator 2026-12-05:
// "these pages should work without the agents too"): the pages show it, and AgentsLastKnown says it is not now.
let lastKnownAt: string | null = null;
const lastKnownSubs = new Set<() => void>();
function markLastKnown(at: string | null) {
  if (at === lastKnownAt) return;
  lastKnownAt = at;
  lastKnownSubs.forEach((f) => f());
}
export const agentsLastKnown = () => lastKnownAt;
export function onAgentsLastKnown(f: () => void): () => void {
  lastKnownSubs.add(f);
  return () => {
    lastKnownSubs.delete(f);
  };
}

const iso = (ts?: number | null) => new Date((ts ?? 0) * 1000).toISOString();
const addrOf = (agent: string) => {
  const m = agent.match(/(\d+)-(\d+)-(\d+)-(\d+)$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}.${m[4]}` : "";
};

// An agent's name says it is an agent and what it looks after; an infra agent's says which server ("this server" was
// the agents' own point of view, which an operator does not share). Every page names agents through this, so a name
// matches everywhere (incidents, the journal, changes).
// the titles agents report of themselves (the TOSSI RAN layer agents: "PHY agent", "RAN supervisor"), learned from
// their snapshots, so every page names them the same
const TITLES = new Map<string, string>();

// every watched stack has its own agents (TOSSI Agents 2026-11-27): the first stack's are cu-agent, du-agent ..., each
// further one's <role>-<server> ("cu-agent-192-168-1-113"). The role decides where an agent stands and what it does.
const ROLES = ["tossicore-cp-agent", "tossicore-upf-agent", "cu-agent", "du-agent", "ran-layers-agent"];
export function roleOf(id: string): string {
  return ROLES.find((r) => id === r || id.startsWith(`${r}-`)) ?? id;
}
/** the server a further stack's agent watches ("192.168.1.113"), "" for the first stack's */
export function stackServerOf(id: string): string {
  const r = roleOf(id);
  return r !== id && ROLES.includes(r) ? addrOf(id.slice(r.length + 1)) : "";
}

export function agentName(id: string): string {
  const role = roleOf(id);
  if (role !== id) return `${agentName(role)} on ${stackServerOf(id)}`;
  if (id === "master" || id === "Master" || id.startsWith("master")) return "MDO";
  const told = TITLES.get(id);
  if (told) return told;
  if (id === "ran-supervisor-agent") return "RAN supervisor";
  if (id === "ran-layers-agent") return "RAN layers agent";            // one per RAN stack, not one of the layer agents
  const layer = id.match(/^ran-([a-z0-9]+)-agent$/);
  if (layer) return `${layer[1].toUpperCase()} agent`;
  if (id.startsWith("infra-agent@")) return `Infrastructure agent on ${id.slice(12)}`;
  if (id === "tossicore-cp-agent") return "Core control-plane agent";
  if (id === "tossicore-upf-agent") return "Core user-plane agent";
  if (id === "cu-agent") return "CU agent";
  if (id === "du-agent") return "DU agent";
  if (id === "infra-agent") return "Infrastructure agent on the TOSSI host";
  if (id.startsWith("infra-agent-")) return `Infrastructure agent on ${addrOf(id)}`;
  return id;
}

export function domainOf(id: string): Domain {
  if (id.startsWith("tossicore")) return "core";
  if (["cu-agent", "du-agent", "ran-layers-agent"].includes(roleOf(id)) || id.startsWith("ran-")) return "ran";
  if (id.startsWith("infra")) return "infra";
  if (id.startsWith("smo-")) return "smo";
  return "master";
}

// the agents' own words, with the name the NMS gives them (TOSSI ANAF is TOSSI Agents); a verb
// written for the one name agrees with the new one ("TOSSI ANAF sets them first": "TOSSI Agents set them first")
const PLURAL: Record<string, string> = { sets: "set", has: "have", is: "are", does: "do", reaches: "reach", keeps: "keep", makes: "make", runs: "run", needs: "need", finds: "find", uses: "use" };
const say = (s: unknown) =>
  String(s ?? "")
    .replace(/\b(TossiANAF|TossiAN|Tossi ANAF)\b/g, "TOSSI Agents")
    .replace(/\bTossiCore\b/g, "TOSSI Core")
    .replace(/\bTossiRAN\b/g, "TOSSI RAN")
    .replace(/\bTossiKB\b/g, "TOSSI KB")
    .replace(/\bTOSSI Agents (sets|has|is|does|reaches|keeps|makes|runs|needs|finds|uses)\b/g, (_, v: string) => `TOSSI Agents ${PLURAL[v]}`);

const humanize = (k: string) =>
  k
    .replace(/_/g, " ")
    .replace(/\b(amf|smf|upf|nrf|ausf|pdu|pfcp|ue|ues|rrc|gnb|dl|ul|cu|du|n4|n2|harq|bler|ofh|pdcp|cpu|ip)\b/gi, (w) => w.toUpperCase())
    .replace(/^./, (c) => c.toUpperCase());

function incidentStatus(p: Json): IncidentStatus {
  const s = String(p.status || "").toLowerCase();
  if (["cleared", "fixed", "resolved", "closed"].includes(s)) return "fixed";
  if (p.needs || s.includes("need") || s.includes("operator")) return "needs-you";
  if (s.includes("fail")) return "failed";
  return "fixing";
}

// the stage of a timeline entry, as the agents title it: "Back again" is a detection, "Cause proven" a diagnosis, a
// repair handed to the executor is no fix until it runs, "Needs action" (stuck, escalate) and "Parked" wait. The
// agents closing it ("Root … no longer failing") is no verified fix: only their re-check after a fix (auto-heal) is.
function stageOf(kind: string): TimelineEntry["stage"] {
  if (["opened", "detected", "symptom", "seen-before", "reopened"].includes(kind)) return "Detected";
  if (["diagnosed", "diagnosing", "attributed", "assessed", "research", "references", "proven", "unparked"].includes(kind)) return "Diagnosed";
  if (kind === "handoff") return "Handed over";
  if (kind === "execute") return "Fix applied";
  if (kind === "auto-heal") return "Verified";
  if (kind === "resolved") return "Closed";
  if (kind === "learned") return "Learned";
  return "Waiting";
}

// a fix's own words when it found nothing to change
const NOOP = /\(no-op\)/i;
// An action found nothing to change only when every step it reports says so, its re-check aside: one step's "(no-op)"
// is not the action's ("host: ip addr del 192.168.252.1/24 dev enp101s0f3; … | re-check: … | neighbours: UPF neighbour
// entries already correct (no-op)" removed two addresses from the host)
const isNoop = (said: string): boolean => {
  const steps = said
    .split(/\s+\|\s+|;\s+/)
    .map((s) => s.trim())
    .filter((s) => s && !/^re-?check\b/i.test(s) && !/^[\w:.-]+=\w+$/.test(s));
  return steps.length > 0 && steps.every((s) => NOOP.test(s));
};
const words = (k: string) => humanize(k.replace(/-/g, "_")).replace(/\bnat\b/gi, "NAT");
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// The agents title many problems by their check's id ("sbi:ausf" arrives as "Sbi ausf"), others by a whole
// measurement ("UPF n3 192.168.252.3 is reached on enp179s0f1; host neighbour entries: …"). An incident's title says
// the problem in a few plain words, from its check; the agents' own wording stays in its summary. Where a check's
// meaning is not certain, the title says only which check fails.
const NF_WORD: Record<string, string> = { mongodb: "MongoDB", webui: "WebUI", eupf: "eUPF", bess: "BESS", "upf-adapter": "UPF adapter" };
const nfWord = (nf: string) => NF_WORD[nf.toLowerCase()] ?? nf.toUpperCase();
const ROOT_TITLE: [RegExp, (m: RegExpMatchArray, open: boolean, problem: string) => string][] = [
  [/^nf-ready:(.+)$/, (m, open) => `${nfWord(m[1])} ${open ? "is" : "was"} not running`],
  [/^sbi:(.+)$/, (m) => `${nfWord(m[1])} service interface (SBI) check failing`],
  [/^log:(.+)$/, (m) => `${nfWord(m[1])} log check failing`],
  [/^kpi:(.+)$/, (m) => `${words(m[1])} out of its normal range`],
  [/^du-harq:(\d+)$/, (m) => `DU ${m[1]}: HARQ check failing`],
  [/^du-late-harqs:(\d+)$/, (m) => `DU ${m[1]}: late HARQs`],
  [/^ue-journey:(\d+)$/, (m) => `UE ${m[1]}: end-to-end service check failing`],
  [/^pdu:(\d+)$/, (m) => `UE ${m[1]} has no PDU session`],
  [
    /^ue-service:(\d+)$/,
    (m, _open, problem) => {
      const dnn = (problem.match(/requested \[([^\]]*)\]/)?.[1] ?? "").replace(/'/g, "").trim();
      return `UE ${m[1]} is registered but has no data session${dnn ? ` (DNN ${dnn})` : ""}`;
    },
  ],
  [/^subscriber:(\d+)$/, (m) => `SIM ${m[1]} is not provisioned`],
  [/^hop:(.+)$/, (m) => `Data path check failing: ${lowerFirst(words(m[1]))}`],
  [/^host-neighbor-(n\d)$/, (m) => `Host's neighbour entry for the UPF's ${m[1].toUpperCase()} address is wrong`],
  [/^l2-adjacency-(n\d)$/, (m) => `Host cannot reach the UPF at layer 2 on ${m[1].toUpperCase()}`],
  [/^upf-gateway-neighbors$/, () => "UPF cannot resolve its next hops"],
  [/^upf-next-hops$/, () => "UPF next-hop check failing"],
  [/^upf-datapath-pod$/, () => "UPF datapath pod check failing"],
  [/^eupf-pfcp-association$/, () => "eUPF PFCP association check failing (N4)"],
  [/^novel-anomaly$/, () => "Unusual behaviour the agents have not seen before"],
];
/** a check's problem in plain words ("nf-ready:smf" → "SMF was not running"), or null for a check not known here */
export function titleOfRoot(root: string, open = false, problem = ""): string | null {
  for (const [rx, f] of ROOT_TITLE) {
    const m = root.match(rx);
    if (m) return f(m, open, problem);
  }
  return null;
}
// the agents' title is only the check's id, humanized ("Rollouts smf" for "rollouts:smf")
const idLike = (title: string, root: string) => !!root && title.toLowerCase().replace(/[^a-z0-9]/g, "") === root.toLowerCase().replace(/[^a-z0-9]/g, "");
// a measurement for a title: its first clause, without the times and lists that make it long
function shortTitle(t: string): string {
  let s = t.split(" — ")[0].replace(/\s*\(since [^)]*\)/g, "").trim();
  if (s.length > 96) s = s.split(/;\s|:\s/)[0];
  return s.length > 110 ? `${s.slice(0, 108).replace(/\s+\S*$/, "")}…` : s;
}

const SERVICE: Record<string, string> = { registration: "UE registration", "pdu-session": "PDU sessions", "ue-internet": "UE internet access", "ran-cu-du": "the CU–DU link" };
/** a service the agents name ("ue-internet"), in words */
export const serviceWord = (s: string) => SERVICE[s] ?? words(s).toLowerCase();

// the agents' latest word on the service: "AFFECTING the service (it is the first failure of ['ue-internet'])" when
// they assess it or investigate it again, "Not affecting the service" when they park it
function impactOf(timeline: Json[]): { affects: boolean | null; own: boolean; services: string[] } {
  let affects: boolean | null = null;
  let own = false;
  let services: string[] = [];
  for (const t of timeline) {
    const text = String(t.text || "");
    if (t.kind === "assessed" || t.kind === "unparked") {
      affects = !/^not affecting/i.test(text);
      own = /\bIS the user's service\b/.test(text);
      const m = text.match(/first failure of \[([^\]]*)\]/);
      services = m ? m[1].split(",").map((x) => x.trim().replace(/^'|'$/g, "")).filter(Boolean) : [];
    } else if (t.kind === "parked") affects = false;
  }
  return { affects, own, services };
}

// Severity in ITU-T X.733 terms, from what the agents know. Critical: the service cannot run (a core function it needs
// is down, UEs cannot register). Major: it is degraded (the agents found it affects the service, its check rates it
// high, they flagged it degraded or rated it major when they found it). Minor: they found it does not affect the service.
// The agents' latest assessment wins over their first rating.
const VITAL_NF = /^nf-ready:(amf|smf|upf|eupf|bess|ausf|udm|udr|nrf|pcf|nssf|mongodb)$/i;
function severityOf(p: Json, affects: boolean | null, services: string[], level: string, rated?: string): { severity: Severity; why: string } {
  const nf = String(p.root || "").match(VITAL_NF);
  if (nf) return { severity: "critical", why: `Critical: the service cannot run without the ${nfWord(nf[1])}.` };
  if (services.includes("registration")) return { severity: "critical", why: "Critical: UEs cannot register." };
  if (rated === "critical" || level === "critical") return { severity: "critical", why: "Critical, as the agents rate it." };
  if (affects === true) return { severity: "major", why: "Major: the agents found it affects the service." };
  if (affects === false) return { severity: "minor", why: "Minor: the agents found it does not affect the service." };
  if (level === "high") return { severity: "major", why: "Major: its check rates it high." };
  if (p.degraded) return { severity: "major", why: "Major: the agents found the service degraded." };
  if (rated === "major") return { severity: "major", why: "Major, as the agents rated it when they found it." };
  return { severity: "minor", why: "Minor: nothing shows it affects the service." };
}

const secs = (s: number) => (s < 120 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

function incident(p: Json, rated: Record<string, string>): Incident {
  const where = p.where || {};
  const target = [where.address || where.server, stackName(where.stack_label || where.stack)].filter(Boolean).join(" / ") || "—";
  const raw: Json[] = Array.isArray(p.timeline) ? p.timeline : [];
  const timeline: TimelineEntry[] = raw.map((t: Json) => {
    const stage = stageOf(String(t.kind));
    const fix = t.kind === "execute";
    const said = String(t.cmd || t.result || "");
    return {
      at: iso(t.at),
      stage,
      title: fix && t.action ? `Ran ${t.action}` : t.title || t.kind,
      // a fix carries its reason; any other entry its own words
      why: fix ? (t.why ? say(t.why) : undefined) : t.text ? say(t.text) : undefined,
      command: fix && t.action ? String(t.action) : undefined,
      result: fix && said ? say(said) : undefined,
      ok: typeof t.ok === "boolean" ? t.ok : undefined,
      how: t.how ? String(t.how) : undefined,
      noop: fix && isNoop(said),
      refs: Array.isArray(t.refs)
        ? t.refs.map((r: Json) => ({ id: String(r.id || ""), title: say(r.title || r.source || ""), quote: say(r.quote || ""), trust: String(r.trust || "") }))
        : undefined,
      tone: stage === "Verified" || stage === "Learned" || stage === "Closed" ? "ok" : stage === "Waiting" ? "rose" : t.ok === false ? "warn" : "brand",
    };
  });
  const status = incidentStatus(p);
  const s = String(p.status || "").toLowerCase();
  const root = String(p.root || "");
  const problem = say(p.problem);
  // "<check> FAILED [<level>, <source>]: <what>", where <what> is the measurement
  const head = problem.match(/^\S+ FAILED \[([^,\]]*)(?:,\s*([^\]]*))?\]:\s*/);
  const what = head ? problem.slice(head[0].length) : problem;
  const level = (head?.[1] ?? "").trim().toLowerCase();
  const agentsTitle = say(p.title || p.problem);
  const title = titleOfRoot(root, status !== "fixed", problem) ?? (idLike(agentsTitle, root) ? words(root.replace(/:/g, " ")) : shortTitle(agentsTitle));
  // the agents' fullest wording, kept when it says more than the title
  const full = /\s/.test(what) ? what : /\s/.test(agentsTitle) && !idLike(agentsTitle, root) ? agentsTitle : "";
  const steps: Json = p.steps || {};
  const fx: Json | null = steps.fixed ?? null;
  const closedAt = typeof p.closed === "number" ? p.closed : null;
  // A fix counts when it changed something while the problem was there. One that found nothing to change (no-op), ran
  // after the problem had already cleared, or failed, fixed nothing: the incident reads as cleared, and says why.
  const fixLate = !!fx && closedAt !== null && Number(fx.at) > closedAt + 5;
  const fixNoop = !!fx && isNoop(String(fx.detail || ""));
  const fixWorked = !!fx && fx.ok !== false && !fixLate && !fixNoop;
  const learned = !!steps.learned;
  // fixed BY a learned fix = one replayed from memory ("the learned fix worked again — reinforced"); a first fix that was
  // learned just now ("... stored — the next time it is replayed") was the agents' own diagnosis (live 12-12: a first-time
  // repair read "Fixed by: Learned fix")
  const replayed = learned && /worked again|reinforced/i.test(String(steps.learned?.detail || ""));
  // closed with no fix that changed anything: the problem went away by itself or with its cause
  const cleared = status === "fixed" && !learned && (s === "cleared" || (!fx && s !== "fixed") || (!!fx && !fixWorked));
  const fixNote =
    status === "fixed" && !!fx && !fixWorked && !learned
      ? `${s === "fixed" ? "TOSSI Agents mark it fixed, but its" : "Its"} fix ${
          fixLate ? `ran ${secs(Number(fx.at) - (closedAt as number))} after the problem had cleared${fixNoop ? " and found nothing to change" : ""}` : fixNoop ? "found nothing to change (no-op)" : "failed"
        }, so it counts as cleared, not fixed.`
      : undefined;
  const impact = impactOf(raw);
  const services: string[] = Array.isArray(p.services) && p.services.length ? p.services.map(String) : impact.services;
  const sev = severityOf(p, impact.affects, services, level, rated[root]);
  // the problems it follows from: on its record, or in the agents' "Linked" entry ("… is a consequence of ['nf-ready:smf']")
  const linked = raw
    .filter((t) => t.kind === "attributed")
    .flatMap((t) => (String(t.text || "").match(/consequence of \[([^\]]*)\]/)?.[1] ?? "").split(","))
    .map((x) => x.trim().replace(/^'|'$/g, ""))
    .filter(Boolean);
  const at = (x: Json | null | undefined) => (x && typeof x.at === "number" ? iso(x.at) : undefined);
  const cbc = p.caused_by_change;
  return {
    id: p.id,
    title,
    summary: full && full.toLowerCase() !== title.toLowerCase() ? full : "",
    target,
    agent: agentName(p.agent || ""),
    agentId: p.agent || "",
    domain: domainOf(p.agent || ""),
    severity: sev.severity,
    status,
    detectedAt: iso(p.opened),
    resolvedAt: p.closed ? iso(p.closed) : undefined,
    occurrences: Number(p.occurrences) || 1,
    firstAt: p.first_opened ? iso(p.first_opened) : undefined,
    cleared,
    needs: status !== "fixed" && p.needs ? say(p.needs) : undefined,
    // only a fix on the record that changed something: a closed incident without one has no "fixed by"
    fixedBy: p.closed && !cleared ? (replayed ? "Learned fix" : fixWorked || learned ? "Diagnosis" : undefined) : undefined,
    timeline,
    references: (p.references || []).map((r: Json) => (typeof r === "string" ? r : `${r.id ? r.id + " · " : ""}${r.title || r.source || ""}`)),
    root: root || undefined,
    evidence: head?.[2]?.trim() || undefined,
    severityWhy: sev.why,
    affects: impact.affects,
    userService: impact.own,
    services,
    parked: !!p.parked && status !== "fixed",
    consequenceOf: Array.from(new Set([...(Array.isArray(p.consequence_of) ? p.consequence_of.map(String) : []), ...linked])),
    symptoms: Array.isArray(p.symptoms) ? p.symptoms.map(String) : [],
    causedByChange: typeof cbc === "string" && cbc ? cbc : cbc && typeof cbc === "object" && cbc.id ? String(cbc.id) : undefined,
    attempts: Number(p.attempts) || 0,
    fixNote,
    progress: { diagnosed: at(steps.diagnosed), fixed: fixWorked ? at(fx) : undefined, verified: at(steps.verified), learned: at(steps.learned) },
    diagnosedHow: steps.diagnosed?.how ? String(steps.diagnosed.how) : undefined,
  };
}

function changeStatus(state: string, needs: string): ChangeStatus {
  const s = state.toLowerCase();
  if (["committed", "done", "applied", "verified"].includes(s)) return "done";
  if (s.includes("replac") || s.includes("supersed")) return "replaced";
  if (s.includes("roll")) return "rolled-back";
  if (s.includes("cancel")) return "cancelled";
  if (s.includes("refus") || s.includes("fail") || s.includes("reject")) return "refused";
  // stopped part-way by its executor: it waits for an admin to resume it or to cancel it, and is not running
  if (s === "paused" || needs === "resume-or-cancel") return "paused";
  // what the record asks of the operator says it waits for one
  if (needs === "answer" || needs === "approve" || /await|pending|clarif|approv|question/.test(s)) return "awaiting-approval";
  if (s === "planned") return "planned";
  return "running";
}

// where a change runs: its targets are "<server>/<stack>", "local" being its executor's own server
function targetOf(c: Json, hostAddr: string): string {
  const exec = String(c.executor || "");
  const server = exec.startsWith("infra-agent-") ? addrOf(exec) : exec === "infra-agent" ? hostAddr : "";
  return (Array.isArray(c.targets) ? c.targets : [])
    .map((t: unknown) => {
      const [where, stack] = String(t).split("/");
      return [where === "local" ? server : where, stackName(stack)].filter(Boolean).join(" / ");
    })
    .join(", ");
}

/** the executor's states for a run that has ended (committed, rolled back, refused, failed or cancelled) */
export const RUN_ENDED = ["committed", "rolled-back", "refused", "failed", "cancelled"];

function change(c: Json, hostAddr = "", closes: number | null = null): ChangeRecord {
  const intent = String(c.intent || "").trim();
  const first = intent.split("\n")[0];
  const needs = c.needs ? String(c.needs) : "";
  const status = changeStatus(String(c.state || ""), needs);
  // Its plan holds until its window closes: an admin approves it by then, and its executor takes it. One that still
  // waits for either once the window closed does not run, whatever the list says; one its executor took is not waiting.
  const taken = !!c.txn || (Array.isArray(c.transactions) && c.transactions.length > 0);
  const lapsed = (status === "awaiting-approval" || status === "planned") && !taken && closes !== null && closes * 1000 < Date.now();
  // one its executor took and has not finished is running, though the plan's own state may still say waiting or planned
  const run: Json | null = c.txn ?? (Array.isArray(c.transactions) && c.transactions.length ? c.transactions[c.transactions.length - 1] : null);
  const applying = (status === "awaiting-approval" || status === "planned") && !!run?.state && !RUN_ENDED.includes(String(run.state));
  // one whose run its executor paused waits for an admin, though the plan's own state may still say otherwise
  const paused = status === "paused" || ((status === "awaiting-approval" || status === "planned" || status === "running") && String(run?.state ?? "") === "paused");
  return {
    id: c.id,
    // the first line, cut at a word when it is long (the whole request is in intent)
    title: (first.length > 110 ? `${first.slice(0, 110).replace(/\s+\S*$/, "")}…` : first) || c.id,
    intent,
    target: targetOf(c, hostAddr) || "—",
    status: lapsed ? "expired" : paused ? "paused" : applying ? "running" : status,
    risk: c.policy === "disruptive" ? "medium" : "low",
    disruption: c.policy === "disruptive" ? "May interrupt service while it runs." : "None expected.",
    requestedBy: c.operator || "operator",
    executor: c.executor ? agentName(String(c.executor)) : undefined,
    at: iso(c.created_at),
    steps: [],
    risks: [],
    // how it ended, in words; a "clarify" verdict is the agents' question, which an open change shows itself
    outcome: c.replaced_by ? `Replaced by ${c.replaced_by}.` : c.verdict && !["ok", "clarify"].includes(String(c.verdict)) ? say(c.verdict) : undefined,
    needs,
    policy: c.policy ? String(c.policy) : undefined,
    replacedBy: c.replaced_by ? String(c.replaced_by) : undefined,
    updatedAt: c.updated_at ? iso(c.updated_at) : undefined,
    attempts: Number(c.attempts) || 0,
    expiresAt: closes !== null ? iso(closes) : undefined,
    lapsed: lapsed ? (status === "planned" ? "run" : "approval") : undefined,
  };
}

const DISRUPTION: Record<string, string> = { "sessions-dropped": "Active sessions drop", none: "No interruption expected" };
// the checks a change disturbs while it runs (they fail on purpose and raise no incident), by family
const DISTURBED: Record<string, string> = { "hop:": "data path", "pdu:": "PDU sessions", "ue-journey:": "UE service", "ue-service:": "UE service", "nf-ready:": "core functions running" };

/** A change record read in full (change-records/<id>), in the Changes page's words: "local/ocudu" reads as the
 *  executor's server. */
export function changeDetail(r: Json | null | undefined): ChangeDetail {
  const rec: Json = r?.record ?? r ?? {};
  const plan: Json = rec.plan ?? {};
  const exec = String(rec.executor || "");
  const server = exec.startsWith("infra-agent-") ? addrOf(exec) : "";
  const own = (s: unknown) => say(s).replace(/\blocal\//g, server ? `${server}/` : "local/");
  const list = (x: unknown): string[] =>
    Array.isArray(x) ? x.map((v) => own(typeof v === "string" ? v : v?.text ?? v?.what ?? JSON.stringify(v))).filter(Boolean) : [];
  const tx: Json | null = rec.txn ?? (Array.isArray(rec.transactions) && rec.transactions.length ? rec.transactions[rec.transactions.length - 1] : null);
  const events: Json[] = Array.isArray(tx?.events) ? tx.events : [];
  const snap = events.filter((e) => e.kind === "snapshot").pop();
  const imp: Json | null = plan.impact && typeof plan.impact === "object" ? plan.impact : null;
  const refusal = plan.refusal;
  // a resource as the plan names it ("local/ocudu|host:SriovVfs::enp175s0f1"), in words: "SriovVfs enp175s0f1 (10.10.1.113/ocudu)"
  const resource = (ref: string) => {
    const [where, res = ""] = ref.split("|");
    const [, kind = "", ns = "", name = ""] = res.split(":");
    const what = [kind, ns && name ? `${ns}/${name}` : name || ns].filter(Boolean).join(" ");
    return own(`${what || res || where}${what || res ? ` (${where})` : ""}`);
  };
  // What must hold before it applies: the agents' checks ({id, detail, met, fix}) or sentences. One not met is set right
  // by the agents first ("fix"), or runs only once its risk is accepted (a question names it).
  const conds: Json[] = (Array.isArray(plan.preconditions) ? plan.preconditions : []).filter((p: unknown) => p && typeof p === "object");
  const risks = new Set((Array.isArray(plan.questions) ? plan.questions : []).flatMap((q: Json) => (Array.isArray(q?.risks) ? q.risks.map(String) : [])));
  const preconditions = (Array.isArray(plan.preconditions) ? plan.preconditions : [])
    .map((p: unknown) => {
      if (!p || typeof p !== "object") return { text: own(p), met: null };
      const c = p as Json;
      const [, what = "", on = ""] = String(c.id || "").split(":");
      const met = typeof c.met === "boolean" ? c.met : null;
      const note =
        met !== false
          ? undefined
          : c.fix
            ? "Not met: TOSSI Agents set it right first, as part of this change."
            : risks.has(String(c.id))
              ? "Not met: it runs without it only once its risk is accepted."
              : c.needs_operator
                ? "Not met: an operator has to see to it."
                : "Not met.";
      return { text: own(`${what ? `${what}${on ? ` (${on})` : ""}: ` : ""}${c.detail || c.text || c.what || ""}`), met, note };
    })
    .filter((p: { text: string }) => p.text);
  // a resource a stage changes that the plan's list leaves out (the agents set it up first): listed with its stage, and
  // with the precondition that called for it ("host:sriov:enp175s0f1" is about enp175s0f1)
  const stages: Json[] = Array.isArray(plan.stages) ? plan.stages : [];
  const listed = new Set((Array.isArray(plan.changes) ? plan.changes : []).map((c: Json) => String(c.ref || "")));
  const tail = (s: string) => s.split(":").pop() ?? "";
  const extra: { what: string; why: string; stage: number }[] = [];
  stages.forEach((s, k) => {
    for (const ref of (Array.isArray(s.changes) ? s.changes : []).map(String)) {
      if (!ref || listed.has(ref)) continue;
      listed.add(ref);
      const cause = conds.find((c) => c.fix && c.met === false && tail(String(c.id || "")) === tail(ref));
      extra.push({ what: resource(ref), why: own(cause?.detail || ""), stage: k + 1 });
    }
  });
  return {
    changes: [...(Array.isArray(plan.changes) ? plan.changes : []).map((c: Json) => ({ what: own(c.what || c.ref || ""), why: own(c.reason || "") })), ...extra],
    stages: stages.map((s: Json) => ({
      canary: !!s.canary,
      policy: String(s.policy || ""),
      changes: (Array.isArray(s.changes) ? s.changes : []).map((x: unknown) => resource(String(x))),
      verify: list(s.verify),
    })),
    preconditions,
    notes: list(plan.notes),
    impact: imp
      ? {
          disruption: DISRUPTION[String(imp.disruption)] ?? humanize(String(imp.disruption || "not stated")),
          interrupts: imp.disruption === "none" ? false : imp.disruption ? true : null,
          seconds: typeof imp.est_duration_s === "number" ? imp.est_duration_s : null,
          restarts: list(imp.restarts),
          ues: list(imp.ues),
          disturbed: Array.from(new Set(list(imp.disturbed).map((d) => DISTURBED[d] ?? d.replace(/:$/, "")))),
          notes: list(imp.notes),
          dependents: list(imp.dependents),
        }
      : null,
    expiresAt: typeof plan.expires_at === "number" ? iso(plan.expires_at) : undefined,
    refusal:
      typeof refusal === "string"
        ? own(refusal) || undefined
        : refusal && typeof refusal === "object" && Object.keys(refusal).length
          ? own(refusal.why || refusal.reason || refusal.text || JSON.stringify(refusal))
          : undefined,
    approvedBy: tx?.approved_by ? String(tx.approved_by) : undefined,
    run: events.map((e) => ({ at: iso(e.at), kind: String(e.kind || ""), text: own(e.text || ""), to: e.to ? String(e.to) : undefined })),
    runState: tx?.state ? String(tx.state) : undefined,
    runError: tx?.error ? own(tx.error) : undefined,
    snapshot: snap ? own(snap.text) : undefined,
  };
}

const SILENT_S = 180;
// the agents' own stack
export const isAgentsStack = (id?: string): boolean => id === "tossi-anaf";
const STACK_LABEL: Record<string, string> = { tossicore: "TOSSI Core", tossiran: "TOSSI RAN", "tossi-anaf": "TOSSI Agents", ocudu: "OCUDU" };
// What the UI calls a stack: TOSSI Core and TOSSI RAN only for what is named so (ours); any other core or RAN keeps the
// name of the stack the agents found (operator 2026-11-13: a core in aether-5gc showed as "TOSSI Core running").
export const stackName = (s?: string): string => {
  if (!s) return "";
  if (STACK_LABEL[s]) return STACK_LABEL[s];
  if (/^tossi-?core$/i.test(s)) return "TOSSI Core";
  if (/^tossi-?ran$/i.test(s)) return "TOSSI RAN";
  return s;
};
const STACK_DOMAIN: Record<string, Domain> = { tossicore: "core", tossiran: "ran", ocudu: "ran", "tossi-anaf": "master" };
const stackDomain = (label: string): Domain | undefined =>
  STACK_DOMAIN[label] ?? (/core/i.test(label) ? "core" : /ocudu|oai|ran|gnb|cu|du/i.test(label) ? "ran" : undefined);

const ROLE: Record<string, string> = {
  master: "Finds the root cause across domains, opens incidents and coordinates repairs.",
  "tossicore-cp-agent": "Monitors the core control plane: AMF, SMF, NRF, AUSF, registrations and PDU sessions.",
  "tossicore-upf-agent": "Monitors the core user plane: the UPF data path, PFCP sessions and UE traffic.",
  "cu-agent": "Looks after the RAN CU: the NG link to the core, the F1 link to the DUs and UE contexts.",
  "du-agent": "Looks after the RAN DU: the cell, the radio and fronthaul, and the scheduler.",
  "ran-layers-agent": "Monitors one RAN stack: its CUs, DUs and every radio layer.",
  infra: "Monitors a server: Kubernetes, network interfaces, routes and the host.",
};

const minsAgo = (ts: number, now: number) => {
  const m = Math.round((now - ts) / 60);
  return m < 1 ? "less than a minute" : m === 1 ? "1 minute" : m < 120 ? `${m} minutes` : `${Math.round(m / 60)} hours`;
};

// A server's own state comes from the server alone: reachable, its node ready,
// its ports and links, its infra agent reporting, which the host's infra agent
// posts as facts. Stack faults (a UPF, an AMF...) and incidents are the agents'
// work and never mark the server, even when a host agent raised them.
const SERVER_CHECKS = new Set(["Node ready"]);
const serverChecks = (c: KpiReading[]) => c.filter((r) => SERVER_CHECKS.has(r.name));
const stackChecks = (c: KpiReading[]) => c.filter((r) => !SERVER_CHECKS.has(r.name));
const onAddr = (i: Incident, address: string) => !!address && i.target.split(" / ")[0] === address;

function causesFor(_address: string, checks: KpiReading[], _incidents: Incident[]): SiteCause[] {
  return serverChecks(checks)
    .filter((c) => c.healthy === false)
    .map((c) => ({ what: `${c.name} is failing`, detail: c.detail }));
}
const stackIncidents = (address: string, incidents: Incident[]) => incidents.filter((i) => i.status !== "fixed" && i.domain !== "infra" && onAddr(i, address)).length;

const agentsOn = (agents: Agent[], address: string) =>
  agents.filter((a) => a.server && a.server === address).map((a) => ({ id: a.id, name: a.name, domain: a.domain }));

// Without the operator token: the host's infra agent posts, as open facts, every
// managed server's SSH reachability (server:<id>), each network port's link
// (server-nic:<id>/<port>) and the links between servers (site-link:<a>~<b>).
// a stack's id from its label (the agents' own ids when the operator token is missing)
const stackId = (label: string) => label.toLowerCase().replace(/[^a-z0-9-]/g, "");
const idAddr = (id: string) => id.replace(/-/g, ".");

function sitesFromFacts(facts: Json | null, agents: Agent[], incidents: Incident[], kpiAgents: Json, readingsOf: (id: string) => KpiReading[], now: number): Site[] {
  const hostFacts: Json[] = (facts?.["infra-agent"]?.facts || []).filter((f: Json) => f && typeof f === "object");
  const byPrefix = (p: string) => hostFacts.filter((f) => String(f.id || "").startsWith(p));
  const nicsOf = (server: string) =>
    byPrefix(`server-nic:${server}/`).map((f) => ({ name: String(f.nic || String(f.id).split("/")[1]), up: f.ok === true ? true : f.ok === false ? false : null, flaps: null }));
  const node = byPrefix("node:")[0];
  const hostName = node ? String(node.id).slice(5) : "";
  const out: Site[] = [];

  // the host
  {
    const checks = readingsOf("infra-agent");
    const ts = kpiAgents["infra-agent"]?.ts as number | undefined;
    const nics = hostName ? nicsOf(hostName) : [];
    const causes = causesFor("", checks, incidents);
    if (node && node.ok === false) causes.unshift({ what: "Kubernetes node not ready", detail: String(node.evidence || "") });
    for (const n of nics) if (n.up === false) causes.push({ what: `Network port ${n.name} has no link`, detail: "A cable may be out or the port may be down." });
    out.push({
      id: "host",
      name: hostName || "TOSSI Agents host",
      address: "",
      role: "Runs TOSSI Agents",
      host: true,
      state: "online",
      stacks: [{ id: "tossi-anaf", name: "TOSSI Agents", watched: true, how: "", domain: "master", state: "watched" }],
      agents: agents.map((a) => ({ id: a.id, name: a.name, domain: a.domain })),
      checks: serverChecks(checks),
      stackChecks: stackChecks(checks),
      causes,
      nics,
      checkedAt: ts ? iso(ts) : undefined,
    });
  }

  // the managed servers: the ones the host reaches, plus any infra agent without a fact yet
  const ids = new Set<string>(byPrefix("server:").map((f) => String(f.id).slice(7)));
  for (const k of Object.keys(kpiAgents)) if (k.startsWith("infra-agent-")) ids.add(k.slice(12));
  for (const sid of Array.from(ids).sort()) {
    const address = idAddr(sid);
    const reach = hostFacts.find((f) => f.id === `server:${sid}`);
    const infraId = `infra-agent-${sid}`;
    const checks = readingsOf(infraId);
    const ts = kpiAgents[infraId]?.ts as number | undefined;
    const silent = ts !== undefined && now - ts > SILENT_S;
    const ready = kpiAgents[infraId]?.kpis?.node_ready;
    const nics = nicsOf(sid);
    const links = byPrefix(`site-link:${sid}~`).map((f) => ({ peer: idAddr(String(f.peer || "")), loss: Number(f.loss ?? 0), rttMs: f.rtt_ms ?? null }));
    const down = reach ? reach.ok === false : silent;
    const ms = reach ? String(reach.evidence || "").match(/in (\d+) ms/) : null;
    const causes = causesFor(address, checks, incidents);
    if (down) causes.unshift({ what: "Server unreachable", detail: reach ? String(reach.evidence || "TOSSI Agents cannot reach it over SSH.") : `Its infra agent has not reported for ${minsAgo(ts!, now)}.`, at: reach?.collected_at ? iso(reach.collected_at) : undefined });
    else if (silent) causes.push({ what: "Its infra agent stopped reporting", detail: `No report for ${minsAgo(ts!, now)}.`, at: iso(ts!) });
    if (!down && ready && ready.value !== 1) causes.push({ what: "Kubernetes node not ready", detail: String(ready.detail || "") });
    for (const n of nics) if (n.up === false) causes.push({ what: `Network port ${n.name} has no link`, detail: "It had a link when the server was found. A cable may be out or the port may be down." });
    for (const l of links) if (l.loss >= 34) causes.push({ what: `Link to ${l.peer} is losing packets`, detail: `${l.loss}% of pings to ${l.peer} were lost.` });
    const stacks = new Map<string, SiteStack>();
    for (const a of agents) if (a.server === address && a.stack) stacks.set(a.stack, { id: stackId(a.stack), name: a.stack, watched: true, how: "", domain: stackDomain(a.stack), state: "watched" });
    for (const i of incidents) {
      const [addr, stack] = i.target.split(" / ");
      if (addr === address && stack && !stacks.has(stack)) stacks.set(stack, { id: stackId(stack), name: stack, watched: true, how: "", domain: stackDomain(stack), state: "watched" });
    }
    out.push({
      id: address,
      key: sid,
      name: address,
      address,
      role: "Managed server",
      state: down ? "offline" : "online",
      stacks: Array.from(stacks.values()),
      agents: agentsOn(agents, address),
      checks: serverChecks(checks),
      stackChecks: stackChecks(checks),
      stackIncidents: stackIncidents(address, incidents),
      causes,
      nics,
      links,
      rttMs: ms ? Number(ms[1]) : null,
      checkedAt: reach?.collected_at ? iso(reach.collected_at) : ts ? iso(ts) : undefined,
    });
  }
  return out;
}

function stacksOf(rec: Json): SiteStack[] {
  const chosen: string[] | null = rec.watch_stacks ?? null;
  const fleet: Json = rec.fleet || {};
  return (rec.stacks || []).map((k: Json) => {
    const f = fleet[k.id];
    const watched = !!chosen && chosen.includes(k.id);
    const state: SiteStack["state"] = !watched ? "not-watched" : f?.state === "bound" ? "watched" : f?.state === "unsupported" ? "not-supported" : "waiting";
    const via = Object.entries((k.via || {}) as Json).map(([v, n]) => `${n} ${v === "k8s" ? "on Kubernetes" : v}`).join(", ");
    return {
      id: k.id,
      name: stackName(k.id === "tossicore" ? k.id : k.label || k.id),
      watched,
      how: [via, (k.where || []).length ? `namespace ${(k.where || []).join(", ")}` : ""].filter(Boolean).join(" · "),
      domain: STACK_DOMAIN[k.id] ?? stackDomain(String(k.label || "")),
      state,
      why: f?.why || undefined,
      running: k.running,
      count: k.count,
    };
  });
}

function platformOf(rec: Json): string | undefined {
  const h = rec.host || {};
  const fl = rec.k8s_flavour || {};
  const parts = [h.os || h.distro, typeof fl === "string" ? fl : fl.name || fl.flavour].filter((x) => typeof x === "string" && x);
  return parts.length ? parts.join(" · ") : undefined;
}

// the server itself, as the servers listing has it: its size and system, how TOSSI Agents log in, and since when
function hostFacts(r: Json): Partial<Site> {
  const h: Json = r.host || {};
  const fl: Json | null = r.k8s_flavour && typeof r.k8s_flavour === "object" ? r.k8s_flavour : null;
  const at = (t: unknown) => (typeof t === "number" && t > 0 ? iso(t) : undefined);
  return {
    cpu: typeof h.cpus === "number" ? h.cpus : undefined,
    memory: typeof h.mem_gb === "number" ? h.mem_gb : undefined,
    os: typeof h.os === "string" && h.os ? h.os : undefined,
    kernel: typeof h.kernel === "string" && h.kernel ? h.kernel : undefined,
    login: r.user ? String(r.user) : undefined,
    sshPort: typeof r.port === "number" ? r.port : undefined,
    kubernetes: typeof r.k8s === "boolean" ? r.k8s : undefined,
    k8sFlavour: fl?.name ? String(fl.name) : typeof r.k8s_flavour === "string" && r.k8s_flavour ? r.k8s_flavour : undefined,
    addedAt: at(r.added_at),
    addedBy: r.added_by ? String(r.added_by) : undefined,
    connectedAt: at(r.connected_at),
    discoveredAt: at(r.discovered_at),
  };
}

// with the operator token: the master's own servers listing
function sitesFromListing(sv: Json, agents: Agent[], incidents: Incident[], readingsOf: (id: string) => KpiReading[], now: number): Site[] {
  const out: Site[] = [];
  const me: Json | null = sv.tossi_anaf_server ?? null;
  if (me) {
    const checks = readingsOf("infra-agent");
    out.push({
      id: me.address || "host",
      name: me.address || "TOSSI Agents host",
      address: me.address || "",
      role: "Runs TOSSI Agents",
      host: true,
      state: "online",
      platform: platformOf(me),
      ...hostFacts(me),
      stacks: stacksOf(me),
      agents: agents.filter((a) => a.domain === "master" || a.id === "infra-agent" || a.server === me.address).map((a) => ({ id: a.id, name: a.name, domain: a.domain })),
      checks: serverChecks(checks),
      stackChecks: stackChecks(checks),
      stackIncidents: stackIncidents(me.address, incidents),
      causes: causesFor(me.address, checks, incidents),
      nics: Object.entries((me.watch_nics || {}) as Json).map(([n, v]) => ({ name: n, up: (v as Json).carrier ?? null, flaps: (v as Json).carrier_changes ?? null })),
      checkedAt: me.watched_at ? iso(me.watched_at) : undefined,
    });
  }
  for (const r of sv.servers || []) {
    const address: string = r.address || r.name;
    const infraId = `infra-agent-${address.replace(/\./g, "-")}`;
    const checks = readingsOf(infraId);
    const causes = causesFor(address, checks, incidents);
    const baseline: Json = r.nics || {};
    const nics = Object.entries((r.watch_nics || {}) as Json).map(([n, v]) => ({ name: n, up: (v as Json).carrier ?? null, flaps: (v as Json).carrier_changes ?? null }));
    for (const n of nics)
      if (n.up === false && baseline[n.name]?.carrier === true) causes.unshift({ what: `Network port ${n.name} has no link`, detail: "It had a link when the server was found. A cable may be out or the port may be down." });
    const links = Object.entries((r.links || {}) as Json).map(([peer, v]) => ({ peer, loss: Number((v as Json).loss ?? 0), rttMs: (v as Json).rtt_ms ?? null }));
    for (const l of links) if (l.loss >= 34) causes.unshift({ what: `Link to ${l.peer} is losing packets`, detail: `${l.loss}% of pings to ${l.peer} were lost.` });
    const down = r.connected && r.reachable === false;
    if (down)
      causes.unshift({
        what: "Server unreachable",
        detail: (r.watch_error ? String(r.watch_error) : "TOSSI Agents cannot reach it over SSH.") + (r.down_since ? ` Down for ${minsAgo(r.down_since, now)}.` : ""),
        at: r.down_since ? iso(r.down_since) : undefined,
      });
    else if (r.discovery_error) causes.push({ what: "Could not read what runs there", detail: String(r.discovery_error) });
    out.push({
      id: address,
      key: r.name,
      name: address,
      address,
      role: "Managed server",
      state: !r.connected ? "not-connected" : down ? "offline" : "online",
      platform: platformOf(r),
      ...hostFacts(r),
      stacks: stacksOf(r),
      agents: (r.agents || []).map((id: string) => ({ id, name: agentName(id), domain: domainOf(id) })),
      checks: serverChecks(checks),
      stackChecks: stackChecks(checks),
      stackIncidents: stackIncidents(address, incidents),
      causes,
      links,
      nics,
      downSince: r.down_since ? iso(r.down_since) : undefined,
      // a server not connected says why (operator 2026-12-02: .62 accepts SSH keys only and the page said only "not connected")
      connectWhy: !r.connected && r.key_install?.state === "error" ? String(r.key_install.error || "") || undefined : undefined,
      checkedAt: r.watched_at ? iso(r.watched_at) : undefined,
      rttMs: r.rtt_ms ?? null,
    });
  }
  for (const m of sv.scan?.machines || []) {
    if (m.managed || m.self) continue;
    out.push({ id: m.name, name: m.name, address: m.name, role: m.os || "Found on the LAN", state: "available", stacks: [] });
  }
  return out;
}

function scanOf(sc: Json): LanScan {
  const at = (t: unknown) => (typeof t === "number" && t > 0 ? iso(t) : undefined);
  return {
    pending: !!sc.pending,
    askedAt: at(sc.asked_at),
    startedAt: at(sc.started_at),
    scannedAt: at(sc.scanned_at),
    tookS: typeof sc.took_s === "number" ? sc.took_s : undefined,
    error: sc.error ? String(sc.error) : undefined,
    found: Array.isArray(sc.machines) ? sc.machines.length : 0,
    networks: (Array.isArray(sc.networks) ? sc.networks : []).map((n: Json) => ({ cidr: String(n.cidr || n.ip || ""), iface: String(n.iface || ""), kind: String(n.kind || "") })),
    machines: (Array.isArray(sc.machines) ? sc.machines : []).map((m: Json) => ({ address: String(m.name || ""), os: String(m.os || ""), managed: m.managed ? String(m.managed) : null, self: !!m.self })),
    notShown: sc.not_shown && typeof sc.not_shown === "object" ? (sc.not_shown as Record<string, number>) : {},
  };
}

function networkOf(sv: Json): { name: string; detail: string } | null {
  const n = (sv.scan?.networks || [])[0];
  if (!n) return null;
  return { name: String(n.cidr || n.network || n.ip || "LAN"), detail: [n.iface, n.kind].filter(Boolean).join(" · ") };
}

// The change list gives no window: a change's own record does (plan.expires_at), the time its plan holds until. It is
// read once for each change that waits for an admin or for its executor (a plan's window does not move) and kept while
// the page is open.
const windows = new Map<string, number | null>();
const windowKey = (c: Json) => `${c.id}|${c.state ?? ""}|${c.needs ?? ""}`;
async function windowsOf(list: unknown): Promise<Map<string, number | null>> {
  const waiting = (Array.isArray(list) ? list : []).filter(
    (c: Json) =>
      c && c.id && !windows.has(windowKey(c)) && ["awaiting-approval", "planned"].includes(changeStatus(String(c.state || ""), c.needs ? String(c.needs) : "")),
  );
  await Promise.all(
    waiting.map(async (c: Json) => {
      try {
        const r = await get(`change-records/${encodeURIComponent(String(c.id))}`);
        const t = (r?.record ?? r)?.plan?.expires_at;
        windows.set(windowKey(c), typeof t === "number" ? t : null);
      } catch {
        // not read: asked again at the next read, and the change reads as the list has it meanwhile
      }
    }),
  );
  return windows;
}

// The journal (changes) and the change list (change-records) are lists an agents build may not have: it answers 404, and
// they are empty. Any other failure while the rest of TOSSI Agents answers is "not read", never "none": the last list
// read stays, marked unread with why and when it last came, so a change waiting for approval or paused part-way does not
// drop out of sight (here, on the sidebar, on the Overview) and an empty journal never reads as nothing done.
const lastPart = new Map<string, { j: Json; at: number }>();
/** one learned fix as the NMS shows it: what it fixes in its cause's own words (up to its first detail), its steps,
 *  where, how often it was reused and with what success */
function learnedOf(x: Json): LearnedFix {
  const cause = String(x.cause || x.fault || "");
  const at = cause.search(/ \(|; |: /);
  const iso = (t: unknown) => (typeof t === "number" && t > 0 ? new Date(t * 1000).toISOString() : "");
  return {
    id: String(x.id || x.fault || ""),
    fault: (at >= 12 ? cause.slice(0, at) : cause) || String(x.fault || ""),
    fix: (Array.isArray(x.fix) ? x.fix : [x.fix]).filter(Boolean).map(String).join(" → "),
    stack: x.server ? String(x.server).replace(/-/g, ".") : String(x.agent || ""),
    uses: Number(x.uses || 0),
    success: Number(x.success || 0),
    lastVerified: iso(x.last_ok),
    firstLearned: iso(x.first),
    learnedFrom: "",
  };
}

async function part(path: string): Promise<{ j: Json; unread?: PartUnread }> {
  try {
    const j = await get(path);
    lastPart.set(path, { j, at: Date.now() });
    return { j };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (/:\s*404$/.test(why)) return { j: { changes: [] } };
    const last = lastPart.get(path);
    return { j: last?.j ?? { changes: [] }, unread: { why, since: last ? new Date(last.at).toISOString() : undefined } };
  }
}

export async function fetchLiveSnapshot(): Promise<AgentsSnapshot> {
  const [problems, status, kpis, journalPart, recordsPart, learnedPart] = await Promise.all([get("problems"), get("status"), get("kpis"), part("changes"), part("change-records"), part("learned")]);
  const journal = journalPart.j;
  const records = recordsPart.j;
  // these two need the agents' operator token, which the NMS adds when it has one
  const [servers, fleet, factsRes, closes] = await Promise.all([
    get("servers").catch(() => null),
    get("fleet").catch(() => null),
    get("facts").catch(() => null),
    windowsOf(records.changes),
  ]);
  const facts: Json | null = factsRes?.facts ?? null;

  // the agents' own rating of a problem when they found it ("detected", severity "major"), by check, the latest
  const rated: Record<string, string> = {};
  for (const a of [...((status.activity || []) as Json[])].sort((x, y) => Number(x.ts) - Number(y.ts))) if (a.root && a.severity) rated[String(a.root)] = String(a.severity);
  const incidents: Incident[] = (problems.problems || []).filter((p: Json) => !p.noise).map((p: Json) => incident(p, rated));
  // what they set aside as noise stays out of the incidents (and every count built on them), but is not dropped: the
  // Incidents page lists it on its own, so an operator sees what was set aside, an open one waiting for them included
  const noise: Incident[] = (problems.problems || []).filter((p: Json) => p.noise).map((p: Json) => ({ ...incident(p, rated), noise: true }));
  const approvals: Json[] = status.approvals || [];
  const kpiAgents: Json = kpis.kpis || {};

  const ids = Array.from(new Set(["master", ...Object.keys(kpiAgents)]));
  const day = Date.now() - 86_400_000;
  const now = Date.now() / 1000;
  const fleetInst: Json = fleet?.instances || {};
  const host: Json | null = servers?.tossi_anaf_server || null;
  const hostAddr: string = host?.address || "";

  // where each agent works: the fleet when it is readable, else where its incidents happened
  const placed: Record<string, { address: string; stack: string }> = {};
  for (const p of problems.problems || []) {
    const w = p.where || {};
    if (p.agent && w.address && !placed[p.agent]) placed[p.agent] = { address: w.address, stack: stackName(w.stack_label || w.stack) };
  }
  const placeOf = (id: string): { address: string; stack: string } => {
    const f = fleetInst[id];
    if (f) {
      // the fleet names a server by its key ("10-10-1-111"), the listing by its address
      const key = String(f.server || "");
      const srv = (servers?.servers || []).find((x: Json) => x.name === key || x.address === idAddr(key));
      const onHost = !!host && (key === host.name || idAddr(key) === hostAddr);
      return { address: srv?.address || (onHost ? hostAddr : /^\d+(-\d+){3}$/.test(key) ? idAddr(key) : key), stack: stackName(f.stack) };
    }
    if (id.startsWith("infra-agent-")) return { address: addrOf(id), stack: "" };
    // the master, the host infra agent and the TOSSI RAN layer agents (the platform's ran-services) run on the TOSSI host
    if (id === "infra-agent" || domainOf(id) === "master" || id.startsWith("ran-")) return { address: hostAddr, stack: "" };
    return placed[id] || { address: "", stack: "" };
  };

  // the NF instances an agent watches: what its facts are about (a CU/DU agent's facts end in ":<deployment>")
  const instancesOf = (id: string): string[] =>
    Array.from(
      new Set(
        ((facts?.[id]?.facts || []) as Json[])
          .map((f) => String(f?.id || ""))
          .filter((x) => /^(cu|du)-[a-z0-9-]+:/.test(x))
          .map((x) => x.slice(x.indexOf(":") + 1))
          .filter(Boolean),
      ),
    ).sort();

  const readingsOf = (id: string): KpiReading[] =>
    Object.entries((kpiAgents[id]?.kpis || {}) as Json).map(([k, r]) => ({
      name: humanize(k),
      value: typeof (r as Json).value === "number" ? (r as Json).value : null,
      healthy: typeof (r as Json).healthy === "boolean" ? (r as Json).healthy : null,
      detail: String((r as Json).detail || ""),
    }));

  for (const [id, v] of Object.entries(kpiAgents)) if ((v as Json)?.title) TITLES.set(id, String((v as Json).title));
  const agents: Agent[] = ids.map((id) => {
    const name = agentName(id);
    const mine = incidents.filter((i) => i.agent === name);
    const waiting = approvals.some((a) => a.agent === id);
    const checks = readingsOf(id);
    const ts = kpiAgents[id]?.ts as number | undefined;
    const silent = ts !== undefined && now - ts > SILENT_S;
    const place = placeOf(id);
    const where = id === "master" || id === "infra-agent" ? place.address || "TOSSI host" : [place.address, place.stack].filter(Boolean).join(" / ");
    return {
      id,
      name,
      domain: domainOf(id),
      role: String(kpiAgents[id]?.role || "") || ROLE[domainOf(id) === "infra" ? "infra" : roleOf(id)] || (checks.length ? `Reports ${checks.length} live readings.` : "Coordinates the other agents."),
      target: where || "—",
      server: place.address || undefined,
      stack: place.stack || undefined,
      state: silent ? "unreachable" : waiting ? "needs-you" : mine.some((i) => i.status === "fixing" && !i.parked) ? "working" : "watching",
      // what it fixed: an incident that cleared by itself is not a fix
      fixes24h: mine.filter((i) => i.fixedBy && i.resolvedAt && new Date(i.resolvedAt).getTime() > day).length,
      watches: checks.slice(0, 6).map((c) => c.name),
      skills: [],
      checks,
      lastSeen: ts ? iso(ts) : undefined,
      openIncidents: mine.filter((i) => i.status !== "fixed").length,
      instances: instancesOf(id),
    };
  });

  // where each agent sits: the nearest parent it reports that runs, else the agent that takes it under it (the RAN
  // supervisor takes the CU and DU agents); the master has none
  const running = new Set(agents.map((a) => a.id));
  for (const a of agents) {
    if (a.id === "master") continue;
    const ups: string[] = Array.isArray(kpiAgents[a.id]?.parents) ? kpiAgents[a.id].parents.map(String) : [];
    a.parent = ups.find((p) => running.has(p)) ?? agents.find((b) => (kpiAgents[b.id]?.adopts || []).includes(a.id))?.id;
  }

  const ORDER = ["tossicore-cp-agent", "tossicore-upf-agent", "ran-layers-agent", "cu-agent", "du-agent"];
  const order = (id: string) => (ORDER.indexOf(roleOf(id)) === -1 ? 9 : ORDER.indexOf(roleOf(id)));
  const kpiGroups: KpiGroup[] = Object.entries(kpiAgents).sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b)).map(([id, v]) => ({
    agent: id,
    title: agentName(id),
    domain: domainOf(id),
    readings: Object.entries((v as Json).kpis || {}).map(([k, r]) => ({
      name: humanize(k),
      value: typeof (r as Json).value === "number" ? (r as Json).value : null,
      healthy: typeof (r as Json).healthy === "boolean" ? (r as Json).healthy : null,
      detail: String((r as Json).detail || ""),
    })),
  }));

  // a journal entry's fault is the check of the incident it worked on ("fact:host-neighbor-n3")
  const byRoot = new Map(incidents.filter((i) => i.root).map((i) => [i.root as string, i] as const));
  const journalEntries: JournalEntry[] = (journal.changes || []).map((j: Json) => {
    const detail = say(j.detail || "");
    // the journal has no result field: a step that failed or was refused says so in the detail ("UPF started:
    // failed", "-> refused: …"), one that found nothing to change ends "(no-op)"
    const failed = j.ok === false || /\b(failed|refused|error)\b/i.test(detail);
    const fault = String(j.fault || "").replace(/^fact:/, "");
    const by = String(j.by || "");
    const user = by === "operator";
    return {
      id: j.id ? String(j.id) : undefined,
      at: iso(j.ts),
      actor: user ? "operator" : agentName(by),
      actorKind: user ? "user" : "agent",
      action: [j.action, j.detail].filter(Boolean).join(": "),
      // where: its target, else the parts it touched (host, upf)
      target: j.target || (Array.isArray(j.touches) ? j.touches.join(" · ") : ""),
      result: failed ? "failed" : "ok",
      key: j.action ? String(j.action) : undefined,
      detail,
      noop: !failed && isNoop(detail),
      partly: failed && /->\s*ok\b/i.test(detail),
      fault: fault || undefined,
      faultText: fault ? titleOfRoot(fault) ?? words(fault.replace(/:/g, " ")) : undefined,
      incidentId: fault ? byRoot.get(fault)?.id : undefined,
      touches: Array.isArray(j.touches) ? j.touches.map(String) : [],
      server: by && !user ? placeOf(by).address || undefined : undefined,
      undo: j.undo == null || j.undo === "" ? null : typeof j.undo === "string" ? say(j.undo) : JSON.stringify(j.undo),
      args: j.args && typeof j.args === "object" && Object.keys(j.args).length ? JSON.stringify(j.args) : undefined,
    };
  });

  const needsYou: NeedsYou[] = approvals.map((a) => ({
    id: String(a.id),
    kind: "approval",
    title: String(a.request || a.action),
    detail: `${agentName(a.agent)}${a.detail ? `: ${say(a.detail)}` : ""}`,
    at: iso(a.created ?? a.ts),
    href: "/agents/changes#approvals",
  }));
  // the agents' requests for an admin's decision: waiting (approvals), then decided (approved, declined, or expired
  // with nobody answering)
  const requests: ApprovalRequest[] = [
    ...approvals.map((a) => ({
      id: String(a.id),
      agent: agentName(String(a.agent || "")),
      action: String(a.action || ""),
      request: say(a.request || a.action || ""),
      at: iso(a.created ?? a.proposed_at ?? a.ts),
      agentId: String(a.agent || ""),
      args: a.args && typeof a.args === "object" ? (a.args as Record<string, unknown>) : {},
      ask: String(a.request || ""),
      needs: Array.isArray(a.needs) ? a.needs.map(String) : [],
      detail: say(a.detail || ""),
      confirm: String(a.confirm || ""),
    })),
    ...((status.approval_decisions || []) as Json[]).map((d) => ({
      id: String(d.id),
      agent: agentName(String(d.agent || "")),
      action: String(d.action || ""),
      request: say(d.request || d.action || ""),
      at: iso(d.proposed_at ?? d.ts),
      decision: String(d.decision || ""),
      by: String(d.declared_by || d.by || ""),
      reason: say(d.reason || ""),
      decidedAt: iso(d.ts),
    })),
  ];
  // how long a request waits: the agents say it when one expires ("not decided within 15 min")
  const windowMin = Number(requests.map((r) => r.reason?.match(/within (\d+) min/)?.[1]).find(Boolean)) || null;
  const rp: Json | null = status.repairs && typeof status.repairs === "object" ? status.repairs : null;
  const policy: AgentsPolicy | null = rp
    ? {
        maxRepairs: typeof rp.max === "number" ? rp.max : null,
        settleS: typeof rp.settle_s === "number" ? rp.settle_s : null,
        running: Array.isArray(rp.running) ? rp.running.length : 0,
        settling: Array.isArray(rp.settling) ? rp.settling.length : 0,
        windowMin,
      }
    : null;

  const sites: Site[] = servers ? sitesFromListing(servers, agents, incidents, readingsOf, now) : sitesFromFacts(facts, agents, incidents, kpiAgents, readingsOf, now);

  return {
    models: null,
    agents,
    incidents,
    noise,
    changes: (records.changes || []).map((c: Json) => change(c, hostAddr, closes.get(windowKey(c)) ?? null)),
    needsYou,
    sites,
    serversFull: !!servers,
    ranBridge:
      status.ran_bridge && typeof status.ran_bridge === "object" && status.ran_bridge.url
        ? { answering: status.ran_bridge.answering === true, watching: status.ran_bridge.watching === true, at: Number(status.ran_bridge.at || 0) }
        : null,
    gnb: status.gnb
      ? {
          count: Number(status.gnb.count || 0),
          source: String(status.gnb.source || ""),
          list: (status.gnb.gnbs || []).map((g: Json) => ({
            name: String(g.name || g.ran || g.addr || "gNodeB"),
            addr: g.addr ? String(g.addr) : undefined,
            since: typeof g.since === "number" ? g.since : undefined,
            tac: g.tac != null && g.tac !== "" ? String(g.tac) : undefined,
          })),
        }
      : null,
    serverKey: servers?.key_line ? { line: String(servers.key_line), howto: String(servers.howto || "") } : null,
    network: servers ? networkOf(servers) : null,
    scan: servers?.scan ? scanOf(servers.scan) : null,
    journal: journalEntries,
    approvals: requests,
    policy,
    // the fixes the agents verified and reuse (/api/v1/agents/learned); not read = "not listed", never "none kept"
    learned: Array.isArray(learnedPart.j?.learned) ? (learnedPart.j.learned as Json[]).map(learnedOf) : [],
    learnedListed: Array.isArray(learnedPart.j?.learned),
    changesUnread: recordsPart.unread,
    journalUnread: journalPart.unread,
    kpis: [],
    kpiGroups,
    coreNfs: [],
    ran: { cells: [] },
  };
}

// The one change the NMS makes on the agents: which stacks they watch on a
// server, and asking for a LAN scan or a fresh look (admins only, through the
// NMS backend, which needs the agents operator token).
// a read of TOSSI Agents' master API (through the NMS)
export const agentsGet = (path: string): Promise<Json> => get(path);

// an admin's action sent to TOSSI Agents (the NMS adds the agents' operator token): the agents' own answer, or
// {ok: false, error} saying why it did not get there
export async function agentsPost(path: string, body: Json): Promise<Json> {
  try {
    const res = await fetch(`/api/agents/api/v1/agents/${path}`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j: Json = await res.json().catch(() => ({}));
    if (!res.ok && j.ok !== false) return { ...j, ok: false, error: String(j.error || j.why || `HTTP ${res.status}`) };
    return j;
  } catch {
    return { ok: false, error: "TOSSI Agents could not be reached." };
  }
}

// add, connect, remove and the stacks watched: the NMS keeps the servers, so these work with no TOSSI Agent running
// (operator 2026-12-06); a LAN search, looking again and hiding a machine are the agents' own work and go to them
const NMS_OPS = new Set(["add", "connect", "remove", "stacks"]);
export async function serverOp(body: Json): Promise<{ ok: boolean; text: string }> {
  const nms = NMS_OPS.has(String(body.op)) && !body.self;
  try {
    const res = await fetch(nms ? "/api/servers" : "/api/agents/api/v1/agents/servers", {
      method: "POST",
      headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j: Json = await res.json().catch(() => ({}));
    if (!res.ok || j.ok === false) return { ok: false, text: String(j.error || `failed (${res.status})`) };
    return { ok: true, text: String(j.note || "Done.") };
  } catch {
    return { ok: false, text: nms ? "The NMS could not be reached." : "TOSSI Agents could not be reached." };
  }
}

// the servers the NMS keeps (its own database): shown even when no TOSSI Agent answers
export type NmsServer = {
  name: string; address: string; user: string; port: number; site?: string; watch_stacks: string[] | null;
  connected: boolean; connected_at?: string; added_at?: string; problem?: string;
};
export async function getNmsServers(): Promise<NmsServer[]> {
  const res = await fetch("/api/servers", { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`servers: ${res.status}`);
  return ((await res.json()).servers ?? []) as NmsServer[];
}
