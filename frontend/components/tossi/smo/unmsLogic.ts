// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import type { Job } from "@/utils/smo/api";

export type UJob = Omit<Job, "action"> & { action: string; total?: number };
export type Pod = { name: string; phase: string; ready: boolean; restarts: number; reason: string; since: number | null };
export type AifBox = { name: string; state: string; status: string; group: "service" | "fabric" | "chaincode"; memory?: number | null };
export type AifInfo = { home: string; installed: boolean; expires: number | null; hours: number | null; containers: AifBox[]; passwords?: { default: boolean; changed: number | null } | null };
export type Outside = { unms_units: { name: string; active: boolean; enabled: boolean }[]; aif: null | { home: string; running: number; total: number } };
export type UStatus = {
  target: string; installed: boolean; ready: boolean; url: string; host_ips?: string[]; image: string; aif: boolean; aif_containers: number;
  pod: Pod | null; aif_info: AifInfo; outside: Outside; why?: string; operators?: { name: string; role: string }[];
};
export type Issue = { id: string; title: string; detail: string; solution: string; fixable: boolean; confirm: string };
export type LogView = "all" | "unms" | "aif";
export type InstState = "none" | "running" | "starting" | "failing";

export const ACTION_TEXT: Record<string, string> = {
  "unms-deploy": "Deploy UNMS",
  "unms-redeploy": "Redeploy UNMS",
  "unms-destroy": "Remove UNMS",
  "unms-restart": "Restart UNMS",
  "unms-password": "Change the admin password",
  "aif-restart": "Restart AIF",
  "aif-destroy": "Remove AIF",
  "aif-delegations": "Renew AIF delegations",
  "unms-fix": "Fix an issue",
  "unms-chartmuseum-install": "Install ChartMuseum",
  "unms-chartmuseum-verify": "Verify ChartMuseum",
};
export const actionText = (j: { action: string; flavour?: string }) =>
  j.action === "unms-fix" && j.flavour ? `Fix: ${j.flavour}` : ACTION_TEXT[j.action] ?? j.action;

export const isUnmsJob = (j: { action: string }) => j.action.startsWith("unms-") || j.action.startsWith("aif-");

export const RECENT_S = 600;

export const deployedRecently = (jobs: UJob[], now = Date.now() / 1000) =>
  jobs.some((j) => (j.action === "unms-deploy" || j.action === "unms-redeploy") && j.state === "ok" && now - (j.ended ?? 0) < RECENT_S);

export const operatorsText = (ops: { name: string; role: string }[] | undefined) => (ops ?? []).map((o) => `${o.name} (${o.role})`).join(" · ");

export function pickJob(jobs: UJob[], picked: string | null, now = Date.now() / 1000, isMine: (j: UJob) => boolean = isUnmsJob): string | null {
  const mine = jobs.filter(isMine);
  const running = mine.find((j) => j.state === "running");
  if (picked === "") return running?.id ?? null;
  const chosen = picked ? jobs.find((j) => j.id === picked) : undefined;
  if (picked && (!chosen || chosen.state === "running" || !running)) return picked;
  const last = mine[0];
  const fresh = last && now - (last.ended ?? now) < RECENT_S ? last : undefined;
  return (running ?? fresh)?.id ?? null;
}

export const EMPTY_AIF: AifInfo = { home: "", installed: false, expires: null, hours: null, containers: [] };
export function withDefaults(d: Partial<UStatus>): UStatus {
  return {
    target: "", installed: false, ready: false, url: "", image: "", aif: false, aif_containers: 0, ...d,
    pod: d.pod ?? null,
    aif_info: { ...EMPTY_AIF, ...d.aif_info, containers: d.aif_info?.containers ?? [] },
    outside: { unms_units: d.outside?.unms_units ?? [], aif: d.outside?.aif ?? null },
  };
}

export function jobPct(j: Pick<UJob, "state" | "steps" | "total">): number {
  if (j.state === "ok") return 100;
  const total = Math.max(j.total ?? 0, j.steps.length);
  if (!total) return 0;
  const done = j.steps.filter((s) => s.state === "done").length;
  const cur = j.steps.some((s) => s.state === "current") ? 0.5 : 0;
  return Math.min(100, Math.round(((done + cur) / total) * 100));
}

