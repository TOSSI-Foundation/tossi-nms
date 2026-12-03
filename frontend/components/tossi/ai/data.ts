// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// AI studio's shared shapes: the data lake's datasets (frontend/live/ran-ai.mjs), the deploy agent's models and
// benchmarks (tossi-ran-helm agent, /api/deploy/ml/...), and the words the tabs use for them.

export type Dataset = {
  id: string;
  source: "ran" | "sim";
  release: string;
  run: string;
  pod: string | null;
  node: string | null;
  image: string | null;
  started: string | null;
  file: string;
  kind: string;
  feature: string | null;
  bytes: number;
  mtime: number;
  rows: number | null;
  columns: string[];
  keep: boolean;
};
export type Lake = { runs_dir: boolean; datasets: Dataset[] };
export type Preview = { id: string; file: string; bytes: number; columns: string[]; rows: number | null; head: string[][]; tail: string[][]; binary?: boolean };

export type Model = {
  id: string;
  name?: string;
  stack: string;
  feature: string;
  variant: string;
  file: string;
  bytes: number;
  sha256: string;
  created: number;
  source: "trained" | "uploaded";
  job?: string;
  datasets?: string[];
  rows?: number;
  params?: Record<string, number>;
  metrics?: Record<string, number>;
  baselines?: Record<string, number>;
  node?: string;
  gpu?: boolean;
  notes?: string;
  in_use_by?: string[];
};
export type Benchmark = {
  id: string;
  t: number;
  stack: string;
  model: string;
  kind: "offline" | "live";
  data: string;
  metric: string;
  unit: string;
  lower_is_better: boolean;
  rows?: number;
  results: { name: string; value: number; model: boolean; note?: string }[];
  notes?: string;
  by?: string;
};

/** a feature as the DU's ML logger names it (ran-ai.mjs featureOf) -> its label, and the stack that collects it */
export const FEATURE: Record<string, { label: string; stack?: string }> = {
  bsr: { label: "BSR periodicity", stack: "ai-ran-bsr" },
  csi: { label: "Predictive CSI", stack: "ai-ran-csi" },
  "csi-kpi": { label: "CSI KPIs" },
  mcs: { label: "UL MCS", stack: "ai-ran-mcs" },
  slice: { label: "Slice-ML" },
  isac: { label: "ISAC recording" },
  channel: { label: "Sionna channel" },
  recording: { label: "Simulation recording" },
  log: { label: "Log" },
  pcap: { label: "Capture" },
};

/** The stack a run's file came from. A run knows its Helm release; stacks can share one (rfsim-gnb and rfsim-cu-du
 *  both install `rfsim`), so the stack is the one whose deploy job ran last before the run's pod started. A release no
 *  stack names (a pod deployed by hand) is its own name. */
export type StackRels = { name: string; components?: string[] }[];
export type DeployJob = { stack: string; action: string; started: number };
export function stackOf(d: Pick<Dataset, "source" | "release" | "started">, stacks: StackRels, jobs: DeployJob[]): string {
  if (d.source === "sim") return d.release;                    // a simulation recording: the release is its stack
  const cands = stacks.filter((s) => s.components?.includes(d.release)).map((s) => s.name);
  if (cands.length <= 1) return cands[0] ?? d.release;
  const t = d.started ? Date.parse(d.started) / 1000 : Infinity;
  // a deploy job starts before the pods it makes: up to an hour earlier (pulls, a slow core) still counts
  const job = jobs
    .filter((j) => ["deploy", "all"].includes(j.action) && cands.includes(j.stack) && j.started <= t + 60 && j.started > t - 3600)
    .sort((a, b) => b.started - a.started)[0];
  return job?.stack ?? cands.join(" / ");
}
export const featureLabel = (f: string | null) => (f ? FEATURE[f]?.label ?? f : "Other");

export const size = (b: number) =>
  b < 1024 ? `${b} B` : b < 1 << 20 ? `${(b / 1024).toFixed(0)} KB` : b < 1 << 30 ? `${(b / 2 ** 20).toFixed(1)} MB` : `${(b / 2 ** 30).toFixed(2)} GB`;
export const rowsText = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-GB"));
/** a run directory's start as the time it names: "2026-11-15T09-20-01Z_pod" (a RAN run), "20261115-092001" (a
 *  simulation's export or recording, the service's local time) */
export const runTime = (d: Pick<Dataset, "started" | "run">) => {
  if (d.started) return d.started;
  const s = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)$/.exec(d.run);
  return s ? `${s[1]}-${s[2]}-${s[3]}T${s[4]}:${s[5]}:${s[6]}` : d.run.split("_")[0].replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3");
};
