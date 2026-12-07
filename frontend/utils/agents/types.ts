// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Shapes the NMS expects from TOSSI Agents. They follow the agents API
// contract being written by the agents team; keep them in sync with it.

export type Domain = "core" | "ran" | "infra" | "smo" | "master";
export type AgentState = "watching" | "working" | "needs-you" | "unreachable";

export interface Agent {
  id: string;
  name: string;
  domain: Domain;
  role: string;
  target: string;
  state: AgentState;
  lastAction?: { text: string; at: string };
  fixes24h: number;
  watches: string[];
  skills: string[];
  server?: string;
  stack?: string;
  checks?: KpiReading[];
  lastSeen?: string;
  openIncidents?: number;
  /** the NF instances it watches, from its facts ("cu-n2:rfsim-gnb" -> "rfsim-gnb"): a CU and a DU agent watching the
   * same one are watching one monolithic gNB */
  instances?: string[];
  /** the agent it sits under (the DU agent for the PHY agent, the RAN supervisor for the DU agent): the nearest of the
   * parents it reports that runs; none for the master */
  parent?: string;
}

export type IncidentStatus = "fixing" | "needs-you" | "fixed" | "failed";
export type Severity = "critical" | "major" | "minor";

export interface TimelineEntry {
  at: string;
  /** "Closed" is the agents closing it (its check no longer fails), not a verified fix */
  stage: "Detected" | "Diagnosed" | "Handed over" | "Fix applied" | "Verified" | "Learned" | "Waiting" | "Closed";
  title: string;
  why?: string;
  /** a fix: the action the agent ran, and what that action said */
  command?: string;
  result?: string;
  /** the fix's own verdict, and who chose it ("LLM": the AI model) */
  ok?: boolean;
  how?: string;
  /** a fix that found nothing to change */
  noop?: boolean;
  /** the evidence the entry cites, in the agents' words */
  refs?: { id: string; title: string; quote: string; trust: string }[];
  tone: "brand" | "ok" | "warn" | "danger" | "rose";
}

export interface Incident {
  id: string;
  title: string;
  summary: string;
  target: string;
  agent: string;
  agentId?: string;
  domain?: Domain;
  severity: Severity;
  status: IncidentStatus;
  detectedAt: string;
  resolvedAt?: string;
  /** how many times this same problem happened (the agents reopen it when it comes back within a day) */
  occurrences?: number;
  /** when it first happened, before it came back */
  firstAt?: string;
  /** closed because the problem went away, with no fix recorded (the agents' "cleared"); fixedBy is then unset */
  cleared?: boolean;
  /** why an open incident waits for an operator, in the agents' words */
  needs?: string;
  fixedBy?: "Learned fix" | "Diagnosis" | "Operator";
  timeline: TimelineEntry[];
  references: string[];
  /** the agents' check that found it ("nf-ready:smf"); journal entries and other incidents link to it by this */
  root?: string;
  /** where the check's evidence comes from ("host ip neigh + UPF pod ip link") */
  evidence?: string;
  /** why it has its severity, in a sentence */
  severityWhy?: string;
  /** the agents' latest assessment: true when it affects the service, false when it does not, null before one */
  affects?: boolean | null;
  /** it is a user's own service (a UE, its session, its data path or the gNB's N2 link) */
  userService?: boolean;
  /** the services it breaks, in the agents' words ("ue-internet", "pdu-session") */
  services?: string[];
  /** open, but the agents stopped working on it because it does not affect the service */
  parked?: boolean;
  /** the checks of the problems it follows from, and of the ones it causes */
  consequenceOf?: string[];
  symptoms?: string[];
  /** the change that caused it, by id */
  causedByChange?: string;
  /** how many fixes the agents tried */
  attempts?: number;
  /** why a closed incident with a fix on record counts as cleared, not fixed */
  fixNote?: string;
  /** when each step happened (ISO); a fix only when it changed something */
  progress?: { diagnosed?: string; fixed?: string; verified?: string; learned?: string };
  /** how the cause was found: "measured directly", "LLM investigation" */
  diagnosedHow?: string;
  /** TOSSI Agents set it aside as noise: it stays out of the incidents and every count built on them */
  noise?: boolean;
}

// planned: made and approved, waiting for its executor to take it (nothing is asked of the operator); expired: its window
// closed while it still waited for an admin or for its executor, so it does not run; paused: its executor stopped it
// part-way (something it needs no longer holds), and it waits for an admin to resume it or to cancel it and roll it back
export type ChangeStatus = "awaiting-approval" | "paused" | "expired" | "planned" | "running" | "done" | "rolled-back" | "refused" | "cancelled" | "replaced";

