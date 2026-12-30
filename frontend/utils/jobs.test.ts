// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { detailOf, elapsed, fromDeployAgent, fromO1, fromRan, fromRic, fromSmo, fromXapp, ranTail, shown, type RunJob, type Seen } from "./jobs";

test("each agent's jobs as one kind of row: what is done, to what, where, the step, the page", () => {
  const core = fromDeployAgent([
    { id: "core:1", kind: "core", action: "deploy", name: "TossiCore", server: "seven", state: "running", started: 100, ended: null, lines: ["10:00:00 Kubernetes …", "10:00:05 Kubernetes: in place", "10:00:06 TossiCore …"] },
    { id: "plan:p1", kind: "plan", action: "deploy", name: "network", server: "", state: "running", started: 90, ended: null, step: "Near-RT RIC" },
    { id: "platform:agents", kind: "platform", action: "redeploy", name: "agents", server: "host", state: "ok", started: null, ended: 50 },
    { id: "install:tossi-smo-deploy", kind: "install", action: "install", name: "tossi-smo-deploy", server: "host", state: "running", started: 80, ended: null },
    { id: "mcx", kind: "mcx", action: "start", name: "MCX", server: "", state: "failed", started: null, ended: 70, why: "no image" },
    { id: "link:prepare:host:seven:rfsim", kind: "link", action: "prepare", name: "rfsim", server: "seven", state: "running", started: 60, ended: null },
  ]);
  expect(core.map((j) => [j.verb, j.what, j.server, j.step, j.href])).toEqual([
    ["Deploy", "TOSSI Core", "seven", "TossiCore", "/core/deploy"],
    ["Deploy", "the network", "", "now: Near-RT RIC", "/deploy"],
    ["Redeploy", "TOSSI Agents", "", "", "/agents?view=control"],
    ["Install", "SMO deploy agent", "", "", "/agents?view=control"],
    ["Start", "MCX", "", "", "/core/mcx"],
    ["Prepare", "rfsim", "seven", "", "/ran/deploy"],
  ]);
  expect(detailOf(core[4])).toBe("Failed: no image");
  expect(fromDeployAgent([{ id: "core:2", kind: "core", action: "kubernetes", name: "TossiCore", server: "seven", state: "running", started: 100, ended: null, lines: [] }])[0])
    .toMatchObject({ verb: "Install", what: "Kubernetes", server: "seven", href: "/ran/deploy" });
  expect(detailOf(core[3])).toBe("Platform");
  const aif = (action: string) => fromDeployAgent([{ id: "platform:aif", kind: "platform", action, name: "aif", server: "host", state: "running", started: 100, ended: null }])[0];
  expect(aif("remove")).toMatchObject({ verb: "Remove", what: "AIF for TOSSI Agents", href: "/agents?view=aif" });
  expect(aif("block")).toMatchObject({ verb: "Block", what: "an agent in AIF" });

  const ran = fromRan([
    { id: "r1", stack: "rfsim-multi-ue", action: "deploy", state: "running", started: 10, ended: null },
    { id: "r2", stack: "ue-sim", action: "deploy", state: "ok", started: 1, ended: 5 },
    { id: "r3", stack: "split72-cu-du-dapp", action: "stop", state: "queued", started: 11, ended: null },
    { id: "r4", stack: "ai-ran-csi", action: "train", state: "running", started: 12, ended: null },
  ], { r1: { server: "seven", step: "helm install", offset: 10, rest: "" } });
  expect(ran.map((j) => [j.verb, j.what, j.domain, j.href])).toEqual([
    ["Deploy", "rfsim-multi-ue", "TOSSI RAN", "/ran/deploy"],
    ["Deploy", "ue-sim", "UE simulator", "/ran/uesim"],
    ["Stop", "split72-cu-du-dapp", "dApps", "/apps/dapps?view=deploy"],
    ["Train", "ai-ran-csi", "AI studio", "/ran/ai-studio"],
  ]);
  expect(detailOf(ran[0])).toBe("TOSSI RAN, on seven, helm install");
  expect(detailOf(ran[2])).toBe("dApps, waiting to start");

  const steps = [{ label: "Charts", state: "done" }, { label: "Pods", state: "current" }];
  expect(fromRic([{ id: "a", action: "deploy", flavour: "m-release", target: "host", state: "running", started: 1, ended: null, steps }])[0])
    .toMatchObject({ verb: "Deploy", what: "Near-RT RIC", server: "", step: "Pods", href: "/ric/deploy" });
  expect(fromXapp([{ id: "b", action: "xapp-install", flavour: "kpimon", target: "lab", state: "running", started: 1, ended: null }])[0])
    .toMatchObject({ verb: "Install", what: "kpimon", domain: "xApp", server: "lab" });
  expect(fromSmo([{ id: "c", action: "unms-deploy", flavour: "unms+aif", target: "host", state: "running", started: 1, ended: null }])[0])
    .toMatchObject({ verb: "Deploy", what: "UNMS and AIF", domain: "SMO" });
  expect(fromSmo([{ id: "d", action: "stop", flavour: "default", target: "lab", state: "cancelled", started: 1, ended: 2 }])[0])
    .toMatchObject({ verb: "Stop", what: "SMO", server: "lab", state: "cancelled" });
  expect(fromO1([{ id: "e", action: "deploy", ran: "ocudu", state: "running", started: 1, ended: null }])[0]).toMatchObject({ verb: "Deploy", what: "O1 for ocudu" });
});

