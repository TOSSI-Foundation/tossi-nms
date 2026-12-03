// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { failed } from "@/utils/cluster/view";
import { useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Field, Kv, PageHead, Pill } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { O1Problem, PhasePill } from "./common";
import { JobView, PastJobs, StateBanner } from "./O1Parts";
import {
  EMPTY_FORM, STOP_NOTE, VERIFY_WARNING, canForget, checkRan, formOf, o1Api, ranBody, validateRan, useJobs, useO1Admin, useO1Config, useO1Refresh, useRanStatus, useRans,
  type CheckReport, type Job, type PmResult, type RanForm,
} from "@/utils/o1/api";

const SUB = "Connect a RAN to the SMO over O1: add it, check it, deploy the O1 pod on its cluster, verify the data path, and set where its performance data goes.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NEW = "";

function FormFields({ f, set, adding, disabled }: { f: RanForm; set: (v: RanForm) => void; adding: boolean; disabled: boolean }) {
  const cfg = useO1Config();
  const input = (k: keyof RanForm, label: string, hint?: ReactNode, ph?: string) => (
    <Field label={label} hint={hint}>
      <input className="t-input t-mono" value={f[k]} placeholder={ph} disabled={disabled || (k === "name" && !adding)} onChange={(e) => set({ ...f, [k]: e.target.value })} />
    </Field>
  );
  return (
    <div className="t-stack" style={{ gap: 12 }}>
      {input("name", "Name", adding ? "Lower-case letters, digits and dashes; it names the node in SDNC." : "A RAN's name does not change.", "ran1")}
      {input("node_ip", "Node's IP", "The address SDNC reaches the RAN by (the NETCONF NodePort is on it).", "192.168.1.117")}
      {input("ws_host", "gNB address", "Where the gNB's remote-control WebSocket answers.", "192.168.1.117")}
      {input("ws_port", "gNB WebSocket port", undefined, "8001")}
      {input("pm_target", "PM consumer (optional)", cfg.data?.pm_help, cfg.data?.pm_example)}
      {adding && input("netconf_node_port", "NETCONF NodePort (optional)", "30000 to 32767; empty: the next free one.", "30830")}
      {adding ? (
        <Field label="The RAN cluster's kubeconfig" hint="What tools/onboard-ran.sh prints on the RAN's cluster: an account that can work in one namespace only. It is sent once and never shown again.">
          <textarea
            className="t-input t-mono"
            rows={8}
            spellCheck={false}
            autoComplete="off"
            value={f.kubeconfig}
            disabled={disabled}
            placeholder={"apiVersion: v1\nkind: Config\n…"}
            onChange={(e) => set({ ...f, kubeconfig: e.target.value })}
          />
        </Field>
      ) : (
        <Field label="The RAN cluster's kubeconfig" hint="It cannot be read back. To use another one, remove the RAN and add it again.">
          <Pill tone="ok">Set</Pill>
        </Field>
      )}
    </div>
  );
}

