// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Agents, Control (redesign 2026-12-07, operator: "very confusing, the language is hard to understand; make it like the
// rest of the platform"): one section per product (TOSSI Agents, TOSSI Core, TOSSI RAN, SMO, Near-RT RIC, O1, platform
// services), each with its parts in one table. A part shows its state in plain words and, for an admin, one on/off switch
// (Q135, 2026-11-29: a switch, not start / restart / stop); off is asked first. A product is installed or reinstalled as
// a whole by the core deploy agent (its platform steps). On and off go through TOSSI Agent Control (/api/agent-control:
// not an agent, so it works when every agent is down); install and reinstall through the core deploy agent.
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Summary, State, type Tally } from "@/components/tossi/Summary";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { failed } from "@/utils/cluster/view";
import { serviceAction, useAgentControl, type ControlledAgent } from "@/utils/services";
import { platformStep, usePlatform, type Platform, type PlatformJob } from "@/utils/platform";

type Tone = "ok" | "warn" | "danger" | "idle";
/** one part as the table shows it: id is what Agent Control switches ("tossi-ran-deploy.service", "tossi-anaf/cu-agent") */
type Part = { id: string; name: string; what: string; on: boolean; state: string; why: string; auto: boolean; switchable: boolean;
  /** an auto part: what starts it (never counted as turned off) */
  autoText?: string;
  /** a part turned off asks first: what turning it off does */
  offText?: string };
type Product = { key: string; name: string; about: ReactNode; steps: string[]; parts: Part[] };

// each Kubernetes agent by its name ("cu-agent-192-168-1-113" is "CU agent for 192.168.1.113") and what it does
const AGENT: [RegExp, string, string][] = [
  [/^master-agent$/, "Master agent", "Combines agent reports, opens incidents and approves repairs"],
  [/^infra-agent/, "Infrastructure agent", "Monitors a server and makes host-level repairs"],
  [/^toolgateway$/, "Tool gateway", "Checks every change before an agent makes it"],
  [/^tossi-anaf-registry$/, "Agent registry", "Lists the agents and what each one can do"],
  [/^tossi-anaf-orchestration$/, "Orchestration", "Turns an intent into a plan and runs it"],
  [/^tossi-anaf-sandbox$/, "Sandbox", "Tests a repair before it runs for real"],
  [/^tossicore-cp-agent/, "Core control-plane agent", "Monitors and repairs the core control plane"],
  [/^tossicore-upf-agent/, "Core user-plane agent", "Monitors and repairs the UPF"],
  [/^ran-layers-agent/, "RAN layers agent", "Monitors and repairs one RAN stack"],
  // the CU and DU agents retired for the RAN layers agent (2026-12-07); an install from before still lists them until
  // its next install removes them
  [/^cu-agent/, "CU agent (retired)", "Replaced by the RAN layers agent. Removed at the next install"],
  [/^du-agent/, "DU agent (retired)", "Replaced by the RAN layers agent. Removed at the next install"],
  [/^tei-embed$/, "Learning memory", "Lets agents search what they learned from past incidents"],
];
const SERVICE: Record<string, [string, string]> = {
  "tossi-deploy": ["TOSSI Core deploy agent", "Deploys TOSSI Core and installs the parts on this page"],
  "tossi-ran-deploy": ["RAN deploy agent", "Deploys and removes RAN stacks"],
  "tossi-smo-deploy": ["SMO deploy agent", "Installs and removes the SMO"],
  "tossi-smo-ops": ["SMO ops agent", "Monitors and repairs the SMO"],
  "tossi-ric-deploy": ["Near-RT RIC deploy agent", "Installs and removes the Near-RT RIC"],
  "tossi-xapp-deploy": ["xApp deploy agent", "Installs and removes xApps"],
  "tossi-ric-ops": ["Near-RT RIC ops agent", "Monitors and repairs the Near-RT RIC"],
  "tossi-o1-agent": ["O1 integration agent", "Connects RANs to the SMO over O1"],
};
// the ops agents run only while what they watch runs: their deploy agent starts them with it and stops them when it goes
// (TOSSI-DEPLOY deps/smo-ops, deps/ric). Off then is as designed, never "turned off"
const WITH_STACK: Record<string, { auto: string; off: string }> = {
  "tossi-smo-ops": { auto: "Starts and stops with the SMO.", off: "Turn off? The SMO will not be monitored or repaired." },
  "tossi-ric-ops": { auto: "Starts and stops with the Near-RT RIC.", off: "Turn off? The Near-RT RIC will not be monitored or repaired." },
};
// platform parts with nothing to switch here (no service or agent of their own in the listing): shown from the deploy
// agent's state
const STEP_PART: Record<string, [string, string]> = {
  "agent-control": ["Agent Control", "Turns the parts on this page on and off, even when agents are down"],
  monitoring: ["Metrics", "Collects the network's metrics (Prometheus)"],
  "ran-services": ["RAN live backend", "Supplies cells, UEs and alarms to the RAN pages"],
};

