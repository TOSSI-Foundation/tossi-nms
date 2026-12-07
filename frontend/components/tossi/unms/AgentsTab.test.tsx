// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentRun } from "./agentsModel";

const RUNS: AgentRun[] = [
  { id: "r1", agentId: "rapp-deploy", agentName: "Deploy Agent", status: "done", task: "Deploy the app", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:02:00Z" },
  { id: "r2", agentId: "rapp-deploy", agentName: "Deploy Agent", status: "awaiting", task: "Restart the policy service", startedAt: "2026-01-02T00:00:00Z", pending: { kind: "approval", tool: "k8s.restart" } },
];
const DATA: Record<string, unknown> = {
  "/agents/runs": RUNS,
  "/agents": [{ id: "rapp-deploy", name: "Deploy Agent", role: "onboarding", toolCount: 7 }],
  "/governance": { autonomy: "L0", label: "Advisory", frozen: false },
  "/agents/runs/r2": { ...RUNS[1], turns: [{ turn: 1, tool: "app.list", input: {}, observation: "ok" }] },
};
jest.mock("./api", () => ({
  unmsGet: jest.fn(),
  unmsSend: jest.fn(),
  useUnmsQuery: (path: string | null) => ({ data: path ? DATA[path] : undefined, error: null, dataUpdatedAt: path ? 1700000000000 : 0 }),
}));

import { AgentsTab } from "./AgentsTab";
import { RunDetail } from "./RunDetail";

const wrap = (el: JSX.Element, aif = false) => {
  const qc = new QueryClient();
  qc.setQueryData(["smo", "unms-site"], { url: "http://u", aif });
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
};

describe("AgentsTab", () => {
  it("shows the task box only for admins, with the waiting count and agents", () => {
    const admin = wrap(<AgentsTab admin />);
    expect(admin).toContain("Send to UNMS");
    expect(admin).toContain("1 awaiting operator");
    expect(admin).toContain("Restart the policy service");
    expect(admin).toContain("Deploy Agent");
    expect(admin).toContain("autonomy L0 (Advisory)");
    expect(admin).toContain("updated ");
    expect(wrap(<AgentsTab admin={false} />)).not.toContain("Send to UNMS");
  });

  it("offers approve, deny and stop on an approval, and none to viewers", () => {
    const html = wrap(<RunDetail id="r2" admin aif />, true);
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    expect(html).toContain("Stop run");
    expect(html).toContain("k8s.restart");
    expect(html).toContain("checked and signed by AIF");
    expect(wrap(<RunDetail id="r2" admin aif={false} />)).not.toContain("signed by AIF");
    expect(wrap(<RunDetail id="r2" admin={false} aif />)).not.toContain("Approve");
  });
});