test("a RAN job's log read on in pieces: its server from the first line, its step from the last == line, a cut line kept", () => {
  let t = ranTail(undefined, "$ deploy rfsim-multi-ue  [seven]\n== why: asked by the plan\n== render values\nhelm up", 70);
  expect(t).toEqual({ server: "seven", step: "render values", offset: 70, rest: "helm up" });
  t = ranTail(t, "grade\n== wait for pods\n== wa", 100);
  expect(t).toEqual({ server: "seven", step: "wait for pods", offset: 100, rest: "== wa" });
  t = ranTail(t, "it for the gNB\n", 120);
  expect(t.step).toBe("wait for the gNB");
});

test("the bar shows what runs, and what ended while watched for 10 s; a job already over when first read is not shown", () => {
  const job = (key: string, state: RunJob["state"]): RunJob => ({ key, verb: "Deploy", what: key, domain: "", server: "", state, started: 1, ended: null, step: "", why: "", href: "/" });
  const seen: Seen = new Map();
  expect(shown([job("a", "running"), job("old", "ok")], seen, 1000).map((j) => j.key)).toEqual(["a"]);
  expect(shown([job("a", "failed"), job("old", "ok")], seen, 1003).map((j) => j.key)).toEqual(["a"]);
  expect(shown([job("a", "failed")], seen, 1012.9).map((j) => j.key)).toEqual(["a"]);
  expect(shown([job("a", "failed")], seen, 1013).map((j) => j.key)).toEqual([]);
});

test("a job run again under the same id shows its second end too", () => {
  const job = (state: RunJob["state"]): RunJob => ({ key: "deploy:mcx", verb: "Start", what: "MCX", domain: "", server: "", state, started: 1, ended: null, step: "", why: "", href: "/" });
  const seen: Seen = new Map();
  const at = (state: RunJob["state"], now: number) => shown([job(state)], seen, now).length;
  expect([at("running", 1000), at("ok", 1003), at("ok", 1020), at("running", 1100), at("failed", 1103), at("failed", 1120)]).toEqual([1, 1, 0, 1, 1, 0]);
});

test("elapsed time", () => {
  expect([elapsed(42), elapsed(725), elapsed(3729), elapsed(-5)]).toEqual(["0:42", "12:05", "1:02:09", "0:00"]);
});
