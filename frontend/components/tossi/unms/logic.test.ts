// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { sessionFrom, tokenClaims } from "./api";
import { ageText, auditPath, hostOf, logPath, mostAccessed, overview, pickLines, pickTab, pollMs, portalText, rappLink, rappStatus, toRapps, type Comp } from "./logic";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (o: object) => `${b64(o)}.sig`;

describe("session", () => {
  it("decodes the role and the expiry (ms) from the token payload", () => {
    expect(tokenClaims(token({ sub: "ann", role: "admin", exp: 1234 }))).toEqual({ user: "ann", role: "admin", exp: 1234 });
    expect(tokenClaims(token({ sub: "bob", role: "other", exp: 5 }))?.role).toBe("viewer");
  });
  it("gives null for a token that is not one", () => {
    expect(tokenClaims("nope")).toBeNull();
    expect(tokenClaims(token({ sub: "x" }))).toBeNull();
  });
  it("builds the session from the login answer, falling back to the token and the lifetime", () => {
    const t = token({ sub: "ann", role: "viewer", exp: 99 });
    expect(sessionFrom({ token: t, operator: "ann", role: "admin" })).toEqual({ token: t, user: "ann", role: "admin", exp: 99 });
    expect(sessionFrom({ token: t })).toEqual({ token: t, user: "ann", role: "viewer", exp: 99 });
    expect(sessionFrom({ token: "opaque", operator: "z", role: "admin", expiresInMs: 1000 }, 500)).toEqual({ token: "opaque", user: "z", role: "admin", exp: 1500 });
    expect(sessionFrom({ operator: "z" })).toBeNull();
    expect(sessionFrom({ token: "opaque", operator: "z" })).toBeNull();
  });
});

describe("rApps", () => {
  it("maps the pod state to a status", () => {
    expect([rappStatus("Running"), rappStatus("Pending"), rappStatus("Dormant"), rappStatus(undefined)]).toEqual(["active", "maintenance", "inactive", "inactive"]);
  });
  it("opens the relay port on the UNMS host, else the published url, never a script url", () => {
    expect(rappLink({ id: "a", name: "a", dashboardRelayPort: 40090, dashboardUrl: "http://x:1" }, "10.0.0.5")).toBe("http://10.0.0.5:40090");
    expect(rappLink({ id: "a", name: "a", dashboardUrl: "http://x:1" }, "h")).toBe("http://x:1");
    expect(rappLink({ id: "a", name: "a", dashboardUrl: "javascript:alert(1)" }, "h")).toBe("");
    expect(rappLink({ id: "a", name: "a" }, "h")).toBe("");
  });
  it("lists them with a running flag", () => {
    const r = toRapps([{ id: "a", name: "A", podStatus: "Running", version: "1.0" }, { id: "b", name: "B" }], "h");
    expect(r.map((x) => [x.status, x.running])).toEqual([["active", true], ["inactive", false]]);
  });
  it("reads the host of the UNMS url", () => {
    expect(hostOf("http://192.168.1.114:3000", "f")).toBe("192.168.1.114");
    expect(hostOf("", "f")).toBe("f");
    expect(hostOf("not a url", "f")).toBe("f");
  });
});

describe("overview", () => {
  it("counts installed components only, and pods from the rApps", () => {
    const comps: Comp[] = [
      { id: "a", name: "A", status: "healthy" },
      { id: "b", name: "B", status: "down" },
      { id: "c", name: "C", status: "unknown", absent: true },
    ];
    const rapps = toRapps([{ id: "a", name: "A", podStatus: "Running" }, { id: "b", name: "B", podStatus: "Pending" }], "h");
    const o = overview(rapps, comps, [{ id: "r", name: "r", status: "AVAILABLE", managedElements: ["x", "y"] }, { id: "s", name: "s", status: "UNAVAILABLE" }]);
    expect(o).toMatchObject({ rapps: 2, active: 1, installed: 2, healthy: 1, down: 1, rics: 2, ricsUp: 1, podsRunning: 1, pods: 2, elements: 2 });
  });
});

describe("helpers", () => {
  it("formats an age", () => {
    expect([ageText("574211"), ageText(3600), ageText(90), ageText(5), ageText(undefined), ageText("x")]).toEqual(["6d 15h", "1h", "1m", "5s", "—", "—"]);
  });
  it("keeps the poll at or above the floor", () => {
    expect([pollMs(1000, 30000), pollMs(15000, 30000), pollMs(undefined, 30000)]).toEqual([5000, 15000, 30000]);
  });
  it("builds the log paths", () => {
    expect(logPath("portal", 100, "all")).toBe("/portal/logs?lines=100");
    expect(logPath("portal", 300, "warn")).toBe("/portal/logs?lines=300&level=warn");
    expect(logPath("smo:pms", 1000, "warn")).toBe("/health/smo/pms/logs?lines=1000");
    expect(logPath("rapp:nonrtric/pms", 100, "")).toBe("/rapps/logs/nonrtric%2Fpms?lines=100");
    expect(logPath("rapp:", 100, "")).toBeNull();
    expect(logPath("x:y", 100, "")).toBeNull();
  });
  it("only offers 100, 300 and 1000 lines", () => {
    expect([pickLines(300), pickLines(7), pickLines("1000")]).toEqual([300, 100, 1000]);
  });
  it("remembers only a tab that exists", () => {
    expect([pickTab("audit"), pickTab("agents"), pickTab("zzz"), pickTab(null)]).toEqual(["audit", "agents", "overview", "overview"]);
  });
  it("pages the audit and names the most accessed rApp", () => {
    expect(auditPath(0)).toBe("/audits?page=1&limit=20");
    expect(auditPath(3)).toBe("/audits?page=3&limit=20");
    expect(mostAccessed({ totalAccesses: 0, todayAccesses: 0, uniqueUsers: 0, mostAccessedRapp: { name: "N/A", count: 0 } })).toBe("None yet");
    expect(mostAccessed({ totalAccesses: 4, todayAccesses: 1, uniqueUsers: 1, mostAccessedRapp: { name: "x", count: 4 } })).toBe("x");
  });
  it("shows a portal json line as time, level and message", () => {
    expect(portalText('{"level":"info","message":"GET /x 200","timestamp":"T"}\nplain')).toBe("T INFO GET /x 200\nplain");
  });
});
