// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePlatform } from "./hooks";
import { smoClusterStatus } from "@/utils/smo/view";
import { ricClusterStatus } from "@/utils/ric/view";
import type { PlatformView } from "./model";

const COLS = ["Name", "Ready", "Status", "Restarts", "Age"].map((name) => ({ name }));
const pods = { columnDefinitions: COLS, rows: [{ cells: ["a-0", "1/1", "Running", "0", "1d"] }] };
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);

function Probe() {
  const v = usePlatform("smo").view;
  return <span>{JSON.stringify({ smo: v ? smoClusterStatus(v, "h", {}).since : null, ric: v ? ricClusterStatus(v).since : null })}</span>;
}

describe("platform since", () => {
  it("is the earliest creation time of the platform's present namespaces", () => {
    const qc = new QueryClient();
    qc.setQueryData(["cluster", "namespaces"], { items: [{ metadata: { name: "onap", creationTimestamp: "2026-11-10T00:00:00Z" } }, { metadata: { name: "nonrtric", creationTimestamp: "2026-11-02T00:00:00Z" } }, { metadata: { name: "ricplt", creationTimestamp: "2026-10-01T00:00:00Z" } }] });
    for (const ns of ["onap", "nonrtric"]) qc.setQueryData(["cluster", "pods", ns], pods);
    const html = renderToString(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>);
    expect(html).toContain(`&quot;smo&quot;:${at("2026-11-02T00:00:00Z")}`);
  });
});

describe("platform since when not ok", () => {
  it("is left out unless the platform is healthy", () => {
    const v: Omit<PlatformView, "health"> = { namespaces: [], components: [], total: 1, up: 1, failed: [], pending: [], restarts: 0, since: 5 };
    expect(smoClusterStatus({ ...v, health: "ok" }, "h", {}).since).toBe(5);
    expect(ricClusterStatus({ ...v, health: "ok" }).since).toBe(5);
    for (const health of ["starting", "failing", "none"] as const) {
      expect(smoClusterStatus({ ...v, health }, "h", {}).since).toBeUndefined();
      expect(ricClusterStatus({ ...v, health }).since).toBeUndefined();
    }
  });
});
