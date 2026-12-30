/** @jest-environment jsdom */
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAlarms, type NmsAlarm } from "./alarms";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function listed(status: number, body: unknown): Promise<NmsAlarm[]> {
  let seen: NmsAlarm[] = [];
  const Probe = () => { seen = useAlarms().list; return null; };
  global.fetch = (async (url: string) => {
    const code = String(url).endsWith("/api/deploy/aif/alarms") ? status : 503;
    return { ok: code === 200, status: code, json: async () => body, text: async () => "" };
  }) as unknown as typeof fetch;
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>));
  for (let i = 0; i < 3; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
  act(() => root.unmount());
  return seen.filter((a) => a.key !== "lost-deploy");
}

test("the AIF watcher's alarms join the list, and nothing else of its answer does", async () => {
  const alarm = { key: "aif-down", severity: "major", object: "AIF for TOSSI Agents", problem: "It lets no call through", since: 1790000000 };
  expect(await listed(200, { ok: true, alarms: [alarm, { ...alarm, key: "x", severity: "odd", since: null }] })).toEqual([
    expect.objectContaining({ key: "aif-down", severity: "major", domain: "Servers", reporter: "Deploy agent", raised: 1790000000000, state: "active", href: "/agents?view=aif" }),
    expect.objectContaining({ key: "x", severity: "minor", raised: null }),
  ]);
  for (const [status, body] of [[200, { ok: true, alarms: [] }], [200, {}], [200, { alarms: "x" }], [404, { ok: false }], [503, { ok: false }]] as [number, unknown][]) expect(await listed(status, body)).toEqual([]);
});
