// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  EMPTY_FORM, HOP_ORDER, VERIFY_WARNING, canForget, firstProblem, formOf, formOfFound, hopCounts, mergeJob, orderHops, ranBody, since, validateRan, whoText,
  type Hop, type HopId, type HopState, type Job, type Ran, type RanForm,
} from "./model";

const hop = (id: HopId, state: HopState, over: Partial<Hop> = {}): Hop => ({ id, title: id, state, found: "", expected: "", evidence: "", note: "", cause: "", fix: "", who: "", ...over });
const GOOD: RanForm = { name: "ran1", node_ip: "192.0.2.117", ws_host: "192.0.2.117", ws_port: "8001", pm_target: "", netconf_node_port: "", kubeconfig: "apiVersion: v1\nkind: Config\n", server: "", stack: "", ws_in_cluster: false };

describe("the data path", () => {
  it("is in the agent's order, whatever order the answer lists", () => {
    expect(HOP_ORDER).toEqual(["ran", "pod", "adapter", "mount", "cm", "fm", "pm"]);
    expect(orderHops([hop("pm", "ok"), hop("ran", "ok"), hop("mount", "ok")]).map((h) => h.id)).toEqual(["ran", "mount", "pm"]);
  });

  it("names the first broken link, not its fallout", () => {
    const hops = [hop("ran", "ok"), hop("pod", "ok"), hop("adapter", "problem"), hop("mount", "problem"), hop("cm", "skipped"), hop("fm", "ok"), hop("pm", "skipped")];
    expect(firstProblem(hops)?.id).toBe("adapter");
    expect(firstProblem([hop("pm", "problem"), hop("pod", "problem")])?.id).toBe("pod");
  });

  it("has no first problem when nothing is broken: a link that cannot be seen is not a problem, and not a pass either", () => {
    expect(firstProblem([hop("ran", "ok"), hop("pod", "unknown"), hop("fm", "warn")])).toBeNull();
    expect(firstProblem(undefined)).toBeNull();
    expect(hopCounts([hop("ran", "ok"), hop("pod", "unknown"), hop("fm", "warn"), hop("pm", "problem")])).toEqual({ ok: 2, total: 4, problems: 1, unknown: 1 });
  });

  it("says who fixes it, in words", () => {
    expect(whoText("agent")).toBe("The agent fixes this itself");
    expect(whoText("ran")).toContain("RAN's operator");
    expect(whoText("")).toBe("");
  });
});

describe("a RAN to forget", () => {
  it("only when nothing of it is deployed", () => {
    expect(canForget("idle")).toBe(true);
    expect(canForget("failing")).toBe(true);
    for (const p of ["deploying", "healthy", "degraded"] as const) expect(canForget(p)).toBe(false);
  });
});

