// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { linesOf, runsOf } from "./aifLog";

const UPF = "tossicore-upf-agent", INFRA = "infra-agent";
const ask = (t: string, principal: string, tool: string, more: object = {}) =>
  `2026-12-30T${t}Z toolgateway ${JSON.stringify({ principal, tool, args: [], resource: "", tier: "namespace", destructive: false, fault_id: null, decision: "allow", reason: "known", aif: "allow", ...more })}`;
const say = (t: string, who: string, line: string) => `2026-12-30T${t}Z ${who} ${line}`;
const brief = (text: string) => runsOf(text).map((r) => [r.who, r.why, r.rows.map((x) => [x.kind, x.tool ?? "", x.asks ?? "", x.answer ?? "", x.aif ?? "", x.text])]);

test("an investigation reads as one story: the problem, the thought, the tools with AIF's answer, the result", () => {
  expect(brief([
    say("08:16:49.366", UPF, `[CAUSAL] ${UPF}: ROOT bess-drops (owner upf, upf-bess) -> explains 0: []`),
    say("08:16:49.367", UPF, "[DIAGNOSE] VERDICT fact:bess-drops (causal root bess-drops)"),
    say("08:17:01.813", UPF, `[DIAGNOSE:LLM] ${UPF}: root bess-drops -> conf 0.6 | BESS dropped 120 packets`),
    ask("08:17:03.100", UPF, "pod_routes", { args: ["container", "pod"] }),
    say("08:17:04.286", UPF, `[INVESTIGATE] ${UPF} check:2 pod_routes {'pod': 'upf-0', 'container': 'routectl'} -> ok`),
    say("08:17:54.116", UPF, `[INVESTIGATE] ${UPF} bess-drops round 1: probable (H1 no rule is installed (so they end i) | alternatives not ruled out: ['H2']`),
    say("08:20:47.538", UPF, `[INVESTIGATE] ${UPF} bess-drops FINISHED PROBABLE in 225.1s: the gNB still sends | alternatives not ruled out: ['H1']`),
  ].join("\n"))).toEqual([[UPF, "The UPF drops packets", [
    ["Problem", "", "", "", "", "The UPF drops packets"],
    ["Thinks", "", "", "", "", "BESS dropped 120 packets (60% sure)"],
    ["Tool", "pod_routes", "pod: upf-0, container: routectl", "ok", true, ""],
    ["Finding", "", "", "", "", "Round 1, probable: no rule is installed (so they end i…"],
    ["Result", "", "", "", "", "The gNB still sends (probable, after 225 s)"],
  ]]]);
});

test("a repair shows its reason, what it changed and that it was checked", () => {
  const [run] = runsOf([
    ask("07:11:35.000", INFRA, "restart-upf-container", { args: { container: "routectl", upf: "upf-0" }, destructive: true, fault_id: "fact:routectl-connected" }),
    say("07:11:37.000", INFRA, "[REMEDIATE] react 1: restart-upf-container {'container': 'routectl', 'upf': 'upf-0'} -> ok=True: routectl of tossi-core/upf-0 restarted"),
    say("07:12:00.000", INFRA, "[AUTO-HEAL] VERIFIED resolved: routectl-connected cleared, ['upf-route-to-gnb'] did not fail again"),
  ].join("\n"));
  expect(run.why).toBe("The UPF's route service lost its connection");
  expect(run.rows).toHaveLength(2);
  expect(run.rows[0]).toMatchObject({ tool: "restart-upf-container", changes: true, answer: "ok", aif: true, text: "routectl of tossi-core/upf-0 restarted" });
  expect(run.rows[1]).toMatchObject({ kind: "Checked", tone: "ok" });
});

test("refusals say who refused and why, a question starts a new story, and a test is one entry", () => {
  const runs = brief([
    say("09:00:00.000", "master-agent", "[INTENT] r1 read as [question] Why is the UE offline — 0 change(s), 0 question(s)"),
    ask("09:00:01.000", "master-agent", "infra-agent.scan", { decision: "deny", reason: "blast-radius limit reached" }),
    `2026-12-30T09:00:02Z aif ${JSON.stringify({ agent: "master-agent", tier: "api", decision: "deny", failed: "fabric" })}`,
    say("09:00:30.000", "master-agent", "[INTENT] r2 read as [question] How many UEs are there — 0 change(s), 0 question(s)"),
    ask("09:05:00.000", INFRA, "aif-check"), ask("09:05:01.000", UPF, "aif-check"),
    ask("09:30:00.000", "smo-ops-agent", "list_pods"),
  ].join("\n"));
  expect(runs.map((r) => [r[0], r[1]])).toEqual([["master-agent", "Asked by a person: Why is the UE offline"], ["master-agent", "Asked by a person: How many UEs are there"], ["aif-check", ""], ["smo-ops-agent", ""]]);
  expect(runs[0][2]).toEqual([
    ["Asked", "", "", "", "", "Why is the UE offline"],
    ["Tool", "infra-agent.scan", "", "refused", true, "blast-radius limit reached"],
    ["Tool", "", "", "refused", "", "AIF refused the call: The ledger did not confirm its identity, for example because the agent is blocked."],
  ]);
  expect(runs[2][2]).toEqual([["Test", "", "", "", true, "Infrastructure agent"], ["Test", "", "", "", true, "Core user-plane agent"]]);
});

