// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

export type RunStatus = "running" | "awaiting" | "paused" | "done" | "failed" | "blocked";

export type ChoiceOption = { label: string; value: string; tool?: string; input?: Record<string, unknown>; why?: string; recommended?: boolean };
export type Pending = { kind: "approval" | "file" | "choice"; tool: string; input?: Record<string, unknown>; thought?: string; prompt?: string; options?: ChoiceOption[] };
export type Turn = { turn: number; thought?: string; tool?: string; input?: Record<string, unknown>; observation?: string; raw?: string };
export type UndoStep = { tool: string; label: string };

export type AgentRun = {
  id: string;
  agentId: string;
  agentName: string;
  autonomy?: string;
  autonomyLabel?: string;
  status: RunStatus;
  task: string;
  pending?: Pending;
  turns?: Turn[];
  toolsCalled?: string[];
  undo?: UndoStep[];
  reverted?: string;
  summary?: string;
  startedAt: string;
  endedAt?: string;
};

export type Agent = { id: string; name: string; role: string; goal?: string; toolCount?: number };
export type Governance = { autonomy: string; label?: string; frozen?: boolean };
export type Dispatched = { routedTo?: unknown; why?: string; run?: AgentRun | null };

export type RunAction = "approve" | "deny" | "cancel" | "revert" | "provide" | "choose";

export const WAITING: RunStatus[] = ["awaiting", "paused"];
export const isWaiting = (r: Pick<AgentRun, "status">) => WAITING.includes(r.status);
export const isLive = (r: Pick<AgentRun, "status">) => r.status === "running";

export function orderRuns(runs: AgentRun[]): AgentRun[] {
  const at = (r: AgentRun) => Date.parse(r.startedAt) || 0;
  return [...runs].sort((a, b) => Number(isWaiting(b)) - Number(isWaiting(a)) || at(b) - at(a));
}

export const waitingCount = (runs: AgentRun[]) => runs.filter(isWaiting).length;

export function allowedActions(run: AgentRun): RunAction[] {
  if (run.status === "awaiting") {
    const kind = run.pending?.kind;
    if (kind === "approval") return ["approve", "deny", "cancel"];
    if (kind === "choice") return ["choose", "deny", "cancel"];
    if (kind === "file") return ["provide", "cancel"];
    return ["cancel"];
  }
  if (run.status === "running" || run.status === "paused") return ["cancel"];
  if (!run.reverted && (run.undo?.length ?? 0) > 0) return ["revert"];
  return [];
}

export const needsConfirm = (a: RunAction) => a === "approve" || a === "revert" || a === "cancel";

export const pollMs = (runs: AgentRun[] | undefined) => (runs?.some(isLive) ? 2000 : 6000);
export const detailMs = (run: AgentRun | undefined) => (!run ? 3000 : isLive(run) ? 2000 : isWaiting(run) ? 4000 : undefined);

export function runSeconds(r: AgentRun, now: number): number {
  const start = Date.parse(r.startedAt);
  const end = r.endedAt ? Date.parse(r.endedAt) : now;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, (end - start) / 1000) : NaN;
}

export function statusTone(s: RunStatus): "info" | "warn" | "ok" | "danger" {
  if (s === "running") return "info";
  if (s === "awaiting" || s === "paused") return "warn";
  return s === "done" ? "ok" : "danger";
}

export const statusWord = (r: AgentRun) =>
  r.status === "awaiting" ? "awaiting operator" : r.status === "paused" ? "held" : r.status === "blocked" ? "blocked" : r.status;
