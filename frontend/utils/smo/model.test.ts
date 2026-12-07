// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { fullSelection, healthOf, linkUrl, notUp, podCounts, ruleProblems, selection, since, upText, whichChoice, type Choice, type Component, type Pod, type Status, autonomyMove, orderServers, serverBadge, serverLabel, sharedNotice, type ServerLook } from "./model";

const pod = (state: Pod["state"], name = "p"): Pod => ({ name, ready: state === "running" ? "1/1" : "0/1", state, restarts: 0 });
const status = (over: Partial<Status>): Status => ({ target: "t", deployed: true, namespaces: [], ...over });

describe("podCounts", () => {
  it("counts running and completed pods as up, failed apart, the rest as pending", () => {
    const c = podCounts([pod("running"), pod("completed"), pod("failed"), pod("pending")]);
    expect(c).toEqual({ total: 4, running: 2, failed: 1, pending: 1 });
  });
  it("is all zeros for no pods", () => {
    expect(podCounts([])).toEqual({ total: 0, running: 0, failed: 0, pending: 0 });
  });
});

describe("healthOf", () => {
  it("is none before anything is deployed or deploying", () => {
    expect(healthOf(undefined)).toBe("none");
    expect(healthOf(status({ deployed: false, namespaces: [] }))).toBe("none");
  });
  it("is starting while a deploy runs, or a pod is pending, or no pod exists yet", () => {
    expect(healthOf(status({ deployed: false, deploying: true, namespaces: [{ name: "nonrtric", pods: [pod("running")] }] }))).toBe("starting");
    expect(healthOf(status({ namespaces: [{ name: "nonrtric", pods: [pod("running"), pod("pending")] }] }))).toBe("starting");
    expect(healthOf(status({ namespaces: [] }))).toBe("starting");
  });
  it("is ok when every pod is up", () => {
    expect(healthOf(status({ namespaces: [{ name: "nonrtric", pods: [pod("running")] }, { name: "smo", pods: [pod("completed")] }] }))).toBe("ok");
  });
  it("is failing when any pod failed, even while others start", () => {
    expect(healthOf(status({ namespaces: [{ name: "nonrtric", pods: [pod("failed"), pod("pending")] }] }))).toBe("failing");
  });
});

describe("since", () => {
  it("says seconds, minutes, hours and days", () => {
    expect(since(100, 130)).toBe("30 s");
    expect(since(0, 0)).toBe("—");
    expect(since(1000, 1000 + 4 * 60)).toBe("4 min");
    expect(since(1000, 1000 + 3600 + 5 * 60)).toBe("1 h 5 min");
    expect(since(1000, 1000 + 2 * 86400)).toBe("2 d");
  });
  it("is a dash for no time and never negative", () => {
    expect(since(undefined)).toBe("—");
    expect(since(500, 400)).toBe("0 s");
  });
});

describe("the agent's own phase", () => {
  it("says up with problems, a pod down, and failing, whatever the pods look like", () => {
    const ok = [{ name: "nonrtric", pods: [pod("running")] }];
    expect(healthOf(status({ phase: "partial", namespaces: ok }))).toBe("partial");
    expect(healthOf(status({ phase: "degraded", namespaces: ok }))).toBe("degraded");
    expect(healthOf(status({ phase: "failing", deployed: false, namespaces: ok }))).toBe("failing");
    expect(healthOf(status({ phase: "healthy", namespaces: ok }))).toBe("ok");
  });
});

describe("components", () => {
  const c = (name: string, state: Component["state"], up = 1, total = 1): Component => ({ name, namespace: "smo", up, total, state });
  it("lists what is not up, the failed ones first", () => {
    const list = [c("a", "running"), c("b", "starting", 0), c("d", "failed", 0), c("e", "running")];
    expect(notUp(list).map((x) => x.name)).toEqual(["d", "b"]);
    expect(upText(list)).toBe("2 of 4 components up");
  });
  it("copes with no components", () => {
    expect(notUp(undefined)).toEqual([]);
    expect(upText(undefined)).toBe("0 of 0 components up");
  });
});

