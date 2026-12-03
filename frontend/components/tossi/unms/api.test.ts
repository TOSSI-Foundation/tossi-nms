// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { unmsGet, unmsSend } from "./api";

const store = new Map<string, string>();
const g = globalThis as unknown as { window: unknown; fetch: unknown };
const calls: { url: string; init: RequestInit }[] = [];

function answer(status: number, body: unknown) {
  g.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
}

beforeEach(() => {
  store.clear();
  calls.length = 0;
  g.window = { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } };
  store.set("tossi.unms.session", JSON.stringify({ token: "tok", user: "ann", role: "admin", exp: Date.now() + 60_000 }));
});

describe("unms calls", () => {
  it("sends the UNMS token in its own header, never as Authorization", async () => {
    answer(200, { ok: 1 });
    Object.defineProperty(globalThis, "document", { value: { cookie: "user_token=nms-tok" }, configurable: true });
    await unmsGet("/agents");
    const h = calls[0].init.headers as Record<string, string>;
    expect(calls[0].url).toBe("/api/unms/agents");
    expect(h["X-Operator-Session"]).toBe("tok");
    expect(h.Authorization).toBeUndefined();
    const env = process.env.NODE_ENV;
    Object.assign(process.env, { NODE_ENV: "production" });
    await unmsGet("/agents").finally(() => Object.assign(process.env, { NODE_ENV: env }));
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe("Bearer nms-tok");
  });
  it("signs out on a 401", async () => {
    answer(401, { error: "no" });
    await expect(unmsGet("/agents")).rejects.toThrow("Signed out: sign in to UNMS again");
    expect(store.has("tossi.unms.session")).toBe(false);
  });
  it("refuses a call without a session", async () => {
    store.clear();
    answer(200, {});
    await expect(unmsGet("/agents")).rejects.toThrow("Signed out");
    expect(calls).toHaveLength(0);
  });
  it("sends the body of a change as JSON and reads UNMS's error text", async () => {
    answer(200, { done: true });
    await expect(unmsSend("POST", "/x", { a: 1 })).resolves.toEqual({ done: true });
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.body).toBe('{"a":1}');
    answer(403, { error: "Failed", message: "admin only" });
    await expect(unmsSend("DELETE", "/x")).rejects.toThrow("Failed: admin only");
  });
});