function CheckView({ r }: { r: CheckReport }) {
  return (
    <>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={r.ok ? "ok" : "danger"}>{r.ok ? "A deploy can go ahead" : "A deploy would stop here"}</Pill>
        {!r.ok && <span className="t-faint">{`Blocked by: ${r.blockers.join(", ")}`}</span>}
      </div>
      <div className="t-ran-scroll">
        <table className="t-table">
          <thead>
            <tr>{["Requirement", "Needed", "Found", ""].map((h) => <th key={h}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {r.checks.map((c) => (
              <tr key={c.id}>
                <td>{c.title}</td>
                <td className="t-mono">{c.expected}</td>
                <td className="t-mono">{c.found}{c.fix && c.state !== "ok" ? <span className="t-faint">{` — ${c.fix}`}</span> : null}</td>
                <td>{c.state === "ok" ? <Pill tone="ok">Met</Pill> : c.state === "warn" ? <Pill tone="warn">Said, not a block</Pill> : <Pill tone="danger">Not met</Pill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** TOSSI O1, Setup: add, change and remove a RAN; check it; deploy, verify and stop; the PM consumer; and the job. */
export function O1Setup() {
  const rans = useRans();
  const jobs = useJobs();
  const refresh = useO1Refresh();
  const { admin, why } = useO1Admin();
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<RanForm>(EMPTY_FORM);
  const [editing, setEditing] = useState<string | null>(null);
  const [check, setCheck] = useState<{ name: string; r: CheckReport } | null>(null);
  const [checking, setChecking] = useState(false);
  const [verified, setVerified] = useState("");
  const [pm, setPm] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const list = rans.data ?? [];
  const current = sel === NEW ? NEW : sel && list.some((r) => r.name === sel) ? sel : list[0]?.name ?? NEW;
  const ran = list.find((r) => r.name === current);
  const adding = current === NEW;
  const status = useRanStatus(ran?.name);
  const jl = jobs.data ?? [];
  const running = jl.find((j) => j.state === "running");
  const shown = picked ?? jl[0]?.id ?? null;
  const phase = status.data?.phase ?? ran?.phase ?? "idle";
  const agentCard = (
    <div className="t-grid t-ov-metrics">
      <ServiceSwitch unit="tossi-o1-agent" label="O1 agent" what="the O1 agent" invalidate={["o1"]} stopDetail="The O1 links to the RANs are not watched or changed until it is on again." />
    </div>
  );
  // Q124/Q134: the O1 agent off never empties its setup page: its card to turn it on, then why nothing is read
  if (failed(rans)) return (<>{agentCard}<O1Problem error={rans.error} what="RANs" /></>);

  // the form shows the RAN being edited, else the new one
  const f = adding ? form : editing === current ? form : ran ? formOf(ran) : form;
  const problems = validateRan(f, adding);
  const act = async (what: () => Promise<unknown>) => {
    setErr("");
    try {
      await what();
      refresh();
    } catch (e) {
      setErr(msg(e));
    }
  };
  const busy = !!running;
  const jobWhy = !admin ? why : busy ? `A ${running?.action} job is running` : "";
  const startJob = (path: string, body: unknown) => act(async () => setPicked((await o1Api<Job>(`/rans/${ran?.name}${path}`, body)).id));

  return (
    <>
      <PageHead
        title="O1 setup"
        sub={SUB}
        actions={
          <Field label="RAN">
            <select
              className="t-input t-mono"
              value={current}
              onChange={(e) => {
                setSel(e.target.value);
                setEditing(null);
                setCheck(null);
                setVerified("");
                setPm(null);
                setForm(EMPTY_FORM);
              }}
            >
              {list.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
              <option value={NEW}>Add a RAN…</option>
            </select>
          </Field>
        }
      />
      {agentCard}
      <ErrLine text={err} />
      {ran && <StateBanner status={status.data} />}

      <Card>
        <CardHead title={adding ? "1 · Add a RAN" : `1 · ${ran?.name}`} meta={ran ? <PhasePill phase={phase} /> : undefined} />
        <div className="t-card__body t-stack" style={{ gap: 14 }}>
          <FormFields f={f} set={(v) => { if (!adding) setEditing(current); setForm(v); }} adding={adding} disabled={!admin} />
          {problems.length > 0 && (adding ? form.name || form.node_ip || form.kubeconfig : editing === current) ? (
            <ul className="t-smo-list is-bad">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          ) : null}
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="t-btn t-btn--primary"
              disabled={!admin || problems.length > 0 || (!adding && editing !== current)}
              title={admin ? undefined : why}
              onClick={() =>
                act(async () => {
                  if (adding) {
                    const r = await o1Api<{ name: string }>("/rans", ranBody(form, true));
                    setForm(EMPTY_FORM);
                    setSel(r.name);
                  } else {
                    await o1Api(`/rans/${current}`, ranBody(form, false), "PUT");
                    setEditing(null);
                  }
                })
              }
            >
              {adding ? "Add the RAN" : "Save the changes"}
            </button>
            {!adding && (
              <ConfirmAction
                label="Remove the RAN"
                className="t-btn"
                disabled={!admin || !canForget(phase) || busy}
                title={!admin ? why : !canForget(phase) ? "Stop the RAN first: its pod and its node in SDNC are removed by Stop" : undefined}
                question={`Forget ${current}?`}
                detail="The agent forgets this RAN and the kubeconfig it was given. Nothing on the RAN or in the SMO is changed: only a RAN that is stopped can be removed."
                yes="Yes, forget it"
                onConfirm={() => act(async () => { await o1Api(`/rans/${current}`, {}, "DELETE"); setSel(null); })}
              />
            )}
          </div>
        </div>
      </Card>

      {ran && (
        <>
          <Card>
            <CardHead
              title="2 · Is it ready?"
              meta="Reads the RAN's cluster, SDNC, the VES collector and the gNB; changes nothing"
              actions={
                <button
                  type="button"
                  className="t-btn t-btn--sm"
                  disabled={checking}
                  onClick={async () => {
                    setErr("");
                    setChecking(true);
                    try {
                      setCheck({ name: ran.name, r: await checkRan(ran.name) });
                    } catch (e) {
                      setErr(msg(e));
                    } finally {
                      setChecking(false);
                    }
                  }}
                >
                  <Icon.check size={15} /> {checking ? "Checking…" : `Check ${ran.name}`}
                </button>
              }
            />
            <div className="t-card__body t-stack" style={{ gap: 12 }}>
              {check && check.name === ran.name ? <CheckView r={check.r} /> : <span className="t-faint">Not checked yet. A deploy runs this check first anyway.</span>}
            </div>
          </Card>

          <Card>
            <CardHead title="3 · Deploy and verify" />
            <div className="t-card__body t-stack" style={{ gap: 12 }}>
              <div className="t-row t-ran-actions" style={{ gap: 10, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="t-btn t-btn--primary"
                  disabled={!!jobWhy || phase === "deploying" || phase === "healthy" || phase === "degraded"}
                  title={jobWhy || (phase === "healthy" || phase === "degraded" ? "Already deployed: stop it first to deploy again" : undefined)}
                  onClick={() => startJob("/deploy", {})}
                >
                  <Icon.play size={15} /> Deploy
                </button>
                <ConfirmAction
                  label="Verify (deep)"
                  className="t-btn"
                  disabled={!!jobWhy || phase === "idle"}
                  title={jobWhy || (phase === "idle" ? "Nothing is deployed to verify" : undefined)}
                  question={`Run the deep verify on ${ran.name}?`}
                  detail={VERIFY_WARNING}
                  yes="Yes, write the test value and put it back"
                  onConfirm={() => act(async () => { const s = await o1Api<{ first_problem: string | null }>(`/rans/${ran.name}/verify`, { deep: true }); setVerified(s.first_problem ? `The first broken link is ${s.first_problem}.` : "Every link passes."); })}
                />
                <ConfirmAction
                  label="Stop"
                  className="t-btn"
                  disabled={!!jobWhy || phase === "idle"}
                  title={jobWhy || (phase === "idle" ? "Nothing is deployed" : undefined)}
                  question={`Disconnect ${ran.name} from the SMO?`}
                  detail={`Removes the node in SDNC and the O1 pod (the NETCONF server and the adapter) with its NodePort on the RAN's cluster. ${STOP_NOTE}`}
                  yes="Yes, stop it"
                  onConfirm={() => startJob("/stop", { confirm: "stop" })}
                />
                {jobWhy && !busy && <span className="t-faint">{jobWhy}</span>}
              </div>
              {verified && <span className="t-faint">{verified}</span>}
              <span className="t-faint">
                A deploy applies one pod on the RAN&apos;s cluster, registers the RAN in SDNC and checks every link. The first time it heals what it can by itself (at most two attempts); after that it only watches.
              </span>
            </div>
          </Card>

          <Card>
            <CardHead title="4 · Performance data (PM)" meta="Where the adapter sends the RAN's metrics, one JSON envelope per second" />
            <div className="t-card__body t-stack" style={{ gap: 12 }}>
              <Kv rows={[["Now", ran.pm_target ? <span key="n" className="t-mono">{ran.pm_target}</span> : <Pill key="n" tone="idle">None: PM is off</Pill>]]} />
              <Field label="PM consumer" hint="An http(s) address that the RAN's cluster can reach; empty switches PM off. It is applied at once if the RAN is connected.">
                <input className="t-input t-mono" value={pm ?? ran.pm_target ?? ""} disabled={!admin} placeholder="http://192.168.1.50:8080/pm" onChange={(e) => setPm(e.target.value)} />
              </Field>
              <div>
                <button
                  type="button"
                  className="t-btn"
                  disabled={!admin || pm === null || validateRan({ ...formOf(ran), pm_target: pm }, false).length > 0}
                  title={admin ? undefined : why}
                  onClick={() =>
                    act(async () => {
                      const r = await o1Api<PmResult>(`/rans/${ran.name}/pm`, { target: pm ?? "" });
                      setVerified(r.applied ? (r.applied.ok ? "The PM consumer is set and SDNC accepted it." : `SDNC refused it: ${r.applied.detail}`) : "The PM consumer is saved; it is applied when the RAN is deployed.");
                      setPm(null);
                    })
                  }
                >
                  Set the PM consumer
                </button>
              </div>
            </div>
          </Card>
        </>
      )}

      <Card>
        <CardHead title="Job" />
        <div className="t-card__body t-stack" style={{ gap: 14 }}>
          {shown ? (
            <>
              <JobView id={shown} />
              <PastJobs jobs={jl} current={shown} onPick={setPicked} />
            </>
          ) : (
            <Empty icon="play" title="No job yet">A deploy or a stop shows here: its steps and its log, as the agent runs them.</Empty>
          )}
        </div>
      </Card>
    </>
  );
}
