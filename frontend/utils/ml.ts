// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// ML Training: the models TOSSI trains and evaluates for its agents, on this network's own data (KPI telemetry,
// labelled incidents, change outcomes, learned fixes). Read from TOSSI Agents through the NMS backend
// (/api/agents/api/v1/agents/ml/...), read-only, like every other agent page.
//
// Each hook answers one of three ways:
//   - an error: TOSSI Agents are not connected (the backend answers 503) or could not be reached
//   - null: TOSSI Agents answered but report no ML training: an agents build without it answers 404 on ml/*, or
//     answers without the list
//   - the data
// The NMS never makes up runs, datasets or results.

import { useQuery } from "@tanstack/react-query";
import { agentsGet } from "./agents/live";
import { standing } from "./agents/hooks";

type Json = Record<string, any>;

// ------------------------------------------------------------------ types

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export const RUN_STATUSES: RunStatus[] = ["queued", "running", "succeeded", "failed", "cancelled"];

export interface MlMetric {
  key: string;
  label: string;
  /** "%" for a percentage, "" for a score between 0 and 1, or a unit such as "s" or "ms" */
  unit: string;
  value: number | null;
  /** the promotion gate this metric is held to, in the same unit */
  gate: number | null;
  better: "higher" | "lower";
}

/** one series of a chart: x and y paired, so a gap in one series never shifts its points onto other steps */
export interface MlSeries {
  x: number[];
  values: number[];
}

export interface MlCurve {
  loss: MlSeries;
  valLoss: MlSeries;
}

export interface MlCheckpoint {
  label: string;
  x: number;
  loss: number | null;
  valLoss: number | null;
  metric: number | null;
  at?: string;
}

export interface MlLogLine {
  at: string;
  level: "info" | "ok" | "warn" | "error";
  text: string;
}

export interface MlRun {
  id: string;
  name: string;
  task: string;
  taskLabel: string;
  /** the task without its variant: "Anomaly detection — RAN UL BLER" is in "Anomaly detection" */
  family: string;
  baseModel: string;
  method: string;
  datasets: string[];
  status: RunStatus;
  /** 0..1 */
  progress: number;
  /** what progress counts: optimiser steps (LLM fine-tunes) or epochs (small models) */
  unit: "step" | "epoch";
  done: number;
  total: number;
  epoch: number;
  epochs: number;
  createdAt?: string;
  startedAt?: string;
  endedAt?: string;
  etaAt?: string;
  by: string;
  trigger: string;
  trainer: string;
  gpuHours: number;
  metric: MlMetric | null;
  curve: MlCurve;
  evals: MlSeries;
  checkpoints: MlCheckpoint[];
  hyper: [string, string][];
  logs: MlLogLine[];
  modelOut: { model: string; version: string } | null;
  error?: string;
  cancelReason?: string;
  /** a queued run waits for this run to free a training slot */
  waitingFor?: string;
}

export interface MlTrainer {
  host: string;
  slots: number;
  accelerator: string;
}

export interface MlRuns {
  trainer: MlTrainer | null;
  runs: MlRun[];
}

export type DatasetKind = "timeseries" | "events" | "text";
export type DatasetSourceKind = "core" | "ran" | "incidents" | "changes" | "journal";
export type PiiState = "none" | "hashed" | "masked" | "review";

export interface MlField {
  name: string;
  type: string;
  desc: string;
  pii?: string;
}

export interface MlDataset {
  id: string;
  name: string;
  description: string;
  source: { kind: DatasetSourceKind; label: string; agents: string[] };
  kind: DatasetKind;
  rows: number;
  rowsNote?: string;
  sizeMb: number;
  from?: string;
  /** undefined: still collecting */
  to?: string;
  updatedAt?: string;
  refresh: string;
  /** seconds without new data before it counts as stale; null for data that only grows when something happens */
  maxAgeS: number | null;
  staleWhy?: string;
  retention: string;
  labels: { coverage: number | null; of: string; how: string };
  pii: { state: PiiState; text: string };
  fields: MlField[];
  sample: Record<string, string | number | boolean | null>[];
  usedBy: string[];
}

