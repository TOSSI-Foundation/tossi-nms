// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { RAN_RULE, healthOf, isRanServer, mergeJob, notUp, orderChecks, orderServers, podCounts, ricLinks, serverBadge, serverLabel, since, sharedNotice, upText, type Check, type Component, type Job, type Pod, type Registration, type ServerLook, type Status } from "./model";

const pod = (state: Pod["state"], name = "p"): Pod => ({ name, ready: state === "running" ? "1/1" : "0/1", state, restarts: 0 });
const status = (over: Partial<Status>): Status => ({ target: "t", deployed: true, namespaces: [], ...over });
const server = (over: Partial<ServerLook>): ServerLook => ({ name: "s", kind: "shared", fits: true, recommended: false, summary: "", blocks: [], ...over });

describe("podCounts", () => {
  it("counts running and completed pods as up, failed apart, the rest as pending", () => {
    expect(podCounts([pod("running"), pod("completed"), pod("failed"), pod("pending")])).toEqual({ total: 4, running: 2, failed: 1, pending: 1 });
  });
});

describe("healthOf", () => {
  it("is none before anything is deployed", () => {
    expect(healthOf(undefined)).toBe("none");
    expect(healthOf(status({ phase: "idle", deployed: false }))).toBe("none");
  });
  it("follows the agent's phase: the agent judges the routes as well as the pods", () => {
    expect(healthOf(status({ phase: "deploying" }))).toBe("starting");
    expect(healthOf(status({ deployed: false, deploying: true }))).toBe("starting");
    expect(healthOf(status({ phase: "healthy" }))).toBe("ok");
    expect(healthOf(status({ phase: "partial" }))).toBe("partial");
    expect(healthOf(status({ phase: "degraded" }))).toBe("degraded");
    expect(healthOf(status({ phase: "failing" }))).toBe("failing");
  });
  it("is never read off the pods alone: pods that are all up with no phase is not a healthy RIC", () => {
    expect(healthOf(status({ namespaces: [{ name: "ricplt", pods: [pod("running")] }] }))).toBe("none");
  });
});

describe("since", () => {
  it("says seconds, minutes, hours and days", () => {
    expect(since(100, 130)).toBe("30 s");
    expect(since(undefined)).toBe("—");
    expect(since(1000, 1000 + 4 * 60)).toBe("4 min");
    expect(since(1000, 1000 + 3600 + 5 * 60)).toBe("1 h 5 min");
    expect(since(1000, 1000 + 2 * 86400)).toBe("2 d");
  });
});

describe("components", () => {
  const c = (state: Component["state"], name: string): Component => ({ name, namespace: "ricplt", up: state === "running" ? 1 : 0, total: 1, state });
  it("lists what is not up, failed first, and counts what is", () => {
    const all = [c("running", "a1mediator"), c("starting", "e2term"), c("failed", "appmgr")];
    expect(notUp(all).map((x) => x.name)).toEqual(["appmgr", "e2term"]);
    expect(upText(all)).toBe("1 of 3 components up");
    expect(upText(undefined)).toBe("0 of 0 components up");
  });
});

describe("ricLinks", () => {
  const reg = (external_url: string): Registration => ({
    name: "nearrt-ric-m", target: "host", phase: "healthy", available: true, release: "m-release", sha: "d9298b08", cluster_uid: "u", cluster_server: "https://h:6443",
    a1: { in_cluster_url: "http://service-ricplt-a1mediator-http.ricplt:10000", external_url, adapter_class: "x" }, ports: { kong_http: 32180, kong_tls: 32543, o1_netconf: 30830, e2term_sctp: 32222 },
  });
  it("opens the routes the agent checks, on the server's Kong address", () => {
    const l = ricLinks(reg("http://192.168.1.114:32180/a1mediator"));
    expect(l.map((x) => x.url)).toEqual([
      "http://192.168.1.114:32180/appmgr/ric/v1/health/ready",
      "http://192.168.1.114:32180/a1mediator/A1-P/v2/healthcheck",
      "http://192.168.1.114:32180/a1mediator/A1-P/v2/policytypes",
      "http://192.168.1.114:32180/e2mgr/v1/health",
    ]);
  });
  it("offers nothing before the RIC is registered, or when the agent knows no address", () => {
    expect(ricLinks(undefined)).toEqual([]);
    expect(ricLinks(null)).toEqual([]);
    expect(ricLinks(reg(""))).toEqual([]);
  });
});

