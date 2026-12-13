// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Renders the xApp log card once, on the server, with the query data in the shapes the xApp deploy agent answers (typed with the
// API's own types). It proves what a person sees: a button for each xApp that runs, the pod's log, and why a pod is not ready.
// It is not a browser: nothing here is clicked or polled.
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { XappLog, XappRow } from "@/utils/xapp/api";
import { XappLogs } from "./XappLogs";

const row = (name: string, title: string, over: Partial<XappRow> = {}): XappRow =>
  ({ name, title, what: "", image: "", a1_types: [], installed: true, release_status: "deployed", chart: "", pods: 1, ready: 1, onboarded: false, version: "", ...over });
const HANDOVER = row("handover-xapp", "Handover xApp");
const KPI = row("kpimon", "KPI monitor", { onboarded: true, pods: 2, ready: 1 });
const LOG: XappLog = {
  ok: true, xapp: "kpimon", pod: "kpimon-b", container: "kpimon", previous: false, tail: 300,
  pods: [
    { name: "kpimon-a", phase: "Running", state: "Running", ready: true, restarts: 0, containers: ["kpimon"] },
    { name: "kpimon-b", phase: "Running", state: "CrashLoopBackOff", ready: false, restarts: 4, containers: ["kpimon", "side"] },
  ],
  log: "2026-12-13T20:00:01Z subscribing to E2 node gnb_001\n2026-12-13T20:00:02Z RMR route table missing",
};

function card(admin: boolean, agentOn: boolean, xapps: XappRow[], log?: XappLog): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["xapp", "xapps"], { ok: true, xapps });
  if (log) qc.setQueryData(["xapp", "log", xapps[0].name, "", "", false, 300], log);
  return renderToString(<QueryClientProvider client={qc}><XappLogs admin={admin} agentOn={agentOn} /></QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("xApp logs", () => {
  it("shows a button for each xApp that runs, and the log of the pod that is not ready", () => {
    const t = text(card(true, true, [KPI, HANDOVER], LOG));
    expect(t).toContain("xApp logs");
    expect(t).toContain("2 running");
    expect(t).toContain("KPI monitor");
    expect(t).toContain("Handover xApp");
    expect(t).toContain("kpimon-b · kpimon");
    expect(t).toContain("RMR route table missing");
  });

  it("offers the pods with why each is not ready, and the run before a restart", () => {
    const t = text(card(true, true, [KPI], LOG));
    expect(t).toContain("kpimon-b · CrashLoopBackOff · 4 restarts");
    expect(t).toContain("Before the last restart (4)");
    expect(t).toContain("Container");
  });

  it("leaves out an xApp that is not deployed", () => {
    const t = text(card(true, true, [row("kpimon", "KPI monitor", { installed: false })]));
    expect(t).toContain("No xApp is deployed yet");
    expect(t).not.toContain("Follow");
  });

  it("says why there is no log when the agent is off or the person is not an admin", () => {
    expect(text(card(true, false, [KPI]))).toContain("The xApp deploy agent is off");
    expect(text(card(false, true, [KPI]))).toContain("Only admins read an xApp's log");
  });
});
