import { history, masked, suggestions, type Message } from "./copilot";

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
