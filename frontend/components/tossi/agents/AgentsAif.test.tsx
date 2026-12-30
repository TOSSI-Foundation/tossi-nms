/** @jest-environment jsdom */
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AifDetail, AifRun, Platform, PlatformJob } from "@/utils/platform";

import { AgentsAif, runPct } from "./AgentsAif";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Math.floor(Date.now() / 1000);
let root: Root;
let sent: [string, unknown][];
let asked: string[];
let admin = true;

const pod = (name: string, state = "running", group: "service" | "fabric" = "service") => ({ name, state, status: state === "running" ? "Up 3 days" : state, group });
const DETAIL: AifDetail = {
  installed: true, gateway: "enforced", containers: [pod("gateway"), pod("orderer", "running", "fabric")],
  agents: [{ name: "infra-agent", did: "did:fabric:agent:3f2a9c1e-77b0-4d2c-8a51-e2b4d1c0f6a9", tiers: ["namespace", "host-privileged"], issued: Date.UTC(2026, 11, 29, 12) / 1000, expires: Date.UTC(2027, 11, 29, 12) / 1000, state: "active" }],
  checks: [{ at: NOW - 5, agent: "infra-agent", tier: "host-privileged", decision: "allow", failed: "" }, { at: NOW - 9, agent: "ran-deploy-agent", tier: "api", decision: "deny", failed: "opa" }],
  runs: [],
};
const RUN: AifRun = { id: "20261229-151400-aif", action: "on", state: "failed", started: NOW - 60, ended: NOW - 50, steps: [{ label: "the installed TOSSI Agents know AIF", state: "ok" }, { label: "there is memory for it", state: "failed" }] };

const OFF: Partial<AifDetail> = { installed: false, gateway: "off", containers: [], agents: [], checks: [] };
const ON = ["Test now", "Renew", "Restart", "Turn off", "Stop now"];
let postFails = "";
let alarms: unknown[] = [];

async function page(status: string | null, over: Partial<Platform> & { expires?: number } = {}, code = 200, detail: Partial<AifDetail> | null = {}) {
  const { expires, ...rest } = over;
  const body = { installed: true, jobs: {}, steps: [{ step: "agents", status: "done" }, ...(status === null ? [] : [{ step: "aif", status, expires }])], ...rest };
  sent = [];
  asked = [];
  global.fetch = jest.fn(async (url: string, o: RequestInit) => {
    if (o.method === "POST") sent.push([url, JSON.parse(String(o.body))]);
    else asked.push(url);
    const seen = url === "/api/deploy/aif/alarms" ? { alarms } : url.startsWith("/api/deploy/aif/logs") ? { text: `log ${url}` } : url === "/api/deploy/aif" ? detail && { ok: true, ...DETAIL, ...detail } : body;
    const ok = code === 200 && !!seen;
    return { ok, status: ok ? 200 : code === 200 ? 404 : code, json: async () => (o.method === "POST" ? (postFails ? { ok: false, why: postFails } : { ok: true }) : seen ?? { ok: false, why: "no such deploy endpoint" }) };
  }) as unknown as typeof fetch;
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><AgentsAif admin={admin} /></QueryClientProvider>));
  for (let i = 0; i < 3; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
  return el;
}
const cards = (el: HTMLElement) => Array.from(el.querySelectorAll(".t-card__title")).map((p) => p.textContent);
const head = (el: HTMLElement) => el.querySelector("h2")!.textContent;
const says = (el: HTMLElement) => el.querySelector(".t-alm-status p")!.textContent;
const tallies = (el: HTMLElement) => Array.from(el.querySelectorAll(".t-alm-tally")).map((t) => t.textContent);
const status = (el: HTMLElement) => el.querySelector<HTMLElement>(".t-card")!;
const notes = (el: HTMLElement) => Array.from(status(el).querySelectorAll("[role=note]")).map((p) => p.textContent);
const buttons = (el: HTMLElement) => Array.from(status(el).querySelectorAll("button")).map((b) => b.textContent);
const click = (el: HTMLElement, text: string) => act(async () => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text)!.click());
const job = (over: Partial<PlatformJob>) => ({ jobs: { aif: { state: "running", action: "install", at: NOW, ...over } as PlatformJob } });

