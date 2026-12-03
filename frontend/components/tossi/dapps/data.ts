// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI RAN › dApps: the shapes of the RAN deploy agent's /api/deploy/dapps (catalog, packages, containers) and of
// ran-live's /api/dapps (what runs on each dApp DU), and the few sums the pages make from them.
import type { Tone } from "@/components/tossi/ui";

export type Check = { name: string; ok: boolean; detail: string };
export type Status = "tested" | "untested" | "checking" | "valid" | "invalid";
export type Pkg = {
  id: string;
  source: "reference" | "uploaded";
  stem: string;
  name: string;
  package_id: string;
  vendor: string;
  version: string;
  class: "A" | "B" | "C";
  interfaces: { id: number; hex: string; class: string; capabilities: number }[];
  placements: string[];
  backends: string[];
  artifact: string;
  bytes: number;
  sha256: string;
  status: Status;
  note: string;
  uploaded_at: string | null;
  user: string | null;
  checks: Check[];
};
export type Container = { id: string; name: string; image: string; args: string[]; env: Record<string, string>; note: string; added_at: string };
export type Catalog = { supported: boolean; why: string | null; tag: string; images: { refs: string; bridge: string }; packages: Pkg[]; containers: Container[] };

export type Instance = {
  instance: string;
  package_id: string;
  name: string;
  state: string;
  placement: string;
  backend: string;
  generation: number;
  binding: string;
  last_incident: string | null;
};
export type Du = {
  pod: string;
  ns: string;
  release: string;
  stack: string | null;
  node: string;
  container: string;
  ready: boolean;
  bridge: boolean;
  packages: { package_id: string; name: string; version: string; signature: string; sbom: string; interfaces: { id: number; class: string }[] }[];
  instances: Instance[];
  health: Record<string, number | string> | null;
  error: string | null;
};
export type Metrics = { metrics: Record<string, number>; at: number };
export type SchemaKey = { key: string; kind: string; default: unknown; minimum: number | null; maximum: number | null; read_only: boolean; choices: string[] | null };
export type DappConfig = { generation: number; values: Record<string, unknown>; schema: SchemaKey[] };
export type Incident = { id: number; timestamp_ns: number; instance: string; cause: string; action: string; detail: string };
export type Stream = { count: number; rate_hz: number | null; dropped: number; last_seq: number | null; age_s: number | null; bytes?: number; interface?: string };
export type Live =
  | { bridge: false }
  | {
      bridge?: true;
      e3: { connected: boolean; since: number | null; advertised: string[]; subscribed: string[]; reconnects: number; error: string | null };
      streams: Record<string, Stream>;
      spectrum: { nof_prb?: number; prb_power_db?: (number | null)[]; age_s?: number; error?: string } | null;
      srs_isac?: Sensing | null;
      health: Record<string, unknown> | null;
      log?: string[];
    };
/** the e3bridge's read of one classc.srs_isac snapshot (a second's worth; heuristic, uncalibrated) */
export type Sensing = {
  error?: string; age_s?: number; rnti?: number; ports?: string; points?: number; rsrp_db?: number; snr_db?: number | null;
  ta_ns?: number; cfo_hz?: number; delay_step_ns?: number; peak_delay_ns?: number; peak_range_m?: number;
  variation_db?: number | null; delay_profile_db?: (number | null)[];
};
export type ActionReply = { ok: boolean; status?: string; job?: string; output?: string; error?: string };

export const STATUS_TONE: Record<Status, Tone> = { tested: "ok", valid: "ok", untested: "warn", checking: "info", invalid: "danger" };
export const STATE_TONE: Record<string, Tone> = { active: "ok", shadow: "info", inactive: "idle", loaded: "idle", quarantined: "danger", failed: "danger", error: "danger", degraded: "warn" };

/** Class B authority grants (DAPP_ALLOW). */
export const GRANTS = ["mcs", "prb_limits", "prb_preference", "prb_assignment", "tpc", "layers"] as const;
/** Class B runs inside the slot: what one call may take. */
export const BUDGET_NS = 100_000;

export const size = (b: number) => (b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
export const du = (d: { pod: string; ns: string }) => `pod=${encodeURIComponent(d.pod)}&ns=${encodeURIComponent(d.ns)}`;

/** DAPPS ("ref:a,pkg:b@shadow") as package id → mode, in order. */
export function parseDapps(v: string | undefined): Map<string, "active" | "shadow"> {
  const m = new Map<string, "active" | "shadow">();
  for (const x of (v ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [id, mode] = x.split("@");
    m.set(id, mode === "shadow" ? "shadow" : "active");
  }
  return m;
}
export const dappsText = (m: Map<string, "active" | "shadow">) => Array.from(m).map(([id, mode]) => (mode === "shadow" ? `${id}@shadow` : id)).join(",");

/** Per-second rates of every counter between two samples (none when the second is not later). */
export function rates(a: Metrics, b: Metrics): Record<string, number> {
  const dt = (b.at - a.at) / 1000;
  if (!(dt > 0)) return {};
  return Object.fromEntries(Object.keys(b.metrics).filter((k) => k in a.metrics).map((k) => [k, (b.metrics[k] - a.metrics[k]) / dt]));
}

/** Class B between two samples (or over the totals with one): calls a second, the share accepted, time per call. */
export function classB(a: Metrics | null, b: Metrics) {
  const m = b.metrics;
  const d = (k: string) => (a ? (m[k] ?? 0) - (a.metrics[k] ?? 0) : (m[k] ?? 0));
  const calls = d("class_b.policy.invocations");
  const accepted = d("class_b.policy.accepted") + d("class_b.policy.evaluation_accepted");
  return {
    perSec: a ? rates(a, b)["class_b.policy.invocations"] ?? null : null,
    acceptedShare: calls > 0 ? accepted / calls : null,
    nsPerCall: calls > 0 ? d("class_b.policy.dapp_time_ns") / calls : null,
    fallbacks: m["class_b.policy.fallbacks"] ?? 0,
    misses: m["class_b.policy.deadline_misses"] ?? 0,
  };
}
