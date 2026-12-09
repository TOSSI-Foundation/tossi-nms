// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { Agent, AgentState, ChangeStatus, Domain, Incident, IncidentStatus, JournalEntry, PartUnread, Severity, Site } from "@/utils/agents/types";
import { SevBadge } from "./Severity";
import { Icon } from "./Icon";
import { Card, Pill, ago, stampZ, type Bar, type Tone } from "./ui";
import { State } from "./Summary";
import { known, asWords } from "@/utils/lookup";

// a pill's tone as a state's dot: green, amber, red, or grey for what is on its way or done with
const dotOf = (t: Tone): "ok" | "warn" | "danger" | "idle" => (t === "ok" ? "ok" : t === "danger" ? "danger" : t === "warn" || t === "rose" ? "warn" : "idle");

export const DOMAIN_LABEL: Record<Domain, string> = {
  master: "Coordination",
  core: "Core",
  ran: "RAN",
  infra: "Infrastructure",
  smo: "SMO",
};

// Each domain has its own shape: Core a hexagon, RAN a circle (a cell),
// Infrastructure a square (a server), Coordination a diamond (the hub), SMO a triangle (management above the network).
const SHAPE: Record<Domain, string> = {
  core: "M11 1.5h18L39 20 29 38.5H11L1 20Z",
  ran: "M20 1.5a18.5 18.5 0 1 1 0 37a18.5 18.5 0 1 1 0-37Z",
  infra: "M4.5 1.5h31a3 3 0 0 1 3 3v31a3 3 0 0 1-3 3h-31a3 3 0 0 1-3-3v-31a3 3 0 0 1 3-3Z",
  master: "M20 1 39 20 20 39 1 20Z",
  smo: "M20 2 38.5 37H1.5Z",
};

export function AgentGlyph({ domain, size = 40 }: { domain: Domain; size?: number }) {
  const I = domain === "core" ? Icon.core : domain === "ran" ? Icon.radio : domain === "infra" ? Icon.servers : Icon.coordinator;
  return (
    <span className={`t-agent-glyph t-glyph t-dom--${domain}`} style={{ width: size, height: size, flex: `0 0 ${size}px` }}>
      <svg className="t-glyph__shape" viewBox="0 0 40 40" aria-hidden>
        <path d={SHAPE[domain]} strokeWidth={size < 30 ? 3 : 2.2} />
        <path className="t-glyph__coat" d={SHAPE[domain]} stroke="none" />
      </svg>
      <span className="t-glyph__ico">
        <I size={Math.round(size * (domain === "master" ? 0.44 : 0.5))} width={size < 30 ? 2.1 : 1.8} />
      </span>
    </span>
  );
}

// "which agent": glyph + name; the glyph's shape tells the domain
export function AgentChip({ name, domain, showDomain = false }: { name: string; domain: Domain; showDomain?: boolean }) {
  return (
    <span className={`t-agentchip t-dom--${domain}`}>
      <AgentGlyph domain={domain} size={22} />
      {name}
      {showDomain && <span className="t-agentchip__dom">{`in ${DOMAIN_LABEL[domain]}`}</span>}
    </span>
  );
}


const INCIDENT: Record<IncidentStatus, { label: string; tone: Tone }> = {
  fixing: { label: "Fixing", tone: "info" },
  "needs-you": { label: "Awaiting operator", tone: "rose" },
  fixed: { label: "Fixed", tone: "ok" },
  failed: { label: "Not fixed", tone: "danger" },
};
// a closed incident the agents did not fix (the problem went away) reads "Cleared", never "Fixed"; an open one they
// parked (it does not affect the service, so nobody works on it) reads "Parked", never "Fixing"
const incidentLook = (status: IncidentStatus, cleared?: boolean, parked?: boolean) =>
  status === "fixed" && cleared ? { label: "Cleared", tone: "ok" as Tone } : parked && status !== "fixed" ? { label: "Parked", tone: "idle" as Tone } : INCIDENT[status];
/** an incident's state in its pill's words, for a page that names it in text (Find) */
export const incidentWord = (i: Pick<Incident, "status" | "cleared" | "parked">) => incidentLook(i.status, i.cleared, i.parked).label;
export function IncidentPill({ status, cleared, parked }: { status: IncidentStatus; cleared?: boolean; parked?: boolean }) {
  const s = incidentLook(status, cleared, parked);
  return <State tone={dotOf(s.tone)}>{s.label}</State>;
}