export interface ChangeRecord {
  id: string;
  title: string;
  intent: string;
  target: string;
  status: ChangeStatus;
  risk: "low" | "medium" | "high";
  disruption: string;
  requestedBy: string;
  /** the agent that applies it */
  executor?: string;
  at: string;
  steps: { text: string; state: "done" | "current" | "todo" | "failed" }[];
  risks: string[];
  outcome?: string;
  /** what the operator must do now: answer | approve | resume-or-cancel | check | "" */
  needs?: string;
  /** the agents' policy for it: "disruptive" (may interrupt service, so it asks first), "restart", ... */
  policy?: string;
  replacedBy?: string;
  updatedAt?: string;
  attempts?: number;
  /** until when its plan holds (ISO): an admin approves it by then, and its executor takes it; read for a change that
   *  waits for either */
  expiresAt?: string;
  /** why an expired change did not run: nobody approved it in its window ("approval"), or it was approved and its
   *  executor never took it ("run") */
  lapsed?: "approval" | "run";
}

/** A change record read in full (change-records/<id>): its plan, its impact and its run, for the Changes page. */
export interface ChangeDetail {
  /** what it changes; a resource only one of its stages names (set up before the rest) says which stage */
  changes: { what: string; why: string; stage?: number }[];
  /** each stage: the resources it changes, and the checks it is kept on */
  stages: { canary: boolean; policy: string; changes: string[]; verify: string[] }[];
  /** what must hold before it applies: met, not met (null: not said), and what happens when it is not */
  preconditions: { text: string; met: boolean | null; note?: string }[];
  notes: string[];
  /** interrupts: it interrupts the service (null: the plan does not say); seconds is then how long the interruption
   *  lasts, else how long the change takes */
  impact: { disruption: string; interrupts: boolean | null; seconds: number | null; restarts: string[]; ues: string[]; disturbed: string[]; notes: string[]; dependents: string[] } | null;
  /** until when an admin can approve it (ISO) */
  expiresAt?: string;
  refusal?: string;
  approvedBy?: string;
  /** the executor's log of the run */
  run: { at: string; kind: string; text: string; to?: string }[];
  runState?: string;
  runError?: string;
  /** what the run kept before applying, to roll back to */
  snapshot?: string;
}

/** an agent's request for an admin's decision (provision a SIM, ...), waiting or decided */
export interface ApprovalRequest {
  id: string;
  agent: string;
  action: string;
  request: string;
  at: string;
  /** once decided: approved, declined or expired; by whom, why and when */
  decision?: string;
  by?: string;
  reason?: string;
  decidedAt?: string;
  /** a waiting one, as the agents sent it, for Approve: the agent's own name, its arguments, the request word for
   *  word, what the admin must give (imsi, key, opc), its detail and the Approve button's word */
  agentId?: string;
  args?: Record<string, unknown>;
  ask?: string;
  needs?: string[];
  detail?: string;
  confirm?: string;
}

/** what the agents may do on their own, as they report it */
export interface AgentsPolicy {
  /** repairs at once, and how long after one the agents judge it */
  maxRepairs: number | null;
  settleS: number | null;
  running: number;
  settling: number;
  /** minutes an agent's request waits for a decision before it expires */
  windowMin: number | null;
}

export interface NeedsYou {
  id: string;
  kind: "approval" | "question" | "connect";
  title: string;
  detail: string;
  at: string;
  href: string;
}

export interface SiteStack {
  /** the agents' stack id (tossicore, ocudu...) used to choose what they watch */
  id?: string;
  name: string;
  watched: boolean;
  how: string;
  domain?: Domain;
  state?: "watched" | "waiting" | "not-supported" | "not-watched";
  why?: string;
  running?: number;
  count?: number;
}

export interface LanScan {
  /** asked for, not finished yet */
  pending: boolean;
  askedAt?: string;
  /** when the infra agent started it */
  startedAt?: string;
  /** when the last scan finished, and how long it took */
  scannedAt?: string;
  tookS?: number;
  error?: string;
  found: number;
  /** what the last scan looked at: the TOSSI host's networks */
  networks: { cidr: string; iface: string; kind: string }[];
  /** the servers it found (by address), managed already or new */
  machines: { address: string; os: string; managed: string | null; self: boolean }[];
  /** machines left out of the list, by why (personal computer, network device, ...) */
  notShown: Record<string, number>;
}

export interface SiteCause {
  what: string;
  detail: string;
  at?: string;
  href?: string;
}

export interface Site {
  id: string;
  name: string;
  address: string;
  role: string;
  state: "online" | "offline" | "not-connected" | "available";
  platform?: string;
  /** its CPUs (a count) and memory (GB), from the servers listing */
  cpu?: number;
  memory?: number;
  uptime?: string;
  stacks: SiteStack[];
  host?: boolean;
  /** the name the agents know the server by (for stack choices) */
  key?: string;
  downSince?: string;
  /** why the one-time key install with a password did not go through (the agents' own words), Q245 */
  connectWhy?: string;
  checkedAt?: string;
  rttMs?: number | null;
  agents?: { id: string; name: string; domain: Domain }[];
  checks?: KpiReading[];
  links?: { peer: string; loss: number; rttMs: number | null }[];
  nics?: { name: string; up: boolean | null; flaps?: number | null }[];
  causes?: SiteCause[];
  /** what the agents handle on this server's stacks; never changes the server's own state */
  stackChecks?: KpiReading[];
  stackIncidents?: number;
  openIncidents?: number;
  k8s?: string;
  /** the server itself, from the servers listing: its system, how TOSSI Agents log in, and since when */
  os?: string;
  kernel?: string;
  login?: string;
  sshPort?: number;
  kubernetes?: boolean;
  k8sFlavour?: string;
  addedAt?: string;
  addedBy?: string;
  connectedAt?: string;
  discoveredAt?: string;
}

