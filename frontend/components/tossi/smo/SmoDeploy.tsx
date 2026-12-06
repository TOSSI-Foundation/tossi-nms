// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import { AgentSwitch } from "./AgentSwitch";
import { failed } from "@/utils/cluster/view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, useDraft, type DeployWindows } from "@/components/tossi/deploy/windows";
import { Running } from "@/components/tossi/deploy/Running";
import { SmoA1Card } from "./A1";
import { UNMS_DEFAULT, UnmsCard, UnmsWithSmo, unmsWhy, useUnms, type UnmsChoice } from "./Unms";
import { Card, CardHead, Empty, PageHead, Pill, Stepper, dur, stamp, type StepState } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { Check } from "@/components/tossi/ran/ops/shared";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { SmoProblem, SmoTerm } from "./common";
import { SmoServers } from "./SmoServers";
import { StateBanner } from "./SmoParts";
import {
  fullSelection, healthOf, ruleProblems, selection, serverLabel, sharedNotice, smoApi, whichChoice, useChoices, useFlavours, useJob, useJobs, useServers, useSmoAdmin, useSmoRefresh, useSmoStatus, useTargets, VERDICT_TEXT,
  type Choice, type Job, type Needs, type Report, type Verdict,
} from "@/utils/smo/api";

const SUB_TAB = "Deploy the O-RAN SC SMO in four steps.";
const SUB = "Install the O-RAN SC SMO (it/dep, smo-install) on a Kubernetes cluster, by an agent that checks the cluster first, installs what is missing and heals the first install by itself.";
const VERDICT_TONE = { ready: "ok", prepare: "warn", incompatible: "danger" } as const;
const JOB_TONE = { running: "info", ok: "ok", failed: "danger", cancelled: "idle" } as const;
const ACTION_TEXT = { check: "Check", deploy: "Deploy", stop: "Stop", reinstall: "Reinstall" } as const;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// the choices in groups, as the SMO is built: the Non-RT RIC components, the SMO's own services, and ONAP
const SMO_KEYS = ["common", "teiv"];
const ONAP_KEYS = ["onap"];


/** A server's name as the operator reads it: its address (never "this server": operator 2026-11-26/27). */

const unmsKept: { c: UnmsChoice } = { c: UNMS_DEFAULT };   // see SmoDeploy: the UNMS choice across re-draws

function useAddr(): (name: string) => string {
  const s = useServers();
  return (name: string) => s.data?.servers.find((x) => x.name === name)?.address || serverLabel(name);
}

