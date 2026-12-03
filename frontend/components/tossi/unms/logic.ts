// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import type { Tone } from "@/components/tossi/ui";

export type CompStatus = "healthy" | "degraded" | "down" | "unknown";
export type Comp = {
  id: string;
  name: string;
  namespace?: string;
  status: CompStatus;
  absent?: boolean;
  reason?: string;
  port?: number;
  details?: Record<string, string>;
};
export type Ric = { id: string; name: string; address?: string; status: string; managedElements?: string[]; policyTypes?: number[] };
export type RappRaw = {
  id: string;
  name: string;
  namespace?: string;
  version?: string;
  podStatus?: string;
  podStatusReason?: string;
  dashboardUrl?: string;
  dashboardRelayPort?: number;
};
export type RappStatus = "active" | "maintenance" | "inactive";
export type Rapp = { id: string; name: string; namespace: string; version: string; status: RappStatus; running: boolean; url: string; problem: string };
export type AuditRow = { id: string; timestamp: string; username?: string; action?: string; rappName?: string | null; ipAddress?: string | null };
export type AuditPage = { logs: AuditRow[]; pagination: { page: number; limit: number; total: number; totalPages: number } };
export type AuditStats = { totalAccesses: number; todayAccesses: number; uniqueUsers: number; mostAccessedRapp?: { name: string; count: number } };
export type Prefs = { healthPollMs?: number; logTailMs?: number };

export const COMP_TEXT: Record<CompStatus, string> = { healthy: "Healthy", degraded: "Degraded", down: "Down", unknown: "Not observed" };
export const COMP_TONE: Record<CompStatus, Tone> = { healthy: "ok", degraded: "warn", down: "danger", unknown: "idle" };
export const RAPP_TEXT: Record<RappStatus, string> = { active: "Active", maintenance: "Maintenance", inactive: "Inactive" };
export const RAPP_TONE: Record<RappStatus, Tone> = { active: "ok", maintenance: "warn", inactive: "danger" };
export const LINES = [100, 300, 1000] as const;
export const PORTAL_LEVELS = ["all", "error", "warn", "info", "debug"] as const;
export const PAGE_SIZE = 20;
export const MIN_POLL_MS = 5000;

export const rappStatus = (podStatus?: string): RappStatus =>
  podStatus === "Running" ? "active" : podStatus === "Dormant" || podStatus === "Unknown" || !podStatus ? "inactive" : "maintenance";

export const pollMs = (v: number | undefined, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(v, MIN_POLL_MS) : fallback);

export function hostOf(url: string | undefined, fallback: string): string {
  try {
    return url ? new URL(url).hostname : fallback;
  } catch {
    return fallback;
  }
}

export function rappLink(r: RappRaw, host: string): string {
  if (r.dashboardRelayPort && host) return `http://${host}:${r.dashboardRelayPort}`;
  return /^https?:\/\//.test(r.dashboardUrl ?? "") ? (r.dashboardUrl as string) : "";
}

export function toRapps(list: RappRaw[] | undefined, host: string): Rapp[] {
  return (list ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    namespace: r.namespace ?? "",
    version: r.version ?? "",
    status: rappStatus(r.podStatus),
    running: r.podStatus === "Running",
    url: rappLink(r, host),
    problem: r.podStatusReason ?? "",
  }));
}

export function ageText(seconds: string | number | undefined): string {
  const n = Number(seconds);
  if (seconds === undefined || seconds === "" || !Number.isFinite(n) || n < 0) return "—";
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return m ? `${m}m` : `${Math.floor(n)}s`;
}

export const restartsOf = (c: Comp) => Number(c.details?.restartCount) || 0;
export const statusText = (c: Comp) => (c.absent ? "Not installed" : COMP_TEXT[c.status] ?? COMP_TEXT.unknown);
export const statusTone = (c: Comp): Tone => (c.absent ? "idle" : COMP_TONE[c.status] ?? "idle");

export function overview(rapps: Rapp[], comps: Comp[], rics: Ric[]) {
  const installed = comps.filter((c) => !c.absent);
  return {
    rapps: rapps.length,
    active: rapps.filter((r) => r.status === "active").length,
    installed: installed.length,
    healthy: installed.filter((c) => c.status === "healthy").length,
    down: installed.filter((c) => c.status === "down").length,
    rics: rics.length,
    ricsUp: rics.filter((r) => r.status === "AVAILABLE").length,
    pods: rapps.length,
    podsRunning: rapps.filter((r) => r.running).length,
    elements: rics.reduce((n, r) => n + (r.managedElements?.length ?? 0), 0),
  };
}

export type LogSource = "portal" | `smo:${string}` | `rapp:${string}`;

export function logPath(source: string, lines: number, level: string): string | null {
  const n = Math.min(Math.max(Math.floor(lines) || 200, 1), 5000);
  if (source === "portal") return `/portal/logs?lines=${n}${level && level !== "all" ? `&level=${encodeURIComponent(level)}` : ""}`;
  const [kind, ...rest] = source.split(":");
  const id = rest.join(":");
  if (!id) return null;
  if (kind === "smo") return `/health/smo/${encodeURIComponent(id)}/logs?lines=${n}`;
  if (kind === "rapp") return `/rapps/logs/${encodeURIComponent(id)}?lines=${n}`;
  return null;
}

export const pickLines = (v: unknown): number => (LINES as readonly number[]).includes(Number(v)) ? Number(v) : LINES[0];

export function auditPath(page: number): string {
  return `/audits?page=${Math.max(1, Math.floor(page) || 1)}&limit=${PAGE_SIZE}`;
}

export const mostAccessed = (s: AuditStats) => (s.mostAccessedRapp && s.mostAccessedRapp.count > 0 ? s.mostAccessedRapp.name : "None yet");

export function portalText(logs: string): string {
  return logs
    .split("\n")
    .map((l) => {
      try {
        const j = JSON.parse(l);
        if (j && typeof j.message === "string") return `${j.timestamp ?? ""} ${String(j.level ?? "info").toUpperCase()} ${j.message}`.trim();
      } catch {
        return l;
      }
      return l;
    })
    .join("\n");
}

export const TABS = [
  { value: "overview", label: "Overview" },
  { value: "health", label: "Health" },
  { value: "rapps", label: "rApps" },
  { value: "agents", label: "Agents" },
  { value: "logs", label: "Logs" },
  { value: "audit", label: "Audit" },
] as const;
export type TabId = (typeof TABS)[number]["value"];

export const pickTab = (v: unknown): TabId => TABS.find((t) => t.value === v)?.value ?? "overview";

export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