// X.733 severities, in the NMS's one severity style (SevBadge: the same colours as Alarms and TOSSI RAN); the title
// says why this incident has it, or what the severity means
export function SeverityTag({ severity, why }: { severity: Severity; why?: string }) {
  return (
    <span className="t-sevtag">
      <SevBadge s={severity} title={why} />
    </span>
  );
}

const CHANGE: Record<ChangeStatus, { label: string; tone: Tone; icon?: typeof Icon.clock }> = {
  "awaiting-approval": { label: "Waiting for approval", tone: "rose" },
  paused: { label: "Paused", tone: "rose" },
  expired: { label: "Expired", tone: "warn" },
  // approved, waiting for its executor: a clock, not the bolt of a change at work
  planned: { label: "Planned", tone: "info", icon: Icon.clock },
  running: { label: "Running", tone: "info" },
  done: { label: "Done", tone: "ok" },
  "rolled-back": { label: "Rolled back", tone: "warn" },
  refused: { label: "Refused", tone: "idle" },
  cancelled: { label: "Cancelled", tone: "idle" },
  replaced: { label: "Replaced", tone: "idle" },
};
/** what each change status means: the pill's title, and the key on the Changes page */
export const CHANGE_MEANS: Record<ChangeStatus, string> = {
  "awaiting-approval": "Waits for an admin.",
  paused:
    "Stopped part-way. Resume it, or cancel and roll back.",
  expired:
    "Not approved in time, so it will not run. Ask again on Intent.",
  planned: "Approved; runs soon.",
  running: "Applying, or checking it took effect.",
  done: "Applied, and its checks held.",
  "rolled-back": "Applied, but its checks failed, so it was undone.",
  refused: "TOSSI Agents refused it, or it failed.",
  cancelled: "Cancelled before it finished.",
  replaced: "A newer change took its place.",
};
/** a change's status in its pill's words, for a page that names it in text (Find) */
export const changeWord = (status: ChangeStatus) => known(CHANGE, status, (k) => ({ label: asWords(k), tone: "idle" as Tone })).label;
export function ChangePill({ status }: { status: ChangeStatus }) {
  const s = known(CHANGE, status, (k) => ({ label: asWords(k), tone: "idle" as Tone }));
  return (
    <span className="t-sevtag" title={CHANGE_MEANS[status]}>
      <State tone={dotOf(s.tone)}>{s.label}</State>
    </span>
  );
}

/** "12 min ago", with the date, time and zone on hover */
export function Ago({ at, now }: { at?: string; now?: number }) {
  if (!at) return <>—</>;
  return <span title={stampZ(at)}>{ago(at, now)}</span>;
}

/** A console's headline once TOSSI Agents stop answering: what it said last, as last known (its side line says they do
 *  not answer), never as the state now, as the RAN consoles read while TOSSI RAN does not answer */
export const lastKnownTitle = (title: string, live: boolean) =>
  live ? title : `Last known: ${/^[A-Z][a-z]/.test(title) ? `${title[0].toLowerCase()}${title.slice(1)}` : title}`;

// A journal action's key in words: "fix-upf-neighbor" is "Repaired UPF neighbour entries", or "Checked UPF neighbour
// entries" when it found nothing to change.
const VERB: Record<string, [ok: string, failed: string, noop: string]> = {
  fix: ["Repaired", "Could not repair", "Checked"],
  restart: ["Restarted", "Could not restart", "Restarted"],
  mount: ["Mounted", "Could not mount", "Checked"],
  provision: ["Provisioned", "Could not provision", "Checked"],
};
const OBJECT: Record<string, string> = {
  "upf-neighbor": "UPF neighbour entries",
  "upf-gateway-neighbor": "UPF gateway neighbour entries",
  "upf-l2-adjacency": "UPF layer-2 adjacency",
  "upf-subnet-route": "UPF subnet routes",
  "upf-xdp-queues": "UPF XDP queues",
  "upf-config": "UPF config",
  "n3-route": "N3 routes",
  kubelet: "kubelet (the Kubernetes node agent)",
  subscriber: "a SIM",
};
export function actionWords(key: string, how: { failed?: boolean; noop?: boolean } = {}): string {
  const [verb, ...rest] = key.split("-");
  const obj = rest.join("-");
  const v = VERB[verb];
  if (!v || !obj) return key ? key[0].toUpperCase() + key.slice(1).replace(/-/g, " ") : "—";
  const what = OBJECT[obj] ?? obj.replace(/-/g, " ").replace(/\b(upf|n3|n6|xdp|smf|amf|ip|nat|cu|du|pfcp)\b/gi, (w) => w.toUpperCase());
  return `${how.failed ? v[1] : how.noop ? v[2] : v[0]} ${what}`;
}