function Picker({ choices, sel, onChange, disabled }: { choices: Choice[]; sel: Record<string, boolean>; onChange: (s: Record<string, boolean>) => void; disabled: boolean }) {
  const groups: { title: string; keys: Choice[] }[] = [
    { title: "Non-RT RIC", keys: choices.filter((c) => !SMO_KEYS.includes(c.key) && !ONAP_KEYS.includes(c.key)) },
    { title: "SMO services", keys: choices.filter((c) => SMO_KEYS.includes(c.key)) },
    { title: "ONAP", keys: choices.filter((c) => ONAP_KEYS.includes(c.key)) },
  ];
  const bad = ruleProblems(choices, sel);
  const which = whichChoice(choices, sel);
  return (
    <div className="t-stack" style={{ gap: 14 }}>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={which === "recommended" ? "ok" : which === "full" ? "warn" : "info"}>
          {which === "recommended" ? "Recommended" : which === "full" ? "Full SMO" : "Your own choice"}
        </Pill>
        <span className="t-faint">The recommended choice is preselected: the SMO without its common services and RANPM. Turn components on or off as you like.</span>
        {which !== "recommended" && (
          <button type="button" className="t-btn t-btn--sm" disabled={disabled} onClick={() => onChange(selection(choices))}>
            Recommended
          </button>
        )}
        {which !== "full" && (
          <button type="button" className="t-btn t-btn--sm" disabled={disabled} onClick={() => onChange(fullSelection(choices))}>
            Full SMO (smo-install&apos;s default)
          </button>
        )}
      </div>
      <div className="t-smo-groups">
        {groups.map((g) => (
          <div key={g.title} className="t-box t-smo-group">
            <div className="t-section-title">{g.title}</div>
            {g.keys.map((c) => (
              <Check key={c.key} checked={!!sel[c.key]} onChange={(v) => !disabled && onChange({ ...sel, [c.key]: v })}>
                {c.name}
                {!c.default && <span className="t-faint">{" (off in the default flavour)"}</span>}
              </Check>
            ))}
          </div>
        ))}
      </div>
      {bad.length > 0 && (
        <div className="t-smo-list is-bad" role="alert">
          <div className="t-section-title">This choice cannot be installed</div>
          <ul>{bad.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function ReportView({ r }: { r: Report }) {
  const addr = useAddr();
  const shared = sharedNotice(r.cluster ? { name: r.target, kind: "shared", fits: true, recommended: false, summary: "", blocks: [], facts: { cluster: r.cluster } } : undefined);
  return (
    <>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={VERDICT_TONE[r.verdict as Verdict]}>{VERDICT_TEXT[r.verdict as Verdict]}</Pill>
        <span className="t-faint">{`checked ${stamp(r.t * 1000)} on ${addr(r.target || "host")}`}</span>
      </div>
      {shared && (
        <div className="t-smo-list">
          <div className="t-section-title">{shared.title}</div>
          <ul>{shared.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
      <div className="t-ran-scroll">
        <table className="t-table">
          <thead>
            <tr>{["Requirement", "Needed", "Found", ""].map((h) => <th key={h}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {r.checks.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td className="t-mono">{c.need}</td>
                <td className="t-mono">{c.found}</td>
                <td>{c.ok ? <Pill tone="ok">Met</Pill> : <Pill tone="warn">The deploy sets it up</Pill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.problems.length > 0 && (
        <div className="t-smo-list is-bad">
          <div className="t-section-title">What blocks it</div>
          <ul>{r.problems.map((p) => <li key={p.text}>{p.text}{p.fix && <span className="t-faint">{` ${p.fix}`}</span>}</li>)}</ul>
        </div>
      )}
      {r.prepare.length > 0 && (
        <div className="t-smo-list">
          <div className="t-section-title">What the deploy sets up first</div>
          <ul>{r.prepare.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
    </>
  );
}

function JobView({ id }: { id: string }) {
  const addr = useAddr();
  const q = useJob(id);
  const refresh = useSmoRefresh();
  const { admin } = useSmoAdmin();
  const [err, setErr] = useState("");
  const j = q.data;
  if (!j) return q.error ? <ErrLine text={q.error.message} /> : <span className="t-faint">Reading the job…</span>;
  // a job that ended badly marks the step it stopped at
  const bad = j.state === "failed" || j.state === "cancelled";
  const steps = j.steps.map((s) => ({ label: s.label, state: (bad && s.state === "current" ? "failed" : s.state) as StepState }));
  return (
    <div className="t-stack" style={{ gap: 12 }}>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={JOB_TONE[j.state]}>{j.state === "running" ? "Running" : j.state === "ok" ? "Done" : j.state === "failed" ? "Failed" : "Cancelled"}</Pill>
        <span>{ACTION_TEXT[j.action]}</span>
        <span className="t-faint">{`on ${addr(j.target || "host")}, ${dur((j.ended ?? Date.now() / 1000) - j.started)}`}</span>
        {j.state === "running" && (
          <button
            type="button"
            className="t-btn t-btn--sm"
            disabled={!admin}
            onClick={async () => {
              setErr("");
              try {
                await smoApi(`/jobs/${j.id}/cancel`, {});
                refresh();
              } catch (e) {
                setErr(msg(e));
              }
            }}
          >
            Cancel
          </button>
        )}
      </div>
      <ErrLine text={err} />
      <Stepper steps={steps} />
      <SmoTerm title={ACTION_TEXT[j.action]} state={j.state === "running" ? "running" : undefined} text={j.log ?? ""} />
    </div>
  );
}

function PastJobs({ jobs, current, onPick }: { jobs: Job[]; current: string; onPick: (id: string) => void }) {
  const addr = useAddr();
  if (jobs.length < 2) return null;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead>
          <tr>{["Action", "Cluster", "State", "Duration", "When"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {jobs.slice(0, 8).map((j) => (
            <tr key={j.id} className={`is-clickable${j.id === current ? " is-selected" : ""}`} onClick={() => onPick(j.id)}>
              <td>{ACTION_TEXT[j.action]}</td>
              <td className="t-mono">{addr(j.target || "host")}</td>
              <td><Pill tone={JOB_TONE[j.state]}>{j.state}</Pill></td>
              <td>{dur((j.ended ?? Date.now() / 1000) - j.started)}</td>
              <td>{stamp(j.started * 1000)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** TOSSI SMO, Deploy: choose what to install, check the cluster, start the deploy, watch its job, stop it.
 *  `tabs`: the Deploy page's switch (TossiCore, TossiRAN, Tossi SMO, Tossi NRT RIC) when this is its tab. */
// every deploy is a window (Q154, operator 2026-11-30): its server, its choices and its job; opening a window again selects
// its server in the agent, and its log is read from the agent by the job's id
export function SmoDeploy({ tabs }: { tabs?: ReactNode } = {}) {
  const w = useDeployWindows("smo");
  return (
    <DraftScope w={w}>
      <SmoDeployWindow tabs={tabs} w={w} />
    </DraftScope>
  );
}

function SmoDeployWindow({ tabs, w }: { tabs?: ReactNode; w: DeployWindows }) {
  const fl = useFlavours();
  const ch = useChoices();
  const t = useTargets();
  const target = t.data?.selected;
  const status = useSmoStatus(target);
  const servers = useServers();
  const chosen = servers.data?.servers.find((x) => x.name === target);
  // the address, never "this server" or a host name (operator 2026-11-26/27)
  const where = chosen?.address || serverLabel(target ?? "host");
  const jobs = useJobs();
  const refresh = useSmoRefresh();
  const { admin, why } = useSmoAdmin();
  const [picks, setPicks] = useDraft<Record<string, boolean>>("picks", {});
  const installK8s = true;               // the deploy agent decides (operator 2026-11-26)
  // the UNMS choice outlives a re-draw of this page (a deploy starting re-mounted it and the tick was lost: operator
  // 2026-11-27); kept in this page's memory only, never stored (it holds the password)
  const [unmsC, setUnmsCState] = useState<UnmsChoice>(() => unmsKept.c);
  const setUnmsC = (c: UnmsChoice) => { unmsKept.c = c; setUnmsCState(c); };
  const unmsQ = useUnms(target ?? "");
  // the other servers with an SMO of this agent's: UNMS can go on this one for any of them
  const smoElsewhere = (servers.data?.servers ?? [])
    .filter((x) => x.name !== target && x.facts?.phase && x.facts.phase !== "idle")
    .map((x) => ({ name: x.name, label: x.address || serverLabel(x.name) }));
  const picked = w.cur.job ?? null;
  const setPicked = (id: string) => w.setJob(id);
  // this window's server: kept with it; opening the window again selects it in the agent (once)
  const [winTarget, setWinTarget] = useDraft("target", "");
  const switched = useRef(false);
  useEffect(() => {
    if (!target) return;
    if (!switched.current && winTarget && winTarget !== target) {
      switched.current = true;
      smoApi("/targets", { name: winTarget }).then(refresh).catch(() => undefined);
      return;
    }
    switched.current = true;
    if (target !== winTarget) setWinTarget(target);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  const [report, setReport] = useState<Report | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState("");   // said in the server box, where Check was pressed
  const [err, setErr] = useState("");

  // Q124: the agent not answering never empties the page: its switch to turn it on, and where the SMO is seen meanwhile
  const off = (failed(fl) && !fl.data) || (failed(ch) && !ch.data);
  if (off)
    return (
      <div className="t-deploy-page">
        <PageHead title={tabs ? "Deploy" : "Deploy SMO"} sub={tabs ? SUB_TAB : SUB} />
        {tabs}
        <div className="t-grid t-ov-metrics"><AgentSwitch /></div>
        <SmoProblem error={(failed(fl) && !fl.data ? fl.error : ch.error) ?? null} what={failed(fl) && !fl.data ? "flavours" : "components"} />
        <div className="t-faint">Deploying needs the SMO deploy agent: turn it on above. What runs now is on <a href="/smo/overview">TOSSI SMO › Overview</a> (read from the cluster).</div>
      </div>
    );
  const needs: Needs | undefined = fl.data?.needs;
  const choices = ch.data?.components ?? [];
  // an SMO deployed (or deploying): its own choice is what the page shows, the operator's changes on top (operator
  // 2026-11-27: "when I deployed it, it should show the things I chose")
  const now0 = status.data;
  const deployed = now0 && now0.phase && now0.phase !== "idle" ? now0.selection ?? {} : {};
  const sel = selection(choices, { ...deployed, ...picks });
  const bad = ruleProblems(choices, sel);
  const key = JSON.stringify([sel, installK8s, target]);
  // a check is of one choice on one cluster: another choice makes it old
  const rep = report && (report as Report & { key?: string }).key === key ? report : null;
  const list = jobs.data ?? [];
  const running = list.find((j) => j.state === "running");
  const shown = picked ?? (w.isFirst ? list[0]?.id ?? null : null);
  const st = status.data;
  const h = healthOf(st);

  const run = async (what: () => Promise<unknown>) => {
    setErr("");
    try {
      await what();
      refresh();
    } catch (e) {
      setErr(msg(e));
    }
  };
  // an SMO that is here is changed by a reinstall with the choice made above (its data is wiped); a first deploy is the Deploy button
  const here = h === "ok" || h === "degraded" || h === "partial";
  const needsK8s = false;
  // a deploy goes to a server the list has shown and that can take the SMO: never while the servers are still being looked at
  const serverWhy = !servers.data
    ? "Looking at the servers first (step 1)"
    : !chosen
      ? "Pick the server in step 1"
      : !chosen.fits && chosen.kind !== "ours"
        ? `${where} cannot take the SMO: ${chosen.summary}`
        : "";
  const deployWhy = !admin
    ? why
    : serverWhy
      ? serverWhy
      : running
      ? `A ${running.action} job is running`
      : bad.length
        ? "This choice cannot be installed: see the rules above"
        : h === "starting"
          ? "An install is already running"
          : here
            ? "An SMO is already here: to change what is installed, use Reinstall with this choice. For another SMO, pick another server in step 1 (one SMO per cluster)"
            : needsK8s
              ? `${where} has no Kubernetes: tick "Install Kubernetes" in step 3 to let the deploy install it`
              : "";
  const reinstallWhy = !admin ? why : running ? `A ${running.action} job is running` : bad.length ? "This choice cannot be installed: see the rules above" : "";

  return (
    <div className="t-deploy-page">
      <PageHead title={tabs ? "Deploy" : "Deploy SMO"} sub={tabs ? SUB_TAB : SUB} actions={<NewDeployButton w={w} />} />
      <PlanBanner parts={["TOSSI SMO", "A1 SMO-RIC"]} name="TOSSI SMO" />
      <DeployTabs w={w} labelOf={(x) => (x.draft?.target as string) || undefined} />
      {tabs}
      <div className="t-grid t-ov-metrics"><AgentSwitch /></div>
      <Running what="SMO" servers={servers.data?.servers} label={serverLabel} selected={target}
        onOpen={(name) => { setErr(""); smoApi("/targets", { name }).then(refresh).catch((e: Error) => setErr(e.message)); }} />
      <ErrLine text={err} />
      <StateBanner status={st} />

      <SmoServers disabled={!!running || h === "starting"} />

      <Card>
        <CardHead title="2 · What to install" meta="What smo-install puts on the cluster" />
        <div className="t-card__body">
          {ch.isPending ? <span className="t-faint">Reading the components…</span> : <Picker choices={choices} sel={sel} onChange={setPicks} disabled={!!running || h === "starting"} />}
        </div>
      </Card>

      <Card>
        <CardHead
          title="3 · Is the server ready?"
          meta={needs ? `Docs: ${needs.cpu} vCPU, ${needs.mem_gb} GB memory, ${needs.disk_gb} GB disk, Kubernetes ${needs.k8s}+, Helm ${needs.helm_min}+ (below ${needs.helm_max})` : undefined}
          actions={
            <button
              type="button"
              className="t-btn t-btn--sm"
              disabled={!target || checking || !choices.length}
              onClick={async () => {
                setCheckErr("");
                setChecking(true);
                try {
                  const r = await smoApi<Report>("/check", { components: sel, install_kubernetes: installK8s });
                  setReport({ ...r, key } as Report);
                } catch (e) {
                  setCheckErr(msg(e));
                } finally {
                  setChecking(false);
                }
              }}
            >
              <Icon.check size={15} /> {checking ? "Checking…" : `Check ${where}`}
            </button>
          }
        />
        <div className="t-card__body t-stack" style={{ gap: 12 }}>
          {checkErr && <ErrLine text={checkErr} />}
          {checking && <span className="t-faint">Checking {where}: the server, its Kubernetes and Docker Hub — up to a minute or two on a slow line.</span>}
          {report && !rep && !checking && (
            <span className="t-faint">The last check was for another server or setting: press Check again to see this one.</span>
          )}
          <span className="t-faint">
            Kubernetes: the deploy agent decides. A cluster it finds on {where} is used; a clean server without one gets Kubernetes
            1.32.8 (containerd, Calico; swap off for good). A server with Kubernetes parts but no working cluster is refused.
          </span>
          {rep ? <ReportView r={rep} /> : <span className="t-faint">Not checked yet. A check reads the server and changes nothing; a deploy runs it first anyway.</span>}
        </div>
      </Card>

      <SmoA1Card admin={admin} why={why} target={target ?? ""} onJob={setPicked} />

      <Card>
        <CardHead
          title="4 · Deploy"
          meta={st && h !== "none" ? `${where}: ${st.flavour ?? "SMO"} ${h === "starting" ? `(attempt ${st.cycle ?? 1} of ${st.max_cycles ?? 2})` : ""}` : undefined}
        />
        <div className="t-card__body t-row t-ran-actions" style={{ gap: 10, flexWrap: "wrap" }}>
          {!unmsQ.data?.installed && <UnmsWithSmo c={unmsC} set={setUnmsC} disabled={!admin} smoHere={!!here} others={smoElsewhere} />}
          {(here || !!unmsC.smo) && unmsC.on && !unmsQ.data?.installed && (
            <button
              type="button"
              className="t-btn t-btn--primary"
              disabled={!admin || !!running || !!unmsWhy(unmsC)}
              title={!admin ? why : running ? `A ${running.action} job is running` : unmsWhy(unmsC) || undefined}
              onClick={() => run(async () => setPicked((await smoApi<Job>("/unms/deploy", { aif: unmsC.aif, password: unmsC.password, owner: unmsC.owner, smo: here ? "" : unmsC.smo })).id))}
            >
              <Icon.play size={15} /> Deploy UNMS
            </button>
          )}
          {!here && !(unmsC.on && unmsC.smo) && <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={!!deployWhy || !target || !choices.length || !!unmsWhy(unmsC)}
            title={deployWhy || unmsWhy(unmsC) || undefined}
            onClick={() => run(async () => setPicked((await smoApi<Job>("/deploy", { components: sel, install_kubernetes: installK8s, ...(unmsC.on ? { unms: { aif: unmsC.aif, password: unmsC.password, owner: unmsC.owner } } : {}) })).id))}
          >
            <Icon.play size={15} /> {unmsC.on ? "Deploy SMO + UNMS" : "Deploy SMO"}
          </button>}
          {(here || h === "failing") && (
            <ConfirmAction
              label="Reinstall with this choice"
              className="t-btn t-btn--primary"
              icon={<Icon.undo size={15} />}
              disabled={!!reinstallWhy || !target}
              title={reinstallWhy || undefined}
              question="Reinstall the SMO with the choice made above?"
              detail="The SMO is removed first: everything in it (policies, rApps, data) is wiped, then it is installed again with the components chosen above. The first attempt after a reinstall heals itself."
              yes="Yes, wipe it and reinstall"
              onConfirm={() => run(async () => setPicked((await smoApi<Job>("/reinstall", { confirm: "reinstall", components: sel })).id))}
            />
          )}
          <ConfirmAction
            label="Stop the SMO"
            className="t-btn t-btn--stop"
            disabled={!admin || h === "none" || !!running}
            title={!admin ? why : h === "none" ? `No SMO is deployed on ${where}` : running ? `A ${running.action} job is running` : undefined}
            question={`Remove the SMO from ${where}?`}
            detail="Runs the uninstall scripts of smo-install: the SMO components of the onap, nonrtric and smo namespaces are removed, and the SMO's own volumes with them. Anything that uses them stops. Kubernetes is not removed."
            yes="Yes, remove it"
            onConfirm={() => run(async () => setPicked((await smoApi<Job>("/stop", { confirm: "stop" })).id))}
          />
          {deployWhy && !running && !(here && !bad.length && admin) && <span className="t-faint">{deployWhy}</span>}
        </div>
      </Card>

      <UnmsCard admin={admin} target={target ?? ""} onJob={setPicked} />

      <Card>
        <CardHead title="Job" />
        <div className="t-card__body t-stack" style={{ gap: 14 }}>
          {shown ? (
            <>
              <JobView id={shown} />
              <PastJobs jobs={list} current={shown} onPick={setPicked} />
            </>
          ) : (
            <Empty icon="play" title="No job yet">A deploy or a stop shows here: its steps and its log, as the agent runs them.</Empty>
          )}
        </div>
      </Card>
    </div>
  );
}