// the host services say systemd's words, the Kubernetes agents their own: one set of words here
const NORM: Record<string, string> = { active: "running", inactive: "off", activating: "starting", deactivating: "stopping" };
const STATE_WORD: Record<string, [string, Tone]> = {
  stopping: ["Stopping", "warn"],
  running: ["Running", "ok"], off: ["Stopped", "idle"], starting: ["Starting", "warn"], failed: ["Failed", "danger"],
};

function agentPart(a: ControlledAgent): Part {
  const n = a.name.split("/")[1] ?? a.name;
  const [, name, what] = AGENT.find(([re]) => re.test(n)) ?? [null, n, ""];
  const ip = n.match(/-(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})$/)?.[1]?.replace(/-/g, ".");
  // the sandbox is off unless the install turns it on: never counted as turned off
  const optional = n === "tossi-anaf-sandbox";
  const infra = /^infra-agent/.test(n);
  const label = ip ? `${name} on ${ip}` : infra ? `${name} on the TOSSI host` : name;
  return { id: a.name, name: label, what, on: a.on, state: a.state, why: a.why, auto: a.fleet || optional, switchable: true,
    autoText: optional ? "Off unless enabled at install." : a.fleet ? "Starts and stops with its stack." : undefined,
    offText: a.fleet ? "Turn off? It starts again while its stack runs." : undefined };
}

/** the products and their parts, from Agent Control's listing and the deploy agent's platform state */
function products(services: { name: string; on: boolean; state: string; why?: string }[], agents: ControlledAgent[], platform?: Platform): Product[] {
  const svc = (unit: string): Part | null => {
    const s = services.find((x) => x.name.replace(/\.service$/, "") === unit);
    if (!s) return null;
    const [name, what] = SERVICE[unit] ?? [unit, ""];
    const w = WITH_STACK[unit];
    return { id: s.name, name, what, on: s.on, state: NORM[s.state] ?? s.state, why: s.why ?? "", auto: !!w, switchable: true, autoText: w?.auto, offText: w?.off };
  };
  const k8s = (test: (n: string) => boolean) => agents.filter((a) => test(a.name)).map(agentPart);
  const stepPart = (step: string): Part | null => {
    const st = platform?.steps.find((s) => s.step === step);
    if (!st || !STEP_PART[step]) return null;
    const [name, what] = STEP_PART[step];
    const on = st.status === "done";
    return { id: `step:${step}`, name, what, on, state: on ? "running" : "missing", why: "", auto: false, switchable: false };
  };
  const has = (xs: (Part | null)[]) => xs.filter(Boolean) as Part[];
  const anaf = (n: string) => n.startsWith("tossi-anaf/") && n !== "tossi-anaf/tei-embed";
  // operator 2026-12-07: the sections are named for what they hold. The core, the RAN, the SMO and the RIC themselves are
  // not here (they are on their own pages): here are the installers that put them on the servers, and the ops agents
  const where = (href: string, label: string) => <>{" "}<Link href={href}>{label}</Link></>;
  return [
    { key: "agents", name: "TOSSI Agents", steps: ["agents"], parts: k8s(anaf),
      about: "Monitor and repair the network. The network keeps running without them." },
    { key: "core", name: "TOSSI Core installer", steps: [], parts: has([svc("tossi-deploy")]),
      about: <>Deploys TOSSI Core and installs the parts on this page. Updated with ./tossi install on the server.{where("/core/components", "TOSSI Core")}</> },
    { key: "ran", name: "TOSSI RAN installer", steps: ["ran-agent"], parts: has([svc("tossi-ran-deploy")]),
      about: <>Deploys RAN stacks to the servers.{where("/ran/overview", "TOSSI RAN")}</> },
    { key: "ran-services", name: "RAN services", steps: ["ran-services"], parts: has([stepPart("ran-services")]),
      about: "Live data for the RAN pages." },
    { key: "smo", name: "SMO installer and ops agent", steps: ["smo-agent", "smo-ops-agent"], parts: has([svc("tossi-smo-deploy"), svc("tossi-smo-ops")]),
      about: <>Deploys the SMO, then monitors and repairs it.{where("/smo/overview", "TOSSI SMO")}</> },
    { key: "ric", name: "Near-RT RIC installer and ops agent", steps: ["ric-agent"], parts: has([svc("tossi-ric-deploy"), svc("tossi-xapp-deploy"), svc("tossi-ric-ops")]),
      about: <>Deploys the Near-RT RIC and xApps, then monitors and repairs them.{where("/ric/overview", "TOSSI NRT RIC")}</> },
    { key: "o1", name: "O1 integration agent", steps: ["o1-agent"], parts: has([svc("tossi-o1-agent")]), about: "Connects RANs to the SMO over O1." },
    { key: "platform", name: "Platform services", steps: [], about: "Shared by the parts above.",
      parts: [...has([stepPart("agent-control"), stepPart("monitoring")]), ...k8s((n) => n === "tossi-anaf/tei-embed")] },
  ];
}