export interface MlGate {
  key: string;
  label: string;
  unit: string;
  op: ">=" | "<=";
  threshold: number;
  suite: string;
}

export interface MlSuite {
  id: string;
  name: string;
  size: number;
  unit: string;
  heldOut: boolean;
  detail: string;
}

export type VersionState = "deployed" | "candidate" | "retired" | "baseline";

export interface MlVersion {
  version: string;
  label?: string;
  run?: string;
  base: string;
  state: VersionState;
  trainedAt?: string;
  evaluatedAt?: string;
  deployedAt?: string;
  retiredAt?: string;
  results: Record<string, number | null>;
  byDomain: Record<string, number>;
}

export interface MlDecision {
  version: string;
  replaces: string;
  state: "awaiting-approval" | "approved" | "declined";
  since?: string;
  note: string;
}

export interface MlEvalModel {
  id: string;
  task: string;
  usedFor: string;
  /** the gate key the per-domain results measure; the first gate when the agents do not say */
  byDomainMetric?: string;
  gates: MlGate[];
  suites: MlSuite[];
  domains: Record<string, number>;
  versions: MlVersion[];
  decision: MlDecision | null;
  training: { run: string; version: string }[];
}

// ------------------------------------------------------------------ parsing

const iso = (ts: unknown) => (typeof ts === "number" && ts > 0 ? new Date(ts * 1000).toISOString() : undefined);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : v === null || v === undefined ? d : String(v));
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** x and y read as pairs: a point whose x or y is missing (null, not a number) is dropped from this series only */
function series(xs: unknown, ys: unknown): MlSeries {
  const out: MlSeries = { x: [], values: [] };
  if (!Array.isArray(xs) || !Array.isArray(ys)) return out;
  for (let i = 0; i < Math.min(xs.length, ys.length); i++)
    if (finite(xs[i]) && finite(ys[i])) {
      out.x.push(xs[i]);
      out.values.push(ys[i]);
    }
  return out;
}
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

const runStatus = (s: unknown): RunStatus => {
  const v = str(s).toLowerCase();
  if (RUN_STATUSES.includes(v as RunStatus)) return v as RunStatus;
  if (/succe|done|complete|finish/.test(v)) return "succeeded";
  if (/fail|error/.test(v)) return "failed";
  if (/cancel|abort|stop/.test(v)) return "cancelled";
  if (/queue|pending|wait/.test(v)) return "queued";
  return "running";
};

function metricOf(m: Json | null | undefined): MlMetric | null {
  if (!m || typeof m !== "object") return null;
  return {
    key: str(m.key),
    label: str(m.label, str(m.key)),
    unit: str(m.unit),
    value: numOrNull(m.value),
    gate: numOrNull(m.gate),
    better: m.better === "lower" ? "lower" : "higher",
  };
}

