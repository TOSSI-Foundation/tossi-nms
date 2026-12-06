// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { failed } from "@/utils/cluster/view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, useDraft, type DeployWindows } from "@/components/tossi/deploy/windows";
import { Card, CardHead, Empty, Kv, PageHead, Pill, Stepper, dur, stamp, type StepState } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { RicProblem, RicTerm } from "./common";
import { RicServers } from "./RicServers";
import { LinksCard, RegistrationCard, StateBanner } from "./RicParts";
import { RicRans, RicXapps } from "./RicE2";
import { ByoXapp } from "@/components/tossi/apps/ByoXapp";
import { useRicView } from "@/utils/ric/view";
import { useXappStatus } from "@/utils/xapp/api";
import { useAuth } from "@/utils/auth";
import { RicA1Card } from "@/components/tossi/smo/A1";
import { Running } from "@/components/tossi/deploy/Running";
import {
  RAN_RULE, VERDICT_TEXT, healthOf, orderChecks, ricApi, serverLabel, sharedNotice, useFlavours, useJob, useJobs, useRicAdmin, useRicRefresh, useRicStatus, useServers, useTargets,
  type Job, type Needs, type Report, type ServerLook, type Verdict,
} from "@/utils/ric/api";

const SUB = "Install the O-RAN SC Near-RT RIC (ric-plt/ric-dep, M release) on a server, by an agent that checks the server first, installs what is missing and heals the first install by itself.";
const SUB_TAB = "Deploy the Near-RT RIC in four steps.";
const VERDICT_TONE = { ready: "ok", prepare: "warn", incompatible: "danger" } as const;
const JOB_TONE = { running: "info", ok: "ok", failed: "danger", cancelled: "idle" } as const;
const ACTION_TEXT = { check: "Check", deploy: "Deploy", stop: "Stop", reinstall: "Reinstall" } as const;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Why the RIC cannot be deployed on a server of this kind, in words, or "" when the agent may try (it decides at the check). */

/** A server's name as the operator reads it: its address (never "this server": operator 2026-11-26/27). */
function useAddr(): (name: string) => string {
  const s = useServers();
  return (name: string) => s.data?.servers.find((x) => x.name === name)?.address || serverLabel(name);
}

function kindWhy(s: ServerLook | undefined): string {
  switch (s?.kind) {
    case "has-ric":
      return "A Near-RT RIC is already on this server that this agent did not install: it is never taken over or removed.";
    case "has-parts":
      return "This server has Kubernetes parts but no working cluster: the agent never installs Kubernetes over them.";
    case "no-sudo":
      return "The agents' user needs passwordless sudo on this server.";
    case "unreachable":
      return "This server cannot be reached over SSH.";
    default:
      return "";
  }
}

