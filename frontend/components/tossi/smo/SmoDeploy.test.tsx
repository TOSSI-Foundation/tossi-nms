// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The SMO Deploy page rendered once on the server (not a browser): the Deploy button stays off until the servers have been looked at
// and the chosen one can take the SMO.
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Choice, Job, ServerLook, Servers, Status } from "@/utils/smo/model";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/smo/deploy" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));
// a string render runs no effects: the deploy windows start as read (in a browser an effect reads them first)
jest.mock("@/components/tossi/deploy/windows", () => {
  const real = jest.requireActual("@/components/tossi/deploy/windows");
  return { ...real, useDeployWindows: (page: string) => ({ ...real.useDeployWindows(page), ready: true }) };
});

import { SmoDeploy } from "./SmoDeploy";

const CHOICES: Choice[] = [{ key: "nonrtric", name: "Non-RT RIC", default: true }];
const look = (over: Partial<ServerLook>): ServerLook => ({ name: "host", host: true, kind: "cluster", fits: true, recommended: false, summary: "A cluster with room.", blocks: [], ...over });
const IDLE = { target: "host", deployed: false, phase: "idle", namespaces: [], components: [], problems: [] } as unknown as Status;

function deployButton(servers: Servers | null): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["smo", "flavours"], { flavours: [], needs: { cpu: 20, mem_gb: 64, disk_gb: 100, k8s: "1.30", helm_min: "3.12.0", helm_max: "4.0.0" } });
  qc.setQueryData(["smo", "components"], { components: CHOICES });
  qc.setQueryData(["smo", "targets"], { targets: ["host"], selected: "host" });
  if (servers) qc.setQueryData(["smo", "servers"], servers);                     // no servers: still being looked at
  qc.setQueryData(["smo", "status", "host"], IDLE);
  qc.setQueryData(["smo", "jobs"], []);
  const html = renderToString(<QueryClientProvider client={qc}><SmoDeploy /></QueryClientProvider>);
  return html.match(/<button[^>]*t-btn--primary[^>]*>/)?.[0] ?? "";
}

describe("SMO Deploy button", () => {
  it("is off while the servers are still being looked at", () => {
    const b = deployButton(null);
    expect(b).toContain('disabled=""');
    expect(b).toContain('title="Looking at the servers first (step 1)"');
  });
  it("is off when the chosen server cannot take the SMO, and says why", () => {
    const b = deployButton({ selected: "host", servers: [look({ fits: false, kind: "shared", summary: "Pod slots: needs 80 free; found 55." })] });
    expect(b).toContain('disabled=""');
    expect(b).toContain("this server cannot take the SMO: Pod slots: needs 80 free; found 55.");
  });
  it("is on once the chosen server is listed and fits", () => {
    expect(deployButton({ selected: "host", servers: [look({})] })).not.toContain('disabled=""');
  });
});

// operator 2026-12-09: the page stopped ("A[eV.action] is undefined") while the agent ran a "unms-deploy" job. Every job the
// agent runs must render, and one it adds later (a name this page has never heard of) must render as its own words.
function withJob(action: string): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const job: Job = { id: "j1", action, flavour: "", target: "host", user: "admin", state: "running", rc: null, started: 1000, ended: null, steps: [{ label: "Start", state: "current" }], log: "", offset: 0 };
  qc.setQueryData(["smo", "flavours"], { flavours: [], needs: { cpu: 20, mem_gb: 64, disk_gb: 100, k8s: "1.30", helm_min: "3.12.0", helm_max: "4.0.0" } });
  qc.setQueryData(["smo", "components"], { components: CHOICES });
  qc.setQueryData(["smo", "targets"], { targets: ["host"], selected: "host" });
  qc.setQueryData(["smo", "servers"], { selected: "host", servers: [look({})] });
  qc.setQueryData(["smo", "status", "host"], IDLE);
  qc.setQueryData(["smo", "jobs"], [job]);
  qc.setQueryData(["smo", "job", "j1"], job);
  return renderToString(<QueryClientProvider client={qc}><SmoDeploy /></QueryClientProvider>);
}

describe("SMO Deploy with a running job the page has no word for", () => {
  it.each([["unms-deploy", "unms deploy"], ["unms-destroy", "unms removal"], ["pms-sync", "pms sync"]])("renders a running %s job", (action, words) => {
    expect(withJob(action).toLowerCase()).toContain(`a ${words} job is running.`);
  });
  it("renders an action no version of the page knows, as its own words", () => {
    expect(withJob("brand-new_thing").toLowerCase()).toContain("a brand new thing job is running.");
  });
});
