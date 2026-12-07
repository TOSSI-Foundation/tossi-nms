// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/apps/unms" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));
// a string render runs no effects: the deploy windows start as read (in a browser an effect reads them first)
jest.mock("@/components/tossi/deploy/windows", () => {
  const real = jest.requireActual("@/components/tossi/deploy/windows");
  return { ...real, useDeployWindows: (page: string) => ({ ...real.useDeployWindows(page), ready: true }) };
});

import { UnmsPage } from "./UnmsPage";

const table = (cols: string[], ...rows: string[][]) => ({ columnDefinitions: cols.map((name) => ({ name })), rows: rows.map((cells) => ({ cells })) });
const ns = (...names: string[]) => ({ items: names.map((name) => ({ metadata: { name, creationTimestamp: "2026-11-01T00:00:00Z" } })) });

function page(names: string[]): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.getQueryCache().build(qc, { queryKey: ["smo", "targets"] }).setState({ status: "error", error: new Error("down"), fetchStatus: "idle", errorUpdatedAt: 2, dataUpdatedAt: 0 });
  qc.getQueryCache().build(qc, { queryKey: ["smo", "unms-full", ""] }).setState({ status: "error", error: new Error("down"), fetchStatus: "idle", errorUpdatedAt: 2, dataUpdatedAt: 0 });
  qc.setQueryData(["cluster", "namespaces"], ns(...names));
  qc.setQueryData(["cluster", "pods", "tossi-unms"], table(["Name", "Ready", "Status", "Restarts", "Age"], ["tossi-unms-598866498-8jhqk", "1/1", "Running", "2", "3d4h"]));
  qc.setQueryData(["cluster", "deployments-tossi-unms"], table(["Name", "Ready", "Images"], ["unms", "1/1", "registry/unms:1.2"]));
  return renderToString(<QueryClientProvider client={qc}><UnmsPage /></QueryClientProvider>);
}

describe("UNMS page without the agent", () => {
  it("reads UNMS from the cluster", () => {
    const h = page(["tossi-unms", "onap"]);
    for (const t of ["Live from the cluster", "tossi-unms-598866498-8jhqk", "registry/unms:1.2", "3d4h", "Running", ":3000", "/apps/unms/console", "AIF runs on the server outside the cluster"]) expect(h).toContain(t);
    for (const t of ["Redeploy", "Deploy UNMS", "Change password", "<select"]) expect(h).not.toContain(t);
  });

  it("says UNMS is not installed when its namespace is absent", () => {
    const h = page(["onap"]);
    expect(h).toContain("UNMS is not installed on this cluster");
    expect(h).toContain("Live from the cluster");
  });
});
