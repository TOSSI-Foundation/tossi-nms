// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { titleOfRoot } from "@/utils/agents/live";

export const AGENTS: Record<string, string> = {
  "master-agent": "Master agent",
  "infra-agent": "Infrastructure agent",
  "tossicore-cp-agent": "Core control-plane agent",
  "tossicore-upf-agent": "Core user-plane agent",
  "ran-layers-agent": "RAN layers agent",
  "ran-deploy-agent": "RAN deploy agent",
  "smo-ops-agent": "SMO ops agent",
};
export const agentName = (n: string) => AGENTS[n] ?? (n || "Unknown");

export const REFUSED: Record<string, string> = {
  mtls: "It showed no valid certificate.",
  dpop: "The call was not signed with the agent's own key, or the signature was too old.",
  jwt: "Keycloak did not confirm its token.",
  fabric: "The ledger did not confirm its identity, for example because the agent is blocked.",
  binding: "Its certificate and its token belong to different agents.",
  action: "The call did not say what kind of tool it is for.",
  params: "The content of the call could not be read.",
  opa: "It may not use this kind of tool, or its permission has ended.",
  routing: "AIF has no address for this tool.",
};

export type Tone = "" | "ok" | "warn" | "bad";
export type LogRow = {
  at: string; to?: string; kind: string; text: string; tone: Tone; times: number;
  tool?: string; asks?: string; changes?: boolean; aif?: boolean; answer?: "ok" | "failed" | "refused";
};
export type LogRun = { key: string; who: string; from: string; to: string; why: string; rows: LogRow[] };

export const TEST = "aif-check";
const GAP_MS = 180_000;
const MAX = 420;
const cut = (s: string) => (s.length > MAX ? `${s.slice(0, MAX).replace(/\s+\S*$/, "")}…` : s);
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const FAULT: Record<string, string> = {
  "bess-drops": "The UPF drops packets",
  "pods-not-unhealthy": "A pod is unhealthy",
  "routectl-connected": "The UPF's route service lost its connection",
  "restart:bessd": "The UPF's packet engine restarted",
  "upf-route-to-gnb": "The UPF has no route to the gNB",
  "upf-has-smf-sessions": "The UPF has no sessions from the SMF",
};

export function faultText(id: string) {
  const root = id.replace(/^(fact|episode):/, "");
  return FAULT[root] ?? titleOfRoot(root) ?? cap(root.replace(/[-_:]/g, " ").replace(/\b(amf|smf|upf|nrf|bess|n[236]|ues?|gnb|cu|du|sbi|nfs?|nic|nat)\b/g, (w) => w.toUpperCase()));
}

const args = (a: unknown): string =>
  Array.isArray(a) ? a.join(", ") : a && typeof a === "object" ? Object.entries(a).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(", ") : "";
const pyArgs = (s: string) => s.replace(/^\{|\}$/g, "").replace(/'([\w-]+)': /g, "$1: ").replace(/: '((?:[^'\\]|\\.)*)'/g, ": $1");

const KIND: Record<string, string> = {
  CAUSAL: "Problem", DETECTED: "Problem", NOVEL: "Unusual", DIAGNOSE: "Thinks", "DIAGNOSE:LLM": "Thinks", "LLM:RCA": "Thinks", INVESTIGATE: "Looks", REMEDIATE: "Repair", EXECUTE: "Repair",
  "AUTO-HEAL": "Checked", VERIFY: "Checked", GATE: "Waits", GUARD: "Waits", "SELF-MONITOR": "Decides", ESCALATE: "Needs you", LEARN: "Learned", CASES: "Learned", INTENT: "Asked",
  JUDGE: "Overall", "CROSS-DOMAIN": "Hands over", GATEWAY: "Refused", ERROR: "Error",
};
const TONE: Record<string, Tone> = { "AUTO-HEAL": "ok", LEARN: "ok", ESCALATE: "warn", GATEWAY: "bad", ERROR: "bad" };

type Told = Partial<LogRow> & { why?: string };

