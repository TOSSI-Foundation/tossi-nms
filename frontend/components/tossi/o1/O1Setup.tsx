// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { failed } from "@/utils/cluster/view";
import { useEffect, useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Field, Kv, PageHead, Pill } from "@/components/tossi/ui";
import { State, Summary } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { Step } from "@/components/tossi/smo/common";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { O1Problem } from "./common";
import { JobView, PastJobs, stateLines } from "./O1Parts";
import {
  EMPTY_FORM, STOP_NOTE, VERIFY_WARNING, canForget, checkRan, formOf, formOfFound, o1Api, ranBody, validateRan, useDiscover, useJobs, useO1Admin,
  useO1Config, useO1Refresh, useRanStatus, useRans, PHASE_TEXT, type CheckReport, type Discovery, type Job, type PmResult, type RanForm,
} from "@/utils/o1/api";

const SUB = "Connect a RAN to the SMO over O1: add it, check it, deploy the O1 pod on its cluster, verify the data path, and set where its performance data goes.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NEW = "";

/** The gNBs the agent found on the RAN clusters: the one in the form is marked; another one is a click. */
function FoundList({ d, loading, error, current, pick, disabled }: { d?: Discovery; loading: boolean; error: unknown; current: RanForm; pick: (i: number) => void; disabled: boolean }) {
  if (loading) return <span className="t-faint">The O1 agent is looking for RANs on the RAN clusters…</span>;
  if (error) return <span className="t-faint">{`The O1 agent could not look for RANs: ${msg(error)}. Fill the form in by hand.`}</span>;
  if (!d) return null;
  if (!d.available) return <span className="t-faint">{`No RANs found automatically: ${d.why}. Fill the form in by hand.`}</span>;
  if (!d.rans.length) return <span className="t-faint">No gNB runs on the RAN clusters now. Deploy a RAN stack (TOSSI RAN, Deploy), and it shows here.</span>;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead>
          <tr>{["Found", "Stack", "Cluster", "Node's IP", "gNB remote control", ""].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {d.rans.map((g, i) => (
            <tr key={`${g.server}/${g.pod}`}>
              <td className="t-mono">{g.name}</td>
              <td className="t-mono">{g.stack || "—"}</td>
              <td className="t-mono">{g.server}</td>
              <td className="t-mono">{g.node_ip}</td>
              <td className="t-mono">{`${g.ws_host}:${g.ws_port}`}</td>
              <td>
                {g.added_as ? (
                  <Pill tone="ok">{`Added as ${g.added_as}`}</Pill>
                ) : !g.usable ? (
                  <span className="t-faint" title={g.why}>{`Cannot be connected: ${g.why}`}</span>
                ) : current.server === g.server && current.ws_host === g.ws_host ? (
                  <Pill tone="ok">In the form</Pill>
                ) : (
                  <button type="button" className="t-btn t-btn--sm" disabled={disabled} onClick={() => pick(i)}>Use this one</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FormFields({ f, set, adding, disabled }: { f: RanForm; set: (v: RanForm) => void; adding: boolean; disabled: boolean }) {
  const cfg = useO1Config();
  const input = (k: Exclude<keyof RanForm, "ws_in_cluster">, label: string, hint?: ReactNode, ph?: string) => (
    <Field label={label} hint={hint}>
      <input className="t-input t-mono" value={f[k]} placeholder={ph} disabled={disabled || (k === "name" && !adding)} onChange={(e) => set({ ...f, [k]: e.target.value })} />
    </Field>
  );
  return (
    <div className="t-o1-form">
      {input("name", "Name", adding ? "Lower-case letters, digits and dashes; it names the node in SDNC." : "A RAN's name does not change.", "ran1")}
      {input("node_ip", "Node's IP", "The address SDNC reaches the RAN by (the NETCONF NodePort is on it).", "192.0.2.117")}
      {input("ws_host", "gNB address", "Where the gNB's remote-control WebSocket answers.", "192.0.2.117")}
      {input("ws_port", "gNB WebSocket port", undefined, "8001")}
      {input("pm_target", "PM consumer (optional)", cfg.data?.pm_help, cfg.data?.pm_example)}
      {adding && input("netconf_node_port", "NETCONF NodePort (optional)", "30000 to 32767; empty: the next free one.", "30830")}
      {adding && f.server && !f.kubeconfig ? (
        <div className="t-o1-form__wide"><Field label="Access to the RAN's cluster" hint={`Made by the RAN deploy agent when you add the RAN: an account on ${f.server} that can work in namespace tossi-o1 only. Nothing to paste.`}>
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <Pill tone="ok">Automatic</Pill>
            <button type="button" className="t-btn t-btn--sm" disabled={disabled} onClick={() => set({ ...f, server: "", stack: "", ws_in_cluster: false })}>Paste a kubeconfig instead</button>
          </div>
        </Field></div>
      ) : adding ? (
        <div className="t-o1-form__wide"><Field label="The RAN cluster's kubeconfig" hint="What tools/onboard-ran.sh prints on the RAN's cluster: an account that can work in one namespace only. It is sent once and never shown again.">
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
        </Field></div>
      ) : (
        <div className="t-o1-form__wide"><Field label="The RAN cluster's kubeconfig" hint="It cannot be read back. To use another one, remove the RAN and add it again.">
          <State tone="ok">Set</State>
        </Field></div>
      )}
    </div>
  );
}

function CheckView({ r }: { r: CheckReport }) {
  return (
    <>
      <p className={`t-o1-verdict${r.ok ? "" : " is-bad"}`}>
        <State tone={r.ok ? "ok" : "danger"}>{r.ok ? "A deploy can go ahead" : "A deploy would stop here"}</State>
        {!r.ok && <span>{`Blocked by: ${r.blockers.join(", ")}.`}</span>}
      </p>
      <div className="t-alm-scroll">
        <table className="t-alm-table t-o1-hops">
          <thead>
            <tr>
              {["Requirement", "Needed", "Found", "State"].map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.checks.map((c) => (
              <tr key={c.id}>
                <td className="t-o1-hops__link">{c.title}</td>
                <td className="t-mono">{c.expected}</td>
                <td className="t-mono">
                  {c.found}
                  {c.fix && c.state !== "ok" ? <span className="t-o1-fix">{c.fix}</span> : null}
                </td>
                <td>{c.state === "ok" ? <State tone="ok">Met</State> : c.state === "warn" ? <State tone="warn">Noted, not a block</State> : <State tone="danger">Not met</State>}</td>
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
  const cfg = useO1Config();
  const found = useDiscover(adding && admin && !!cfg.data?.discover);
  const firstUsable = found.data?.rans.findIndex((g) => g.usable) ?? -1;
  // "Add a RAN": the agent fills the form in with the first gNB it found that is not connected yet (once; a pick or a typed field wins)
  const [autoFilled, setAutoFilled] = useState(false);
  useEffect(() => {
    if (!adding) setAutoFilled(false);
    else if (!autoFilled && firstUsable >= 0 && found.data && !form.name && !form.node_ip && !form.kubeconfig) {
      setForm(formOfFound(found.data.rans[firstUsable]));
      setAutoFilled(true);
    }
  }, [adding, autoFilled, firstUsable, found.data, form]);
  const jl = jobs.data ?? [];
  const running = jl.find((j) => j.state === "running");
  const shown = picked ?? jl[0]?.id ?? null;
  const phase = status.data?.phase ?? ran?.phase ?? "idle";
  const agentCard = (
    <div className="t-o1-agent">
      <ServiceSwitch unit="tossi-o1-agent" label="O1 agent" what="the O1 agent" invalidate={["o1"]} stopDetail="The O1 links to the RANs are not monitored or changed until it is started again." />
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
          <label className="t-o1-pick">
            <span>RAN</span>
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
          </label>
        }
      />
      {ran ? <Summary id="o1-setup-head" title={`${ran.name}: ${PHASE_TEXT[phase]}`} lines={stateLines(status.data)} /> : <Summary id="o1-setup-head" title="Add a RAN" lines={["Its cluster's kubeconfig, the node's IP and the gNB's address. The agent then connects it to the SMO over O1."]} />}
      <div className="t-smo-page">
      {agentCard}
      <ErrLine text={err} />

      <Step n={1} id="o1-s1" title={adding ? "Add a RAN" : ran?.name ?? ""} note={ran ? "Its details. A change is saved here and used at the next deploy." : "The RAN's details, then Add the RAN."}>
        <div className="t-core-sec__body t-o1-stepbody">
          {adding && cfg.data?.discover && (
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <span className="t-faint">Filled in by the O1 agent from the RANs it finds; check it, then Add the RAN</span>
              <button type="button" className="t-btn t-btn--sm" disabled={found.isFetching || !admin} onClick={() => found.refetch()}>
                <Icon.check size={15} /> {found.isFetching ? "Looking…" : "Look again"}
              </button>
            </div>
          )}
          {adding && cfg.data?.discover && admin && (
            <FoundList d={found.data} loading={found.isPending} error={found.error} current={form} disabled={!admin} pick={(i) => found.data && setForm(formOfFound(found.data.rans[i]))} />
          )}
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
                    setAutoFilled(false);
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
      </Step>

      {ran && (
        <>
          <Step
            n={2}
            id="o1-s2"
            title="Is it ready?"
            note="Reads the RAN's cluster, SDNC, the VES collector and the gNB. Changes nothing."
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
          >
            {check && check.name === ran.name ? <CheckView r={check.r} /> : <p className="t-o1-quiet t-o1-pad">Not checked yet. A deploy runs this check first anyway.</p>}
          </Step>

          <Step n={3} id="o1-s3" title="Deploy and verify" note="A deploy applies one pod on the RAN's cluster, registers the RAN in SDNC and checks every link. On the first run it repairs what it can (at most two attempts); after that it only monitors.">
            <div className="t-core-sec__body t-o1-stepbody">
              <div className="t-o1-actions">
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
              {verified && <p className="t-o1-said">{verified}</p>}
            </div>
          </Step>

          <Step n={4} id="o1-s4" title="Performance data (PM)" note="Where the adapter sends the RAN's metrics, one JSON envelope a second.">
            <div className="t-core-sec__body t-o1-stepbody">
              <p className="t-o1-now">
                <span>Now</span>
                {ran.pm_target ? <span className="t-mono">{ran.pm_target}</span> : <State tone="idle">None: PM is off</State>}
              </p>
              <div className="t-o1-pm">
              <Field label="PM consumer" hint="An http(s) address that the RAN's cluster can reach; empty switches PM off. It is applied at once if the RAN is connected.">
                <input className="t-input t-mono" value={pm ?? ran.pm_target ?? ""} disabled={!admin} placeholder="http://192.0.2.50:8080/pm" onChange={(e) => setPm(e.target.value)} />
              </Field>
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
          </Step>
        </>
      )}

      <section className="t-core-sec" aria-labelledby="o1-job-h">
        <div className="t-core-sec__head">
          <h2 id="o1-job-h">Job</h2>
          <p>A deploy or a stop, its steps and its log as the agent runs them.</p>
        </div>
        {shown ? (
          <div className="t-core-sec__body t-o1-stepbody">
            <JobView id={shown} />
            <PastJobs jobs={jl} current={shown} onPick={setPicked} />
          </div>
        ) : (
          <Empty icon="play" title="No job yet">
            A deploy or a stop shows here: its steps and its log, as the agent runs them.
          </Empty>
        )}
      </section>
      </div>
    </>
  );
}
