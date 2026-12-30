// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UStatus } from "./unmsLogic";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/apps/unms" }));
const auth = { role: 1 };
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: auth }) }));
// a string render runs no effects: the deploy windows start as read (in a browser an effect reads them first)
jest.mock("@/components/tossi/deploy/windows", () => {
  const real = jest.requireActual("@/components/tossi/deploy/windows");
  return { ...real, useDeployWindows: (page: string) => ({ ...real.useDeployWindows(page), ready: true }) };
});

import { UnmsPage } from "./UnmsPage";

const BASE: UStatus = {
  target: "host", installed: false, ready: false, url: "", image: "", aif: false, aif_containers: 0, pod: null,
  aif_info: { home: "/opt/aif", installed: false, expires: null, hours: null, containers: [] },
  outside: { unms_units: [], aif: null },
};

function page(st: UStatus, jobs: unknown[] = []): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["smo", "targets"], { targets: ["host"], selected: "host" });
  qc.setQueryData(["smo", "unms-full", "host"], st);
  qc.setQueryData(["smo", "jobs"], jobs);
  qc.setQueryData(["smo", "unms-issues"], { issues: [] });
  return renderToString(<QueryClientProvider client={qc}><UnmsPage /></QueryClientProvider>);
}

describe("UNMS page", () => {
  it("renders from the agent's error shape", () => {
    expect(page({ target: "host", installed: false, why: "no" } as unknown as UStatus)).toContain("Deploy UNMS");
  });
  it("shows the deploy form when UNMS is not installed", () => {
    const h = page(BASE);
    expect(h).toContain("Optional, off by default");
    expect(h).toContain("Only for UNMS.");
    expect(h).not.toContain("Deploy UNMS + AIF");
    expect(h).toContain("Confirm the admin password");
    expect(h).not.toContain("Redeploy");
  });
  it("shows the actions when UNMS is installed", () => {
    const h = page({ ...BASE, installed: true, ready: true, url: "http://x:3000", aif: true, aif_info: { ...BASE.aif_info, installed: true, expires: 1, containers: [{ name: "gw", state: "running", status: "Up", group: "service" }] } });
    for (const t of ["Restart", "Redeploy", "Change password", "Remove UNMS", "Remove AIF", "running"]) expect(h).toContain(t);
    expect(h).not.toContain("Change the admin password");
    expect(h).not.toContain("current-password");
    expect(h).not.toContain("Deploy UNMS + AIF");
  });
  it("lays the facts out as label and value, and the delegations row", () => {
    const pod = { name: "p-1", phase: "Running", ready: true, restarts: 0, reason: "", since: null };
    const exp = Math.floor(Date.now() / 1000) + 3 * 86400 + 3600;
    const h = page({ ...BASE, installed: true, ready: true, image: "img:1", aif: true, aif_containers: 16, pod,
      aif_info: { ...BASE.aif_info, installed: true, expires: exp, hours: 720, containers: [] } });
    for (const l of ["Image", "Pod", "Restarts", "Up since", "AIF"]) expect(h).toContain(`<dt class="t-faint">${l}</dt>`);
    expect(h).toContain("3 days left</span>");
    expect(h).toContain("<span>30 days</span>");
    for (const t of ["Renew now", "Change lifetime", "Set and renew"]) expect(h).toContain(t);
  });
  it.each<[string, UStatus["aif_info"]["passwords"], number, string | null]>([
    ["defaults, to an admin", { default: true, changed: null }, 1, "Default, never changed (adminpw and provisionerpw). Redeploy UNMS can change them."],
    ["defaults, to others without the names", { default: true, changed: null }, 0, "Default, never changed"],
    ["the date of a change, to an admin", { default: false, changed: Date.UTC(2026, 11, 29, 12) / 1000 }, 1, "Changed on 29 Dec 2026. Redeploy UNMS can change them."],
    ["the date of a change, to others", { default: false, changed: Date.UTC(2026, 11, 29, 12) / 1000 }, 0, "Changed on 29 Dec 2026"],
    ["nothing when the agent does not say", undefined, 1, null],
  ])("says of the AIF passwords: %s", (_, passwords, role, said) => {
    auth.role = role;
    const h = page({ ...BASE, installed: true, aif_info: { ...BASE.aif_info, installed: true, passwords } });
    auth.role = 1;
    expect(h.match(/Passwords<\/span><span>([^<]*)<\/span>/)?.[1] ?? null).toBe(said);
    if (role === 0 || !said) expect(h).not.toContain("adminpw");
    if (!said) expect(h).not.toContain("Passwords");
  });
  it("heads the past jobs column Date", () => {
    const job = (id: string) => ({ id, action: "unms-restart", state: "ok", started: 1000, ended: 1010, steps: [], log: "" });
    const h = page({ ...BASE, installed: true }, [job("a"), job("b")]);
    expect(h).toContain("<th>Date</th>");
    expect(h).not.toContain("<th>When</th>");
  });
  it("warns about an AIF outside and replaces nothing by default", () => {
    const h = page({ ...BASE, outside: { unms_units: [], aif: { home: "/srv/old-aif", running: 3, total: 9 } } });
    expect(h).toContain("/srv/old-aif");
    expect(h).not.toContain("Replace it (its data is backed up first)");
    expect(h).toMatch(/<button[^>]*t-btn--primary[^>]*disabled/);
  });
});

describe("UNMS page with a remote server and the agent down", () => {
  it("shows the problem card, not this cluster's UNMS", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["smo", "targets"], { targets: ["far"], selected: "far" });
    qc.getQueryCache().build(qc, { queryKey: ["smo", "unms-full", "far"] }).setState({ status: "error", error: new Error("down"), fetchStatus: "idle", errorUpdatedAt: 2, dataUpdatedAt: 0 });
    const h = renderToString(<QueryClientProvider client={qc}><UnmsPage /></QueryClientProvider>);
    expect(h).toContain("Cannot read UNMS");
    expect(h).not.toContain("Live from the cluster");
  });
});
