// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { byDay, fromServer, history, masked, suggestions, type Message } from "./copilot";

describe("the copilot's page context", () => {
  it("never sends a SIM key or OPc, even when an admin has one on screen", () => {
    const k = "5122250214c33e723a5dd523fc145fc0";
    expect(masked(`K ${k} OPc 981d464c7c52eb6e5036234984ad0bcf IMSI 001010000000001`)).toBe("K [hidden] OPc [hidden] IMSI 001010000000001");
  });

  it("sends the last turns that were answered, never a failed one", () => {
    const m = (role: "user" | "assistant", text: string, failed = false): Message => ({ id: text, role, text, at: 0, ...(failed ? { failed: { error: "x" } } : {}) });
    const h = history([m("user", "why?"), m("assistant", "the registry timed out"), m("user", "again"), m("assistant", "", true)]);
    expect(h).toEqual([{ role: "user", content: "why?" }, { role: "assistant", content: "the registry timed out" }, { role: "user", content: "again" }]);
  });

  it("offers to fix a failed deploy first", () => {
    expect(suggestions("/core/deploy", "The last deploy stopped")[1]).toBe("Fix the failed deploy");
    expect(suggestions("/overview", null)).toContain("What needs my attention?");
  });
});

describe("the kept conversations", () => {
  test("by when they were last active: today, yesterday, the previous 7 days, then by month", () => {
    const now = new Date(2026, 11, 8, 15, 0).getTime();
    const at = (d: number, h = 10) => new Date(2026, 11, d, h).getTime();
    const g = byDay([{ updated: at(8, 9) }, { updated: at(7) }, { updated: at(3) }, { updated: new Date(2026, 10, 20).getTime() }, { updated: at(8, 14) }], now);
    expect(g.map((x) => [x.label, x.items.length])).toEqual([["Today", 2], ["Yesterday", 1], ["Previous 7 days", 1], ["November 2026", 1]]);
    expect(g[0].items[0].updated).toBe(at(8, 14)); // the latest first
  });

  test("a kept message as the panel draws it: its view whole, what became of each fix, a failure said", () => {
    const m = fromServer({ id: "a1", role: "assistant", text: "Done.", at: 5, state: "done",
      view: { state: "done", steps: [{ kind: "auto", tool: "t", label: "Retried", state: "ok" }], proposals: [] },
      decided: { p1: { ok: true, text: "ran", by: "ana", at: 6 } }, feedback: { up: true, by: "ana" } });
    expect(m.view).toMatchObject({ state: "done", answer: "", steps: [{ label: "Retried" }], proposals: [] });
    expect(m.decided?.p1).toEqual({ ok: true, text: "ran", by: "ana", at: 6 });
    expect(m.feedback).toEqual({ up: true, by: "ana" });
    expect(fromServer({ id: "a2", role: "assistant", text: "", at: 1, state: "interrupted", failed: { code: "gone" } }).failed)
      .toEqual({ code: "gone", error: "the copilot stopped" });
    expect(fromServer({ id: "q", role: "user", text: "hi", at: 1 }).view).toBeUndefined();
  });
});