describe("servers", () => {
  it("says what kind of server each one is, and a RAN server is allowed with a warning", () => {
    expect(serverBadge(server({ kind: "has-ran", fits: true })).tone).toBe("warn");
    expect(serverBadge(server({ kind: "has-ran", fits: true })).text).toBe("Shares with the RAN");
    expect(serverBadge(server({ kind: "ours" })).text).toBe("RIC installed here");
    expect(serverBadge(server({ kind: "has-ric", fits: false })).text).toBe("A RIC is already here");
    expect(serverBadge(server({ kind: "empty", recommended: true })).text).toMatch(/Recommended/);
    expect(serverBadge(server({ kind: "cluster", recommended: true })).text).toMatch(/Recommended/);
    expect(serverBadge(server({ kind: "shared" })).tone).toBe("warn");
    expect(serverBadge(server({ kind: "shared", fits: false })).text).toBe("Cannot hold the RIC");
    for (const k of ["unreachable", "no-sudo", "has-parts"] as const) expect(serverBadge(server({ kind: k, fits: false })).tone).toBe("danger");
  });
  it("tells a RAN server, and says the rule in words", () => {
    expect(isRanServer(server({ kind: "has-ran" }))).toBe(true);
    expect(isRanServer(server({ kind: "shared" }))).toBe(false);
    expect(isRanServer(undefined)).toBe(false);
    expect(RAN_RULE).toBe("A RAN server is allowed: it shares its CPU and memory with the RIC and the SMO.");
  });
  it("orders the recommended first, then those that fit, this server before another, a RAN server last", () => {
    const list = [
      server({ name: "ran", kind: "has-ran", fits: false }),
      server({ name: "old", kind: "has-ric", fits: false }),
      server({ name: "edge", kind: "shared" }),
      server({ name: "bare", kind: "empty", recommended: true }),
      server({ name: "host", kind: "shared", host: true }),
    ];
    expect(orderServers(list).map((s) => s.name)).toEqual(["bare", "host", "edge", "old", "ran"]);
  });
  it("names this server in words", () => {
    expect(serverLabel("host")).toBe("this server");
    expect(serverLabel("edge1")).toBe("edge1");
  });
});

describe("sharedNotice", () => {
  const shared = server({
    facts: { cluster: { exists: true, shared: true, other_pods: 1, other_namespaces: ["onap"], adds: ["namespaces ricplt"], shares: "the Kong CRDs", leaves: "onap" } },
  });
  it("says what is added, shared and left alone on a cluster that runs other things", () => {
    const n = sharedNotice(shared);
    expect(n?.title).toBe("This cluster already runs 1 other pod (onap). The RIC would share it.");
    expect(n?.lines).toEqual(expect.arrayContaining(["Adds: namespaces ricplt", "Shares: the Kong CRDs", "Leaves alone: onap"]));
  });
  it("says nothing where the RIC cannot go, or already is, or the cluster is not shared", () => {
    expect(sharedNotice(undefined)).toBeNull();
    expect(sharedNotice({ ...shared, fits: false })).toBeNull();
    for (const kind of ["has-ric", "has-ran", "ours"] as const) expect(sharedNotice({ ...shared, kind })).toBeNull();
    expect(sharedNotice(server({ facts: { cluster: { exists: true, shared: false } } }))).toBeNull();
  });
});

describe("orderChecks", () => {
  const ch = (name: string, ok: boolean, fixable = false): Check => ({ name, need: "", found: "", ok, fixable });
  it("puts what a person has to act on first, then what the deploy sets up, then what is met", () => {
    expect(orderChecks([ch("met", true), ch("setup", false, true), ch("blocked", false)]).map((c) => c.name)).toEqual(["blocked", "setup", "met"]);
  });
});

describe("mergeJob", () => {
  const job = (over: Partial<Job>): Job => ({ id: "j1", action: "deploy", flavour: "m-release", target: "host", user: "a", state: "running", rc: null, started: 1, ended: null, steps: [], ...over });
  it("takes the first read whole", () => {
    expect(mergeJob(undefined, job({ log: "== a\n", offset: 5 })).log).toBe("== a\n");
  });
  it("adds only what is new to what is held, and keeps the agent's offset for the next read", () => {
    const first = mergeJob(undefined, job({ log: "== a\n", offset: 5 }));
    const second = mergeJob(first, job({ log: "== b\n", offset: 10, state: "ok" }));
    expect(second.log).toBe("== a\n== b\n");
    expect(second.offset).toBe(10);
    expect(second.state).toBe("ok");
  });
  it("starts again for another job, or a log the agent began anew", () => {
    const held = job({ log: "old old old", offset: 11 });
    expect(mergeJob(held, job({ id: "j2", log: "new", offset: 3 })).log).toBe("new");
    expect(mergeJob(held, job({ log: "new", offset: 3 })).log).toBe("new");
  });
});