function ReportView({ r }: { r: Report }) {
  const addr = useAddr();
  const c = r.cluster;
  const shared = sharedNotice(c ? { name: r.target, kind: "shared", fits: true, recommended: false, summary: "", blocks: [], facts: { cluster: c } } : undefined);
  const ran = r.ran ?? [];
  return (
    <>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={VERDICT_TONE[r.verdict as Verdict]}>{VERDICT_TEXT[r.verdict as Verdict]}</Pill>
        <span className="t-faint">{`checked ${stamp(r.t * 1000)} on ${addr(r.target || "host")}`}</span>
      </div>
      {ran.length > 0 && (
        <div className="t-banner t-banner--down" role="alert">
          <b>{RAN_RULE}</b>
          <ul>{ran.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {shared ? (
        <div className="t-smo-list">
          <div className="t-section-title">{shared.title}</div>
          <ul>{shared.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      ) : (
        c?.exists && (
          <div className="t-smo-list">
            <div className="t-section-title">What the RIC adds to this cluster</div>
            <ul>
              {(c.adds ?? []).map((a) => <li key={a}>{a}</li>)}
              {c.shares && <li>{`Shares: ${c.shares}`}</li>}
              <li>{`Leaves alone: ${c.leaves ?? "everything else"}`}</li>
            </ul>
          </div>
        )
      )}
      <div className="t-ran-scroll">
        <table className="t-table">
          <thead>
            <tr>{["Requirement", "Needed", "Found", ""].map((h) => <th key={h}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {orderChecks(r.checks).map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td className="t-mono">{c.need}</td>
                <td className="t-mono">{c.found}</td>
                <td>{c.ok ? <Pill tone="ok">Met</Pill> : c.fixable ? <Pill tone="warn">The deploy sets it up</Pill> : c.advisory ? <Pill tone="warn">Said, not a block</Pill> : <Pill tone="danger">Not met</Pill>}</td>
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
  const refresh = useRicRefresh();
  const { admin } = useRicAdmin();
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
                await ricApi(`/jobs/${j.id}/cancel`, {});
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
      <RicTerm title={ACTION_TEXT[j.action]} state={j.state === "running" ? "running" : undefined} text={j.log ?? ""} />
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
          <tr>{["Action", "Server", "State", "Duration", "When"].map((h) => <th key={h}>{h}</th>)}</tr>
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

/** TOSSI NRT RIC, Deploy: choose the server, see what is installed, check the server, deploy, reinstall, keep or stop the RIC, and watch the job.
 *  `tabs`: the Deploy page's switch (TossiCore, TossiRAN, Tossi SMO, Tossi NRT RIC) when this is its tab. */
// every deploy is a window (Q154, operator 2026-11-30): its server, its choices and its job; opening a window again selects
// its server in the agent, and its log is read from the agent by the job's id
export function RicDeploy({ tabs }: { tabs?: ReactNode }) {
  const w = useDeployWindows("ric");
  return (
    <DraftScope w={w}>
      <RicDeployWindow tabs={tabs} w={w} />
    </DraftScope>
  );
}

function RicDeployWindow({ tabs, w }: { tabs?: ReactNode; w: DeployWindows }) {
  const fl = useFlavours();
  const t = useTargets();
  const target = t.data?.selected;
  const status = useRicStatus(target);
  const servers = useServers();
  const chosen = servers.data?.servers.find((x) => x.name === target);
  // the address, never "this server" or a host name (operator 2026-11-26/27)
  const where = chosen?.address || serverLabel(target ?? "host");
  const jobs = useJobs();
  const refresh = useRicRefresh();
  const { admin, why } = useRicAdmin();
  const installK8s = true;               // the deploy agent decides (operator 2026-11-26)
  const picked = w.cur.job ?? null;
  const setPicked = (id: string) => w.setJob(id);
  // this window's server: kept with it; opening the window again selects it in the agent (once)
  const [winTarget, setWinTarget] = useDraft("target", "");
  const switched = useRef(false);
  useEffect(() => {
    if (!target) return;
    if (!switched.current && winTarget && winTarget !== target) {
      switched.current = true;
      ricApi("/targets", { name: winTarget }).then(refresh).catch(() => undefined);
      return;
    }
    switched.current = true;
    if (target !== winTarget) setWinTarget(target);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  const [report, setReport] = useState<(Report & { key?: string }) | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState("");   // said in the server box, where Check was pressed
  const [err, setErr] = useState("");

  // Q124: the agent not answering never empties the page: its switch to turn it on, and where the RIC is seen meanwhile
  if (failed(fl) && !fl.data)
    return (
      <div className="t-deploy-page">
        <PageHead title={tabs ? "Deploy" : "Deploy Near-RT RIC"} sub={tabs ? SUB_TAB : SUB} />
        {tabs}
        <div className="t-grid t-ov-metrics">
          <ServiceSwitch unit="tossi-ric-deploy" what="the Near-RT RIC deploy agent" invalidate={["ric"]}
            stopDetail="Deploying the Near-RT RIC and its server list stop until it is started again; a running RIC keeps running." />
        </div>
        <div className="t-banner t-banner--warn">
          <span>
            {`TOSSI NRT RIC not answering: ${fl.error?.message || "the Near-RT RIC deploy agent did not answer"}. `}
            Deploying waits for it (turn it on above; just turned on, it answers in a few seconds). What runs now is on{" "}
            <a href="/ric/components">TOSSI NRT RIC › Components</a>.
          </span>
        </div>
        <RicFramework />
        <ByoXappHere />
      </div>
    );
  const needs: Needs | undefined = fl.data?.needs;
  const flavour = fl.data?.flavours[0];
  const ports = fl.data?.ports;
  const key = JSON.stringify([installK8s, target]);
  // a check is of one server with one setting: another server makes it old
  const rep = report && report.key === key ? report : null;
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
  // a RIC that is here is changed by a reinstall (its data is wiped); a first deploy is the Deploy button
  const here = h === "ok" || h === "degraded" || h === "partial";
  const needsK8s = false;
  // never while the servers are still being looked at, nor to a server the list does not show
  const sw = !servers.data ? "Looking at the servers first (step 1)" : !chosen ? "Pick the server in step 1" : kindWhy(chosen);
  const deployWhy = !admin
    ? why
    : running
      ? `A ${running.action} job is running`
      : sw
        ? sw
        : h === "starting"
          ? "An install is already running"
          : here
            ? "A RIC is already here: to install it again, use Reinstall. For another Near-RT RIC, pick another server in step 1 (one RIC per cluster)"
            : needsK8s
              ? `${where} has no Kubernetes: tick "Install Kubernetes" in step 3 to let the deploy install it`
              : "";
  const reinstallWhy = !admin ? why : running ? `A ${running.action} job is running` : "";
  const keepWhy = !admin ? why : running ? `A ${running.action} job is running` : "";

  return (
    <div className="t-deploy-page">
      <PageHead title={tabs ? "Deploy" : "Deploy Near-RT RIC"} sub={tabs ? SUB_TAB : SUB} actions={<NewDeployButton w={w} />} />
      <PlanBanner parts={["TOSSI NRT RIC", "E2 RAN-RIC", "A1 SMO-RIC", "XAPP"]} name="TOSSI NRT RIC" />
      <DeployTabs w={w} labelOf={(x) => (x.draft?.target as string) || undefined} />
      {tabs}
      <div className="t-grid t-ov-metrics">
        <ServiceSwitch unit="tossi-ric-deploy" what="the Near-RT RIC deploy agent" invalidate={["ric"]}
          stopDetail="Deploying the Near-RT RIC and its server list stop until it is started again; a running RIC keeps running." />
      </div>
      <ErrLine text={err} />
      <Running what="Near-RT RIC" servers={servers.data?.servers} label={serverLabel} selected={target}
        onOpen={(name) => { setErr(""); ricApi("/targets", { name }).then(refresh).catch((e: Error) => setErr(e.message)); }} />
      <StateBanner status={st} />

      <RicServers disabled={!!running || h === "starting"} />

      <Card>
        <CardHead title="2 · What it installs" meta={flavour ? flavour.title : "Reading the release…"} />
        <div className="t-card__body t-stack" style={{ gap: 12 }}>
          {flavour ? (
            <>
              <span>{flavour.desc}</span>
              <Kv
                rows={[
                  ["Release", <span key="r" className="t-mono">{fl.data ? `${fl.data.ref} (${fl.data.sha.slice(0, 8)})` : "—"}</span>],
                  ["Components", <span key="c" className="t-mono">{flavour.includes.join(", ")}</span>],
                  ["Namespaces", <span key="n" className="t-mono">ricplt, ricinfra, ricxapp</span>],
                  ...(ports
                    ? ([
                        ["Kong (HTTP / TLS)", <span key="k" className="t-mono">{`${ports.kong_http} / ${ports.kong_tls}, ingress class ${fl.data?.ingress_class}`}</span>],
                        ["O1 NETCONF · E2 SCTP", <span key="p" className="t-mono">{`${ports.o1_netconf} · ${ports.e2term_sctp}`}</span>],
                      ] as [string, ReactNode][])
                    : []),
                ]}
              />
              <span className="t-faint">
                Its own Kong ports and ingress class let it share a cluster with the SMO. Pods, volumes and cluster roles it adds are listed when you check the server.
              </span>
            </>
          ) : (
            <span className="t-faint">Reading the release…</span>
          )}
        </div>
      </Card>

      <Card>
        <CardHead
          title="3 · Is the server ready?"
          meta={needs ? `Needs ${needs.pods} free pod slots, ${needs.cpu} CPUs, ${needs.mem_gb} GB memory, ${needs.disk_gb} GB disk, Kubernetes ${needs.k8s}+, Helm ${needs.helm_min}+ (below ${needs.helm_max})` : undefined}
          actions={
            <button
              type="button"
              className="t-btn t-btn--sm"
              disabled={!target || checking}
              onClick={async () => {
                setCheckErr("");
                setChecking(true);
                try {
                  const r = await ricApi<Report>("/check", { target, install_kubernetes: installK8s });
                  setReport({ ...r, key });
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

      {/* E2 (the RANs that can connect), then A1, then the deploy (operator 2026-11-26/27) */}
      <RicRans ricAddr={chosen?.address} />

      <RicA1Card admin={admin} why={why} ricTarget={target ?? "host"} />

      <Card>
        <CardHead
          title="4 · Deploy"
          meta={st && h !== "none" ? `${where}: ${st.flavour ?? "RIC"} ${h === "starting" ? `(attempt ${st.cycle ?? 1} of ${st.max_cycles ?? 2})` : ""}` : undefined}
        />
        <div className="t-card__body t-row t-ran-actions" style={{ gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={!!deployWhy || !target}
            title={deployWhy || undefined}
            onClick={() => run(async () => setPicked((await ricApi<Job>("/deploy", { target, install_kubernetes: installK8s })).id))}
          >
            <Icon.play size={15} /> Deploy
          </button>
          {(here || h === "failing") && (
            <ConfirmAction
              label="Reinstall"
              className="t-btn t-btn--primary"
              icon={<Icon.undo size={15} />}
              disabled={!!reinstallWhy || !target}
              title={reinstallWhy || undefined}
              question={`Reinstall the RIC on ${where}?`}
              detail="The RIC is removed first: everything in it (xApps, A1 policies, data) is wiped, then it is installed again. The first attempt after a reinstall heals itself."
              yes="Yes, wipe it and reinstall"
              onConfirm={() => run(async () => setPicked((await ricApi<Job>("/reinstall", { confirm: "reinstall", target })).id))}
            />
          )}
          {!!st?.can_accept && (h === "partial" || h === "failing") && (
            <button
              type="button"
              className="t-btn"
              disabled={!!keepWhy}
              title={keepWhy || "Keep what is up; the agent goes on watching it and says no more about it"}
              onClick={() => run(() => ricApi("/accept", { target }))}
            >
              Keep it as it is
            </button>
          )}
          <ConfirmAction
            label="Stop the RIC"
            className="t-btn t-btn--stop"
            disabled={!admin || h === "none" || !!running}
            title={!admin ? why : h === "none" ? `No RIC of this agent is deployed on ${where}` : running ? `A ${running.action} job is running` : undefined}
            question={`Remove the RIC from ${where}?`}
            detail="Removes the RIC's Helm releases (r4-*) and its namespaces ricplt, ricinfra and ricxapp, its two volumes (pv-ricplt-*), its ingress class and the folders it made under /mnt (only on a node of that cluster). Nothing of the SMO or anything else is touched: other namespaces, volumes, the Kong CRDs and the class kong stay. Kubernetes is not removed."
            yes="Yes, remove it"
            onConfirm={() => run(async () => setPicked((await ricApi<Job>("/stop", { confirm: "stop", target })).id))}
          />
          {deployWhy && !running && <span className="t-faint">{deployWhy}</span>}
        </div>
      </Card>
      {here && (
        <>
          <RegistrationCard reg={st?.registration} smoUrl={st?.smo_url} />
          <LinksCard reg={st?.registration} />
        </>
      )}

      <RicXapps />
      <ByoXappHere />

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

/** Bring your own xApp on the NRT RIC page (Q205): added here, it is in the xApp list above and on the xApps page */
function ByoXappHere() {
  const admin = useAuth().user?.role === 1;
  const st = useXappStatus();
  const rv = useRicView();
  const ricUp = (rv.status?.components ?? []).some((c) => c.namespace === "ricplt");
  return <ByoXapp admin={admin} agentOn={!!st.data} ricUp={ricUp} compact />;
}

/** What a Near-RT RIC deploy is, shown even while its agent does not answer (operator 2026-11-30): the release, its parts, how
 * it is installed, how RAN, SMO and xApps connect. Fixed facts of the release the agent installs (ric-dep M release). */
function RicFramework() {
  const parts = ["E2 Termination", "E2 Manager", "Routing Manager", "Subscription Manager", "App Manager", "A1 Mediator",
    "O1 Mediator", "Alarm Manager", "VES Manager", "Database (dbaas)", "Kong (API gateway)", "Prometheus"];
  return (
    <Card>
      <CardHead title="Near-RT RIC" meta="what this deploy installs" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <span className="t-faint">
          The O-RAN SC Near-RT RIC (ric-plt/ric-dep, M release) on a server&apos;s Kubernetes, in the namespaces ricplt (the platform) and
          ricxapp (the xApps). The agent checks the server first, installs what is missing, and heals the first install by itself.
        </span>
        <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
          {parts.map((x) => <span key={x} className="t-tag">{x}</span>)}
        </div>
        <ol className="t-faint" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Check the server (CPU, memory, Kubernetes, ports).</li>
          <li>Install the platform and wait until every part runs.</li>
          <li>Check the RIC answers through Kong (E2 Manager, A1, App Manager).</li>
        </ol>
        <span className="t-faint">
          Connects to: a RAN over E2 (SCTP), an SMO over A1 (optional: the RIC runs without one), xApps over RMR inside the RIC.
          Each server runs its own RIC; an xApp joins the RIC it is deployed on.
        </span>
      </div>
    </Card>
  );
}