test("a question on Copilot shows what was asked, what AIF allowed, and which of those calls then failed", () => {
  const M = "master-agent", STATUS = "core-deploy-agent.status";
  expect(brief([
    say("09:06:04.000", M, "[COPILOT] asked: explain the status"),
    say("09:06:08.000", M, '[COPILOT] read health {} -> ok'),
    ask("09:06:09.000", M, STATUS, { args: ["target"] }),
    say("09:06:09.500", M, `[COPILOT] read ${STATUS} {"target": "192.0.2.15"} -> failed: could not be read: refused status (500)`),
    say("09:07:00.000", M, "[COPILOT] answered after 56 s"),
  ].join("\n"))).toEqual([[M, "Asked on Copilot: explain the status", [
    ["Asked", "", "", "", "", "explain the status"],
    ["Tool", "health", "", "ok", "", ""],
    ["Tool", STATUS, "target: 192.0.2.15", "failed", true, "could not be read: refused status (500)"],
    ["Result", "", "", "", "", "Answered after 56 s"],
  ]]]);
});

test("a call that AIF refused is one refused call, with its tool and the reason", () => {
  const M = "master-agent", no = (t: string) => `2026-12-30T${t}Z aif ${JSON.stringify({ agent: M, tier: "api", decision: "deny", failed: "fabric" })}`;
  const read = (t: string, tool: string) => say(t, M, `[COPILOT] read ${tool} {"target": "x"} -> failed: refused by AIF`);
  const [run] = runsOf([say("09:00:00.0", M, "[COPILOT] asked: status"), no("09:00:01.1"), read("09:00:01.3", "core.status"), no("09:00:01.4"), read("09:00:01.6", "ran.running"), no("09:00:09.0")].join("\n"));
  const why = "AIF refused the call: The ledger did not confirm its identity, for example because the agent is blocked.";
  expect(run.rows.slice(1).map((r) => [r.tool, r.answer, r.text])).toEqual([["core.status", "refused", why], ["ran.running", "refused", why], ["", "refused", why]]);
});

test("the same agent's work after a pause is a new entry, repeated lines are counted, broken lines do no harm", () => {
  const wait = `[SELF-MONITOR] ${UPF} fact:bess-drops: not acting yet — investigation of fact:bess-drops still running (waiting)`;
  const runs = runsOf([say("08:00:00.000", UPF, wait), say("08:01:00.000", UPF, wait), say("08:10:00.000", UPF, wait), "", "no time here", "2026-12-30T08:10:01Z toolgateway {cut", "2026-12-30T08:10:01Z toolgateway 5"].join("\n"));
  expect(runs.map((r) => r.rows.map((x) => x.times))).toEqual([[2], [1]]);
});

test("the parts of AIF read as sentences, without Kubernetes' own probes", () => {
  const rec = (at: string, decision: string, more = {}) => `2026-12-30T${at}Z ${JSON.stringify({ level: "INFO", msg: "decision_record", record: JSON.stringify({ action: "anaf.smo_ops_agent.namespace", decision, ...more }) })}`;
  const rows = linesOf([
    `2026-12-30T07:52:48.6Z {"time":"x","level":"INFO","msg":"decision signer ready","key_id":"k"}`,
    rec("08:00:00.1", "allow"), `2026-12-30T08:00:00.2Z {"level":"INFO","msg":"pipeline_allow"}`, rec("08:00:30.1", "allow"), rec("08:01:00.1", "deny", { failed_check: "opa" }),
    `2026-12-30T08:23:09.2Z 2026-12-30 08:23:09.217 UTC 024f ERRO [core.comm] ServerHandshake -> Server TLS handshake failed in 12µs with error EOF server=Orderer`,
    `2026-12-30T08:24:00.0Z 2026-12-30 08:24:00.000 UTC 0250 WARN [orderer] slow disk`,
    `2026-12-30T08:25:00.0Z [aif-proxy] "POST /anaf.ran_deploy_agent.namespace HTTP/1.1" 403 -`,
  ].join("\n"));
  expect(rows.map((r) => [r.kind, r.tone, r.text, r.times])).toEqual([
    ["", "", "Decision signer ready: key_id: k", 1],
    ["Check", "ok", "SMO ops agent: tool call allowed", 2],
    ["Check", "bad", "SMO ops agent: tool call refused, It may not use this kind of tool, or its permission has ended.", 1],
    ["", "warn", "WARN [orderer] slow disk", 1],
    ["Check", "bad", "RAN deploy agent: tool call refused", 1],
  ]);
});
