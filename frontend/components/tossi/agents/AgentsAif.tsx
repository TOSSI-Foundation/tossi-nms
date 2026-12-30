// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { aifLog, platformStep, useAifAlarms, useAifDetail, usePlatform, type AifCheck, type AifDetail, type AifRun, type PlatformAction } from "@/utils/platform";
import { Card, CardHead, CopyCode, Empty, Pill, Seg, stamp, stampZ } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmAction, ConfirmBox } from "@/components/tossi/ran/Confirm";
import { Err } from "@/components/tossi/unms/shared";
import { FoldCard, SmoTerm } from "@/components/tossi/smo/common";
import { ActivityCard, JobHead, Progress } from "@/components/tossi/smo/UnmsActivity";
import { AGENTS, REFUSED, agentName } from "@/utils/aifLog";
import { AifLogs, Choice, Download } from "./AifLogs";
import { BoxTable } from "@/components/tossi/smo/UnmsAif";
import { useAttempt } from "@/components/tossi/smo/unmsApi";
import { aifRunning, daysLeft, leftText, memoryText, pickJob, type UJob } from "@/components/tossi/smo/unmsLogic";

const NOW: Record<string, string> = {
  install: "AIF is being turned on", redeploy: "AIF is being renewed", on: "AIF is being turned on or renewed", remove: "AIF is being turned off", off: "AIF is being turned off", restart: "AIF is restarting",
  stop: "AIF is being stopped", block: "An agent is being blocked", restore: "An agent is being restored", test: "AIF is being tested",
};
const TRIED: Record<PlatformAction, string> = {
  install: "Turning AIF on", redeploy: "Renewing AIF", remove: "Turning AIF off", restart: "Restarting AIF", stop: "The emergency stop", block: "Blocking the agent", restore: "Restoring the agent", test: "The test",
};
const RUN: Record<string, string> = { on: "Turn on or renew", off: "Turn off", restart: "Restart", stop: "Emergency stop", block: "Block an agent", restore: "Restore an agent", test: "Test" };
type AifStop = "job" | "disconnect" | "remove";
const STOP: Record<AifStop, string> = { job: "Cancel the running job", disconnect: "Disconnect the agents from AIF, keep its logs", remove: "Disconnect the agents and delete AIF" };

const FALLBACK: Record<number, string> = {
  0: "Refuse tool calls until AIF works again (default)",
  10: "Let the agents work without AIF after 10 minutes",
  30: "Let the agents work without AIF after 30 minutes",
  60: "Let the agents work without AIF after 60 minutes",
};

const MAY: Record<string, string> = {
  namespace: "Look at and change its own part",
  api: "Call the APIs of other parts",
  "host-privileged": "Act on the server itself",
};
const TOOL: Record<string, string> = { namespace: "Its own part", api: "API of another part", "host-privileged": "The server itself" };

const BLOCKED: Record<string, string> = {
  "master-agent": "It can no longer run its checks or hand work to the deploy agents",
  "infra-agent": "It can no longer use its tools, so it repairs nothing on the servers",
  "tossicore-cp-agent": "It can no longer use its tools on the core control plane",
  "tossicore-upf-agent": "It can no longer use its tools on the UPF",
  "ran-layers-agent": "It can no longer use its tools, so it repairs nothing on the RAN stacks",
  "ran-deploy-agent": "Its chat can no longer look at or change the RAN. Deploys started on the pages still work. This lasts",
  "smo-ops-agent": "It can no longer use its tools, so it neither looks into nor repairs problems of the SMO",
};

