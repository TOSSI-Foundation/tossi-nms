// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// dApps › Deploy: the dApp variant of each RAN stack (<stack>-dapp), by radio. Its dApp settings (which packages the DU
// loads at start and in which mode, the authority grants, the E3 bridge, the container dApps) are saved with the
// stack's other settings, then the stack is checked and deployed like any other (the RAN deploy agent's stack API).
import { type ReactNode, useEffect, useState } from "react";
import { Card, CardHead, Empty, Pill, Seg, stamp } from "@/components/tossi/ui";
import { ConfirmAction, ConfirmBox } from "@/components/tossi/ran/Confirm";
import { Check } from "@/components/tossi/ran/ops/shared";
import { Components, Configs as StackConfigs, CoreLink, JobLog, Term, type Comp, type Job } from "@/components/tossi/ran/tabs/RanStacks";
import { RunningStacks, ranStacks } from "@/components/tossi/ran/RanActivity";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { RanServerPick } from "@/components/tossi/deploy/RanServerPick";
import { CatalogGate, useCatalog } from "./Catalog";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, useDraft, type DeployWindows } from "@/components/tossi/deploy/windows";
import { type Pkg, GRANTS, dappsText, parseDapps } from "./data";

type Stack = { name: string; group: string; desc: string; radio?: string; dapp?: boolean; variant_of?: string; error?: string | null; deployed?: boolean };
type Configs = { settings?: Record<string, string> };
type Radio = "rfsim" | "sdr" | "commercial";
const RADIOS: { value: Radio; label: string }[] = [
  { value: "rfsim", label: "rfsim" },
  { value: "sdr", label: "SDR" },
  { value: "commercial", label: "C-RADIO" },
];
// the backend gives each stack its radio; an older one only names it
const radioOf = (s: Stack): Radio =>
  (s.radio as Radio) ?? (/7\.?2|split72|liteon|o-ru|commercial/i.test(`${s.name} ${s.desc}`) ? "commercial" : /rfsim|simulat/i.test(`${s.name} ${s.desc}`) ? "rfsim" : "sdr");

// every deploy is a window (Q153/Q154, operator 2026-11-30): its radio and stack kept; the stack's settings are kept by the
// RAN deploy agent, its log is the stack's own job there, so every window shows its log again after a page change
export function Deploy() {
  const w = useDeployWindows("dapps");
  return (
    <DraftScope w={w}>
      <DeployWindow w={w} />
    </DraftScope>
  );
}

