/** @jest-environment jsdom */
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const auth: { role: number } = { role: 1 };
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: auth }) }));

import { AgentSwitch } from "./AgentSwitch";

type Mode = "on" | "off" | "job" | "503";
const NOW = Date.now() / 1000;

function client(mode: Mode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["services"];
  if (mode === "503") qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: "error", error: new Error("TOSSI Agent Control is not connected to this NMS"), errorUpdatedAt: 2, fetchStatus: "idle" });
  else qc.setQueryData(key, { services: [{ name: "tossi-smo-deploy", active: mode === "off" ? "inactive" : "active", enabled: "enabled", since: NOW - 600 }] });
  qc.setQueryData(["smo", "jobs"], mode === "job" ? [{ id: "1", state: "running" }] : []);
  return qc;
}
const tree = (qc: QueryClient) => (
  <QueryClientProvider client={qc}>
    <AgentSwitch />
  </QueryClientProvider>
);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function mount(mode: Mode) {
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(tree(client(mode))));
  return { el, root };
}
const page = (mode: Mode) => mount(mode).el.innerHTML;
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("AgentSwitch", () => {
  beforeEach(() => {
    auth.role = 1;
  });
  it("shows the agent as running or stopped", () => {
    const on = page("on");
    expect(on).toContain('aria-checked="true"');
    expect(text(on)).toContain("Running");
    expect(text(on)).toContain("Up for 10 min");
    expect(on).not.toContain("disabled");
    const off = page("off");
    expect(off).toContain('aria-checked="false"');
    expect(text(off)).toContain("Off");          // the agent card (Q126): Off, not Stopped
  });
  it("is disabled, with the reason, for a non-admin, a running deploy and no agent control", () => {
    auth.role = 0;
    expect(page("on")).toContain("Only admins can change the SMO.");
    auth.role = 1;
    const job = page("job");
    expect(job).toContain("disabled");
    expect(text(job)).toContain("A deploy is running.");
    const none = page("503");
    expect(none).toContain("disabled");
    expect(text(none)).toContain("TOSSI Agent Control is not connected to this NMS");   // the switch goes through TOSSI Agent Control (Q137)
  });
  it("asks before switching off", () => {
    const { el, root } = mount("on");
    expect(el.textContent).not.toContain("Turn off the SMO deploy agent?");
    act(() => el.querySelector<HTMLButtonElement>("button[role=switch]")?.click());
    expect(el.textContent).toContain("Turn off the SMO deploy agent?");
    expect(el.textContent).toContain("The pages keep showing live data from the cluster.");
    act(() => root.unmount());
  });
});
