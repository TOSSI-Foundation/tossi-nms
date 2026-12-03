// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "fs";
import { join } from "path";

const root = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const promql = (text: string) => Array.from(new Set((text.match(/['`](sum by [^'`]*)['`]/g) ?? []).map((s) => s.slice(1, -1)))).sort();

describe("the Prometheus queries the UI sends are the ones the NMS lets through", () => {
  const ui = promql(read("utils/cluster/usage.ts"));
  it.each([["the dev server", "mock/cluster.mjs"], ["the NMS backend", "../backend/backend/webui_service/cluster_proxy.go"]])("%s", (_, file) => {
    const text = read(file);
    expect(ui.length).toBeGreaterThan(0);
    expect(promql(text)).toEqual(ui);
    expect(text).toContain("topk(5, ");
    expect(text).toContain(" and on (namespace,pod) topk(5, ");
  });
});