/** a part's state in plain words */
function partWord(p: Part): [string, Tone] {
  if (p.state === "missing") return ["Not installed", "warn"];
  if (p.on && p.why) return ["Has a problem", "danger"];
  return STATE_WORD[p.state] ?? [p.state.replace(/^./, (c) => c.toUpperCase()), "idle"];
}

/** a product's install state from its platform steps: what its button does */
function productStep(pr: Product, p?: Platform): { action: "install" | "redeploy"; job?: PlatformJob; due: boolean } | null {
  if (!p?.installed || !pr.steps.length) return null;
  const due = pr.steps.some((s) => p.steps.find((x) => x.step === s)?.status === "will-run");
  const jobs = pr.steps.map((s) => p.jobs[s]).filter(Boolean) as PlatformJob[];
  const job = jobs.find((j) => j.state === "running") ?? jobs.find((j) => j.state === "failed") ?? jobs[0];
  // not installed: none of its parts is here; installed but changed or out of date: some are
  return { action: due && !pr.parts.length ? "install" : "redeploy", job, due };
}

/** the product's own state, its install job first */
function productWord(pr: Product, st: ReturnType<typeof productStep>): [string, Tone] {
  if (st?.job?.state === "running") return [st.job.action === "redeploy" ? "Reinstalling" : "Installing", "warn"];
  if (!pr.parts.length || st?.action === "install") return ["Not installed", "warn"];
  const ws = pr.parts.map(partWord);
  if (ws.some(([, t]) => t === "danger")) return ["Has a problem", "danger"];
  if (ws.some(([, t]) => t === "warn")) return ["Starting", "warn"];
  const up = ws.filter(([, t]) => t === "ok").length;
  // the agents the master runs for a stack sit at 0 while no stack runs: not "stopped"
  const off = pr.parts.filter((p) => p.state === "off" && !p.auto).length;
  if (!up) return ["Stopped", "idle"];
  if (off) return [`${up} of ${up + off} running`, "warn"];
  return ["Running", "ok"];
}

function Switch({ p, admin, busy, onTurn }: { p: Part; admin: boolean; busy: boolean; onTurn: (verb: "start" | "stop") => void }) {
  const [asking, setAsking] = useState(false);
  if (asking)
    return (
      <span className="t-ctl2__ask">
        <span>{p.offText ?? "Turn off? It stays off until it is turned on here."}</span>
        <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => { setAsking(false); onTurn("stop"); }}>Turn off</button>
        <button type="button" className="t-btn t-btn--sm" onClick={() => setAsking(false)}>Keep on</button>
      </span>
    );
  return (
    <button
      type="button"
      role="switch"
      aria-checked={p.on}
      aria-label={`${p.name}: ${p.on ? "on" : "off"}`}
      className={`t-switch${p.on ? " is-on" : ""}`}
      disabled={!admin || busy}
      title={admin ? (p.on ? "Turn off" : "Turn on") : "Only an admin turns parts on and off"}
      onClick={() => (p.on ? setAsking(true) : onTurn("start"))}
    >
      <span />
    </button>
  );
}