function DeployWindow({ w }: { w: DeployWindows }) {
  const { admin, why } = useRanAdmin();
  const cat = useCatalog();
  const stacks = useRanPoll<{ stacks: Stack[] }>("/api/deploy/stacks", 10000);
  const jobs = useRanPoll<Job[]>("/api/deploy/jobs?limit=30", 3000);
  const mine = (stacks.data?.stacks ?? []).filter((s) => s.dapp);
  const [radio, setRadio] = useDraft<Radio>("radio", "rfsim");
  const [pick, setPick] = useDraft("pick", "");
  const [err, setErr] = useState("");
  const [ver, setVer] = useState(0);   // bumped when either editor saves: the other reads the settings again
  const shown = mine.filter((s) => radioOf(s) === radio);
  // nothing picked: the stack that is deployed, not merely the first (live 2026-11-27: the page opened on rfsim-gnb-dapp,
  // and Stop removed it instead of the split72-gnb-dapp just deployed)
  const stack = shown.find((s) => s.name === pick) ?? shown.find((s) => s.deployed) ?? shown[0];
  const job = (jobs.data ?? []).find((j) => j.stack === stack?.name);

  if (!cat.data?.supported) return <Card><CatalogGate q={cat} /></Card>;
  return (
    <>
      {/* where every stack below is checked and deployed: the RAN deploy agent's selected server */}
      <RanServerPick />
      <Card bar="teal">
        <CardHead title="dApp stacks" actions={<NewDeployButton w={w} />} />
        <DeployTabs w={w} labelOf={(x) => (x.draft?.pick as string) || (x.id === w.cur.id ? stack?.name : undefined)} />
        <RunningStacks admin={admin} why={why} onJob={() => { jobs.refetch(); stacks.refetch(); }} />
        <div className="t-ai-bar">
          <Seg options={RADIOS} value={radio} onChange={(r) => { setRadio(r); setPick(""); }} label="Radio"
            counts={Object.fromEntries(RADIOS.map((r) => [r.value, mine.filter((s) => radioOf(s) === r.value).length]))} />
          {shown.length > 1 && (
            <select className="t-input" value={stack?.name ?? ""} onChange={(e) => setPick(e.target.value)} aria-label="Stack">
              {shown.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
            </select>
          )}
        </div>
        {stacks.error && !stacks.data ? (
          <Empty icon="info" title="The RAN deploy agent is not answering">{stacks.error.message}</Empty>
        ) : !stack ? (
          <Empty icon="play" title={stacks.data ? `No ${RADIOS.find((r) => r.value === radio)?.label} dApp stacks` : "Reading the stacks"} />
        ) : (
          <>
            <div className="t-ai-bar">
              <b>{stack.name}</b>
              {/* what is happening now, at the top (operator 2026-11-27: "can't see it started or not") */}
              {job?.state === "running" ? <Pill tone="info">{job.action === "stop" ? "stopping…" : "deploying…"} live log below</Pill>
                : job && job.state === "failed" && (job.ended ?? 0) > Date.now() / 1000 - 3600 ? <Pill tone="danger">last {job.action} failed: see the log below</Pill>
                : stack.deployed ? <Pill tone="ok">deployed</Pill> : null}
            </div>
            {radioOf(stack) === "rfsim" && (
              <div className="t-ai-bar t-faint">
                UEs: <a href="/ran/uesim">TOSSI RAN › UE simulator</a> (an rfsim stack starts none)
                {!(stacks.data?.stacks ?? []).some((x) => x.name === "ue-sim" && x.deployed) && (
                  <ConfirmAction label="Start the UE simulator" disabled={!admin || !stack.deployed} title={!stack.deployed ? "Deploy this stack first" : why || undefined}
                    question="Start the UE simulator?" detail="Its OAI nrUE pods attach to this rfsim gNB, with the UE simulator's saved settings." yes="Start it" danger={false}
                    onConfirm={() => ranApi("/api/deploy/stacks/ue-sim/all", { method: "POST", json: {} }).then(() => { jobs.refetch(); stacks.refetch(); }).catch((e: Error) => setErr(e.message))} />
                )}
              </div>
            )}
            <ErrLine text={stack.error ?? err} />
            {/* which core this stack's gNB serves, as on the TOSSI RAN page (operator 2026-11-27: "I don't have any option
                of which core to connect to in our dApps page"): the same box, the same saved choice */}
            <div className="t-dapps-core">
              <CoreLink stack={stack as never} admin={admin} why={why} onReady={() => setVer((n) => n + 1)} />
            </div>
            <Settings key={`${stack.name}-${ver}`} stack={stack} others={ranStacks(stacks.data?.stacks ?? []).map((s) => s.name).filter((n) => n !== stack.name)} pkgs={cat.data.packages} containers={cat.data.containers.map((c) => c.id)} admin={admin} why={why}
              onJob={() => jobs.refetch()} onSaved={() => setVer((n) => n + 1)} setErr={setErr} running={job?.state === "running"} />
          </>
        )}
      </Card>
      <Card bar="steel" style={{ marginTop: 16 }}>
        <CardHead title="Job log" meta={job ? <span className="t-faint">{job.action} · {job.stack} · {stamp(job.started * 1000)}</span> : undefined} />
        <div className="t-card__body">
          <JobLog job={job} admin={admin} why={why}
            onCancel={(id) => ranApi(`/api/deploy/jobs/${id}/cancel`, { method: "POST", json: {} }).then(() => jobs.refetch()).catch((e: Error) => setErr(e.message))} />
        </div>
      </Card>
      {stack && (
        <Card bar="steel" style={{ marginTop: 16 }}>
          <CardHead title="Configs" meta={<span className="t-faint">its knobs, helm values and config files; saved here, applied at the next deploy</span>} />
          <div className="t-card__body">
            <details className="t-dapp-yaml">
              <summary>Show the dApp config the DU starts with</summary>
              <DappYaml key={`y-${stack.name}-${ver}`} name={stack.name} />
            </details>
            <StackConfigs lean key={`${stack.name}-${ver}`} stack={stack.name} onSaved={() => { setVer((n) => n + 1); stacks.refetch(); }} admin={admin} why={why} />
          </div>
        </Card>
      )}
      {/* straight from the stack's status, not its "deployed" flag (the stack list polls every 10 s) */}
      {stack && <StackComponents key={stack.name} name={stack.name} />}
      {stack && radio === "rfsim" && <StackComponents name="ue-sim" title="UEs (UE simulator)" />}
    </>
  );
}

/** A labelled group of controls: a Field is a <label>, which would pass a click on its words to the first control. */
export function Group({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="t-field" role="group" aria-label={label}>
      <span className="t-field__label">{label}</span>
      <div style={{ width: "100%" }}>{children}</div>
      {hint && <span className="t-field__hint">{hint}</span>}
    </div>
  );
}

const usable = (p: Pkg) => p.status !== "invalid" && p.status !== "checking";
/** Class A needs the GPU receiver path, not ported to this TOSSI-RAN: the agent blocks a deploy that loads one */
const loadable = (p: Pkg) => p.class !== "A";

function Settings({ stack, others, pkgs, containers, admin, why, onJob, onSaved, setErr, running }: {
  stack: Stack; others: string[]; pkgs: Pkg[]; containers: string[]; admin: boolean; why: string; onJob: () => void; onSaved: () => void; setErr: (s: string) => void;
  running?: boolean;
}) {
  const [saved, setSaved] = useState<Record<string, string> | null>(null);
  const [dapps, setDapps] = useState(parseDapps("ref:ref_scheduler_cpu"));
  const [mode, setMode] = useState("evaluation");
  const [allow, setAllow] = useState<Set<string>>(new Set(GRANTS));
  const [bridge, setBridge] = useState("on");
  const [ctrs, setCtrs] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    ranApi<Configs>(`/api/deploy/stacks/${stack.name}/configs`)
      .then((c) => {
        const s = c.settings ?? {};
        setSaved(s);
        if (s.DAPPS) setDapps(parseDapps(s.DAPPS));
        if (s.DAPP_MODE) setMode(s.DAPP_MODE);
        if (s.DAPP_ALLOW) setAllow(new Set(s.DAPP_ALLOW.split(",").filter(Boolean)));
        if (s.DAPP_BRIDGE) setBridge(s.DAPP_BRIDGE);
        setCtrs(new Set((s.DAPP_CONTAINERS ?? "").split(",").filter(Boolean)));
      })
      .catch((e: Error) => setErr(`${stack.name} settings: ${e.message}`));
  }, [stack.name, setErr]);

  const next = {
    DAPPS: dappsText(new Map(Array.from(dapps).filter(([id]) => !pkgs.some((p) => p.id === id && !loadable(p))))),
    DAPP_MODE: mode,
    DAPP_ALLOW: GRANTS.filter((g) => allow.has(g)).join(","),
    DAPP_BRIDGE: bridge,
    DAPP_CONTAINERS: Array.from(ctrs).join(","),
  };
  const changed = !!saved && (Object.keys(next) as (keyof typeof next)[]).some((k) => (saved[k] ?? "") !== next[k] && !(k === "DAPP_ALLOW" && mode !== "authority"));
  const uploadedLive = mode === "authority" && pkgs.some((p) => p.source === "uploaded" && dapps.get(p.id) === "active");

  const save = async () => {
    // the settings as they are now: the Configs card below may have saved others since this one read them
    const cur = (await ranApi<Configs>(`/api/deploy/stacks/${stack.name}/configs`)).settings ?? saved ?? {};
    const c = await ranApi<Configs>(`/api/deploy/stacks/${stack.name}/settings`, {
      method: "PUT",
      json: { settings: { ...cur, ...next, ...(mode === "authority" ? {} : { DAPP_ALLOW: saved?.DAPP_ALLOW ?? "" }) } },
    });
    setSaved(c.settings ?? { ...(saved ?? {}), ...next });
    onSaved();
  };
  const run = async (action: "all" | "stop") => {
    setErr("");
    setNote("");
    setBusy(true);
    try {
      if (action === "all" && changed) await save();
      await ranApi(`/api/deploy/stacks/${stack.name}/${action}`, { method: "POST", json: {} });
      onJob();
    } catch (e) {
      setErr(`${action === "all" ? "Deploy" : "Stop"}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setAsk(false);
    }
  };
  const flip = <T,>(s: Set<T>, x: T) => (s.delete(x) ? new Set(s) : new Set(s.add(x)));

  return (
    <>
      <div className="t-ai-form">
        <Group label="dApps the DU loads">
          <table className="t-table" style={{ width: "100%" }}>
            <tbody>
              {pkgs.filter(usable).map((p) => {
                const on = loadable(p) && dapps.has(p.id);
                return (
                  <tr key={p.id}>
                    <td style={{ width: 28 }}>
                      <input type="checkbox" aria-label={p.stem} checked={on} disabled={!admin || !loadable(p)}
                        onChange={() => setDapps((m) => { const n = new Map(m); if (on) n.delete(p.id); else n.set(p.id, "active"); return n; })} />
                    </td>
                    <td>{p.stem} <span className="t-faint">· class {p.class} · {p.placements.join(", ").replace(/_/g, "-")} · {loadable(p) ? p.status : "not supported here (GPU receiver path not ported)"}</span></td>
                    <td style={{ textAlign: "right" }}>
                      {on && (
                        <Seg options={[{ value: "active", label: "Active" }, { value: "shadow", label: "Shadow" }]} value={dapps.get(p.id)!} label={`${p.stem} mode`}
                          onChange={(v) => admin && setDapps((m) => new Map(m).set(p.id, v as "active" | "shadow"))} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Group>
        <Group label="dApp mode">
          <Seg options={[{ value: "evaluation", label: "Evaluation" }, { value: "authority", label: "Authority" }]} value={mode} onChange={(v) => admin && setMode(v)} label="dApp mode" />
        </Group>
        {mode === "authority" && (
          <Group label="Authority grants">
            <div className="t-row" style={{ flexWrap: "wrap", gap: 12 }}>
              {GRANTS.map((g) => <Check key={g} checked={allow.has(g)} onChange={() => admin && setAllow((s) => flip(s, g))}>{g.replace(/_/g, " ")}</Check>)}
            </div>
          </Group>
        )}
        {uploadedLive && <div className="t-ran-warn">An uploaded dApp runs active with authority: a crash in an in-process dApp takes the DU down.</div>}
        <Group label="E3 bridge">
          <Seg options={[{ value: "on", label: "On" }, { value: "off", label: "Off" }]} value={bridge} onChange={(v) => admin && setBridge(v)} label="E3 bridge" />
        </Group>
        <Group label="Container dApps" hint={containers.length ? undefined : "none registered"}>
          <div className="t-row" style={{ flexWrap: "wrap", gap: 12 }}>
            {containers.map((c) => <Check key={c} checked={ctrs.has(c)} onChange={() => admin && setCtrs((s) => flip(s, c))}>{c.replace(/^c:/, "")}</Check>)}
          </div>
        </Group>
        {note && <div role="status">{note}</div>}
        {ask && (
          <ConfirmBox
            question={`${changed ? "Save and deploy" : "Deploy"} ${stack.name}?`}
            detail={<>{others.length > 0 && (
              <div className="t-ran-err" style={{ marginBottom: 8 }}>
                {others.join(", ")} {others.length === 1 ? "is" : "are"} running on this server: two RAN stacks collide (ports, the core, the radio). Stop {others.length === 1 ? "it" : "them"} first (Running now, above).
              </div>
            )}The DU restarts with these dApps.<pre className="t-mono t-faint" style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%" }}>{Object.entries(next).filter(([k]) => k !== "DAPP_ALLOW" || mode === "authority").map(([k, v]) => `${k}=${v}`).join("\n")}</pre></>}
            yes={changed ? "Yes, save and deploy" : "Yes, deploy"} danger={false} busy={busy}
            onCancel={() => setAsk(false)} onYes={() => run("all")} />
        )}
      </div>
      <div className="t-ai-foot">
        <span className="t-faint">{saved ? (changed ? "Not saved yet" : "Saved") : "Reading the stack's settings…"}</span>
        <span className="t-ai-actions">
          <button type="button" className="t-btn" disabled={!admin || busy || running || !changed || !dapps.size} title={why || (!dapps.size ? "Select at least one dApp" : "")}
            onClick={() => { setErr(""); setBusy(true); save().then(() => setNote("Saved: it applies at the next deploy.")).catch((e: Error) => setErr(`Save: ${e.message}`)).finally(() => setBusy(false)); }}>
            Save
          </button>
          {/* only a stack that runs can be stopped (operator 2026-12-06: Stop stayed after its stop job had ended) */}
          {stack.deployed && (<ConfirmAction label={`Stop ${stack.name}`} className="t-btn t-btn--stop" disabled={!admin || busy || running} title={running ? "A job is running: wait for it (live log below)" : why || undefined}
            question={`Stop ${stack.name}?`} detail={`This removes ${stack.name} (its gNB and dApps) from its server: its cells go off the air and every UE on them drops. Other stacks keep running.`} yes="Yes, stop it" onConfirm={() => run("stop")} />)}
          {!ask && (
            <button type="button" className="t-btn t-btn--primary" disabled={!admin || busy || running || !saved || !dapps.size || !!stack.error}
              title={running ? "A job is running: wait for it (live log below)" : why} onClick={() => setAsk(true)}>
              {running ? "Deploying…" : "Deploy"}
            </button>
          )}
        </span>
      </div>
    </>
  );
}

/** The deployed stack's pods and containers (the DU or gNB, the E3 bridge, container dApps, the catalog's copy step),
 *  each with its log: the deploy agent's components, as Deploy > TOSSI RAN shows them. */
/** The dApp values the agent renders for this stack (its check, run now): the chart's dapp block and the DU's dapp:
 *  config overlay, read-only. They follow from the settings above. */
function DappYaml({ name }: { name: string }) {
  const q = useRanPoll<{ dapp_yaml?: string; verdict?: string }>(`/api/deploy/stacks/${name}/report?fresh=1`, 0);
  return (
    <div style={{ marginBottom: 16 }}>
      <Term title="dApp config the DU starts with (rendered from the settings above)"
        text={q.data?.dapp_yaml ?? (q.isError ? `Could not be read: ${q.error?.message}` : q.data ? "The check did not get as far as the dApp values." : "Checking…")} />
    </div>
  );
}

function StackComponents({ name, title = "Components" }: { name: string; title?: string }) {
  const q = useRanPoll<{ components: Comp[] }>(`/api/deploy/stacks/${name}/status`, 5000);
  if (!q.isError && !q.data?.components?.length) return null;   // not running
  return (
    <Card bar="steel" style={{ marginTop: 16 }}>
      <CardHead title={title} />
      <div className="t-card__body">
        <Components stack={name} comps={q.data?.components} failed={q.isError} />
      </div>
    </Card>
  );
}