const PODS: Record<string, string> = {
  keycloak: "Gives each agent a token that is valid for a short time",
  "identity-service": "Creates the agents' identities",
  gateway: "Checks every tool call",
  "aif-proxy": "Brings in the calls of the RAN deploy agent and the SMO ops agent, which run outside Kubernetes",
  "ca-securityorg": "Issues certificates, for the security organization",
  "ca-businessorg": "Issues certificates, for the business organization",
  "ca-auditorg": "Issues certificates, for the audit organization",
  orderer: "Puts new ledger entries in order",
  "peer0-securityorg": "Keeps the security organization's copy of the ledger",
  "peer0-businessorg": "Keeps the business organization's copy of the ledger",
  "peer0-auditorg": "Keeps the audit organization's copy of the ledger",
  "cc-agentregistry": "Ledger rules: which agents exist",
  "cc-delegationchain": "Ledger rules: what each agent may do, and until when",
  "cc-revocationmgr": "Ledger rules: which identities were withdrawn",
};

const date = (t: number | null) => (t ? stamp(t * 1000) : "not known");
const day = (t: number | null) => (t ? stampZ(t * 1000).split(",")[0] : "not known");

function attention(status: string, d: AifDetail, left: number | null): { what: string; todo: string }[] {
  const out: { what: string; todo: string }[] = [];
  if (status === "not-wanted") {
    if (d.gateway === "enforced") out.push({ what: "The agents' tool gateway still asks for AIF, so tool calls may be refused.", todo: "Use the emergency stop below." });
    if (d.installed) out.push({ what: "AIF's pods, ledger and logs, or a part of them, are still on this server.", todo: "Turn on installs a new AIF in their place. Turn off removes them." });
    return out;
  }
  const down = d.containers.filter((c) => c.state !== "running").map((c) => c.name);
  if (down.length) out.push({ what: `Not running: ${down.join(", ")}.`, todo: "Tool calls may be refused meanwhile. Restart AIF. If that does not help, renew it." });
  if (!d.gateway) out.push({ what: "It cannot be read whether the agents' tool gateway asks for AIF.", todo: "Look at Tool gateway under Control." });
  else if (d.gateway !== "enforced") out.push({ what: "The agents' tool gateway does not ask for AIF, so tool calls go through without its check.", todo: "Renew AIF." });
  if (left !== null && left <= 0) out.push({ what: "The certificates have ended, so the agents' tool calls are refused.", todo: "Renew AIF." });
  else if (left !== null && left < 35) out.push({ what: `The certificates end soon: ${leftText(left)}. After that the agents' tool calls are refused.`, todo: "Renew AIF before that day." });
  else if (status === "will-run" && d.gateway === "enforced") out.push({ what: "The last update of the platform brought a newer AIF, which is not installed yet.", todo: "Renew AIF to install it." });
  return out;
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="t-stack" role="group" aria-label={label} style={{ gap: 10, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
      {children}
    </div>
  );
}

function Heads({ of }: { of: string[] }) {
  return <thead><tr>{of.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>;
}

const csv = (rows: string[][]) => rows.map((r) => r.map((v) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`).join(",")).join("\n");

function Verdict({ c }: { c: AifCheck }) {
  return <Pill tone={c.decision === "allow" ? "ok" : "danger"}>{c.decision === "allow" ? "Allowed" : "Refused"}</Pill>;
}

type Send = (action: PlatformAction | "fallback", more?: object) => Promise<void>;

function AgentsCard({ d, admin, locked, send }: { d: AifDetail; admin: boolean; locked: boolean; send: Send }) {
  const [asking, setAsking] = useState("");
  const names = [...Object.keys(AGENTS), ...d.agents.map((a) => a.name).filter((n) => !(n in AGENTS))];
  const close = () => setAsking("");
  return (
    <Card>
      <CardHead title="Agents" meta="who has an identity, and what it may do with it" />
      <div className="t-card__body">
        <div className="t-ran-scroll">
          <table className="t-table">
            <Heads of={["Agent", "State", "What it may do", "Last check", ...(admin ? ["Action"] : [])]} />
            <tbody>
              {names.flatMap((n) => {
                const a = d.agents.find((x) => x.name === n);
                const last = d.checks.find((c) => c.agent === n);
                const blocked = a?.state === "blocked";
                const action = blocked ? "restore" : "block";
                const ask = `${action} ${n}`;
                return [
                  <tr key={n}>
                    <td>
                      <div className="t-stack" style={{ gap: 4 }} title={a ? `${a.did}, ${day(a.issued)} to ${day(a.expires)}` : undefined}>
                        <b>{agentName(n)}</b>
                        {a?.did && <span className="t-faint t-mono">{a.did.split(":").pop()!.slice(0, 8)}</span>}
                      </div>
                    </td>
                    <td>{!a ? <Pill tone="warn">No identity</Pill> : blocked ? <Pill tone="danger">Blocked</Pill> : a.state === "active" ? <Pill tone="ok">Active</Pill> : <Pill>Not known</Pill>}</td>
                    <td><div className="t-stack" style={{ gap: 6, minWidth: 200 }}>{a?.tiers.map((t) => <span key={t}>{MAY[t] ?? t}</span>)}</div></td>
                    <td>{last ? <div className="t-stack" style={{ gap: 6, justifyItems: "start" }}><Verdict c={last} /><span className="t-faint">{date(last.at)}</span></div> : <span className="t-faint">none lately</span>}</td>
                    {admin && (
                      <td>
                        {a && <button type="button" className="t-btn t-btn--sm" disabled={locked} aria-label={`${blocked ? "Restore" : "Block"} ${agentName(n)}`} onClick={() => setAsking(ask)}>{blocked ? "Restore" : "Block"}</button>}
                      </td>
                    )}
                  </tr>,
                  asking === ask && !locked ? (
                    <tr key={ask}>
                      <td colSpan={5}>
                        <ConfirmBox danger={!blocked} onCancel={close} question={`${blocked ? "Restore" : "Block"} the ${agentName(n)}?`} yes={blocked ? "Yes, restore" : "Yes, block"}
                          detail={blocked ? "It gets a new identity and can use its tools again. The other agents are not touched."
                            : `${BLOCKED[n] ?? "It can no longer use its tools"} until it is restored. Blocking takes up to half a minute. Turning AIF off or an emergency stop ends the block, because no agent is checked then.`}
                          onYes={async () => { await send(action, { agent: n }); close(); }} />
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}

function ChecksCard({ checks }: { checks: AifCheck[] }) {
  const [show, setShow] = useState<"all" | "allow" | "deny">("all");
  const [agent, setAgent] = useState("");
  const of = checks.filter((c) => !agent || c.agent === agent);
  const allowed = of.filter((c) => c.decision === "allow").length;
  const rows = of.filter((c) => show === "all" || c.decision === show);
  const why = (c: AifCheck) => (c.decision === "allow" ? "" : REFUSED[c.failed] ?? (c.failed || "not known"));
  const tool = (c: AifCheck) => TOOL[c.tier] ?? (c.tier || "not known");
  const table = [["Time (UTC)", "Agent", "Tool", "Kind of tool", "Answer", "Why refused"],
    ...rows.map((c) => [c.at ? new Date(c.at * 1000).toISOString() : "", agentName(c.agent), c.tool ?? "", tool(c), c.decision === "allow" ? "Allowed" : "Refused", why(c)])];
  return (
    <Card>
      <CardHead title="Recent checks" meta="the newest tool calls AIF checked, at most 50, since its gateway started"
        actions={checks.length > 0 && <Download name="tossi-aif-checks-*.csv" type="text/csv" text={rows.length ? csv(table) : ""} />} />
      <div className="t-card__body t-stack" style={{ gap: 14 }}>
        {!checks.length ? <Empty icon="shield" title="No check yet">When an agent uses a tool, AIF&apos;s answer shows here.</Empty> : (
          <>
            <div className="t-row" style={{ gap: 12, flexWrap: "wrap" }}>
              <Choice label="Agent" width={260} value={agent} onChange={(e) => setAgent(e.target.value)}>
                <option value="">All agents</option>
                {Object.entries(AGENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Choice>
              <Seg label="Show" value={show} onChange={setShow} counts={{ all: of.length, allow: allowed, deny: of.length - allowed }}
                options={[{ value: "all", label: "All" }, { value: "allow", label: "Allowed" }, { value: "deny", label: "Refused" }]} />
            </div>
            <div className="t-ran-scroll is-tall">
              <table className="t-table">
                <Heads of={["When", "Agent", "Tool", "Kind of tool", "Answer", "Why refused"]} />
                <tbody>
                  {rows.map((c, i) => (
                    <tr key={`${c.at}-${i}`}>
                      <td>{date(c.at)}</td>
                      <td>{agentName(c.agent)}</td>
                      <td className="t-mono">{c.tool || "—"}</td>
                      <td>{tool(c)}</td>
                      <td><Verdict c={c} /></td>
                      <td>{why(c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <span className="t-faint">AIF checks who calls and what kind of tool it is. The agents&apos; own approvals and limits come after that, so an allowed call can still be stopped there.</span>
          </>
        )}
      </div>
    </Card>
  );
}

const USUAL: Record<string, number> = { on: 200, off: 40, restart: 120, stop: 45, block: 15, restore: 45, test: 6 };

export function runPct(r: AifRun, runs: AifRun[], now: number) {
  if (r.state === "ok") return 100;
  const like = runs.find((x) => x.action === r.action && x.state === "ok" && x.started && x.ended);
  const usual = like ? like.ended! - like.started! : USUAL[r.action] ?? 60;
  const ran = (r.ended ?? (r.state === "running" ? now : r.started) ?? now) - (r.started ?? now);
  return Math.max(3, Math.min(95, Math.round((100 * ran) / Math.max(1, usual))));
}

function TestResults({ r }: { r: AifRun }) {
  return (
    <div className="t-row" role="list" style={{ gap: 8, flexWrap: "wrap" }}>
      {r.steps.map((s, i) => (
        <span key={i} role="listitem">
          <Pill tone={s.state === "failed" ? "danger" : s.label.endsWith("accepted") ? "ok" : "idle"}>{Object.entries(AGENTS).reduce((l, [k, v]) => l.replace(k, v), s.label)}</Pill>
        </span>
      ))}
    </div>
  );
}

function RunBody({ r, job, runs }: { r: AifRun; job: UJob; runs: AifRun[] }) {
  const going = r.state === "running";
  const q = useQuery({
    queryKey: ["deploy", "aif", "log", r.id, r.state],
    queryFn: () => aifLog(r.id, 2000),
    placeholderData: keepPreviousData,
    refetchInterval: going ? 1000 : false,
    retry: false,
  });
  return (
    <>
      <JobHead j={job} issues={0} cancel={false} />
      <Progress j={job} pct={runPct(r, runs, (q.dataUpdatedAt || Date.now()) / 1000)} />
      {r.action === "test" && <TestResults r={r} />}
      <Err text={q.error?.message ?? ""} />
      <div className="t-row" style={{ justifyContent: "flex-end" }}><Download name={`tossi-aif-${r.action}-*.txt`} text={q.data?.text ?? ""} /></div>
      <SmoTerm dark title={job.action} state={going ? "running" : undefined} text={q.data?.text ?? ""} />
    </>
  );
}

function RunsCard({ runs }: { runs: AifRun[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const test = runs[0]?.action === "test" ? runs[0].id : "";
  useEffect(() => { if (test) setPicked(null); }, [test]);
  const jobs = runs.map((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, state: { ok: "done", running: "current" }[s.state as string] ?? s.state })), action: `${RUN[r.action] ?? r.action}${r.agent ? `: ${agentName(r.agent)}` : ""}${r.by ? ", by itself" : ""}`, started: r.started ?? NaN, ended: r.ended ?? (r.state === "running" ? null : NaN) })) as unknown as UJob[];
  const id = pickJob(jobs, picked, undefined, () => true);
  const i = runs.findIndex((r) => r.id === id);
  return (
    <ActivityCard id={i < 0 ? null : id} jobs={jobs} onPick={setPicked} issues={0} isMine={() => true} meta="each time AIF was turned on, changed, tested or turned off; choose one to read it">
      {i >= 0 && <RunBody key={id} r={runs[i]} job={jobs[i]} runs={runs} />}
    </ActivityCard>
  );
}

function testSays(r: AifRun) {
  const all = r.steps.length, ok = r.steps.filter((s) => s.label.endsWith(": accepted")).length;
  const rest = r.steps.filter((s) => !s.label.endsWith(": accepted")).map((s) => Object.entries(AGENTS).reduce((l, [k, v]) => l.replace(k, v), s.label));
  return `Test passed: AIF accepted ${ok === all ? `all ${all}` : `${ok} of ${all}`} agents.${rest.length ? ` ${rest.join(". ")}.` : ""}`;
}

function AboutCard({ off }: { off: boolean }) {
  return (
    <FoldCard key={String(off)} id={off ? "aif-about-off" : "aif-about"} title="What AIF does" shut={!off}>
      <div className="t-stack" style={{ gap: 12 }}>
        <span>
          TOSSI Agents watch and repair the network with tools. With AIF, each agent has its own identity, and a tool call goes through only when AIF confirms which agent makes it and that the agent may use
          that kind of tool. The approvals and limits the agents have today stay the same.
        </span>
        <span>{`It covers ${Object.keys(AGENTS).length} agents: ${Object.values(AGENTS).join(", ")}.`}</span>
        <span className="t-muted">
          This AIF is separate from the one that can be deployed with UNMS, which is managed in <Link className="t-link" href="/apps/unms">UNMS overview</Link>. What you do to one does not change the other.
        </span>
      </div>
    </FoldCard>
  );
}

function ServerCommand() {
  return (
    <>
      <span>To stop AIF without the deploy agent, run this on the server, in the tossi-deploy folder. The agents then work without AIF, and AIF is kept for a check.</span>
      <CopyCode text="make tossi-aif-stop KIND=disconnect" />
    </>
  );
}

function EmergencyStop({ admin, action, stopping }: { admin: boolean; action?: string; stopping: boolean }) {
  const qc = useQueryClient();
  const at = useAttempt();
  const [picked, setPicked] = useState<AifStop | null>(null);
  const undo = !!action && ["install", "redeploy", "on", "restart"].includes(action);
  const kind = picked && (picked !== "job" || undo) ? picked : undo ? "job" : "disconnect";
  const does = {
    job: action === "restart" ? "The restart stops and the agents work without AIF. AIF's pods, ledger and logs stay." : "The job stops, the agents work without AIF, and what it installed is removed.",
    disconnect: "The agents work without AIF at once. AIF's pods, ledger and logs stay, so that you can look for the cause.",
    remove: "The agents work without AIF at once. Then AIF's pods, identities and ledger are removed.",
  }[kind] + (action && !stopping && kind !== "job" ? " The job that runs now is stopped first." : "");
  const send = () => at.go(async () => {
    await platformStep("aif", "stop", { kind }, AbortSignal.timeout(20_000));
    await Promise.all([["deploy", "platform"], ["deploy", "jobs"], ["deploy", "aif"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
  return (
    <Part label="Emergency stop">
      <div className="t-row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Choice label="Emergency stop" shown width={460} value={kind} disabled={!admin || stopping || at.busy} onChange={(e) => setPicked(e.target.value as AifStop)}>
          {(Object.keys(STOP) as AifStop[]).map((k) => <option key={k} value={k} disabled={k === "job" && !undo}>{STOP[k]}</option>)}
        </Choice>
        <ConfirmAction key={kind} label="Stop now" className="t-btn t-btn--danger t-btn--solid" disabled={!admin || stopping || at.busy}
          title={!admin ? "Only an admin stops AIF" : stopping ? "A stop is running" : undefined} question={`${STOP[kind]}?`} detail={does} yes="Yes, stop now" onConfirm={send} />
      </div>
      <details style={{ margin: 0 }}>
        <summary className="t-faint">What this stop does</summary>
        <span>{does}</span>
      </details>
      {at.err && <><Err text={`The stop could not be sent: ${at.err}`} /><ServerCommand /></>}
    </Part>
  );
}

function Fallback({ minutes, locked, send }: { minutes: number; locked: boolean; send: Send }) {
  const at = useAttempt();
  const [picked, setPicked] = useState<number | null>(null);
  const v = picked ?? minutes;
  const save = async () => { if (await at.go(() => send("fallback", { minutes: v }))) setPicked(null); };
  return (
    <Part label="If AIF breaks while it is on">
      <div className="t-row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Choice label="If AIF breaks while it is on" shown width={460} value={v} disabled={locked || at.busy} onChange={(e) => setPicked(Number(e.target.value))}>
          {Object.entries(FALLBACK).map(([m, text]) => <option key={m} value={m}>{text}</option>)}
        </Choice>
        {v !== minutes && <button type="button" className="t-btn t-btn--primary" disabled={locked || at.busy} onClick={save}>Save</button>}
      </div>
      <span className="t-faint">
        {v ? "AIF is then stopped by itself, and kept for a check. Whoever can break AIF then also gets round it." : "Only for a breakdown. If you turn AIF off, the agents work without it."}
      </span>
      <Err text={at.err} />
    </Part>
  );
}

export function AgentsAif({ admin }: { admin: boolean }) {
  const qc = useQueryClient();
  const q = usePlatform();
  const alarms = useAifAlarms();
  const at = useAttempt();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!q.isPending) return;
    const t = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(t);
  }, [q.isPending]);
  const step = q.data?.steps.find((s) => s.step === "aif");
  const job = q.data?.jobs?.aif;
  const missing = q.isError ? q.error.message
    : !q.data ? ""
      : !q.data.installed ? q.data.why || "The platform here was not installed by ./tossi install."
        : !step ? "The core deploy agent on this server is older than this feature. Update the platform on the server first." : "";
  const status = !missing && step ? step.status : "";
  const wanted = status === "done" || status === "will-run";
  const notWanted = status === "not-wanted";
  const detail = useAifDetail(!!status, job?.state === "running");
  const d = status && !detail.isError ? detail.data : undefined;
  const live = d?.runs.find((r) => r.state === "running");
  const doing = missing ? null
    : job?.state === "running" && live?.action !== "stop" ? { action: job.action as string, at: job.at ?? null }
      : live ? { action: live.action, at: live.started } : null;
  const running = !!doing;
  const stopping = doing?.action === "stop";
  const kept = notWanted && !!d?.installed && !running;
  const held = notWanted && d?.gateway === "enforced";
  const struck = notWanted && !running ? d?.fallback?.since ?? null : null;
  const stoppable = status && (wanted || running || detail.isError || d?.installed || held);
  const left = wanted && d?.installed !== false && step?.expires ? daysLeft(step.expires) : null;
  const pods = d?.containers.filter((c) => c.state !== "missing") ?? [];
  const blocked = wanted ? d?.agents.filter((a) => a.state === "blocked").map((a) => agentName(a.name)) ?? [] : [];
  const todo = running || !d || !(wanted || notWanted) ? [] : [
    ...attention(status, d, left),
    ...(wanted ? alarms.filter((a) => !/cert|pod|fallback|open/.test(a.key)).map((a) => ({
      what: `${a.object}: ${a.problem}.`, todo: a.key.includes("refused") ? <>Look at it under <a className="t-link" href="#aif-checks">Recent checks</a>.</> : "Restart AIF. If that does not help, renew it, or use the emergency stop.",
    })) : []),
  ];
  const made = d?.runs.find((r) => r.action === "on" && r.state === "ok")?.ended ?? (step?.expires ? step.expires - 364 * 86400 : null);
  const off = !admin || running || at.busy;
  const send: Send = async (action, more) => {
    await platformStep("aif", action, more);
    await Promise.all([["deploy", "platform"], ["deploy", "jobs"], ["deploy", "aif"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  };
  const run = (action: PlatformAction) => at.go(() => send(action));
  const button = { className: "t-btn", disabled: off, title: !admin ? "Only an admin changes AIF" : running ? "A job is running" : undefined };

  const failed = !running && job?.state === "failed" ? `. ${TRIED[job.action]} failed` : "";

  const title = missing ? "AIF is not available"
    : !status ? (slow ? "The deploy agent has not answered yet" : "Reading AIF")
      : doing ? NOW[doing.action] ?? "A job runs on AIF"
        : struck ? `The agents have worked without AIF since ${date(struck)}`
          : held ? "AIF is not fully turned off"
            : notWanted ? `AIF is off${failed}`
              : !wanted ? "The state of AIF is not known"
                : alarms.some((x) => x.key === "aif-down") ? "AIF does not work: the agents' tool calls are refused"
                : failed ? `AIF is on${failed}`
                : status !== "done" ? "AIF needs attention"
                  : todo.length ? `AIF is on, but ${todo.length === 1 ? "one thing needs" : `${todo.length} things need`} attention`
                    : d ? "AIF is on and in order" : "AIF is on";
  const lines = [
    missing,
    doing && `Started ${date(doing.at)}. ${stopping ? "The agents go back to working without AIF. The steps show under Activity."
      : ["block", "restore", "test"].includes(doing.action) ? "The steps show under Activity." : "This takes several minutes, and goes on when you leave this page."}`,
    struck && "AIF had stopped working, so the agents were let go on without it, as set here. Look for the cause under Activity and Runtime logs, then turn AIF on again.",
    !running && notWanted && !held && !struck && "TOSSI Agents work without it. It is optional.",
    !running && status && !wanted && !notWanted && `The deploy agent reports "${status}".`,
    !running && status === "done" && !todo.length && !failed && "It checks which agent makes a tool call, and whether the agent may use that kind of tool.",
    blocked.length > 0 && `Blocked: ${blocked.join(", ")}. ${blocked.length === 1 ? "Its" : "Their"} tool calls are refused until restored under Agents.`,
    status && !admin && "Only an admin can change AIF.",
  ];
  const total = Object.keys(AGENTS).length;
  const refused = d?.checks.filter((c) => c.decision !== "allow").length ?? 0;
  const up = d ? aifRunning(d.containers) : 0;
  const allUp = !!d?.containers.length && up === d.containers.length;
  const tallies: Tally[] = !wanted || !d?.installed ? [] : [
    { k: "agents", label: "Agents with an identity", n: d.agents.length, tone: d.agents.length < total || blocked.length ? "warn" : "ok", means: blocked.length ? `${blocked.length} blocked` : `Of ${total} agents` },
    { k: "refused", label: "Refused", n: refused, href: "#aif-checks", title: "Show the checks", means: `Of ${d.checks.length} recent checks` },
    { k: "parts", label: "Parts running", n: d.containers.length ? up : null, tone: up < d.containers.length ? "warn" : "ok", means: `Of ${d.containers.length} parts` },
    { k: "days", label: "Days left", n: left === null ? null : Math.max(0, left), tone: left === null ? undefined : left <= 0 ? "danger" : left < 35 ? "warn" : "ok", means: step?.expires ? `Certificates end ${stampZ(step.expires * 1000).split(",")[0]}` : undefined },
  ];

  return (
    <div className="t-stack" style={{ gap: 20 }}>
      <Summary id="aif-head" title={title} lines={lines} tallies={tallies} />
      <span className="u-off-screen" role="status">{title}</span>
      {(q.isError || slow) && admin && <Card><CardHead title="Emergency stop" /><div className="t-card__body t-stack" style={{ gap: 12 }}><ServerCommand /></div></Card>}
      {status && (
        <Card>
          <CardHead title="Manage AIF" />
          <div className="t-card__body t-stack" style={{ gap: 14 }}>
            {todo.map((t) => <div key={t.what} className="t-unms-warn" role="note"><b>{t.what}</b> {t.todo}</div>)}
            <Err text={at.err} />
            {job?.state === "failed" && <Err text={`${TRIED[job.action]} failed: ${job.why || "see Activity below"}${job.action === "stop" ? ". You can try it again." : ""}`} />}
            {detail.isError && <Err text={`The details of AIF cannot be read: ${detail.error.message}`} />}
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
              {notWanted && (
                <ConfirmAction {...button} label="Turn on" className="t-btn t-btn--primary" danger={false} question="Turn on AIF for TOSSI Agents?" yes="Yes, turn on"
                  detail={`${kept ? "What is left of the last AIF is removed first, with its ledger and logs. Then an" : "An"} AIF of its own is installed on this server. This takes several minutes and needs about 2 GB of free memory. The agents keep working meanwhile. If it fails, it is removed again.`} onConfirm={() => run("install")} />
              )}
              {kept && (
                <ConfirmAction {...button} label="Turn off" className="t-btn t-btn--danger" question="Remove what is left of AIF?" yes="Yes, remove it"
                  detail="AIF's pods, identities, ledger and logs are removed from this server. The agents keep working without AIF." onConfirm={() => run("remove")} />
              )}
              {wanted && (
                <>
                  <button type="button" {...button} onClick={() => run("test")}>Test now</button>
                  <ConfirmAction {...button} label="Renew" danger={false} question="Renew AIF for TOSSI Agents?" yes="Yes, renew"
                    detail={`AIF is removed and installed again, with new identities and certificates for one year and an empty ledger. This takes several minutes. The agents work without the identity check until it is back.${blocked.length ? " Blocked agents work again during that time, and are blocked again after it." : ""}`} onConfirm={() => run("redeploy")} />
                  <ConfirmAction {...button} label="Restart" danger={false} question="Restart AIF for TOSSI Agents?" yes="Yes, restart"
                    detail="AIF's pods restart one after the other. The agents' tool calls are refused until AIF is back, which takes a few minutes. Identities and ledger are kept." onConfirm={() => run("restart")} />
                  <ConfirmAction {...button} label="Turn off" className="t-btn t-btn--danger" question="Turn off AIF for TOSSI Agents?" yes="Yes, turn off"
                    detail="AIF's pods, identities and ledger are removed. The agents keep working as they did before AIF, without the identity check." onConfirm={() => run("remove")} />
                </>
              )}
            </div>
            {!running && job?.action === "test" && job.state === "done" && <span role="status">{d?.runs[0]?.action === "test" ? testSays(d.runs[0]) : "The test has ended."} What each agent did is in the log under <a className="t-link" href="#aif-activity">Activity</a>.</span>}
            {stoppable && <EmergencyStop admin={admin} action={doing?.action} stopping={stopping} />}
            {wanted && d?.fallback && <Fallback minutes={d.fallback.minutes} locked={off} send={send} />}
          </div>
        </Card>
      )}
      {notWanted && <AboutCard off />}
      {!!d?.runs.length && <div id="aif-activity" style={{ scrollMarginTop: 112 }}><RunsCard runs={d.runs} /></div>}
      {wanted && d?.installed && <AgentsCard d={d} admin={admin} locked={running} send={send} />}
      {(wanted || kept) && d?.installed && pods.length > 0 && <AifLogs pods={pods.map((c) => c.name)} />}
      {(wanted || kept) && d?.installed && <div id="aif-checks" style={{ scrollMarginTop: 112 }}><ChecksCard checks={d.checks} /></div>}
      {(wanted || kept) && d?.installed && (
        <FoldCard key={String(allUp)} id={allUp ? "aif-parts" : "aif-parts-down"} title="Components" shut={allUp}
          meta={`the pods of AIF on Kubernetes: ${up} of ${d.containers.length} running${d.memory ? `, ${memoryText(d.memory)} of memory in total` : ""}`}>
          <div className="t-stack" style={{ gap: 14 }}>
            {d.containers.length ? <BoxTable rows={d.containers} about={PODS} /> : <span className="t-faint">The pods cannot be read now.</span>}
            {wanted && <span className="t-faint">{`The ledger's passwords are random${made ? `, made on ${stampZ(made * 1000).split(",")[0]}` : ""}. AIF uses them inside; they are never shown.`}</span>}
          </div>
        </FoldCard>
      )}
      {!notWanted && <AboutCard off={false} />}
    </div>
  );
}
