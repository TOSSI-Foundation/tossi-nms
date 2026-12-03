// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { readStored } from "./unmsApi";
import { deployedRecently, operatorsText, gatewayName, leftText, lifeDays, logSource, pickLines, pickJob, withDefaults, barTone, daysLeft, instState, issueChip, jobLabel, jobPct, logFor, newPasswordWhy, splitLog, type UStatus } from "./unmsLogic";

const step = (state: "done" | "current" | "todo" | "failed", label = "UNMS: x") => ({ label, state });

describe("progress", () => {
  it("counts a current step as half, against the planned total", () => {
    expect(jobPct({ state: "running", total: 4, steps: [step("done"), step("current")] })).toBe(38);
  });
  it("uses the step count when it is larger than the total, and is 100 when ok", () => {
    expect(jobPct({ state: "running", total: 0, steps: [step("done"), step("todo")] })).toBe(50);
    expect(jobPct({ state: "ok", total: 9, steps: [step("done")] })).toBe(100);
    expect(jobPct({ state: "running", total: 0, steps: [] })).toBe(0);
  });
  it("labels the end of a job and colours by action", () => {
    expect(jobLabel({ state: "failed", steps: [step("done"), step("failed", "AIF: net")] })).toBe("Failed at: AIF: net");
    expect(jobLabel({ state: "ok", steps: [] })).toBe("Done");
    expect(jobLabel({ state: "cancelled", steps: [] })).toBe("Cancelled");
    expect(jobLabel({ state: "running", steps: [step("current", "UNMS: up")] })).toBe("UNMS: up");
    expect(barTone({ action: "unms-deploy", state: "running" })).toBe("teal");
    expect(barTone({ action: "unms-deploy", state: "failed" })).toBe("rose");
  });
});

describe("log split", () => {
  const log = "job header\n== UNMS: a\nu1\n== AIF: b\na1\n== UNMS: c\nu2";
  it("splits on == lines by label prefix", () => {
    expect(splitLog(log).map((b) => b.who)).toEqual(["both", "unms", "aif", "unms"]);
  });
  it("shows the header in every view", () => {
    expect(logFor(log, "all")).toBe(log);
    expect(logFor(log, "unms")).toBe("job header\n== UNMS: a\nu1\n== UNMS: c\nu2");
    expect(logFor(log, "aif")).toBe("job header\n== AIF: b\na1");
  });
});

describe("small helpers", () => {
  it("issue chip text", () => {
    expect([issueChip(0), issueChip(1), issueChip(3)]).toEqual(["", "1 thing needs attention", "3 things need attention"]);
  });
  it("days left and password check", () => {
    expect(daysLeft(1000 + 3 * 86400 + 10, 1_000_000)).toBe(3);
    expect(newPasswordWhy("short", "short")).not.toBe("");
    expect(newPasswordWhy("longenough", "other")).not.toBe("");
    expect(newPasswordWhy("longenough", "longenough")).toBe("");
  });
  it("install state", () => {
    const pod = { name: "p", phase: "Running", ready: false, restarts: 0, reason: "", since: null };
    expect(instState({ installed: false } as UStatus)).toBe("none");
    expect(instState({ installed: true, ready: true } as UStatus)).toBe("running");
    expect(instState({ installed: true, ready: false, pod } as UStatus)).toBe("starting");
    expect(instState({ installed: true, ready: false, pod: { ...pod, restarts: 4 } } as UStatus)).toBe("failing");
  });
});

describe("status defaults and job pick", () => {
  it("fills what an error or old agent leaves out", () => {
    const s = withDefaults({ target: "h", installed: false });
    expect(s.pod).toBeNull();
    expect(s.aif_info.containers).toEqual([]);
    expect(s.outside).toEqual({ unms_units: [], aif: null });
  });
  const job = (id: string, state: "running" | "ok", action = "unms-deploy") => ({ id, action, state, steps: [] }) as unknown as Parameters<typeof pickJob>[0][number];
  it("shows the running job over an ended picked one", () => {
    const jobs = [job("b", "running"), job("a", "ok")];
    expect(pickJob(jobs, "a")).toBe("b");
    expect(pickJob([job("a", "ok")], "a")).toBe("a");
    expect(pickJob(jobs, "new")).toBe("new");
    expect(pickJob(jobs, null)).toBe("b");
    const done = (id: string, ended: number) => ({ id, action: "unms-deploy", state: "ok", steps: [], started: ended - 60, ended }) as unknown as Parameters<typeof pickJob>[0][number];
    expect(pickJob([done("old", 1000)], null, 1000 + 601)).toBeNull();
    expect(pickJob([done("new", 1000)], null, 1000 + 120)).toBe("new");
    expect(pickJob([done("old", 1000)], "old", 5000)).toBe("old");
    expect(pickJob([done("new", 1000)], "", 1100)).toBeNull();
    expect(pickJob(jobs, "")).toBe("b");
  });
});

describe("delegations and log helpers", () => {
  it("shows the lifetime in days and the days left", () => {
    expect([lifeDays(720), lifeDays(null), lifeDays(0)]).toEqual([30, null, null]);
    expect([leftText(3), leftText(1), leftText(-1)]).toEqual(["3 days left", "1 day left", "expired"]);
    expect(barTone({ action: "aif-delegations", state: "running" })).toBe("navy");
  });
  it("defaults the log source to the gateway container", () => {
    const names = ["fabric-peer", "aif-gateway-1"];
    expect(gatewayName(names)).toBe("aif-gateway-1");
    expect([logSource("", names), logSource("unms", names), logSource("gone", [])]).toEqual(["aif-gateway-1", "unms", "unms"]);
    expect([pickLines(1000), pickLines(7)]).toEqual([1000, 300]);
  });
  it("falls back when localStorage is not there or throws", () => {
    expect(readStored("k", 5)).toBe(5);
    const g = globalThis as unknown as { window?: unknown };
    g.window = { localStorage: { getItem: () => { throw new Error("blocked"); } } };
    expect(readStored("k", "x")).toBe("x");
    g.window = { localStorage: { getItem: () => "{bad" } };
    expect(readStored("k", 1)).toBe(1);
    g.window = { localStorage: { getItem: () => "42" } };
    expect(readStored("k", 1)).toBe(42);
    delete g.window;
  });
});

describe("sign-in names after a deploy", () => {
  const j = (action: string, state: string, ended: number) => ({ id: action, action, state, steps: [], started: ended - 60, ended }) as unknown as Parameters<typeof deployedRecently>[0][number];
  it("shows for 10 minutes after a deploy or redeploy that worked", () => {
    expect(deployedRecently([j("unms-redeploy", "ok", 1000)], 1000 + 300)).toBe(true);
    expect(deployedRecently([j("unms-redeploy", "ok", 1000)], 1000 + 601)).toBe(false);
    expect(deployedRecently([j("unms-deploy", "failed", 1000)], 1100)).toBe(false);
    expect(deployedRecently([j("unms-restart", "ok", 1000)], 1100)).toBe(false);
  });
  it("lists the names with their roles", () => {
    expect(operatorsText([{ name: "admin", role: "admin" }, { name: "ana", role: "viewer" }])).toBe("admin (admin) · ana (viewer)");
  });
});