export function jobLabel(j: Pick<UJob, "state" | "steps">): string {
  const at = j.steps.find((s) => s.state === "current" || s.state === "failed");
  if (j.state === "ok") return "Done";
  if (j.state === "cancelled") return "Cancelled";
  if (j.state === "failed") return `Failed at: ${(at ?? j.steps[j.steps.length - 1])?.label ?? "the start"}`;
  return at?.label ?? "Starting";
}

const BAR: Record<string, string> = {
  "unms-deploy": "teal", "unms-redeploy": "violet", "unms-destroy": "rose", "aif-destroy": "rose",
  "unms-restart": "navy", "aif-restart": "navy", "aif-delegations": "navy", "unms-password": "navy", "unms-fix": "amber",
  "unms-chartmuseum-install": "teal", "unms-chartmuseum-verify": "navy",
};
export const barTone = (j: Pick<UJob, "action" | "state">) => (j.state === "failed" ? "rose" : BAR[j.action] ?? "teal");

export function splitLog(text: string): { who: "unms" | "aif" | "both"; text: string }[] {
  const out: { who: "unms" | "aif" | "both"; lines: string[] }[] = [{ who: "both", lines: [] }];
  for (const line of text.split("\n")) {
    if (line.startsWith("== ")) {
      const label = line.slice(3).trimStart();
      out.push({ who: label.startsWith("UNMS") ? "unms" : label.startsWith("AIF") ? "aif" : "both", lines: [] });
    }
    out[out.length - 1].lines.push(line);
  }
  return out.map((b) => ({ who: b.who, text: b.lines.join("\n") }));
}

export function logFor(text: string, view: LogView): string {
  if (view === "all") return text;
  return splitLog(text).filter((b) => b.who === "both" || b.who === view).map((b) => b.text).filter(Boolean).join("\n");
}

export const issueChip = (n: number) => (n <= 0 ? "" : n === 1 ? "1 thing needs attention" : `${n} things need attention`);

export function instState(st: UStatus | undefined): InstState {
  if (!st?.installed) return "none";
  if (st.ready) return "running";
  const p = st.pod;
  const bad = !!p && (p.restarts >= 3 || ["CrashLoopBackOff", "Error", "ImagePullBackOff", "ErrImagePull"].includes(p.reason));
  return bad ? "failing" : "starting";
}

export const daysLeft = (expires: number, now = Date.now()) => Math.floor((expires * 1000 - now) / 86_400_000);

export const lifeDays = (hours: number | null) => (hours && hours > 0 ? Math.max(1, Math.round(hours / 24)) : null);
export const leftText = (d: number) => (d < 0 ? "expired" : d === 1 ? "1 day left" : `${d} days left`);
export const renewWhy = (days: number) => (Number.isInteger(days) && days >= 1 && days <= 365 ? "" : "The lifetime is 1 to 365 days");
export const gatewayName = (names: string[]) => names.find((n) => n.toLowerCase().includes("gateway"));
export const logSource = (src: string, names: string[]) => (src === "unms" || names.includes(src) ? src : gatewayName(names) ?? "unms");
export const pickLines = (n: number) => (LINES.some((l) => l === n) ? n : 300);
export const pickView = (v: string): LogView => (v === "unms" || v === "aif" ? v : "all");

export function newPasswordWhy(pw: string, again: string): string {
  if (pw.length < 8) return "The password needs 8 characters or more";
  return pw !== again ? "The two passwords are not the same" : "";
}

export type AifPasswords = { admin: string; provisioner: string };
const AIF_PASSWORD_OK = /^[A-Za-z0-9._~-]{8,64}$/;
export function aifPasswordsWhy({ admin, provisioner }: AifPasswords): string {
  if (!admin && !provisioner) return "";
  if (!admin || !provisioner) return "Fill in both AIF passwords, or leave both empty";
  return [admin, provisioner].every((p) => AIF_PASSWORD_OK.test(p)) ? "" : "An AIF password has 8 to 64 characters: only letters, digits and . _ ~ -";
}

export const memoryText = (b: number | null | undefined) => (b == null ? "not known" : b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);
export const aifRunning = (c: AifBox[]) => c.filter((x) => x.state === "running").length;
export const GROUPS: { key: AifBox["group"]; title: string }[] = [
  { key: "service", title: "Services" }, { key: "fabric", title: "Fabric network" }, { key: "chaincode", title: "Chaincode" },
];
export const LINES = [100, 300, 1000] as const;
