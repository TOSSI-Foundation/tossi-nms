// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { classB, dappsText, parseDapps, rates } from "./data";

test("DAPPS reads and writes package ids with @shadow", () => {
  const m = parseDapps(" ref:ref_scheduler_cpu, pkg:3f2a1b4c5d6e@shadow,,");
  expect(Array.from(m)).toEqual([["ref:ref_scheduler_cpu", "active"], ["pkg:3f2a1b4c5d6e", "shadow"]]);
  expect(dappsText(m)).toBe("ref:ref_scheduler_cpu,pkg:3f2a1b4c5d6e@shadow");
  expect(parseDapps(undefined).size).toBe(0);
});

test("rates and Class B sums between two samples", () => {
  const a = { at: 10_000, metrics: { "class_b.policy.invocations": 25018, "class_b.policy.accepted": 25000, "class_b.policy.dapp_time_ns": 50_000_000 } };
  const b = { at: 13_000, metrics: { "class_b.policy.invocations": 31018, "class_b.policy.accepted": 31000, "class_b.policy.dapp_time_ns": 62_600_000 } };
  expect(rates(a, b)["class_b.policy.invocations"]).toBe(2000);
  expect(rates(b, a)).toEqual({});
  const x = classB(a, b);
  expect(x.perSec).toBe(2000);
  expect(x.acceptedShare).toBe(1);
  expect(x.nsPerCall).toBe(2100);
  expect(classB(null, a).acceptedShare).toBeCloseTo(25000 / 25018);
});
