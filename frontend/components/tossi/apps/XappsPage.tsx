"use client";

// INTELLIGENT RAN APPS › xApps (operator 2026-11-28/29): the xApps of the Near-RT RIC, kept simple (Q121, 2026-11-29):
// what runs (read from the cluster, so it shows when the xApp deploy agent is off: Q124), "Deploy an xApp" = which xApp +
// where + Deploy (again for a 2nd and 3rd one), Remove, and the agent's on/off switch. An own xApp from its descriptor
// only under Advanced. No E2 box (Q123: the gNBs are on the NRT RIC page).
import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { HealthPill, RicTerm } from "@/components/tossi/ric/common";
import { ComponentsTable, DEPLOY_HREF } from "@/components/tossi/ric/RicParts";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { useAuth } from "@/utils/auth";
import { useRicView } from "@/utils/ric/view";
import { xappApi, useXappJob, useXappList, useXappStatus } from "@/utils/xapp/api";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, useDraft } from "@/components/tossi/deploy/windows";

const EXAMPLE = `{
  "xapp_name": "my-xapp",
  "version": "1.0.0",
  "containers": [{ "name": "my-xapp", "image": { "registry": "docker.io", "name": "adityagairola23/my-xapp", "tag": "1.0.0" } }],
  "messaging": { "ports": [
    { "name": "http", "container": "my-xapp", "port": 8080 },
    { "name": "rmrroute", "container": "my-xapp", "port": 4561 },
    { "name": "rmrdata", "container": "my-xapp", "port": 4560, "rxMessages": [], "txMessages": [], "policies": [] }
  ] },
  "rmr": { "protPort": "tcp:4560", "maxSize": 2072, "numWorkers": 1, "rxMessages": [], "txMessages": [], "policies": [] },
  "appenv": {}
}`;

type Started = { id: string; state: string };

function parse(text: string, what: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} is not valid JSON`);
  }
}

function AddXapp({ admin, onDone }: { admin: boolean; onDone: () => void }) {
  const [desc, setDesc] = useState("");
  const [schema, setSchema] = useState("");
  const [types, setTypes] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = (f: File | undefined) => f && f.text().then(setDesc);
  const onboard = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const body = { descriptor: parse(desc, "config-file.json"), schema: parse(schema, "schema.json"), a1_types: parse(types, "The A1 policy types") };
      const r = await xappApi<{ ok: boolean; why?: string; name?: string; version?: string }>("/onboard", body);
      setMsg(r.ok ? { ok: true, text: `${r.name} ${r.version} is onboarded: install it from the list above.` } : { ok: false, text: r.why ?? "Refused" });
      if (r.ok) { setDesc(""); setSchema(""); setTypes(""); onDone(); }
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHead title="Add an xApp" meta="from its descriptor, the O-RAN SC way" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <span className="t-faint">
          Its descriptor (<span className="t-mono">config-file.json</span>): name, version, image, ports and RMR messages. The image must be on Docker Hub
          under <span className="t-mono">docker.io/adityagairola23</span>. Nothing is installed until you press Install in the list.
        </span>
        <textarea className="t-input t-mono" rows={10} value={desc} placeholder={EXAMPLE} onChange={(e) => setDesc(e.target.value)} aria-label="config-file.json" />
        <label className="t-faint">Or load the file: <input type="file" accept=".json,application/json" onChange={(e) => load(e.target.files?.[0])} /></label>
        <details>
          <summary className="t-faint">Optional: schema.json and the A1 policy types it serves</summary>
          <div className="t-stack" style={{ gap: 8, marginTop: 8 }}>
            <textarea className="t-input t-mono" rows={4} value={schema} placeholder='schema.json, e.g. {"type": "object"}' onChange={(e) => setSchema(e.target.value)} aria-label="schema.json" />
            <textarea className="t-input t-mono" rows={4} value={types} placeholder='A1 policy types: [{"policy_type_id": 20100, "name": "...", "description": "...", "create_schema": {}}]'
              onChange={(e) => setTypes(e.target.value)} aria-label="A1 policy types" />
          </div>
        </details>
        {msg && <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--warn"}`}><span>{msg.text}</span></div>}
        <div>
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy || !desc.trim()} title={admin ? undefined : "Only admins add xApps"} onClick={onboard}>
            {busy ? "Checking…" : "Onboard"}
          </button>
        </div>
      </div>
    </Card>
  );
}

function JobCard({ id }: { id: string }) {
  const j = useXappJob(id);
  const d = j.data;
  return (
    <Card>
      <CardHead title="Job" meta={d ? `${d.flavour} · ${d.state}` : "Reading…"} />
      <div className="t-card__body">
        <RicTerm title={d ? `${d.action} ${d.flavour}` : "…"} state={d?.state === "running" ? "running" : undefined} text={d?.log ?? ""} />
      </div>
    </Card>
  );
}


