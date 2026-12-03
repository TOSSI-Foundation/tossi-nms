// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { capacityOf, usageView, type PromBody } from "./usage";

const vec = (...r: [Record<string, string>, string][]): PromBody => ({ data: { result: r.map(([metric, v]) => ({ metric, value: [1, v] as [number, string] })) } });
const rng = (...r: [Record<string, string>, string[]][]): PromBody => ({ data: { result: r.map(([metric, vs]) => ({ metric, values: vs.map((v, i) => [i * 120, v] as [number, string]) })) } });

describe("usageView", () => {
  const view = usageView({
    cpu: vec([{ namespace: "onap" }, "1.5"], [{ namespace: "nonrtric" }, "0.5"], [{ namespace: "ricplt" }, "0.25"], [{ namespace: "monitoring" }, "0.1"]),
    mem: vec([{ namespace: "onap" }, "4"], [{ namespace: "ricplt" }, "2"], [{ namespace: "kube-system" }, "1"]),
    top: vec([{ namespace: "onap", pod: "a-0" }, "3"], [{ namespace: "ricplt", pod: "b-0" }, "5"]),
    podCpu: vec([{ namespace: "onap", pod: "a-0" }, "0.7"]),
    trend: rng([{ namespace: "onap" }, ["1", "2"]], [{ namespace: "nonrtric" }, ["1", "1"]], [{ namespace: "ricplt" }, ["3", "3"]]),
  });

  it("groups namespaces into platforms and totals them", () => {
    expect(view?.rows.map((r) => r.title)).toEqual(["SMO", "Near-RT RIC", "Kubernetes", "Other", "Total"]);
    expect(view?.rows[0]).toMatchObject({ cpu: 2, mem: 4, trend: [2, 3] });
    expect(view?.rows[4]).toMatchObject({ cpu: 2.35, mem: 7, trend: [5, 6] });
  });

  it("ranks the top pods with their cpu", () => {
    expect(view?.top).toEqual([{ name: "ricplt/b-0", mem: 5, cpu: 0 }, { name: "onap/a-0", mem: 3, cpu: 0.7 }]);
  });

  it("has no view without cpu and memory, and sums node capacity", () => {
    expect(usageView({ cpu: undefined, mem: undefined })).toBeUndefined();
    expect(capacityOf([{ cpu: 4, memory: 8 }, { cpu: 4, memory: 8 }] as never)).toEqual({ cpu: 8, mem: 16 });
  });
});