function told(who: string, line: string): Told | null {
  const m = line.match(/^\[([A-Z][A-Z:_-]*)\] (.*)$/);
  if (!m) return { kind: "Error", tone: "bad", text: line };
  const [, tag] = m;
  const said = m[2].startsWith(who) ? m[2].slice(who.length).replace(/^:?\s+/, "") : m[2];
  const row = { kind: KIND[tag] ?? cap(tag.toLowerCase()), tone: TONE[tag] ?? ("" as Tone), text: said };
  let x: RegExpMatchArray | null;
  if (/did not complete this cycle|^VERDICT |resolved=\w+ escalate=\w+ — not acting|bound to the instance|stored as WORKED/.test(said)) return null;
  if (/unavailable|LLM slot|not a JSON object|no model answered/.test(said)) return { ...row, kind: "Thinks", tone: "warn", text: "The language model did not answer in time. The agent goes on without it." };
  if (tag === "LLM:RCA") return { ...row, text: "Asks the language model about signals that fit no known problem" };
  if (tag === "CAUSAL") {
    const roots = Array.from(said.matchAll(/ROOT (\S+)(?: \([^)]*\))? \(owner ([a-z]+)/g));
    const mine = roots.filter((r) => who.includes(r[2]) || (who === "ran-layers-agent" && /^(cu|du|ran)$/.test(r[2])));
    if (!roots.length) return row;
    const list = (mine.length ? mine : roots).map((r) => faultText(r[1])).join("; ");
    return { ...row, text: mine.length ? list : `${list}. Another agent takes care of it.`, why: list };
  }
  if ((x = said.match(/^root (\S+) -> conf ([\d.]+) \| (.*)$/))) return { ...row, text: `${x[3]} (${Math.round(Number(x[2]) * 100)}% sure)`, why: faultText(x[1]) };
  if (/^root \S+ -> REJECTED/.test(said)) return { ...row, text: "Its explanation did not fit the facts, so it is not used" };
  if ((x = said.match(/^(?:react \d+: )?(\S+) (\{.*?\}) -> ok=(True|False): (.*)$/))) return { kind: "Tool", tool: x[1], asks: pyArgs(x[2]), answer: x[3] === "True" ? "ok" : "failed", text: x[4], tone: "" };
  if ((x = said.match(/^(\S+): cause MEASURED/))) return { ...row, text: "The cause is measured, so it decides at once", why: faultText(x[1]) };
  if ((x = said.match(/^(\S+?):? (?:waiting — \S+ )?is a consequence of (?:\[')?([^\s'\]]+).*?owner (?:\[')?(\w+)/))) return { ...row, kind: "Hands over", text: `Comes from another problem: ${faultText(x[2])}. The agent for ${x[3]} takes care of it.`, why: faultText(x[1]) };
  if ((x = said.match(/^VERIFIED resolved: (\S+) cleared/))) return { ...row, text: `Repaired and checked again: "${faultText(x[1])}" is gone` };
  if ((x = said.match(/^LEARNED fix for \S+: \[(.*?)\]/))) return { ...row, text: `Keeps this fix for the next time: ${x[1].replace(/'/g, "")}` };
  if (/its notebook is from before/.test(said)) return { ...row, text: "Starts fresh, its notes are from before the last update" };
  if ((x = said.match(/^(INC-\d+) (\S+): \w+ — (.*)$/))) return { ...row, text: `${x[3]} (${x[1]})`, why: faultText(x[2]) };
  if ((x = said.match(/^(\S+): cleared after round (\d+)/))) return { ...row, kind: "Result", tone: "ok", text: `Went away during round ${x[2]}, so it stops`, why: faultText(x[1]) };
  if ((x = said.match(/^OVERALL=(ok|unknown|fail)(?:\[(\S+?)->(\S+?)\])?/))) {
    const bad = Array.from(said.matchAll(/ \| ([\w-]+)=fail/g)).map((f) => f[1].replace(/-/g, " "));
    return { ...row, tone: x[1] === "ok" ? "ok" : "", text: x[1] === "ok" ? "Everything it checks works" : x[1] === "unknown" ? "Not known yet" : `Not in order: ${bad.join(", ") || "the platform"}. First cause: ${faultText(x[2] ?? "")}, for the ${agentName(x[3] ?? "")}.` };
  }
  if ((x = said.match(/^check:\d+ (\S+) (\{.*\}) -> (.*)$/))) return { kind: "Tool", tool: x[1], asks: pyArgs(x[2]), answer: x[3] === "ok" ? "ok" : "failed", text: x[3] === "ok" ? "" : x[3], tone: "" };
  if ((x = said.match(/^(\S+) FINISHED (\w+) in ([\d.]+)s: (.*?)(?: \| .*)?$/)))
    return { ...row, kind: "Result", tone: x[2] === "PROVEN" ? "ok" : "", text: `${cap(x[4])} (${x[2].toLowerCase()}, after ${Math.round(Number(x[3]))} s)`, why: faultText(x[1]) };
  if ((x = said.match(/^\S+ round (\d+): (\w+) \((?:H\d+ )?(.*?)\) \| /))) return { ...row, kind: "Finding", text: `Round ${x[1]}, ${x[2]}: ${x[3]}…` };
  if ((x = said.match(/^proof review: (\d+) citation/))) return { ...row, text: `Checks its own proof: ${x[1]} of its quotes do not hold` };
  if ((x = said.match(/^react \d+: (\S+) expected to clear \[.*?\] because (.*)$/))) return { ...row, text: `Chooses ${x[1]}: ${x[2]}` };
  if ((x = said.match(/^react \d+: (.*)$/))) return { ...row, text: x[1] };
  if ((x = said.match(/^(\S+): cause measured by perception/))) return { ...row, text: "The cause is measured, so no language model is needed", why: faultText(x[1]) };
  if ((x = said.match(/^(\S+): (?:noticed, not investigated: |waiting — )(.*?)(?: — no model time.*)?$/))) return { ...row, kind: "Waits", text: cap(x[2]), why: faultText(x[1]) };
  if ((x = said.match(/^DETECTED (\S+) \(conf=([\d.]+)\)/))) return { ...row, text: `Starts to repair it by itself (${Math.round(Number(x[2]) * 100)}% sure)`, why: faultText(x[1]) };
  if ((x = said.match(/^(\S+): not acting yet — /))) return { ...row, kind: "Waits", text: "Does not act yet, its investigation is still running", why: faultText(x[1]) };
  if ((x = said.match(/^(\S+) — not acting(?: now)?: (.*?)(?: — perceived and diagnosed.*)?$/))) return { ...row, text: `Does not act: ${x[2]}`, why: faultText(x[1]) };
  if ((x = said.match(/^\S+ read as \[(\w+)\] (.*) — \d+ change/))) return { ...row, text: x[2], why: `Asked by a person: ${x[2]}` };
  if (tag === "COPILOT") {
    if ((x = said.match(/^asked: (.*)$/))) return { ...row, kind: "Asked", text: x[1], why: `Asked on Copilot: ${x[1]}` };
    if ((x = said.match(/^(?:read|fix) (\S+) (\{.*?\}) -> (ok|failed)(?:: (.*))?$/)))
      return { kind: "Tool", tool: x[1], asks: args(json(x[2])), answer: x[3] as "ok" | "failed", text: x[4] ?? "", tone: x[3] === "ok" ? "" : "bad" };
    return { ...row, kind: "Result", tone: said.startsWith("answered") ? "ok" : "warn", text: cap(said) };
  }
  if ((x = said.match(/^DISCOVERED (\S+)/))) return { ...row, text: "Something unusual that fits no known problem", why: faultText(x[1]) };
  return row;
}

function called(r: Record<string, unknown>): Told {
  const refused = r.decision !== "allow";
  const check = r.tool === "aif-check";
  return {
    kind: check ? "Test" : "Tool", tool: check ? undefined : String(r.tool ?? ""), asks: [args(r.args), r.resource].filter(Boolean).join(", on "), changes: r.destructive === true,
    aif: r.aif === "allow", answer: refused ? "refused" : undefined, tone: refused ? "bad" : "",
    text: [check && agentName(String(r.principal)), refused && r.reason].filter(Boolean).join(": "), why: r.fault_id ? faultText(String(r.fault_id)) : undefined,
  };
}

const json = (s: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

export function runsOf(text: string): LogRun[] {
  const runs: LogRun[] = [], open: Record<string, LogRun> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^(\S+Z) (\S+) (.*)$/);
    if (!m) continue;
    const [, at, src, rest] = m;
    const j = src === "toolgateway" || src === "aif" ? json(rest) : null;
    const who = j?.tool === "aif-check" ? TEST : src === "toolgateway" ? String(j?.principal ?? "") : src === "aif" ? String(j?.agent ?? "") : src;
    const got: Told | null = src === "toolgateway" ? j && called(j)
      : src === "aif" ? j && { kind: "Tool", tool: "", answer: "refused", tone: "bad", text: `AIF refused the call: ${REFUSED[String(j.failed)] ?? j.failed}` }
        : told(who, rest);
    if (!got || !who) continue;
    let run = open[who];
    if (!run || Date.parse(at) - Date.parse(run.to) > GAP_MS || got.kind === "Asked") runs.push((run = open[who] = { key: `${who} ${at}`, who, from: at, to: at, why: "", rows: [] }));
    run.to = at;
    if (got.why && (!run.why || got.kind === "Asked")) run.why = got.why;
    const { why: _why, ...rowOf } = got;
    const row: LogRow = { times: 1, tone: "", kind: "", ...rowOf, at, text: cut(got.text ?? "") };
    const same = row.kind === "Tool"
      ? src === who && run.rows.find((r) => r.tool === row.tool && r.aif !== undefined && !r.answer)
      : run.rows.find((r) => r.kind === row.kind && r.text === row.text && r.tool === row.tool);
    if (src === who && row.answer === "failed" && /refused by AIF|AIF refused/.test(row.text)) {
      const no = run.rows.findIndex((r) => r.tool === "" && r.answer === "refused");
      if (no >= 0) row.text = run.rows.splice(no, 1)[0].text;
      row.answer = "refused";
    }
    if (!same) run.rows.push(row);
    else if (row.kind === "Tool") Object.assign(same, { asks: row.asks, answer: row.answer, text: row.text, tone: row.tone });
    else same.times += 1;
  }
  return runs;
}

export const toolsIn = (run: LogRun) => run.rows.filter((r) => r.tool !== undefined && r.kind === "Tool");

const LEVEL: [RegExp, Tone][] = [[/\b(ERROR?|FATAL|PANI?C?)\b/, "bad"], [/\bWARN(ING)?\b/, "warn"]];

export function linesOf(text: string): LogRow[] {
  const out: LogRow[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^(\S+Z) (.*)$/);
    if (!m || !m[2].trim() || /TLS handshake failed .*\bEOF\b/.test(m[2])) continue;
    const row: LogRow = { at: m[1], kind: "", tone: "", times: 1, text: "" };
    const j = m[2].startsWith("{") ? json(m[2]) : null;
    const rec = j?.msg === "decision_record" ? json(String(j.record)) : null;
    const http = m[2].match(/"[A-Z]+ \/anaf\.([a-z_]+)\.[a-z_]+ HTTP\/[\d.]+" (\d+)/);
    if (rec || http) {
      const ok = rec ? rec.decision === "allow" : http![2] === "200";
      const who = agentName((rec ? String(rec.action).split(".")[1] ?? "" : http![1]).replace(/_/g, "-"));
      Object.assign(row, { kind: "Check", tone: ok ? "ok" : "bad", text: `${who}: ${ok ? "tool call allowed" : `tool call refused${rec ? `, ${REFUSED[String(rec.failed_check)] ?? rec.failed_check}` : ""}`}` });
    } else if (j) {
      if (/^pipeline_/.test(String(j.msg))) continue;
      const { msg, level, time: _time, ...more } = j;
      Object.assign(row, { tone: LEVEL.find(([re]) => re.test(String(level).toUpperCase()))?.[1] ?? "", text: [cap(String(msg ?? "")), args(more)].filter(Boolean).join(": ") });
    } else {
      const said = m[2].replace(/^\d{4}[-/]\d\d[-/]\d\d[ T][\d:.,]+ (?:UTC )?(?:[0-9a-f]{4} )?/, "").replace(/^(?:INFO|DEBU|DEBUG)\s+/, "");
      Object.assign(row, { tone: LEVEL.find(([re]) => re.test(said.slice(0, 80)))?.[1] ?? "", text: said });
    }
    row.text = cut(row.text);
    const last = out[out.length - 1];
    if (last && last.text === row.text) { last.times += 1; last.to = row.at; } else out.push(row);
  }
  return out;
}