type Servers = { targets: string[]; selected: string; servers: { name: string; address?: string; host?: boolean }[] };

/** Deploy an xApp: which one, on which server's RIC, Deploy. Remove one that runs. */
function DeployXapp({ admin, agentOn, onJob }: { admin: boolean; agentOn: boolean; onJob: (j: Started, label: string) => void }) {
  const qc = useQueryClient();
  const list = useXappList();
  const srv = useQuery({ queryKey: ["xapp", "targets"], queryFn: () => xappApi<Servers>("/targets"), retry: false, enabled: agentOn, refetchInterval: 30_000 });
  const rows = list.data?.xapps ?? [];
  const free = rows.filter((x) => !x.installed);
  const installed = rows.filter((x) => x.installed);
  // kept in this deploy window (Q154): going back to it shows what was chosen there
  const [pick, setPick] = useDraft("xapp", "");
  const [where, setWhere] = useDraft("where", "");
  const [gone, setGone] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const xapp = free.find((x) => x.name === pick) ?? free[0];
  const target = where || srv.data?.selected || "host";
  const servers = srv.data?.servers ?? [];
  const label = (s: { name: string; address?: string; host?: boolean }) => (s.host ? `${s.address || s.name} (this server)` : s.address || s.name);
  const block = !agentOn ? "The xApp deploy agent is off: turn it on above" : !admin ? "Only admins deploy xApps" : busy ? "Working…" : "";
  const run = async (path: string, body: object, label: string) => {
    setMsg("");
    setBusy(true);
    try {
      const r = await xappApi<Started & { ok?: boolean; why?: string }>(path, body);
      if (r.id) onJob(r, label);
      else if (r.ok === false) setMsg(r.why ?? "Refused");
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
    setSure(false);
    qc.invalidateQueries({ queryKey: ["xapp"] });
    qc.invalidateQueries({ queryKey: ["cluster"] });
  };
  return (
    <Card>
      <CardHead title="Deploy an xApp" meta="one at a time; deploy the next the same way" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {msg && <div className="t-banner t-banner--warn"><span>{msg}</span></div>}
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label className="t-field" style={{ flex: "1 1 220px" }}>
            <span className="t-field__label">xApp</span>
            <select className="t-input" value={xapp?.name ?? ""} disabled={!free.length} onChange={(e) => setPick(e.target.value)}>
              {!free.length && <option value="">{agentOn ? (list.data ? (rows.length ? "every xApp in the catalogue runs" : "no xApp in the catalogue") : "Reading…") : "—"}</option>}
              {free.map((x) => <option key={x.name} value={x.name}>{`${x.title}${x.version ? ` ${x.version}` : ""}`}</option>)}
            </select>
          </label>
          <label className="t-field" style={{ flex: "1 1 220px" }}>
            <span className="t-field__label">Where (the RIC of this server)</span>
            <select className="t-input" value={target} disabled={servers.length < 2} onChange={(e) => setWhere(e.target.value)}>
              {!servers.length && <option value={target}>{agentOn ? "this server" : "—"}</option>}
              {servers.map((s) => <option key={s.name} value={s.name}>{label(s)}</option>)}
            </select>
          </label>
          <button type="button" className="t-btn t-btn--primary" disabled={!!block || !xapp} title={block || undefined}
            onClick={() => xapp && run(`/xapps/${xapp.name}/install`, { target }, `${xapp.title} install`)}>
            {busy ? "Deploying…" : "Deploy"}
          </button>
        </div>
        {xapp && <span className="t-faint">{`${xapp.what} · ${xapp.image}`}</span>}
        {agentOn && list.data && !free.length && (
          <span className="t-faint">{`The catalogue has ${rows.length === 1 ? "one xApp" : `${rows.length} xApps`} and ${rows.length === 1 ? "it runs" : "all run"}. To deploy another xApp, add it from its config-file.json under Advanced below; it then shows in this list.`}</span>
        )}
        {installed.length > 0 && (
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end", borderTop: "1px solid var(--t-line, rgba(127,127,127,.25))", paddingTop: 12 }}>
            <label className="t-field" style={{ flex: "1 1 220px" }}>
              <span className="t-field__label">Remove an xApp</span>
              <select className="t-input" value={gone || installed[0].name} onChange={(e) => { setGone(e.target.value); setSure(false); }}>
                {installed.map((x) => <option key={x.name} value={x.name}>{x.title}</option>)}
              </select>
            </label>
            {sure ? (
              <>
                <button type="button" className="t-btn t-btn--danger" disabled={!!block} onClick={() => run(`/xapps/${gone || installed[0].name}/remove`, { confirm: "remove", target }, `${(installed.find((x) => x.name === (gone || installed[0].name)) ?? installed[0]).title} remove`)}>Yes, remove it</button>
                <button type="button" className="t-btn" onClick={() => setSure(false)}>Keep</button>
              </>
            ) : (
              <button type="button" className="t-btn" disabled={!!block} title={block || undefined} onClick={() => setSure(true)}>Remove</button>
            )}
          </div>
        )}
        <details>
          <summary className="t-faint">Advanced: add your own xApp (its config-file.json)</summary>
          <div style={{ marginTop: 10 }}>
            <AddXapp admin={admin && agentOn} onDone={() => qc.invalidateQueries({ queryKey: ["xapp"] })} />
          </div>
        </details>
      </div>
    </Card>
  );
}

export function XappsPage() {
  const admin = useAuth().user?.role === 1;
  const st = useXappStatus();
  const rv = useRicView();
  // every deploy is a window of its own (Q151/Q154): its choices and its job; the log is read from the agent by the job's id
  const w = useDeployWindows("xapps");
  const jobsQ = useQuery({ queryKey: ["xapp", "jobs"], enabled: !!st.data, retry: false, refetchInterval: 15_000,
    queryFn: () => xappApi<{ jobs?: { id: string; started?: number }[] } | { id: string; started?: number }[]>("/jobs") });
  const jobList = (Array.isArray(jobsQ.data) ? jobsQ.data : jobsQ.data?.jobs) ?? [];
  const newest = [...jobList].sort((a, b) => (b.started ?? 0) - (a.started ?? 0))[0]?.id ?? null;
  const job = w.cur.job ?? (w.isFirst ? newest : null);
  const agentOn = !!st.data;
  // what runs comes from the cluster (the RIC's components in ricxapp), not from the agent: it shows with the agent off
  const xapps = (rv.status?.components ?? []).filter((c) => c.namespace === "ricxapp");
  const running = xapps.filter((c) => c.state === "running");
  const ricComps = (rv.status?.components ?? []).filter((c) => c.namespace === "ricplt");
  const ricUp = ricComps.length > 0;
  const h = (!ricUp ? "none" : ricComps.every((c) => c.state === "running") ? "ok" : "degraded") as "ok" | "degraded" | "none";

  return (
    <>
      <PageHead title="xApps" sub="Apps on the Near-RT RIC: what runs, deploy one more, remove one." actions={ricUp ? <NewDeployButton w={w} /> : undefined} />
      <PlanBanner parts={["XAPP"]} name="xApps" />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="Near-RT RIC" value={rv.pending || rv.error ? "—" : <HealthPill h={h} />} sub={ricUp ? undefined : "Deploy it on TOSSI NRT RIC"}
          bar={h === "ok" ? "leaf" : "navy"} />
        <Stat icon="activity" label="xApps running" value={rv.pending ? "—" : `${running.length} of ${xapps.length}`} sub="read from the cluster" />
        <ServiceSwitch unit="tossi-xapp-deploy" what="the xApp deploy agent" invalidate={["xapp"]}
          stopDetail="Deploying and removing xApps stop until it is started again; running xApps keep running and still show here." />
      </div>
      {!agentOn && !st.isPending && (
        <div className="t-banner t-banner--warn">
          <span>The xApp deploy agent does not answer: what runs still shows below; deploying and removing are off until you turn the agent on (the switch above).</span>
        </div>
      )}

      <Card>
        <CardHead title="xApps running" meta={rv.pending ? "Reading…" : `${running.length} of ${xapps.length} running`} />
        <div className="t-card__body">
          {rv.error ? (
            <span className="t-faint">{`What runs could not be read (neither the RIC agent nor the cluster answered): ${(rv.error as Error).message}`}</span>
          ) : !ricUp && !rv.pending ? (
            <Empty icon="coordinator" title="No Near-RT RIC is running"
              action={<Link href={DEPLOY_HREF} className="t-btn t-btn--primary t-btn--sm">Deploy the Near-RT RIC</Link>}>
              xApps run on the Near-RT RIC: deploy it first.
            </Empty>
          ) : (
            <ComponentsTable components={xapps} />
          )}
        </div>
      </Card>

      {ricUp && <DeployTabs w={w} />}
      {ricUp && <DraftScope w={w}><DeployXapp admin={admin} agentOn={agentOn} onJob={(j, label) => w.setJob(j.id, label)} /></DraftScope>}
      {job ? <JobCard id={job} /> : ricUp && w.list.length > 1 && <span className="t-faint">This deploy has not run yet: its log shows here when it starts.</span>}
    </>
  );
}
