// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { platformView, type KPod, type PlatformView } from "@/utils/cluster/model";
import type { Status } from "@/utils/smo/model";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/smo" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));

const mockCluster: { view: PlatformView | undefined; error: Error | null } = { view: undefined, error: null };
jest.mock("@/utils/cluster/hooks", () => ({ usePlatform: () => mockCluster, useServices: () => ({}) }));

import { SmoComponents } from "./SmoComponents";
import { SmoOverview } from "./SmoOverview";
import { StateBanner } from "./SmoParts";

const kpod = (name: string, namespace: string): KPod => ({ name, ready: "1/1", state: "running", restarts: 0, namespace, status: "Running" });
const AGENT: Status = {
  target: "host", deployed: true, phase: "healthy", flavour: "agent-flavour", namespaces: [{ name: "onap", pods: [{ name: "agent-pod-abcde", ready: "1/1", state: "running", restarts: 0 }] }],
  components: [{ name: "agent-component", namespace: "onap", up: 1, total: 1, state: "running" }],
};

type Mode = "agent" | "down" | "retrying" | "loading" | "stale" | "remote";

function page(el: ReactElement, mode: Mode = "agent"): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const failed = (key: string[], data?: unknown) => qc.getQueryCache().build(qc, { queryKey: key }).setState({ data, status: "error", error: new Error("The SMO agent cannot be reached."), fetchStatus: "idle", errorUpdatedAt: 2, dataUpdatedAt: data ? 1 : 0 });
  if (mode === "down") failed(["smo", "targets"]);
  else if (mode === "retrying") qc.getQueryCache().build(qc, { queryKey: ["smo", "targets"] }).setState({ status: "pending", error: null, fetchStatus: "fetching", errorUpdatedAt: 2 });
  else qc.setQueryData(["smo", "targets"], { targets: ["host", "other"], selected: mode === "remote" ? "other" : "host" });
  if (mode === "agent") qc.setQueryData(["smo", "status", "host"], AGENT);
  if (mode === "stale") failed(["smo", "status", "host"], AGENT);
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("SMO pages", () => {
  beforeEach(() => {
    mockCluster.view = platformView({ nonrtric: [kpod("policymanagementservice-0", "nonrtric")], smo: [kpod("smo-thing-0", "smo")] });
    mockCluster.error = null;
  });
  it("reads the components from the cluster and says so when the agent is not answering", () => {
    const html = page(<SmoOverview />, "down");
    const t = text(html);
    expect(t).toContain("Live from the cluster");
    expect(html).toContain('aria-label="Read from the cluster. The SMO deploy agent is not answering');
    expect(html).not.toContain("<select");
    expect(html).toContain("t-src t-src--cluster");
    expect(t).toContain("The SMO is running");
    expect(text(page(<SmoComponents />, "down"))).toContain("policymanagementservice-0");
  });
  it("keeps the cluster view while a failed agent is asked again", () => {
    expect(text(page(<SmoOverview />, "retrying"))).toContain("Live from the cluster");
  });
  it("lists the namespaces present in the data", () => {
    const t = text(page(<SmoComponents />, "down"));
    expect(t).toContain("nonrtric");
    expect(t).toContain("smo");
    expect(t).not.toContain("mariadb-operator");
  });
  it("shows the agent's data when the agent answers", () => {
    const t = text(page(<SmoOverview />));
    expect(t).not.toContain("Live from the cluster");
    expect(t).toContain("Flavour agent-flavour");
    expect(text(page(<SmoComponents />))).toContain("agent-component");
  });
  it("shows the problem card when the agent and the cluster both fail", () => {
    mockCluster.view = undefined;
    mockCluster.error = new Error("cluster down");
    expect(text(page(<SmoOverview />, "down"))).toContain("TOSSI SMO not answering");
  });
  it("shows the cluster, without the agent's banners, while the agent loads", () => {
    mockCluster.view = platformView({ smo: [{ ...kpod("smo-thing-0", "smo"), state: "pending", ready: "0/1", status: "Pending" }] });
    const t = text(page(<SmoOverview />, "loading"));
    expect(t).toContain("smo-thing");
    expect(t).toContain("Read from the cluster");
    expect(t).not.toContain("Follow it on Deploy");
    expect(t).not.toContain("Nothing is judged");
    expect(t).not.toContain("Live from the cluster");
  });
  it("falls back to the cluster, and says so, when the agent answered once and stopped", () => {
    const t = text(page(<SmoOverview />, "stale"));
    expect(t).toContain("Live from the cluster");
    expect(t).not.toContain("Flavour agent-flavour");
  });
  it("shows no state section when everything is up, and one that says what is wrong otherwise", () => {
    const banner = (st: Status) => renderToString(<QueryClientProvider client={new QueryClient()}><StateBanner status={st} /></QueryClientProvider>);
    expect(banner(AGENT)).toBe("");
    const html = banner({ ...AGENT, phase: "failing", reason: "boom" });
    expect(html).toContain("t-smo-state is-failing");
    expect(html).toContain("Failing: boom");
  });
  it("shows nothing of this cluster for a remote server while its agent loads", () => {
    const t = text(page(<SmoComponents />, "remote"));
    expect(t).toContain("Reading…");
    expect(t).not.toContain("policymanagementservice-0");
  });
  it("does not say nothing is deployed while the cluster is still being read", () => {
    mockCluster.view = undefined;
    const t = text(page(<SmoOverview />, "loading"));
    expect(t).toContain("Reading…");
    expect(t).not.toContain("No SMO on this cluster");
  });
});