describe("the AIF tab", () => {
  beforeEach(() => { admin = true; postFails = ""; alarms = []; localStorage.clear(); localStorage.setItem("tossi.fold.aif-parts", "1"); });
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });

  it("says that AIF is on only when the deploy agent reports done", async () => {
    const el = await page("done", { expires: NOW + 100 * 86400 + 60 });
    expect(head(el)).toBe("AIF is on and in order");
    expect(buttons(el)).toEqual(ON);
    expect(asked.every((u) => u.startsWith("/api/deploy/"))).toBe(true);
  });
  it.each<[string, Parameters<typeof page>, string, string[] | null]>([
    ["off", ["not-wanted", {}, 200, OFF], "AIF is off", ["Turn on"]],
    ["broken or outdated", ["will-run"], "AIF needs attention", ON],
    ["a status this tab does not know", ["waiting"], "The state of AIF is not known", ["Stop now"]],
    ["a deploy agent without the part", [null], "AIF is not available", null],
    ["a platform not installed by ./tossi install", ["done", { installed: false, why: "not installed here" }], "AIF is not available", null],
    ["the deploy agent not connected", ["done", {}, 503], "AIF is not available", [""]],
    ["turning on", ["done", job({})], "AIF is being turned on", ON],
    ["a run started on the server itself", ["done", {}, 200, { runs: [{ ...RUN, state: "running", ended: null }] }], "AIF is being turned on or renewed", ON],
    ["renewing", ["done", job({ action: "redeploy" })], "AIF is being renewed", ON],
  ])("never says that it is on: %s", async (_, args, headline, acts) => {
    const el = await page(...args);
    expect(head(el)).toBe(headline);
    expect(el.textContent).not.toContain("AIF is on");
    if (acts) expect(buttons(el)).toEqual(acts);
    else expect(cards(el)).toEqual(["What AIF does"]);
  });
  it.each<[string, string, number, Partial<AifDetail>, string[]]>([
    ["a pod that does not run", "done", 300, { containers: [pod("gateway", "missing"), pod("orderer")] }, ["Not running: gateway. Tool calls may be refused meanwhile. Restart AIF. If that does not help, renew it."]],
    ["a tool gateway that does not ask", "will-run", 300, { gateway: "open" }, ["The agents' tool gateway does not ask for AIF, so tool calls go through without its check. Renew AIF."]],
    ["a tool gateway that does not answer", "will-run", 300, { gateway: "" }, ["It cannot be read whether the agents' tool gateway asks for AIF. Look at Tool gateway under Control."]],
    ["certificates that end soon", "will-run", 20, {}, ["The certificates end soon: 20 days left. After that the agents' tool calls are refused. Renew AIF before that day."]],
    ["certificates that ended", "will-run", -1, {}, ["The certificates have ended, so the agents' tool calls are refused. Renew AIF."]],
    ["a newer AIF", "will-run", 300, {}, ["The last update of the platform brought a newer AIF, which is not installed yet. Renew AIF to install it."]],
    ["what a stop or a cut-off run left", "not-wanted", 300, { gateway: "off" }, ["AIF's pods, ledger and logs, or a part of them, are still on this server. Turn on installs a new AIF in their place. Turn off removes them."]],
    ["a tool gateway that still asks", "not-wanted", 300, { ...OFF, gateway: "enforced" }, ["The agents' tool gateway still asks for AIF, so tool calls may be refused. Use the emergency stop below."]],
  ])("says what needs attention: %s", async (_, state, days, detail, said) => {
    expect(notes(await page(state, { expires: NOW + days * 86400 + 60 }, 200, detail))).toEqual(said);
  });
  it("shows agents, checks, components and logs while AIF is on", async () => {
    const el = await page("done");
    expect(cards(el)).toEqual(["Manage AIF", "Agents", "Logs", "Recent checks", "Components", "What AIF does"]);
    const rows = Array.from(el.querySelectorAll("tr")).map((r) => r.textContent);
    expect(rows.find((r) => r?.startsWith("Infrastructure agent"))).toMatch(/3f2a9c1eActiveLook at and change its own partAct on the server itselfAllowed/);
    expect(rows.find((r) => r?.startsWith("Master agent"))).toContain("No identity");
    expect(rows.find((r) => r?.includes("Refused"))).toContain("RAN deploy agent");
    expect(rows.some((r) => r?.endsWith("It may not use this kind of tool, or its permission has ended."))).toBe(true);
    expect(el.querySelector("[title='did:fabric:agent:3f2a9c1e-77b0-4d2c-8a51-e2b4d1c0f6a9, 29 Dec 2026 to 29 Dec 2027']")).not.toBeNull();
    expect(Array.from(el.querySelectorAll("[role=tab]")).map((t) => t.textContent)).toEqual(["Organised", "Raw", "All2", "Allowed1", "Refused1"]);
    expect(asked).toContain("/api/deploy/aif/logs?src=agents&tail=300&brief=1");
    await click(el, "Refused1");
    expect(el.textContent).toContain("It may not use this kind of tool");
  });
  it.each<[string, { expires?: number }, Partial<AifDetail>, string]>([
    ["the last turn-on", { expires: Date.UTC(2027, 11, 28, 12) / 1000 }, { runs: [RUN, { ...RUN, id: "ok", state: "ok", ended: Date.UTC(2026, 10, 5, 12) / 1000 }] }, "random, made on 5 Nov 2026. AIF uses them inside; they are never shown."],
    ["the end date", { expires: Date.UTC(2027, 11, 28, 12) / 1000 }, {}, "random, made on 29 Dec 2026. AIF uses them inside; they are never shown."],
    ["nothing", {}, {}, "random. AIF uses them inside; they are never shown."],
  ])("dates the ledger passwords by %s", async (_, over, detail, said) => {
    expect((await page("done", over, 200, detail)).textContent).toContain(`The ledger's passwords are ${said}`);
  });
  it("shows only the status, a failed turn-on with its log, and what it does while AIF is off", async () => {
    const el = await page("not-wanted", {}, 200, { ...OFF, runs: [RUN] });
    expect(cards(el)).toEqual(["Manage AIF", "What AIF does", "Activity"]);
    expect(el.textContent).not.toContain("passwords are random");
    expect(el.textContent).toContain("With AIF, each agent has its own identity");
    expect(el.textContent).toContain("Failed at: there is memory for it");
    expect(el.textContent).toContain("log /api/deploy/aif/logs?src=20261229-151400-aif&tail=2000");
  });
  it("does not offer to cancel a running job, and shows no length for one that was cut off", async () => {
    const run = await page("not-wanted", job({}), 200, { installed: true, runs: [{ ...RUN, state: "running", ended: null }, { ...RUN, id: "old", started: null, ended: null }] });
    expect(run.textContent).toContain("Running");
    expect(Array.from(run.querySelectorAll("button")).map((b) => b.textContent)).not.toContain("Cancel");
    expect(Array.from(run.querySelectorAll("tr")).pop()!.textContent).toBe("Turn on or renewfailed——");
  });
  it("names the agent of a block, and says when a stop came by itself", async () => {
    const el = await page("done", {}, 200, { runs: [{ ...RUN, id: "s", action: "stop", by: "fallback" }, { ...RUN, id: "b", action: "block", agent: "infra-agent" }] });
    const rows = Array.from(el.querySelectorAll("#aif-activity tr")).map((r) => r.textContent);
    expect(rows.some((r) => r?.startsWith("Emergency stop, by itself"))).toBe(true);
    expect(rows.some((r) => r?.startsWith("Block an agent: Infrastructure agent"))).toBe(true);
  });
  it("still shows the state when the details cannot be read", async () => {
    const el = await page("done", {}, 200, null);
    expect(head(el)).toBe("AIF is on");
    expect(el.querySelector("[role=alert]")!.textContent).toBe("The details of AIF cannot be read: no such deploy endpoint");
  });
  it("says that calls are refused while AIF restarts", async () => {
    const el = await page("done");
    await click(el, "Restart");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("tool calls are refused until AIF is back");
    await click(el, "Yes, restart");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "restart" }]]);
  });
  it("says why the last job failed", async () => {
    const el = await page("not-wanted", job({ state: "failed", why: "1.2 GB of memory is free, 2 GB is needed" }));
    expect(el.querySelector("[role=alert]")!.textContent).toBe("Turning AIF on failed: 1.2 GB of memory is free, 2 GB is needed");
  });
  it("lets only an admin change it", async () => {
    admin = false;
    const el = await page("not-wanted");
    expect(el.querySelector("button")!.disabled).toBe(true);
    expect(says(el)).toContain("Only an admin can change AIF.");
  });
  const kind = (el: HTMLElement) => el.querySelector<HTMLSelectElement>("[aria-label='Emergency stop'] select")!;
  const choose = (el: HTMLElement, value: string) => act(() => { kind(el).value = value; kind(el).dispatchEvent(new Event("change", { bubbles: true })); });
  const free = (el: HTMLElement) => Array.from(status(el).querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).map((b) => b.textContent);

  it.each<[string, Parameters<typeof page>, string, boolean]>([
    ["AIF is on", ["done"], "disconnect", true],
    ["AIF is turned on", ["not-wanted", job({}), 200, OFF], "job", false],
    ["AIF restarts", ["done", job({ action: "restart" })], "job", false],
    ["AIF is turned off", ["done", job({ action: "remove" })], "disconnect", true],
    ["an agent is blocked", ["done", job({ action: "block" })], "disconnect", true],
    ["a turn-on from the server runs", ["not-wanted", {}, 200, { ...OFF, runs: [{ ...RUN, state: "running", ended: null }] }], "job", false],
  ])("offers the emergency stop that fits while %s", async (_, args, preset, jobLocked) => {
    const el = await page(...args);
    expect(kind(el).value).toBe(preset);
    expect(kind(el).options[0].disabled).toBe(jobLocked);
    expect(free(el)).toContain("Stop now");
    if (args.length > 1) expect(free(el)).toEqual(["Stop now"]);
    await click(el, "Stop now");
    await click(el, "Yes, stop now");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "stop", kind: preset }]]);
  });
  it("closes the question when another kind of stop is chosen, and sends the one that was confirmed", async () => {
    const el = await page("done");
    await click(el, "Stop now");
    choose(el, "remove");
    expect(el.querySelector("[role=alertdialog]")).toBeNull();
    await click(el, "Stop now");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("Then AIF's pods, identities and ledger are removed.");
    await click(el, "Yes, stop now");
    expect(sent[0][1]).toEqual({ step: "aif", action: "stop", kind: "remove" });
  });
  it("shows no emergency stop while AIF is off and nothing of it is left", async () => {
    expect(kind(await page("not-wanted", {}, 200, OFF))).toBeNull();
  });
  it("locks the emergency stop for others than admins, and while one runs", async () => {
    admin = false;
    const other = await page("done");
    expect(free(other)).toEqual([]);
    expect(kind(other).disabled).toBe(true);
    act(() => root.unmount());
    admin = true;
    const el = await page("done", job({ action: "stop" }));
    expect(head(el)).toBe("AIF is being stopped");
    expect(free(el)).toEqual([]);
  });
  it("says that a failed stop can be tried again, and offers it", async () => {
    const el = await page("done", job({ action: "stop", state: "failed", why: "kubectl does not answer" }));
    expect(el.querySelector("[role=alert]")!.textContent).toBe("The emergency stop failed: kubectl does not answer. You can try it again.");
    expect(free(el)).toContain("Stop now");
  });
  it("gives the command for the server when the stop does not reach the deploy agent", async () => {
    const el = await page("done");
    expect(el.textContent).not.toContain("make tossi-aif-stop");
    postFails = "no answer";
    await click(el, "Stop now");
    await click(el, "Yes, stop now");
    expect(el.textContent).toContain("The stop could not be sent: no answer");
    expect(el.textContent).toContain("make tossi-aif-stop KIND=disconnect");
    act(() => root.unmount());
    expect((await page("done", {}, 503)).textContent).toContain("make tossi-aif-stop KIND=disconnect");
  });
  it("keeps checks, components and logs in view after a stop that keeps AIF", async () => {
    const el = await page("not-wanted", job({ action: "stop", state: "done" }), 200, { gateway: "off" });
    expect(head(el)).toBe("AIF is off");
    expect(cards(el)).toEqual(["Manage AIF", "What AIF does", "Logs", "Recent checks", "Components"]);
    expect(buttons(el)).toEqual(["Turn on", "Turn off", "Stop now"]);
    await click(el, "Turn on");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("What is left of the last AIF is removed first, with its ledger and logs.");
  });
  it("does not say that the agents work without AIF while their tool gateway still asks for it", async () => {
    const el = await page("not-wanted", {}, 200, { ...OFF, gateway: "enforced" });
    expect(head(el)).toBe("AIF is not fully turned off");
    expect(el.querySelector(".t-alm-status p")).toBeNull();
    expect(free(el)).toContain("Stop now");
  });
  it("blocks one agent after a question that says what stops", async () => {
    const el = await page("done");
    await click(el, "Block");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toMatch(/Block the Infrastructure agent\?.*repairs nothing on the servers until it is restored\..*half a minute\..*emergency stop ends the block/);
    await click(el, "Yes, block");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "block", agent: "infra-agent" }]]);
    expect(el.querySelector("[role=alertdialog]")).toBeNull();
  });
  it("keeps the question open and says why when a block is refused", async () => {
    const el = await page("done");
    postFails = "not now";
    await click(el, "Block");
    await click(el, "Yes, block");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("not now");
  });
  it("shows a blocked agent as a plain note, and restores it", async () => {
    const el = await page("done", {}, 200, { agents: [{ ...DETAIL.agents[0], state: "blocked" }] });
    expect(notes(el)).toEqual([]);
    expect(head(el)).toBe("AIF is on and in order");
    expect(says(el)).toContain("Blocked: Infrastructure agent. Its tool calls are refused until restored under Agents.");
    await click(el, "Restore");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("It gets a new identity");
    await click(el, "Yes, restore");
    expect(sent[0][1]).toEqual({ step: "aif", action: "restore", agent: "infra-agent" });
  });
  it("offers no action per agent to others than admins, nor while a job runs", async () => {
    admin = false;
    expect((await page("done")).querySelector("[aria-label^='Block ']")).toBeNull();
    act(() => root.unmount());
    admin = true;
    expect((await page("done", job({ action: "test" }))).querySelector<HTMLButtonElement>("[aria-label^='Block ']")!.disabled).toBe(true);
  });
  it("tests at once and opens the result by itself", async () => {
    const test: AifRun = { id: "t", action: "test", state: "ok", started: NOW - 20, ended: NOW - 10, steps: [{ label: "infra-agent: accepted", state: "ok" }] };
    const el = await page("done", job({ action: "test", state: "done" }), 200, { runs: [test, RUN] });
    expect(el.textContent).toContain("Infrastructure agent: accepted");
    expect(status(el).textContent).toContain("Test passed: AIF accepted all 1 agents.");
    await click(el, "Test now");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "test" }]]);
  });
  it("shows a small bar and a dark terminal for a job, not a list of steps", async () => {
    const el = await page("not-wanted", {}, 200, { runs: [RUN] });
    const card = el.querySelector("#aif-activity")!;
    expect(card.querySelector("[role=progressbar] .is-rose")).not.toBeNull();
    expect(card.textContent).toContain("Failed at: there is memory for it");
    expect(card.querySelector(".t-steps")).toBeNull();
    expect(card.querySelector(".t-term")!.className).toBe("t-term");
  });
  it("measures a running job against the last one of its kind that worked", () => {
    const run = (more: Partial<AifRun>): AifRun => ({ ...RUN, started: 1000, ended: null, state: "running", ...more });
    const before = [run({ state: "failed", ended: 1010 }), run({ state: "ok", ended: 1200 })];
    expect([1000, 1100, 1900].map((now) => runPct(run({}), before, now))).toEqual([3, 50, 95]);
    expect(runPct(run({ state: "failed", ended: 1050 }), before, 9999)).toBe(25);
    expect(runPct(run({ state: "ok", ended: 1005 }), before, 9999)).toBe(100);
    expect(runPct(run({}), [], 1100)).toBe(50);
  });
  it("says in the headline which job failed, and what a test found", async () => {
    const el = await page("done", job({ action: "redeploy", state: "failed", why: "no memory" }));
    expect(head(el)).toBe("AIF is on. Renewing AIF failed");
    expect(el.textContent).not.toContain("It checks which agent makes");
    act(() => root.unmount());
    const run: AifRun = { ...RUN, action: "test", state: "ok", steps: ["master-agent: accepted", "infra-agent: refused, because it is blocked"].map((label) => ({ label, state: "ok" })) };
    expect(status(await page("done", job({ action: "test", state: "done" }), 200, { runs: [run] })).textContent).toContain("Test passed: AIF accepted 1 of 2 agents. Infrastructure agent: refused, because it is blocked.");
  });
  it("keeps the parts folded while all run, and opens them when one does not", async () => {
    localStorage.clear();
    const el = await page("done");
    expect(el.textContent).toContain("2 of 2 running");
    expect(el.textContent).not.toContain("passwords are random");
    act(() => root.unmount());
    expect((await page("done", {}, 200, { containers: [pod("gateway", "missing"), pod("orderer")] })).textContent).toContain("passwords are random");
  });
  it("switches the log between organised and raw, and names the tool of a check", async () => {
    const el = await page("done", {}, 200, { checks: [{ ...DETAIL.checks[0], tool: "bess_modules" }] });
    expect(el.querySelector("#aif-checks tbody")!.textContent).toContain("bess_modules");
    expect(el.textContent).toContain("No agent found a problem or used a tool");
    await click(el, "Raw");
    for (let i = 0; i < 3; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(asked).toContain("/api/deploy/aif/logs?src=agents&tail=300");
    expect(el.textContent).toContain("log /api/deploy/aif/logs?src=agents&tail=300");
  });
  it("downloads the shown checks as CSV, and no cell can run as a formula", async () => {
    const files: Blob[] = [];
    URL.createObjectURL = (b) => { files.push(b as Blob); return "blob:x"; };
    URL.revokeObjectURL = () => undefined;
    HTMLAnchorElement.prototype.click = () => undefined;
    const el = await page("done", {}, 200, { checks: [...DETAIL.checks, { at: NOW, agent: "=1+1", tier: '@a"b', decision: "deny", failed: "opa" }] });
    await click(el, "Refused2");
    await act(async () => Array.from(el.querySelectorAll<HTMLButtonElement>("#aif-checks button")).find((b) => b.textContent?.trim() === "Download")!.click());
    const text = await new Promise<string>((done) => { const f = new FileReader(); f.onload = () => done(String(f.result)); f.readAsText(files[0]); });
    const lines = text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('"Time (UTC)","Agent","Tool","Kind of tool","Answer","Why refused"');
    expect(lines[2]).toContain(`"'=1+1","","'@a""b","Refused"`);
  });
  it("opens with the answer and four numbers, and with the answer alone while AIF is off", async () => {
    const el = await page("done", { expires: NOW + 20 * 86400 + 60 });
    expect(tallies(el)).toEqual(["Agents with an identity1Of 7 agents", "Refused1Of 2 recent checks", "Parts running2Of 2 parts", expect.stringMatching(/^Days left20Certificates end /)]);
    act(() => root.unmount());
    expect(tallies(await page("not-wanted", {}, 200, OFF))).toEqual([]);
  });
  it("says since when the agents work without AIF because it broke", async () => {
    const el = await page("not-wanted", {}, 200, { gateway: "off", fallback: { minutes: 10, since: NOW - 60 } });
    expect(head(el)).toMatch(/^The agents have worked without AIF since \d/);
    expect(says(el)).toContain("AIF had stopped working");
  });
  it("says in the headline that AIF does not work", async () => {
    alarms = [{ key: "aif-down", severity: "major", object: "AIF", problem: "It lets no call through", since: NOW }, { key: "aif-pod-gateway", severity: "minor", object: "gateway", problem: "Not running", since: NOW }];
    const el = await page("done");
    expect(head(el)).toBe("AIF does not work: the agents' tool calls are refused");
    expect(notes(el)).toEqual(["AIF: It lets no call through. Restart AIF. If that does not help, renew it, or use the emergency stop."]);
  });
  it("counts a refused agent as one thing that needs attention", async () => {
    alarms = [{ key: "aif-refused-infra-agent", severity: "minor", object: "Infrastructure agent", problem: "Refused 5 times", since: NOW }];
    expect(head(await page("done"))).toBe("AIF is on, but one thing needs attention");
  });
  it("saves what happens when AIF breaks only on Save, and says what it costs", async () => {
    const el = await page("done", {}, 200, { fallback: { minutes: 0, since: null } });
    const pick = el.querySelector<HTMLSelectElement>("[aria-label='If AIF breaks while it is on'] select")!;
    expect(pick.value).toBe("0");
    expect(buttons(el)).not.toContain("Save");
    act(() => { pick.value = "30"; pick.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(el.textContent).toContain("Whoever can break AIF then also gets round it.");
    expect(sent).toEqual([]);
    await click(el, "Save");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "fallback", minutes: 30 }]]);
    act(() => root.unmount());
    admin = false;
    expect((await page("done", {}, 200, { fallback: { minutes: 0, since: null } })).querySelector<HTMLSelectElement>("[aria-label='If AIF breaks while it is on'] select")!.disabled).toBe(true);
  });
  it("shows the memory per part and in total, and narrows the checks to one agent", async () => {
    const el = await page("done", {}, 200, { memory: 1.5 * 2 ** 30, containers: [{ ...pod("gateway"), memory: 40 * 2 ** 20 }, { ...pod("keycloak"), memory: null }] });
    expect(el.textContent).toContain("1.5 GB of memory in total");
    const rows = Array.from(el.querySelectorAll("tr")).map((r) => r.textContent);
    expect(rows.find((r) => r?.startsWith("gateway"))).toContain("40 MB");
    expect(rows.find((r) => r?.startsWith("keycloak"))).toContain("not known");
    const pick = el.querySelector<HTMLSelectElement>("select[aria-label=Agent]")!;
    act(() => { pick.value = "ran-deploy-agent"; pick.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(Array.from(el.querySelectorAll("[role=tab]")).map((t) => t.textContent)).toEqual(["Organised", "Raw", "All1", "Allowed0", "Refused1"]);
  });
  it("asks first, then sends the action to the core deploy agent", async () => {
    const el = await page("done");
    await click(el, "Turn off");
    expect(el.querySelector("[role=alertdialog]")!.textContent).toContain("identities and ledger are removed");
    expect(sent).toEqual([]);
    await click(el, "Yes, turn off");
    expect(sent).toEqual([["/api/deploy/platform/step", { step: "aif", action: "remove" }]]);
  });
});