export interface JournalEntry {
  id?: string;
  at: string;
  actor: string;
  actorKind: "user" | "agent";
  /** "<action key>: <detail>" (the Overview reads it so) */
  action: string;
  target: string;
  result: "ok" | "failed" | "refused";
  /** the action's key ("fix-upf-neighbor") and what it said: the commands it ran and their results */
  key?: string;
  detail?: string;
  /** it found nothing to change */
  noop?: boolean;
  /** some of its steps worked and some did not */
  partly?: boolean;
  /** the problem it worked on (an incident's check), that problem in words, and its incident */
  fault?: string;
  faultText?: string;
  incidentId?: string;
  touches?: string[];
  /** the server it ran on */
  server?: string;
  /** how to undo it, when the agent recorded that */
  undo?: string | null;
  args?: string;
}

export interface LearnedFix {
  id: string;
  fault: string;
  fix: string;
  stack: string;
  uses: number;
  success: number;
  lastVerified: string;
  /** when the agents first verified it (ISO) */
  firstLearned?: string;
  /** the incident it was learned from, when the agents name it */
  learnedFrom: string;
}

export interface KpiSeries {
  id: string;
  label: string;
  unit: string;
  group: "Core" | "RAN" | "Agents";
  values: number[];
  decimals?: number;
}

export interface CoreNf {
  name: string;
  state: "ok" | "degraded" | "down";
  detail: string;
}

export interface ModelLink {
  mode: "local" | "online";
  address: string;
  url: string;
  keySet: boolean;
  model: string;
  /** a key typed for an online provider (sent once with Save, never read back) */
  key?: string;
}

export interface ModelSettings {
  main: ModelLink;
  rca: ModelLink | null;
  status: { ok: boolean; text: string };
}

export interface KpiReading {
  name: string;
  value: number | null;
  healthy: boolean | null;
  detail: string;
}

export interface KpiGroup {
  agent: string;
  title: string;
  domain: Domain;
  readings: KpiReading[];
}

/** One of TOSSI Agents' lists that failed while the rest of their answer came: why ("agents change-records: 502"), and
 *  when it last came (ISO; never since the page opened when absent). The snapshot then holds that last answer, or none. */
export interface PartUnread {
  why: string;
  since?: string;
}

export interface AgentsSnapshot {
  kpiGroups?: KpiGroup[];
  models: ModelSettings | null;
  agents: Agent[];
  incidents: Incident[];
  /** the problems TOSSI Agents set aside as noise, kept out of `incidents` (and so out of every count) */
  noise?: Incident[];
  changes: ChangeRecord[];
  needsYou: NeedsYou[];
  sites: Site[];
  network?: { name: string; detail: string } | null;
  serversFull?: boolean;
  /** the master's bridge to the TOSSI RAN layer agents: it reaches their service, a RAN feeds them (null: not set up) */
  ranBridge?: { answering: boolean; watching: boolean; at: number } | null;
  /** gNodeBs that completed NG Setup with the AMF, as TOSSI Agents see it (the AMF's SCTP associations, else its NGAP log) */
  gnb?: { count: number; source: string; list: { name: string; addr?: string; since?: number; /** its TAC as the AMF reports it ("000001") */ tac?: string }[] } | null;
  /** TOSSI Agents' restricted SSH key line, for a server's authorized_keys (the way without a password) */
  serverKey?: { line: string; howto: string } | null;
  /** the LAN scan as the master reports it (only with the operator token) */
  scan?: LanScan | null;
  journal: JournalEntry[];
  /** the agents' requests for an admin's decision, waiting and decided */
  approvals?: ApprovalRequest[];
  policy?: AgentsPolicy | null;
  learned: LearnedFix[];
  /** false: this NMS reads no list of learned fixes from TOSSI Agents, so `learned` is empty whatever they keep */
  learnedListed?: boolean;
  /** TOSSI Agents answered without their change list (change-records): `changes` is its last answer */
  changesUnread?: PartUnread;
  /** TOSSI Agents answered without their journal (changes): `journal` is its last answer */
  journalUnread?: PartUnread;
  kpis: KpiSeries[];
  coreNfs: CoreNf[];
  ran: { cells: { name: string; du: string; state: "up" | "down"; ues: number; band: string }[] };
}

/** TOSSI KB for this site, as the agents' master answers it (an address and counts, never the key) */
export type KbMode = "off" | "local" | "online";
export interface KbNow {
  ok?: boolean;
  mode: KbMode;
  url: string;
  keySet: boolean;
  calls: number;
  errors: number;
  last_error: string;
  /** when TOSSI KB last answered an agent, in seconds since 1970 (0: not yet) */
  last_ok: number;
  /** the agents stopped asking after failures: seconds until they ask again */
  paused_s: number;
}