describe("the add form", () => {
  it("accepts a good one", () => {
    expect(validateRan(GOOD, true)).toEqual([]);
  });

  it("names what is wrong, as the agent would", () => {
    expect(validateRan({ ...GOOD, name: "Ran 1" }, true)[0]).toMatch(/lower-case/);
    expect(validateRan({ ...GOOD, name: "r" }, true)[0]).toMatch(/2 to 31/);
    expect(validateRan({ ...GOOD, node_ip: "192.168.1" }, true)[0]).toMatch(/node's IP/);
    expect(validateRan({ ...GOOD, ws_host: "192.168.1.300" }, true)[0]).toMatch(/gNB's address/);
    expect(validateRan({ ...GOOD, ws_port: "70000" }, true)[0]).toMatch(/1 to 65535/);
    expect(validateRan({ ...GOOD, pm_target: "ftp://x" }, true)[0]).toMatch(/http\(s\)/);
    expect(validateRan({ ...GOOD, pm_target: "http://user:pw@host/pm" }, true)[0]).toMatch(/without a login/);
    expect(validateRan({ ...GOOD, netconf_node_port: "80" }, true)[0]).toMatch(/30000 to 32767/);
  });

  it("needs the kubeconfig to add a RAN, and that it looks like one", () => {
    expect(validateRan({ ...GOOD, kubeconfig: "  " }, true)[0]).toMatch(/kubeconfig is needed/);
    expect(validateRan({ ...GOOD, kubeconfig: "hello" }, true)[0]).toMatch(/does not look like a kubeconfig/);
  });

  it("does not need the name or the kubeconfig to edit: the agent keeps them", () => {
    expect(validateRan({ ...GOOD, name: "", kubeconfig: "" }, false)).toEqual([]);
  });

  it("sends the kubeconfig only when adding, and never on an edit", () => {
    const add = ranBody({ ...GOOD, pm_target: " http://192.0.2.50:8080/pm ", netconf_node_port: "30831" }, true);
    expect(add).toEqual({ name: "ran1", node_ip: "192.0.2.117", ws_host: "192.0.2.117", ws_port: 8001, pm_target: "http://192.0.2.50:8080/pm", kubeconfig: GOOD.kubeconfig, netconf_node_port: 30831 });
    const edit = ranBody({ ...GOOD, netconf_node_port: "30831" }, false);
    expect(edit).not.toHaveProperty("kubeconfig");
    expect(edit).not.toHaveProperty("name");
    expect(edit).not.toHaveProperty("netconf_node_port");
  });

  it("starts an edit from the RAN, with an empty kubeconfig (it is never read back)", () => {
    const r: Ran = { name: "ran1", node_ip: "10.0.0.5", ws_host: "10.0.0.6", ws_port: 8001, netconf_node_port: 30830, pm_target: "http://10.0.0.9/pm" };
    expect(formOf(r)).toEqual({ name: "ran1", node_ip: "10.0.0.5", ws_host: "10.0.0.6", ws_port: "8001", pm_target: "http://10.0.0.9/pm", netconf_node_port: "30830", kubeconfig: "", server: "", stack: "", ws_in_cluster: false });
    expect(EMPTY_FORM.kubeconfig).toBe("");
  });
});

describe("the deep verify", () => {
  it("is called a change in its own words: it writes to the live gNB and puts the value back", () => {
    expect(VERIFY_WARNING).toMatch(/writes a slice policy value/);
    expect(VERIFY_WARNING).toMatch(/puts the old value back/);
  });
});

describe("time", () => {
  it("says how long in the largest sensible unit", () => {
    const now = 1_000_000;
    expect(since(now - 40, now)).toBe("40 s");
    expect(since(now - 600, now)).toBe("10 min");
    expect(since(now - 7200, now)).toBe("2 h");
    expect(since(now - 4 * 86400, now)).toBe("4 days");
    expect(since(null)).toBe("—");
  });
});

describe("a job's log", () => {
  const job = (over: Partial<Job>): Job => ({ id: "a", action: "deploy", ran: "ran1", user: "admin", state: "running", rc: null, started: 1, ended: null, steps: [], log: "", offset: 0, ...over });
  it("grows by what is new from the offset the agent gave", () => {
    const a = mergeJob(undefined, job({ log: "one\n", offset: 4 }));
    const b = mergeJob(a, job({ log: "two\n", offset: 8 }));
    expect(b.log).toBe("one\ntwo\n");
  });
  it("starts again for another job, or a log that began again", () => {
    const a = mergeJob(undefined, job({ log: "one\n", offset: 4 }));
    expect(mergeJob(a, job({ id: "b", log: "x\n", offset: 2 })).log).toBe("x\n");
    expect(mergeJob(a, job({ log: "y\n", offset: 2 })).log).toBe("y\n");
  });
});

describe("a RAN the agent found", () => {
  const found = {
    name: "rfsim-gnb", server: "kubernetes-admin@kubernetes", stack: "rfsim-gnb", pod: "rfsim-gnb-0", node_ip: "192.0.2.111", ws_host: "10.42.166.50",
    ws_port: 8001, netconf_node_port: 30830, pm_target: "http://192.0.2.111:30892/pm", ws_in_cluster: true, usable: true, added_as: "", why: "",
  };
  it("fills every field in and needs no kubeconfig", () => {
    const f = formOfFound(found);
    expect(validateRan(f, true)).toEqual([]);
    expect(ranBody(f, true)).toEqual({
      name: "rfsim-gnb", node_ip: "192.0.2.111", ws_host: "10.42.166.50", ws_port: 8001, pm_target: "http://192.0.2.111:30892/pm",
      netconf_node_port: 30830, server: "kubernetes-admin@kubernetes", stack: "rfsim-gnb", ws_in_cluster: true,
    });
  });
  it("a pasted kubeconfig wins over the automatic access", () => {
    const b = ranBody({ ...formOfFound(found), kubeconfig: "apiVersion: v1\n" }, true);
    expect(b.kubeconfig).toBe("apiVersion: v1\n");
    expect(b.server).toBeUndefined();
  });
  it("by hand, the kubeconfig is still needed", () => {
    expect(validateRan({ ...formOfFound(found), server: "" }, true).join(" ")).toMatch(/kubeconfig is needed/);
  });
});
