"use client";

// INTELLIGENT RAN APPS › xApps (operator 2026-11-28/29): the xApps of the Near-RT RIC through their own deploy agent
// (tossi-xapp-deploy): any xApp from its descriptor (config-file.json, the O-RAN SC way) or from the catalog — install,
// remove, settings and state of each, the gNBs the RIC sees over E2. No A1 policy editor (operator 2026-11-29).
import Link from "next/link";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Empty, PageHead, Pill, Stat } from "@/components/tossi/ui";
import { HealthPill, RicTerm } from "@/components/tossi/ric/common";
import { DEPLOY_HREF } from "@/components/tossi/ric/RicParts";
import { RicE2Nodes } from "@/components/tossi/ric/RicE2";
import { XappSettings } from "@/components/tossi/ric/RicA1";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { useAuth } from "@/utils/auth";
import { xappApi, useXappJob, useXappList, useXappStatus, type XappRow } from "@/utils/xapp/api";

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

function XappList({ admin, rows, onJob }: { admin: boolean; rows: XappRow[]; onJob: (j: Started) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  const [sure, setSure] = useState("");
  const [open, setOpen] = useState("");
  const [err, setErr] = useState("");
  const act = (name: string, what: "install" | "remove" | "forget") => {
    setErr("");
    setBusy(name);
    xappApi<Started & { ok?: boolean; why?: string }>(`/xapps/${name}/${what}`, what === "install" ? {} : { confirm: what })
      .then((r) => {
        if (r.id) onJob(r);
        else if (r.ok === false) setErr(r.why ?? "Refused");
        qc.invalidateQueries({ queryKey: ["xapp"] });
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => { setBusy(""); setSure(""); });
  };
  return (
    <Card className="t-boxcard">
      <CardHead title="xApps" meta={`${rows.filter((x) => x.installed).length} of ${rows.length} installed`} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
        {rows.length === 0 && <span className="t-faint">No xApp yet: add one below.</span>}
        {rows.map((x) => {
          const running = x.pods > 0 && x.ready === x.pods;
          return (
            <div key={x.name} className="t-stack" style={{ gap: 4 }}>
              <div className="t-row" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <span>
                  <b>{x.title}</b>{" "}
                  {x.onboarded && <Pill tone="info" dot={false}>{`onboarded · ${x.version}`}</Pill>}{" "}
                  {x.installed && <Pill tone={running ? "ok" : "warn"} dot={false}>{running ? "running" : `${x.ready} of ${x.pods} ready`}</Pill>}
                </span>
                <span className="t-row" style={{ gap: 6 }}>
                  {sure ? (
                    sure === x.name ? (
                      <>
                        <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={!!busy} onClick={() => act(x.name, x.installed ? "remove" : "forget")}>
                          {x.installed ? "Remove it" : "Forget it"}
                        </button>
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setSure("")}>Keep</button>
                      </>
                    ) : null
                  ) : !x.installed ? (
                    <>
                      <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || !!busy} onClick={() => act(x.name, "install")}>
                        {busy === x.name ? "Installing…" : "Install"}
                      </button>
                      {x.onboarded && <button type="button" className="t-btn t-btn--sm" disabled={!admin || !!busy} onClick={() => setSure(x.name)}>Forget</button>}
                    </>
                  ) : (
                    <>
                      {!x.onboarded && (
                        <button type="button" className="t-btn t-btn--sm" aria-expanded={open === x.name} onClick={() => setOpen(open === x.name ? "" : x.name)}>Settings</button>
                      )}
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin || !!busy} onClick={() => setSure(x.name)}>Remove</button>
                    </>
                  )}
                </span>
              </div>
              <div className="t-faint">{x.what}</div>
              <div className="t-faint t-mono">{x.image}{x.a1_types.length ? ` · A1 policy type ${x.a1_types.join(", ")}` : ""}</div>
              {x.installed && open === x.name && !x.onboarded && <XappSettings name={x.name} />}
            </div>
          );
        })}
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

export function XappsPage() {
  const admin = useAuth().user?.role === 1;
  const qc = useQueryClient();
  const st = useXappStatus();
  const list = useXappList();
  const [job, setJob] = useState<string | null>(null);
  const ric = st.data?.ric;
  const ricUp = !!ric?.installed && ["healthy", "degraded", "partial"].includes(ric.phase);
  const rows = list.data?.xapps ?? [];
  const installed = rows.filter((x) => x.installed);
  const running = installed.filter((x) => x.pods > 0 && x.ready === x.pods);
  const h = (ric?.phase === "healthy" ? "ok" : ric?.phase === "degraded" || ric?.phase === "partial" ? "degraded" : ric?.installed ? "failing" : "none") as
    "ok" | "degraded" | "failing" | "none";

  return (
    <>
      <PageHead title="xApps" sub="Apps on the Near-RT RIC: add any xApp from its descriptor, install, settings and state of each, and the gNBs they see over E2." />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="Near-RT RIC" value={st.data ? <HealthPill h={h} /> : "—"} sub={!ricUp ? "Deploy it on TOSSI NRT RIC" : ric?.release ? `Release ${ric.release}` : undefined}
          bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="bolt" label="Installed" value={list.data?.ok ? `${installed.length} of ${rows.length}` : "—"} sub="xApps known to the agent" />
        <Stat icon="activity" label="Running" value={list.data?.ok ? `${running.length} of ${installed.length}` : "—"} sub="installed xApps ready" />
        <ServiceSwitch unit="tossi-xapp-deploy" what="the xApp deploy agent" invalidate={["xapp"]}
          stopDetail="Adding, installing and removing xApps stop until it is started again; installed xApps keep running." />
      </div>

      {st.isError ? (
        <div className="t-banner t-banner--down"><span>{(st.error as Error).message}</span></div>
      ) : !st.data ? (
        <div className="t-faint">Reading…</div>
      ) : !ricUp ? (
        <Card>
          <CardHead title="xApps" />
          <Empty icon="coordinator" title="No Near-RT RIC is running"
            action={<Link href={DEPLOY_HREF} className="t-btn t-btn--primary t-btn--sm">Deploy the Near-RT RIC</Link>}>
            xApps run on the Near-RT RIC: deploy it first, then add and install them here.
          </Empty>
        </Card>
      ) : (
        <>
          {list.isError && <div className="t-banner t-banner--warn"><span>{(list.error as Error).message}</span></div>}
          <XappList admin={admin} rows={rows} onJob={(j) => setJob(j.id)} />
          {job && <JobCard id={job} />}
          <AddXapp admin={admin} onDone={() => qc.invalidateQueries({ queryKey: ["xapp"] })} />
          <RicE2Nodes />
        </>
      )}
    </>
  );
}