function Section({ pr, state, action, children }: { pr: Product; state: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="t-core-sec t-ctl2" aria-labelledby={`ctl-${pr.key}-h`}>
      <div className="t-core-sec__head">
        <h2 id={`ctl-${pr.key}-h`}>{pr.name}</h2>
        {state}
        <p>{pr.about}</p>
        {action && <span className="t-ctl2__act">{action}</span>}
      </div>
      {children}
    </section>
  );
}

export function AgentControl({ admin }: { admin: boolean }) {
  const q = useAgentControl();
  const pq = usePlatform();
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const list = products(q.data?.services ?? [], q.data?.agents ?? [], pq.data);
  const parts = list.flatMap((p) => p.parts);

  const turn = async (p: Part, verb: "start" | "stop") => {
    setNote(null);
    setBusy(p.id);
    try {
      const res = await serviceAction(p.id, verb);
      setNote({ ok: true, text: `${p.name} ${verb === "start" ? (res.changed === false ? "was already on" : "turned on") : "turned off"}.${res.note ? ` ${res.note}` : ""}` });
    } catch (e) {
      setNote({ ok: false, text: `${p.name} could not be turned ${verb === "start" ? "on" : "off"}: ${(e as Error).message}` });
    }
    setBusy("");
    qc.invalidateQueries({ queryKey: ["services"] });
  };
  const reinstall = async (pr: Product, action: "install" | "redeploy") => {
    setNote(null);
    try {
      for (const s of pr.steps) await platformStep(s, action);
      setNote({ ok: true, text: `${action === "install" ? "Installing" : "Reinstalling"} ${pr.name}. This takes a few minutes; its state shows below.` });
    } catch (e) {
      setNote({ ok: false, text: `${pr.name} could not be ${action === "install" ? "installed" : "reinstalled"}: ${(e as Error).message}` });
    }
    qc.invalidateQueries({ queryKey: ["deploy", "platform"] });
  };

  // the summary: what runs, what is stopped, what has a problem, what is not installed
  const words = parts.map(partWord);
  const nRun = words.filter(([, t]) => t === "ok").length;
  const nBad = words.filter(([, t]) => t === "danger").length;
  const nOff = parts.filter((p) => p.state === "off" && !p.auto).length;
  const nMissing = parts.filter((p) => p.state === "missing").length + list.filter((pr) => productStep(pr, pq.data)?.action === "install").length;
  const masterUp = parts.some((p) => p.id === "tossi-anaf/master-agent" && p.state === "running");
  const title = !q.data
    ? failed(q) ? "The parts cannot be read" : "Reading the parts"
    : !masterUp
      ? "TOSSI Agents are not running"
      : nBad
        ? `${nBad} ${nBad === 1 ? "part has" : "parts have"} a problem`
        : nMissing
          ? `${nMissing} ${nMissing === 1 ? "part is" : "parts are"} not installed`
          : nOff
            ? `${nOff} ${nOff === 1 ? "part is" : "parts are"} turned off`
            : "Everything is running";
  const tallies: Tally[] = [
    { k: "run", label: "Running", n: q.data ? nRun : null, tone: nRun ? "ok" : undefined, means: `Of ${parts.length} parts` },
    { k: "off", label: "Turned off", n: q.data ? nOff : null, means: nOff ? "Turn them on below" : "None" },
    { k: "bad", label: "Problems", n: q.data ? nBad : null, tone: nBad ? "danger" : undefined, means: nBad ? "See the parts below" : "None" },
    { k: "missing", label: "Not installed", n: pq.data ? nMissing : null, tone: nMissing ? "warn" : undefined, means: nMissing ? "Install them below" : "None" },
  ];
  const lines = [
    q.data && !masterUp ? (admin ? "Reinstall TOSSI Agents below to bring them back. Incidents and settings are kept." : "An admin can reinstall them here.") : "",
    "Installers, agents and services on this server. Works even when the agents are down.",
    admin ? "" : "Only an admin can turn parts on and off or install them.",
  ];

  return (
    <div className="t-smo-page t-ctl2-page">
      <Summary id="ctl-head" title={title} lines={lines} tallies={tallies} />
      {failed(q) && (
        <div className="t-smo-note is-bad">
          {`${(q.error as Error)?.message}. Turning parts on and off needs TOSSI Agent Control. On the server, run `}
          <span className="t-mono">sudo systemctl restart tossi-agent-control.socket</span>.
        </div>
      )}
      {(q.data?.errors ?? []).map((e) => <div key={e} className="t-smo-note is-warn">{e}</div>)}
      {pq.isError && <div className="t-smo-note is-warn">{`${(pq.error as Error).message}. Installing and reinstalling need the core deploy agent.`}</div>}
      {pq.data && !pq.data.installed && <div className="t-smo-note is-warn">This server was not set up with ./tossi install, so parts cannot be installed or reinstalled from here. Run it once on the server.</div>}
      {note && <div className={`t-smo-note ${note.ok ? "is-ok" : "is-bad"}`} role="status">{note.text}</div>}

      {list.map((pr) => {
        const st = productStep(pr, pq.data);
        const running = st?.job?.state === "running";
        const head = productWord(pr, st);
        const verb = st?.action === "install" ? "Install" : "Reinstall";
        // the button stands out only when the product is not installed: a part turned off is turned on with its switch
        const urgent = st?.action === "install";
        const action = st && (
          <ConfirmAction
            label={running ? `${head[0]}…` : verb}
            className={`t-btn t-btn--sm${urgent ? " t-btn--primary" : ""}`}
            disabled={!admin || running}
            title={admin ? undefined : "Only an admin installs and reinstalls"}
            question={`${verb} ${pr.name}?`}
            detail={st.action === "install"
              ? "It is installed on this server. This takes a few minutes."
              : "Parts that were turned off, deleted or changed are restored. Data and settings are kept. This takes a few minutes."}
            yes={`Yes, ${verb.toLowerCase()}`}
            danger={false}
            onConfirm={() => reinstall(pr, st.action)}
          />
        );
        return (
          <Section key={pr.key} pr={pr} state={<State tone={head[1]}>{head[0]}</State>} action={action}>
            {st?.job?.state === "failed" && (
              <div className="t-smo-note is-bad t-ctl2__note">{`The last ${st.job.action === "install" ? "install" : "reinstall"} did not finish: ${st.job.why || "see the deploy agent's log"}`}</div>
            )}
            {pr.parts.length ? (
              <table className="t-alm-table t-ctl2__table">
                <thead>
                  <tr>
                    <th scope="col">Part</th>
                    <th scope="col">State</th>
                    <th scope="col">What it does</th>
                    <th scope="col">On</th>
                  </tr>
                </thead>
                <tbody>
                  {pr.parts.map((p) => {
                    const [w, t] = partWord(p);
                    const doing = busy === p.id;
                    return (
                      <tr key={p.id}>
                        <td className="t-ctl2__name">{p.name}</td>
                        <td className="t-ctl2__state">
                          <State tone={doing ? "warn" : t}>{doing ? (p.on ? "Turning off" : "Turning on") : w}</State>
                        </td>
                        <td className="t-ctl2__what">
                          {p.what}
                          {p.why && <span className="t-ctl2__why">{p.why}</span>}
                          {p.autoText && <span className="t-ctl2__auto">{p.autoText}</span>}
                        </td>
                        <td className="t-ctl2__switch">
                          {p.switchable ? <Switch p={p} admin={admin} busy={!!busy} onTurn={(v) => turn(p, v)} /> : <span className="t-ctl2__fixed" title="Installed and removed with its product: no switch">No switch</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p className="t-ctl2__empty">{q.data ? `Not installed on this server.${st && admin ? " Install it with the button above." : ""}` : "Reading…"}</p>
            )}
          </Section>
        );
      })}
    </div>
  );
}