describe("what may be chosen", () => {
  const keys = ["pms", "kong", "capif", "servicemanager", "dme", "ranpm", "topology", "common", "teiv", "onap"];
  const choices: Choice[] = keys.map((k) => ({ key: k, name: k.toUpperCase(), default: true }));
  it("the Full SMO is allowed", () => {
    expect(ruleProblems(choices, selection(choices))).toEqual([]);
  });
  it("Service Manager needs Kong and CAPIF Core", () => {
    expect(ruleProblems(choices, selection(choices, { kong: false }))[0]).toMatch(/Service Manager needs Kong and CAPIF Core/);
    expect(ruleProblems(choices, selection(choices, { capif: false }))).toHaveLength(1);
    expect(ruleProblems(choices, selection(choices, { kong: false, servicemanager: false }))).toEqual([]);
  });
  it("without ONAP five others must be off", () => {
    const bad = ruleProblems(choices, selection(choices, { onap: false }));
    expect(bad).toHaveLength(5);
    expect(bad[0]).toMatch(/DME must be off too/);
    expect(ruleProblems(choices, selection(choices, { onap: false, dme: false, ranpm: false, topology: false, common: false, teiv: false }))).toEqual([]);
  });
  it("something of the Non-RT RIC must stay", () => {
    const off = { pms: false, kong: false, capif: false, servicemanager: false, dme: false, ranpm: false, topology: false };
    expect(ruleProblems(choices, selection(choices, off))).toEqual(["Choose at least one Non-RT RIC component."]);
  });
});

describe("a link to a dashboard", () => {
  const url = "http://192.168.1.114:30205/odlux/index.html";
  const ips = ["192.168.1.114", "100.86.247.101"];
  it("uses the address the page was opened by when it is one of the server's", () => {
    expect(linkUrl(url, ips, "100.86.247.101")).toBe("http://100.86.247.101:30205/odlux/index.html");
  });
  it("keeps the cluster's own address otherwise (another machine, a name, no list)", () => {
    expect(linkUrl(url, ips, "nms.example.org")).toBe(url);
    expect(linkUrl(url, undefined, "100.86.247.101")).toBe(url);
    expect(linkUrl(url, ips, "")).toBe(url);
    expect(linkUrl("not a url", ips, "100.86.247.101")).toBe("not a url");
  });
});

describe("the recommended choice and the Full SMO", () => {
  // the agent preselects the SMO without the common services and RANPM; smo-install's default flavour has them
  const keys = ["pms", "kong", "capif", "servicemanager", "ranpm", "common", "onap"];
  const choices: Choice[] = keys.map((k) => ({ key: k, name: k.toUpperCase(), default: !["ranpm", "common"].includes(k), in_default_flavour: true }));
  it("is preselected and allowed", () => {
    const sel = selection(choices);
    expect(sel).toMatchObject({ common: false, ranpm: false, pms: true });
    expect(ruleProblems(choices, sel)).toEqual([]);
    expect(whichChoice(choices, sel)).toBe("recommended");
  });
  it("RANPM needs the common services", () => {
    expect(ruleProblems(choices, selection(choices, { ranpm: true }))).toEqual(["RANPM needs the common services (its components use MinIO)."]);
    expect(ruleProblems(choices, selection(choices, { ranpm: true, common: true }))).toEqual([]);
  });
  it("the Full SMO is what the default flavour has, and is told apart", () => {
    const full = fullSelection(choices);
    expect(Object.values(full).every(Boolean)).toBe(true);
    expect(whichChoice(choices, full)).toBe("full");
    expect(whichChoice(choices, selection(choices, { kong: false }))).toBe("own");
  });
});

describe("an install in progress", () => {
  it("is never called failing, whatever its pods look like (the old SMO is being taken apart)", () => {
    const failed = [{ name: "smo", pods: [pod("failed"), pod("running")] }];
    expect(healthOf(status({ phase: "deploying", deployed: false, deploying: true, namespaces: failed }))).toBe("starting");
    expect(healthOf(status({ deployed: false, deploying: true, namespaces: failed }))).toBe("starting");   // an agent with no phase
    expect(healthOf(status({ phase: "failing", deployed: false, namespaces: failed }))).toBe("failing");  // once it has really failed
  });
});