function runOf(r: Json): MlRun {
  const taskLabel = str(r.task_label, str(r.task));
  const curve: Json = r.curve || {};
  const evals: Json = r.evals || {};
  return {
    id: str(r.id),
    name: str(r.name, str(r.id)),
    task: str(r.task),
    taskLabel,
    family: taskLabel.split(/\s+[—–-]\s+/)[0],
    baseModel: str(r.base_model, "—"),
    method: str(r.method),
    datasets: Array.isArray(r.datasets) ? r.datasets.map((d: unknown) => str(d)) : [],
    status: runStatus(r.status),
    progress: Math.max(0, Math.min(1, num(r.progress))),
    unit: r.unit === "epoch" ? "epoch" : "step",
    done: num(r.done),
    total: num(r.total),
    epoch: num(r.epoch),
    epochs: num(r.epochs),
    createdAt: iso(r.created),
    startedAt: iso(r.started),
    endedAt: iso(r.ended),
    etaAt: iso(r.eta),
    by: str(r.by),
    trigger: str(r.trigger),
    trainer: str(r.trainer),
    gpuHours: num(r.gpu_hours),
    metric: metricOf(r.metric),
    curve: { loss: series(curve.x, curve.loss), valLoss: series(curve.x, curve.val_loss) },
    evals: series(evals.x, evals.values),
    checkpoints: list(r.checkpoints).map((c) => ({
      label: str(c.label),
      x: num(c.x),
      loss: numOrNull(c.loss),
      valLoss: numOrNull(c.val_loss),
      metric: numOrNull(c.metric),
      at: iso(c.at),
    })),
    hyper: Object.entries((r.hyper && typeof r.hyper === "object" ? r.hyper : {}) as Json).map(([k, v]) => [k, str(v)]),
    logs: list(r.logs).map((l) => ({
      at: iso(l.ts) ?? "",
      level: (["ok", "warn", "error"].includes(l.level) ? l.level : "info") as MlLogLine["level"],
      text: str(l.text),
    })),
    modelOut: r.model_out && typeof r.model_out === "object" ? { model: str(r.model_out.model), version: str(r.model_out.version) } : null,
    error: r.error ? str(r.error) : undefined,
    cancelReason: r.cancel_reason ? str(r.cancel_reason) : undefined,
    waitingFor: r.waiting_for ? str(r.waiting_for) : undefined,
  };
}

const KINDS: DatasetKind[] = ["timeseries", "events", "text"];
const SOURCES: DatasetSourceKind[] = ["core", "ran", "incidents", "changes", "journal"];
const PII: PiiState[] = ["none", "hashed", "masked", "review"];

function datasetOf(d: Json): MlDataset {
  const src: Json = d.source || {};
  const labels: Json = d.labels || {};
  const pii: Json = d.pii || {};
  return {
    id: str(d.id),
    name: str(d.name, str(d.id)),
    description: str(d.description),
    source: {
      kind: SOURCES.includes(src.kind) ? src.kind : "journal",
      label: str(src.label, str(src.kind)),
      agents: Array.isArray(src.agents) ? src.agents.map((a: unknown) => str(a)) : [],
    },
    kind: KINDS.includes(d.kind) ? d.kind : "events",
    rows: num(d.rows),
    rowsNote: d.rows_note ? str(d.rows_note) : undefined,
    sizeMb: num(d.size_mb),
    from: iso(d.from),
    to: iso(d.to),
    updatedAt: iso(d.updated),
    refresh: str(d.refresh),
    maxAgeS: numOrNull(d.max_age_s),
    staleWhy: d.stale_why ? str(d.stale_why) : undefined,
    retention: str(d.retention),
    labels: { coverage: numOrNull(labels.coverage), of: str(labels.of), how: str(labels.how) },
    pii: { state: PII.includes(pii.state) ? pii.state : "review", text: str(pii.text) },
    fields: list(d.fields).map((f) => ({ name: str(f.name), type: str(f.type), desc: str(f.desc), pii: f.pii ? str(f.pii) : undefined })),
    sample: list(d.sample) as MlDataset["sample"],
    usedBy: Array.isArray(d.used_by) ? d.used_by.map((x: unknown) => str(x)) : [],
  };
}

function versionOf(v: Json): MlVersion {
  const results: Record<string, number | null> = {};
  for (const [k, x] of Object.entries((v.results || {}) as Json)) results[k] = numOrNull(x);
  const byDomain: Record<string, number> = {};
  for (const [k, x] of Object.entries((v.by_domain || {}) as Json)) if (typeof x === "number") byDomain[k] = x;
  const state = str(v.state);
  return {
    version: str(v.version),
    label: v.label ? str(v.label) : undefined,
    run: v.run ? str(v.run) : undefined,
    base: str(v.base),
    state: (["deployed", "candidate", "retired", "baseline"].includes(state) ? state : "retired") as VersionState,
    trainedAt: iso(v.trained),
    evaluatedAt: iso(v.evaluated),
    deployedAt: iso(v.deployed),
    retiredAt: iso(v.retired),
    results,
    byDomain,
  };
}