/** A restart interrupts what it restarts, so the journal marks it. An action that restarts something on the way says so
 *  in its detail ("upf-0 restarting so the pipeline rebuilds from it"). */
export const isRestart = (j: JournalEntry) => /^restart-/.test(j.key ?? "") || /\brestart(?:ed|ing)\b/i.test(j.detail ?? "");

export const agentByName = (agents: Agent[], name: string) => agents.find((a) => a.name === name);

/** a time span in the agents' words: "40 min", "38 h", "3 d" */
export const spanText = (ms: number) => {
  const m = ms / 60e3;
  return m < 90 ? `${Math.max(1, Math.round(m))} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};

/** how often the same problem happened, over the time since it first did: "21× in 38 h" */
export const occurrencesText = (i: Incident) => {
  const over = i.firstAt ? Date.parse(i.detectedAt) - Date.parse(i.firstAt) : NaN;
  return over > 0 ? `${i.occurrences ?? 1}× in ${spanText(over)}` : `${i.occurrences ?? 1}×`;
};

/** Above a page built on one of TOSSI Agents' lists when they answered without it: what shows is that list's last
 *  answer (`last` says what is missing since), or nothing when it has not come since the page opened (`none`) */
export function PartBanner({ u, what, last, none }: { u?: PartUnread; what: string; last: string; none: string }) {
  if (!u) return null;
  return (
    <div className="t-banner t-banner--warn" role="status" style={{ marginBottom: 16 }} title={u.since ? `Last answer: ${stampZ(u.since)}` : undefined}>
      <Icon.alert size={17} />
      <span>
        {u.since
          ? `No ${what} for ${ago(u.since).replace(/ ago$/, "")} (${u.why}). ${last}`
          : `No ${what} yet (${u.why}). ${none}`}
      </span>
    </div>
  );
}

// an agents page before its first answer from TOSSI Agents: reading, not yet "not connected"
export function AgentsReading({ bar = "navy" }: { bar?: Bar }) {
  return (
    <Card bar={bar}>
      <div className="t-card__body t-muted" role="status">
        Reading TOSSI Agents…
      </div>
    </Card>
  );
}

// the result of one check: a tick, a cross, or a dash while it has no reading
export function CheckMark({ healthy }: { healthy: boolean | null }) {
  if (healthy === true) return <Icon.check size={15} width={2.8} stroke="var(--ok-fg)" style={{ flex: "0 0 15px" }} />;
  if (healthy === false) return <Icon.x size={15} width={2.8} stroke="var(--danger-fg)" style={{ flex: "0 0 15px" }} />;
  return <span style={{ width: 15, flex: "0 0 15px", textAlign: "center", color: "var(--text-faint)", fontWeight: 600 }}>–</span>;
}

// ---- State as a plain fact --------------------------------------------------
// No badge and no icon: the real fact, in words, from the latest data. Problems
// read in amber or red; a fine state reads as quiet text.

const forHowLong = (iso?: string) => (iso ? ago(iso).replace(/ ago$/, "") : "");

export type HealthMarkState = "ok" | "warn" | "down" | "pending" | "available";

export function HealthMark({ state, site }: { state: HealthMarkState; site?: Site }) {
  const text =
    state === "ok"
      ? site?.rttMs
        ? `Up, SSH ${site.rttMs} ms`
        : "Up"
      : state === "warn"
        ? site?.causes?.[0]?.what ?? "Needs attention"
        : state === "down"
          ? site?.downSince
            ? `Down for ${forHowLong(site.downSince)}`
            : "Down"
          : state === "pending"
            ? "Not connected"
            : "Not managed";
  return <span className={`t-fact t-fact--${state}`}>{text}</span>;
}

export function AgentStatePill({ state, lastSeen }: { state: AgentState; lastSeen?: string }) {
  const text =
    state === "unreachable"
      ? lastSeen
        ? `Not reporting for ${forHowLong(lastSeen)}`
        : "Not reporting"
      : state === "needs-you"
        ? "Pending approval"
        : state === "working"
          ? `Working${lastSeen ? `, reported ${ago(lastSeen)}` : ""}`
          : lastSeen
            ? `Reporting, ${ago(lastSeen)}`
            : "Reporting";
  return <span className={`t-fact t-fact--agent-${state}`}>{text}</span>;
}
