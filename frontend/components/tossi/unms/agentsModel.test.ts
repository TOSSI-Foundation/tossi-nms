// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { allowedActions, detailMs, needsConfirm, orderRuns, pollMs, runSeconds, waitingCount } from "./agentsModel";
import type { AgentRun } from "./agentsModel";

const run = (id: string, status: AgentRun["status"], startedAt: string, over: Partial<AgentRun> = {}): AgentRun => ({ id, agentId: "a", agentName: "A", status, task: "t", startedAt, ...over });

describe("agents model", () => {
  it("puts runs waiting for the operator first, newest first within a group", () => {
    const out = orderRuns([run("old-done", "done", "2026-01-01T00:00:00Z"), run("new-done", "failed", "2026-01-03T00:00:00Z"), run("wait", "awaiting", "2026-01-02T00:00:00Z"), run("held", "paused", "2026-01-01T12:00:00Z")]);
    expect(out.map((r) => r.id)).toEqual(["wait", "held", "new-done", "old-done"]);
    expect(waitingCount(out)).toBe(2);
  });

  it("allows only the actions the state offers", () => {
    const p = (kind: "approval" | "choice" | "file") => run("x", "awaiting", "", { pending: { kind, tool: "t" } });
    expect(allowedActions(p("approval"))).toEqual(["approve", "deny", "cancel"]);
    expect(allowedActions(p("choice"))).toEqual(["choose", "deny", "cancel"]);
    expect(allowedActions(p("file"))).toEqual(["provide", "cancel"]);
    expect(allowedActions(run("x", "running", ""))).toEqual(["cancel"]);
    expect(allowedActions(run("x", "paused", ""))).toEqual(["cancel"]);
    expect(allowedActions(run("x", "done", ""))).toEqual([]);
    expect(allowedActions(run("x", "done", "", { undo: [{ tool: "t", label: "l" }] }))).toEqual(["revert"]);
    expect(allowedActions(run("x", "done", "", { undo: [{ tool: "t", label: "l" }], reverted: "yes" }))).toEqual([]);
  });

  it("asks once for approve, revert and cancel only", () => {
    expect(["approve", "revert", "cancel", "deny", "choose", "provide"].map((a) => needsConfirm(a as never))).toEqual([true, true, true, false, false, false]);
  });

  it("polls faster while a run is live and stops for finished detail", () => {
    expect(pollMs([run("a", "running", "")])).toBe(2000);
    expect(pollMs([run("a", "done", "")])).toBe(6000);
    expect(detailMs(run("a", "running", ""))).toBe(2000);
    expect(detailMs(run("a", "awaiting", ""))).toBe(4000);
    expect(detailMs(run("a", "done", ""))).toBeUndefined();
  });

  it("measures duration", () => {
    expect(runSeconds(run("a", "done", "2026-01-01T00:00:00Z", { endedAt: "2026-01-01T00:01:30Z" }), 0)).toBe(90);
    expect(runSeconds(run("a", "running", "2026-01-01T00:00:00Z"), Date.parse("2026-01-01T00:00:10Z"))).toBe(10);
  });
});