function evalModelOf(m: Json): MlEvalModel {
  const d: Json | null = m.decision && typeof m.decision === "object" ? m.decision : null;
  return {
    id: str(m.id),
    task: str(m.task),
    usedFor: str(m.used_for),
    byDomainMetric: m.by_domain_metric ? str(m.by_domain_metric) : undefined,
    gates: list(m.gates).map((g) => ({
      key: str(g.key),
      label: str(g.label, str(g.key)),
      unit: str(g.unit),
      op: g.op === "<=" ? "<=" : ">=",
      threshold: num(g.threshold),
      suite: str(g.suite),
    })),
    suites: list(m.suites).map((s) => ({ id: str(s.id), name: str(s.name, str(s.id)), size: num(s.size), unit: str(s.unit), heldOut: !!s.held_out, detail: str(s.detail) })),
    domains: Object.fromEntries(Object.entries((m.domains || {}) as Json).filter(([, x]) => typeof x === "number")) as Record<string, number>,
    versions: list(m.versions).map(versionOf),
    decision: d
      ? {
          version: str(d.version),
          replaces: str(d.replaces),
          state: d.state === "approved" || d.state === "declined" ? d.state : "awaiting-approval",
          since: iso(d.since),
          note: str(d.note),
        }
      : null,
    training: list(m.training).map((t) => ({ run: str(t.run), version: str(t.version) })),
  };
}

export const parseRuns = (j: Json): MlRuns | null =>
  Array.isArray(j?.runs)
    ? {
        trainer: j.trainer && typeof j.trainer === "object" ? { host: str(j.trainer.host), slots: num(j.trainer.slots, 1), accelerator: str(j.trainer.accelerator) } : null,
        runs: list(j.runs).map(runOf),
      }
    : null;
export const parseDatasets = (j: Json): MlDataset[] | null => (Array.isArray(j?.datasets) ? list(j.datasets).map(datasetOf) : null);
export const parseEvaluations = (j: Json): MlEvalModel[] | null => (Array.isArray(j?.models) ? list(j.models).map(evalModelOf) : null);

// ------------------------------------------------------------------ hooks

// every ML page polls while TOSSI Agents answer. When they stop answering it keeps asking, no faster than every 30 s,
// so the pages and the sidebar badge recover on their own once the agents are back.
const poll = (ms: number) => (q: { state: { status: string } }) => (q.state.status === "success" ? ms : Math.max(ms, 30_000));

// an agents build without ML training answers 404 on ml/*: that is "no ML training" (null), not "not connected".
// agentsGet throws "agents <path>: <status>" on any other non-OK answer (503: no agents link), which stays an error.
async function mlGet<T>(path: string, parse: (j: Json) => T | null): Promise<T | null> {
  try {
    return parse(await agentsGet(path));
  } catch (e) {
    if (/:\s*404$/.test(String((e as Error)?.message ?? ""))) return null;
    throw e;
  }
}

export function useMlRuns() {
  return standing(
    ["agents", "ml", "runs"],
    useQuery<MlRuns | null>({
      queryKey: ["agents", "ml", "runs"],
      queryFn: () => mlGet("ml/runs", parseRuns),
      retry: false,
      refetchInterval: poll(10_000),
      refetchOnWindowFocus: false,
    }),
  );
}

export function useMlDatasets() {
  return standing(
    ["agents", "ml", "datasets"],
    useQuery<MlDataset[] | null>({
      queryKey: ["agents", "ml", "datasets"],
      queryFn: () => mlGet("ml/datasets", parseDatasets),
      retry: false,
      refetchInterval: poll(60_000),
      refetchOnWindowFocus: false,
    }),
  );
}

