// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));

import { UnmsConsole } from "./UnmsConsole";
import { SignIn } from "./SignIn";
import { OverviewTab } from "./OverviewTab";
import { HealthTab } from "./HealthTab";
import { RappsTab } from "./RappsTab";
import { AuditTab } from "./AuditTab";

function render(el: ReactElement, seed: [unknown[], unknown][] = []): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed.forEach(([k, v]) => qc.setQueryData(k, v));
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}

const comps = [
  { id: "rm", name: "rApp Manager", namespace: "nonrtric", status: "healthy", details: { ageSeconds: "574211", restartCount: "13" } },
  { id: "mi", name: "MinIO", status: "unknown", absent: true },
];
const rapps = [
  { id: "a", name: "pci-planning", version: "2.1.0", podStatus: "Running", dashboardRelayPort: 40090 },
  { id: "b", name: "idle-rapp", version: "1.0.0", podStatus: "Dormant" },
];

describe("UNMS console", () => {
  it("renders the head and no sign-in before the session is read", () => {
    const h = render(<UnmsConsole />);
    expect(h).toContain("Monitor UNMS, the SMO operations portal");
    expect(h).not.toContain("Sign in to UNMS");
  });
  it("renders the sign-in card with the defaults", () => {
    const h = render(<SignIn onSignIn={async () => undefined} />);
    expect(h).toContain('value="admin"');
    expect(h).toContain('autoComplete="current-password"');
    expect(h).toContain("Show");
  });
  it("renders the overview tiles and the component table", () => {
    const h = render(<OverviewTab />, [[["unms", "/rapps/live"], rapps], [["unms", "/health/smo"], comps], [["unms", "/rics"], [{ id: "r", name: "ric1", address: "ric1", status: "UNAVAILABLE" }]]]);
    for (const t of ["SMO health", "1/1", "Near-RT RICs", "0/1", "Pods", "rApp Manager", "6d 15h ↻13", "Healthy"]) expect(h).toContain(t);
    expect(h).toContain("Unavailable");
  });
  it("renders the health table with an unselected log", () => {
    const h = render(<HealthTab />, [[["unms", "/health/smo"], comps]]);
    expect(h).toContain("Not installed");
    expect(h).toContain("Select a component");
  });
  it("renders rApp cards with Open only when there is a dashboard", () => {
    const h = render(<RappsTab />, [[["unms", "/rapps/live"], rapps], [["smo", "unms-site"], { url: "http://10.0.0.5:3000" }]]);
    expect(h).toContain('target="_blank"');
    expect(h).toContain('rel="noreferrer"');
    expect(h).toContain("v2.1.0");
    expect(h).toContain('href="http://10.0.0.5:40090"');
    expect(h).toContain("No dashboard");
  });
  it("renders the audit table and the pager", () => {
    const page = { logs: [{ id: "1", timestamp: "2026-11-26T10:00:00Z", username: "admin", action: "open", rappName: "x", ipAddress: "10.0.0.1" }], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } };
    const h = render(<AuditTab />, [[["unms", "/audits/stats"], { totalAccesses: 1, todayAccesses: 1, uniqueUsers: 1, mostAccessedRapp: { name: "x", count: 1 } }], [["unms", "/audits?page=1&limit=20"], page]]);
    for (const t of ["Total accesses", "Operator", "admin", "Page 1 of 1 (1 total)", "Previous", "Next"]) expect(h).toContain(t);
  });
});
