// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { stackOf } from "./data";

const stacks = [{ name: "rfsim-gnb", components: ["rfsim"] }, { name: "rfsim-cu-du", components: ["rfsim"] }, { name: "split72", components: ["gnb"] }];
const run = (release: string, started: string | null) => ({ source: "ran" as const, release, started });

test("a run's stack: the only stack of its release, else the one deployed last before it, else the release", () => {
  expect(stackOf(run("gnb", "2026-11-16T09:44:36Z"), stacks, [])).toBe("split72");
  const t = Date.parse("2026-11-16T09:44:36Z") / 1000;
  const jobs = [{ stack: "rfsim-gnb", action: "all", started: t - 900 }, { stack: "rfsim-cu-du", action: "all", started: t - 120 },
    { stack: "rfsim-gnb", action: "stop", started: t - 60 }];
  expect(stackOf(run("rfsim", "2026-11-16T09:44:36Z"), stacks, jobs)).toBe("rfsim-cu-du");
  expect(stackOf(run("rfsim", null), stacks, [])).toBe("rfsim-gnb / rfsim-cu-du");
  expect(stackOf(run("by-hand", null), stacks, [])).toBe("by-hand");
  expect(stackOf({ source: "sim", release: "ai-ran-bsr", started: null }, stacks, [])).toBe("ai-ran-bsr");
});