describe("servers", () => {
  const look = (o: Partial<ServerLook>): ServerLook => ({ name: "s", kind: "cluster", fits: true, recommended: false, summary: "", blocks: [], ...o });

  test("this server is called so, another by its name", () => {
    expect(serverLabel("host")).toBe("this server");
    expect(serverLabel("edge1")).toBe("edge1");
  });

  test("an empty server and a cluster of its own that fit are the recommended ones", () => {
    expect(serverBadge(look({ kind: "empty", recommended: true })).text).toMatch(/^Recommended: a dedicated server/);
    expect(serverBadge(look({ kind: "cluster", recommended: true })).tone).toBe("ok");
  });

  test("a shared cluster that fits is allowed with a warning tone, one that does not fit is a danger", () => {
    expect(serverBadge(look({ kind: "shared" }))).toEqual({ text: "Shared cluster: allowed, and checked", tone: "warn" });
    expect(serverBadge(look({ kind: "shared", fits: false }))).toEqual({ text: "Cannot hold the SMO", tone: "danger" });
  });

  test("what must be said first wins: unreachable, no sudo, an SMO that is not ours, Kubernetes parts", () => {
    expect(serverBadge(look({ kind: "unreachable", fits: false })).text).toBe("Cannot be reached");
    expect(serverBadge(look({ kind: "no-sudo", fits: false })).text).toBe("Needs passwordless sudo");
    expect(serverBadge(look({ kind: "has-smo", fits: false })).text).toBe("Has an SMO already");
    expect(serverBadge(look({ kind: "has-parts", fits: false })).tone).toBe("danger");
    expect(serverBadge(look({ kind: "ours" })).tone).toBe("ok");
  });

  test("the shared notice says what is shared, what is added and what is left alone; a cluster of its own has none", () => {
    const n = sharedNotice(look({ kind: "shared", facts: { cluster: { exists: true, shared: true, other_pods: 12, other_namespaces: ["a", "b"], adds: ["namespaces onap"], leaves: "every other namespace" } } }));
    expect(n?.title).toBe("This cluster already runs 12 other pods (a, b). The SMO would share it.");
    expect(n?.lines).toContain("Adds: namespaces onap");
    expect(n?.lines).toContain("Leaves alone: every other namespace");
    expect(n?.lines.at(-1)).toMatch(/goes down/);
    expect(sharedNotice(look({ facts: { cluster: { exists: true, shared: false } } }))).toBeNull();
    expect(sharedNotice(look({ kind: "empty", facts: { cluster: { exists: false } } }))).toBeNull();
    expect(sharedNotice(undefined)).toBeNull();
  });

  test("there is no shared notice where the SMO cannot go: a server that has an SMO, one that is ours, one that cannot hold it", () => {
    const cl = { exists: true, shared: true, other_pods: 3, other_namespaces: ["a"] };
    expect(sharedNotice(look({ kind: "has-smo", fits: false, facts: { cluster: cl } }))).toBeNull();
    expect(sharedNotice(look({ kind: "ours", fits: true, facts: { cluster: cl } }))).toBeNull();
    expect(sharedNotice(look({ kind: "shared", fits: false, facts: { cluster: cl } }))).toBeNull();
    expect(sharedNotice(look({ kind: "shared", fits: true, facts: { cluster: cl } }))).not.toBeNull();
  });

  test("one other pod is singular, and a long list of namespaces is cut", () => {
    const one = sharedNotice(look({ facts: { cluster: { exists: true, shared: true, other_pods: 1, other_namespaces: ["a"] } } }));
    expect(one?.title).toContain("1 other pod (a)");
    const many = sharedNotice(look({ facts: { cluster: { exists: true, shared: true, other_pods: 9, other_namespaces: ["a", "b", "c", "d", "e", "f"] } } }));
    expect(many?.title).toContain("a, b, c, d, e, …");
  });

  test("recommended servers come first, then those that fit, then the rest, this server before another", () => {
    const list = [
      look({ name: "z-bad", fits: false, kind: "has-smo" }),
      look({ name: "shared", kind: "shared" }),
      look({ name: "host", host: true, kind: "shared" }),
      look({ name: "fresh", kind: "empty", recommended: true }),
      look({ name: "ours", kind: "ours", fits: false }),
    ];
    expect(orderServers(list).map((s) => s.name)).toEqual(["fresh", "host", "shared", "ours", "z-bad"]);
  });
});

describe("choosing an autonomy level", () => {
  test("nothing chosen, or the level the agent has, is no change", () => {
    expect(autonomyMove("L1", null)).toBe("same");
    expect(autonomyMove("L1", "L1")).toBe("same");
  });

  test("a level with more freedom is a raise, which is asked about once more", () => {
    expect(autonomyMove("L1", "L2")).toBe("raise");
    expect(autonomyMove("L0", "L3")).toBe("raise");
    expect(autonomyMove("L2", "L3")).toBe("raise");
  });

  test("a level with less freedom is a lower, applied without a second question", () => {
    expect(autonomyMove("L3", "L1")).toBe("lower");
    expect(autonomyMove("L2", "L0")).toBe("lower");
  });
});

describe("a RAN server", () => {
  it("is allowed for the SMO, with a warning badge (operator 2026-11-29)", () => {
    const ran: ServerLook = { name: "ran", kind: "has-ran", fits: false, recommended: false, summary: "", blocks: [] };
    expect(serverBadge(ran)).toEqual({ text: "Shares with the RAN", tone: "warn" });
    expect(sharedNotice({ ...ran, fits: true, facts: { cluster: { exists: true, shared: true } } })).toBeNull();
    expect(orderServers([ran, { ...ran, name: "edge", kind: "shared", fits: true }]).map((s) => s.name)).toEqual(["edge", "ran"]);
  });
});