export function useMlEvaluations() {
  return standing(
    ["agents", "ml", "evaluations"],
    useQuery<MlEvalModel[] | null>({
      queryKey: ["agents", "ml", "evaluations"],
      queryFn: () => mlGet("ml/evaluations", parseEvaluations),
      retry: false,
      refetchInterval: poll(30_000),
      refetchOnWindowFocus: false,
    }),
  );
}

// ------------------------------------------------------------------ helpers the pages share

/** is a gate met by this value (null: not measured) */
export const passes = (g: MlGate, v: number | null | undefined): boolean | null =>
  v === null || v === undefined ? null : g.op === ">=" ? v >= g.threshold : v <= g.threshold;

/** a dataset with no new rows for longer than it should */
export const isStale = (d: MlDataset, now = Date.now()) =>
  !!d.updatedAt && d.maxAgeS !== null && now - new Date(d.updatedAt).getTime() > d.maxAgeS * 1000;

/** every moment a run told the agents something (its start, log lines, checkpoints), oldest first, in ms */
const reportTimes = (r: MlRun) =>
  [r.startedAt, ...r.logs.map((l) => l.at), ...r.checkpoints.map((c) => c.at)]
    .map((x) => (x ? new Date(x).getTime() : NaN))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b);

/** when a run last told the agents anything: its newest log line or checkpoint, or its start (ISO) */
export function lastReportAt(r: MlRun): string | undefined {
  const t = reportTimes(r);
  return t.length ? new Date(t[t.length - 1]).toISOString() : undefined;
}

/**
 * How long a running run has been silent, in seconds, once that is longer than it should be; null while it reports.
 * Too long: twice the longest gap it has left between reports so far, and never less than 20 minutes. Once its
 * estimated end has passed well short of done, 10 minutes without a report is enough.
 */
export function runSilentFor(r: MlRun, now = Date.now()): number | null {
  if (r.status !== "running") return null;
  const t = reportTimes(r);
  if (!t.length) return null;
  let gap = 0;
  for (let i = 1; i < t.length; i++) gap = Math.max(gap, t[i] - t[i - 1]);
  const age = (now - t[t.length - 1]) / 1000;
  const overdue = !!r.etaAt && now > new Date(r.etaAt).getTime() && r.progress < 0.95;
  const limit = overdue ? 600 : Math.max(1200, (2 * gap) / 1000);
  return age > limit ? age : null;
}

/** how a version stands against its model's promotion gates: the ones it fails, the ones it has no result for */
export function gateCheck(m: MlEvalModel, v: MlVersion) {
  const failed = m.gates.filter((g) => passes(g, v.results[g.key]) === false);
  const unmeasured = m.gates.filter((g) => passes(g, v.results[g.key]) === null);
  return { failed, unmeasured, passed: m.gates.length - failed.length - unmeasured.length };
}

/** the version the agents use now */
export const inUseOf = (m: MlEvalModel) => m.versions.find((v) => v.state === "deployed");

/** the version the one in use replaced (the newest retired one): what a rollback puts back */
export function previousOf(m: MlEvalModel): MlVersion | undefined {
  const at = (iso?: string) => (iso ? new Date(iso).getTime() : 0);
  return m.versions.filter((v) => v.state === "retired").sort((a, b) => at(b.retiredAt) - at(a.retiredAt))[0];
}

/** running first, then queued, then the newest */
export const runOrder = (a: MlRun, b: MlRun) => {
  const rank = (r: MlRun) => (r.status === "running" ? 0 : r.status === "queued" ? 1 : 2);
  const t = (r: MlRun) => new Date(r.startedAt ?? r.createdAt ?? 0).getTime();
  return rank(a) - rank(b) || t(b) - t(a);
};
