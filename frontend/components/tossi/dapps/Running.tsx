// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// dApps › Running and Live: what runs on each dApp DU now (ran-live asks each pod's ocudu-dappctl): its instances, health,
// incidents, an instance's counters and its live config, changed at once by an admin or through the RAN layers agent
// (its change log, measured, undone if worse); and Live, the DU's E3 streams and latest UL spectrum through its e3bridge.
import { useEffect, useRef, useState } from "react";
import { Card, CardHead, Empty, Field, Kv, Pill, Seg } from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmAction, ConfirmBox } from "@/components/tossi/ran/Confirm";
import { Check } from "@/components/tossi/ran/ops/shared";
import { ONE } from "@/components/tossi/ran/charts";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { Term } from "@/components/tossi/ran/tabs/RanStacks";
import { ranApi, useRanPoll, useRanRefresh } from "@/utils/ran/api";
import {
  type ActionReply, type DappConfig, type Du, type Incident, type Instance, type Live as LiveT, type Metrics, type SchemaKey,
  BUDGET_NS, STATE_TONE, classB, du as duQ, rates,
  type Sensing,
} from "./data";
import { Group } from "./Deploy";
import { useAgents } from "@/utils/agents/hooks";
import { agentsPost } from "@/utils/agents/live";

const useDus = () => useRanPoll<{ dus: Du[] }>("/api/dapps/state", 3000);
/** a number the bridge may leave out (null) or not have yet */
const n1 = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const fmt = (v: number, d = 1) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : v.toFixed(d));

/** One action on a DU: ran-live answers {ok: false, error} when ocudu-dappctl refuses it. */
async function act(d: Du, body: Record<string, unknown>) {
  const r = await ranApi<ActionReply>("/api/dapps/action", { method: "POST", json: { pod: d.pod, ns: d.ns, ...body } });
  if (!r.ok) throw new Error(r.error || "refused");
  return r;
}

function DuPick({ dus, value, onChange }: { dus: Du[]; value?: Du; onChange: (k: string) => void }) {
  if (dus.length < 2) return null;
  return (
    <select className="t-input" value={value ? `${value.ns}/${value.pod}` : ""} onChange={(e) => onChange(e.target.value)} aria-label="DU">
      {dus.map((d) => <option key={`${d.ns}/${d.pod}`} value={`${d.ns}/${d.pod}`}>{d.stack ?? d.release} · {d.pod} ({d.ns})</option>)}
    </select>
  );
}
function useDuPick(dus: Du[]) {
  const [k, setK] = useState("");
  return [dus.find((d) => `${d.ns}/${d.pod}` === k) ?? dus[0], setK] as const;
}
function NoDus({ q }: { q: ReturnType<typeof useDus> }) {
  if (q.error && !q.data) return <Empty icon="info" title="The live RAN backend has no dApps">{q.error.message}. Run a ran-live build that has /api/dapps.</Empty>;
  if (!q.data) return <Empty icon="spinner" title="Looking for dApp DUs" />;
  return <Empty icon="cpu" title="No dApp DU is running">Deploy a dApp stack (the Deploy tab): its DU pod carries tossi.org/dapp=true and shows here.</Empty>;
}

export function Running() {
  const { admin, why } = useRanAdmin();
  const q = useDus();
  const dus = q.data?.dus ?? [];
  const [d, setD] = useDuPick(dus);
  const [inst, setInst] = useState("");
  if (!d) return <Card><NoDus q={q} /></Card>;
  const sel = d.instances.find((i) => i.instance === inst) ?? d.instances[0];
  const health = Object.entries(d.health ?? {});
  const breaker = health.filter(([k]) => /breaker/.test(k));
  return (
    <>
      <Card bar="teal">
        <CardHead
          title={<span>{d.stack ?? d.release} <span className="t-faint t-mono">{d.pod}</span></span>}
          meta={<span className="t-faint">{d.ns} · {d.node} · {d.container}{d.bridge ? " · E3 bridge" : " · no E3 bridge"}</span>}
          actions={<DuPick dus={dus} value={d} onChange={(k) => { setD(k); setInst(""); }} />}
        />
        <div className="t-ai-form">
          <div className="t-row" style={{ flexWrap: "wrap", gap: 8 }}>
            <Pill tone={d.ready ? "ok" : "warn"}>{d.ready ? "ready" : "not ready"}</Pill>
            {breaker.map(([k, v]) => <Pill key={k} tone={v === 0 || v === "closed" ? "ok" : "danger"}>{k.replace(/_/g, " ")}: {String(v)}</Pill>)}
            <span className="t-faint">{health.filter(([k]) => !/breaker/.test(k)).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}</span>
          </div>
          <ErrLine text={d.error ?? ""} />
        </div>
        <Scroll>
          <table className="t-table">
            <thead>
              <tr><th>Instance</th><th>State</th><th>Placement</th><th style={{ textAlign: "right" }}>Generation</th><th>Binding</th><th>Last incident</th></tr>
            </thead>
            <tbody>
              {d.instances.map((i) => (
                <tr key={i.instance} className="t-ai-row" onClick={() => setInst(i.instance)} aria-selected={i === sel}
                  style={i === sel ? { background: "var(--surface-muted)" } : undefined}>
                  <td>{i.name} <span className="t-faint t-mono">{i.instance}</span></td>
                  <td><Pill tone={STATE_TONE[i.state] ?? "idle"}>{i.state}</Pill></td>
                  <td>{i.placement} <span className="t-faint">· {i.backend}</span></td>
                  <td style={{ textAlign: "right" }} className="t-mono">{i.generation}</td>
                  <td>{i.binding}</td>
                  <td>{i.last_incident ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      </Card>
      {sel && (
        <div className="t-ai-sim" style={{ marginTop: 16 }}>
          <InstanceCard key={`${d.pod}/${sel.instance}`} d={d} i={sel} admin={admin} why={why} />
          <ConfigCard key={`cfg-${d.pod}/${sel.instance}`} d={d} i={sel} admin={admin} why={why} />
        </div>
      )}
      <Incidents key={`inc-${d.pod}`} d={d} admin={admin} why={why} />
      <Dappctl key={`ctl-${d.pod}`} d={d} />
    </>
  );
}

/** An instance's counters, rates from the last two samples (3 s apart), and its lifecycle. */
function InstanceCard({ d, i, admin, why }: { d: Du; i: Instance; admin: boolean; why: string }) {
  const refresh = useRanRefresh();
  const q = useRanPoll<Metrics>(`/api/dapps/metrics?${duQ(d)}&instance=${encodeURIComponent(i.instance)}`, 3000);
  const prev = useRef<Metrics | null>(null);
  const [pair, setPair] = useState<[Metrics | null, Metrics] | null>(null);
  useEffect(() => {
    const m = q.data;
    if (!m || m === pair?.[1]) return;
    setPair([prev.current && prev.current.at < m.at ? prev.current : null, m]);
    prev.current = m;
  }, [q.data, pair]);
  const [ask, setAsk] = useState<string | null>(null);
  const [dry, setDry] = useState(false);
  const [out, setOut] = useState("");

  const m = pair?.[1].metrics ?? {};
  const r = pair?.[0] ? rates(pair[0], pair[1]) : {};
  const isB = "class_b.policy.invocations" in m;
  const b = pair && isB ? classB(pair[0], pair[1]) : null;
  const cRate = r["class_c.route.publications"];
  return (
    <Card bar="sea">
      <CardHead title={i.name} meta={<span className="t-faint">counters every 3 s</span>} />
      <div className="t-ai-form">
        {q.error && !q.data ? (
          <ErrLine text={`Metrics: ${q.error.message}`} />
        ) : !pair ? (
          <span className="t-faint">Reading its counters…</span>
        ) : b ? (
          <Kv rows={[
            ["Calls", b.perSec == null ? "—" : `${fmt(b.perSec, 0)} /s`],
            ["Accepted", b.acceptedShare == null ? "—" : `${(100 * b.acceptedShare).toFixed(2)} % of calls (${(m["class_b.policy.accepted"] ?? 0).toLocaleString()} of ${m["class_b.policy.invocations"].toLocaleString()})`],
            ["Fallbacks", `${b.fallbacks.toLocaleString()}${r["class_b.policy.fallbacks"] ? ` (${fmt(r["class_b.policy.fallbacks"])} /s)` : ""}`],
            ["Deadline misses", b.misses.toLocaleString()],
            ["dApp time", b.nsPerCall == null ? "—" : (
              <span>
                {(b.nsPerCall / 1000).toFixed(2)} µs per call <span className="t-faint">· {((100 * b.nsPerCall) / BUDGET_NS).toFixed(1)} % of the {BUDGET_NS / 1000} µs budget</span>
              </span>
            )],
          ]} />
        ) : (
          <Kv rows={[
            ...(cRate != null ? [["Published", `${fmt(cRate)} /s`] as [string, string]] : []),
            ...Object.entries(m).map(([k, v]) => [k, `${v.toLocaleString()}${r[k] ? ` (${fmt(r[k])} /s)` : ""}`] as [string, string]),
          ]} />
        )}
        {b && (
          <details>
            <summary className="t-faint">Every counter</summary>
            <Kv rows={Object.entries(m).map(([k, v]) => [k, v.toLocaleString()])} />
          </details>
        )}
        {out && <pre className="t-mono t-faint" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{out}</pre>}
        {ask && (
          <ConfirmBox
            question={`${ask[0].toUpperCase()}${ask.slice(1)} ${i.name}${dry ? " (dry run)" : ""}?`}
            detail={ask === "unload" ? "It leaves the DU until the next deploy; the conventional path takes its place." : ask === "deactivate" ? "The conventional path takes over at once." : ask === "shadow" ? "It keeps running and is counted, but nothing it returns is used." : "Its results are used from the next slot."}
            yes={`Yes, ${ask}`} danger={ask === "unload" || ask === "deactivate"}
            onCancel={() => setAsk(null)}
            onYes={async () => {
              const res = await act(d, { op: "lifecycle", instance: i.instance, action: ask, dry_run: dry });
              setOut(res.output ?? res.status ?? "");
              setAsk(null);
              refresh();
            }} />
        )}
      </div>
      <div className="t-ai-foot">
        <Check checked={dry} onChange={setDry}>Dry run</Check>
        <span className="t-ai-actions">
          {["activate", "shadow", "deactivate", "unload"].map((a) => (
            <button key={a} type="button" className={`t-btn t-btn--sm${a === "unload" ? " t-btn--ghost t-btn--danger" : ""}`} disabled={!admin || !!ask || (a === "activate" && i.state === "active") || (a === "shadow" && i.state === "shadow")}
              title={why} onClick={() => setAsk(a)}>{a[0].toUpperCase() + a.slice(1)}</button>
          ))}
        </span>
      </div>
    </Card>
  );
}

// ocudu-dappctl's config schema kinds (ran-live passes them on): bool, i64, u64, f64, str, hex
const kindOf = (k: SchemaKey): "int" | "float" | "bool" | "str" =>
  k.kind === "i64" || k.kind === "u64" || k.kind === "int" ? "int" : k.kind === "f64" || k.kind === "float" ? "float" : k.kind === "bool" ? "bool" : "str";
const shown = (v: unknown) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
function typed(k: SchemaKey, v: string): unknown {
  if (kindOf(k) === "bool") return v === "true";
  if (kindOf(k) === "int" || kindOf(k) === "float") return Number(v);
  return v;
}
function badOf(k: SchemaKey, v: string): string {
  if (kindOf(k) !== "int" && kindOf(k) !== "float") return "";
  const n = Number(v);
  if (!v.trim() || !Number.isFinite(n)) return `${k.key} must be a number`;
  if (kindOf(k) === "int" && !Number.isInteger(n)) return `${k.key} must be a whole number`;
  if (k.minimum != null && n < k.minimum) return `${k.key} is at least ${k.minimum}`;
  if (k.maximum != null && n > k.maximum) return `${k.key} is at most ${k.maximum}`;
  return "";
}
const KPIS = ["cell_dl_mbps", "cell_ul_mbps", "cell_dl_bler", "cell_ul_bler"];

/** The instance's config from its schema: typed inputs, applied at a slot boundary by an admin, or applied by the RAN
 *  layers agent watching this DU (rl-dapp-config: in its change log, measured, undone when the KPI goes the wrong way). */
function ConfigCard({ d, i, admin, why }: { d: Du; i: Instance; admin: boolean; why: string }) {
  // the RAN layers agent that watches this DU, and the DU by the name it knows (the pod's Deployment: "<du>-<hash>-<id>")
  const viaAgent = (useAgents().data?.agents ?? [])
    .filter((a) => a.id.startsWith("ran-layers-agent"))
    .flatMap((a) => (a.instances ?? []).filter((x) => d.pod.startsWith(`${x}-`)).map((du) => ({ agent: a.id, du })))[0];
  const q = useRanPoll<DappConfig>(`/api/dapps/config?${duQ(d)}&instance=${encodeURIComponent(i.instance)}`, 10000);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [dry, setDry] = useState(false);
  const [mode, setMode] = useState<null | "apply" | "propose">(null);
  const [why2, setWhy2] = useState("");
  const [kpi, setKpi] = useState(KPIS[0]);
  const [dir, setDir] = useState("up");
  const [note, setNote] = useState("");
  const c = q.data;
  if (!c) return <Card bar="sea"><CardHead title="Config" />{q.error ? <Empty icon="info" title="No config">{q.error.message}</Empty> : <Empty icon="spinner" title="Reading its config" />}</Card>;
  const set = Object.fromEntries(c.schema.filter((k) => k.key in edit && edit[k.key] !== shown(c.values[k.key])).map((k) => [k.key, typed(k, edit[k.key])]));
  const bad = c.schema.map((k) => (k.key in edit ? badOf(k, edit[k.key]) : "")).find(Boolean) ?? "";
  const n = Object.keys(set).length;
  const val = (k: SchemaKey) => edit[k.key] ?? shown(c.values[k.key] ?? k.default);
  const put = (k: string, v: string) => setEdit({ ...edit, [k]: v });

  return (
    <Card bar="sea">
      <CardHead title="Config" meta={<span className="t-faint">generation {c.generation}</span>} />
      <div className="t-ai-form">
        {!c.schema.length && <span className="t-faint">This dApp has no settings.</span>}
        <div className="t-ai-params">
          {c.schema.map((k) => (
            <Field key={k.key} label={k.key} hint={k.minimum != null || k.maximum != null ? `${k.minimum ?? "…"} to ${k.maximum ?? "…"}` : k.read_only ? "read only" : undefined}>
              {k.choices ? (
                <select className="t-input" value={val(k)} disabled={k.read_only || !admin} onChange={(e) => put(k.key, e.target.value)}>
                  {k.choices.map((x) => <option key={x}>{x}</option>)}
                </select>
              ) : kindOf(k) === "bool" ? (
                <select className="t-input" value={val(k)} disabled={k.read_only || !admin} onChange={(e) => put(k.key, e.target.value)}>
                  <option>true</option><option>false</option>
                </select>
              ) : (
                <input className="t-input t-mono" value={val(k)} disabled={k.read_only || !admin} inputMode={kindOf(k) === "str" ? undefined : "decimal"} onChange={(e) => put(k.key, e.target.value)} />
              )}
            </Field>
          ))}
        </div>
        <ErrLine text={bad} />
        {note && <div role="status">{note}</div>}
        {mode === "apply" && (
          <ConfirmBox danger={false} question={`Apply ${n} change${n > 1 ? "s" : ""} to ${i.name} now${dry ? " (dry run)" : ""}?`}
            detail={<>At the next slot boundary, on generation {c.generation}: {Object.entries(set).map(([k, v]) => `${k}=${v}`).join(", ")}. This goes straight to the DU, not through the agents&apos; approval.</>}
            yes="Apply now" onCancel={() => setMode(null)}
            onYes={async () => {
              const r = await act(d, { op: "config_set", instance: i.instance, generation: c.generation, set, boundary: "slot", dry_run: dry });
              setNote(dry ? `Dry run: ${r.output ?? "accepted"}` : `Applied (${r.status ?? "accepted"}).`);
              if (!dry) setEdit({});
              setMode(null);
              q.refetch();
            }} />
        )}
        {mode === "propose" && (
          <ConfirmBox danger={false} question={`Apply ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(", ")} to ${i.name} through the RAN layers agent?`}
            detail={
              <div className="t-ai-form" style={{ padding: 0 }}>
                <span>The RAN layers agent applies it as rl-dapp-config: your confirmation is the approval. It is kept in the agent&apos;s change log (Agents › RAN layers agent), measured, and undone if the KPI goes the wrong way.</span>
                <Field label="Why"><textarea className="t-input" rows={2} value={why2} onChange={(e) => setWhy2(e.target.value)} placeholder="the evidence for this change" /></Field>
                <div className="t-ai-params">
                  <Field label="Expected effect">
                    <select className="t-input" value={kpi} onChange={(e) => setKpi(e.target.value)}>{KPIS.map((x) => <option key={x}>{x}</option>)}</select>
                  </Field>
                  <Group label="Direction"><Seg options={["up", "down"]} value={dir} onChange={setDir} label="Direction" /></Group>
                </div>
              </div>
            }
            yes="Apply through the agent" onCancel={() => setMode(null)}
            onYes={async () => {
              if (!why2.trim()) throw new Error("say why");
              if (!viaAgent) throw new Error("no RAN layers agent watches this DU");
              const r = await agentsPost("execute", {
                agent: viaAgent.agent,
                action: "rl-dapp-config",
                args: { du: viaAgent.du, instance: i.instance, set, expected_effect: { kpi, direction: dir, within_s: 120 }, reason: why2.trim() },
                request: `dApp ${i.name} on ${viaAgent.du}: ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(", ")}`,
              });
              if (r.ok === false) throw new Error(String(r.error || "refused"));
              setNote(`Applied by the RAN layers agent${r.message ? `: ${String(r.message).slice(0, 200)}` : "."}`);
              setEdit({});
              setMode(null);
              q.refetch();
            }} />
        )}
      </div>
      <div className="t-ai-foot">
        <Check checked={dry} onChange={setDry}>Dry run</Check>
        <span className="t-ai-actions">
          <button type="button" className="t-btn" disabled={!admin || !n || !!bad || !!mode || !viaAgent}
            title={why || (!viaAgent ? "No RAN layers agent watches this DU" : !n ? "Change a value first" : bad)} onClick={() => setMode("propose")}>Apply through the agent</button>
          <button type="button" className="t-btn t-btn--primary" disabled={!admin || !n || !!bad || !!mode} title={why || (!n ? "Change a value first" : bad)} onClick={() => setMode("apply")}>Apply now</button>
        </span>
      </div>
    </Card>
  );
}

function Incidents({ d, admin, why }: { d: Du; admin: boolean; why: string }) {
  const q = useRanPoll<{ incidents: Incident[] }>(`/api/dapps/incidents?${duQ(d)}`, 3000);
  const list = q.data?.incidents ?? [];
  const last = list.reduce((a, x) => Math.max(a, x.id), 0);
  return (
    <Card bar="steel" style={{ marginTop: 16 }}>
      <CardHead
        title="Incidents"
        meta={<span className="t-faint">what the DU&apos;s dApp host did when a dApp failed, newest last</span>}
        actions={list.length ? (
          <ConfirmAction label={`Clear through #${last}`} disabled={!admin} title={why || undefined} question={`Clear incidents up to #${last}?`}
            detail="They leave the DU's list; the counters stay." yes="Yes, clear them"
            onConfirm={() => act(d, { op: "incidents_clear", through: last }).then(() => q.refetch())} />
        ) : undefined}
      />
      {q.error && !q.data ? (
        <div className="t-card__body"><ErrLine text={q.error.message} /></div>
      ) : !list.length ? (
        <Empty icon="check" title="No incidents" />
      ) : (
        <Scroll>
          <table className="t-table">
            <thead><tr><th>#</th><th>When</th><th>Instance</th><th>Cause</th><th>Action</th><th>Detail</th></tr></thead>
            <tbody>
              {list.map((x) => (
                <tr key={x.id}>
                  <td className="t-mono">{x.id}</td>
                  <td className="t-mono">{new Date(x.timestamp_ns / 1e6).toLocaleTimeString()}</td>
                  <td className="t-mono">{x.instance}</td>
                  <td>{x.cause}</td>
                  <td>{x.action}</td>
                  <td className="t-faint">{x.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </Card>
  );
}

// ---- Live -----------------------------------------------------------------------------------------------------------

export function Live() {
  const q = useDus();
  const dus = q.data?.dus ?? [];
  const [d, setD] = useDuPick(dus);
  const live = useRanPoll<LiveT>(d ? `/api/dapps/live?${duQ(d)}` : null, 1000);
  if (!d) return <Card><NoDus q={q} /></Card>;
  const v = live.data;
  return (
    <Card bar="teal">
      <CardHead title={<span>{d.stack ?? d.release} <span className="t-faint t-mono">{d.pod}</span></span>} meta={<span className="t-faint">every second, through the DU&apos;s e3bridge</span>}
        actions={<DuPick dus={dus} value={d} onChange={setD} />} />
      {live.error && !v ? (
        <Empty icon="info" title="No live data">{live.error.message}</Empty>
      ) : !v ? (
        <Empty icon="spinner" title="Reading the E3 bridge" />
      ) : v.bridge === false ? (
        <Empty icon="info" title="This DU runs without the E3 bridge">Its dApps run, but nothing streams out. Turn the E3 bridge on for its stack (Deploy) to see them here.</Empty>
      ) : (
        <div className="t-ai-form">
          <div className="t-row" style={{ flexWrap: "wrap", gap: 8 }}>
            <Pill tone={v.e3.connected ? "ok" : "danger"}>{v.e3.connected ? "E3 connected" : "E3 not connected"}</Pill>
            <span className="t-faint">
              {v.e3.since ? `since ${new Date(v.e3.since * 1000).toLocaleTimeString()} · ` : ""}{v.e3.reconnects ?? 0} reconnects · subscribed {(v.e3.subscribed ?? []).join(", ") || "none"} of {(v.e3.advertised ?? []).join(", ") || "none"}
            </span>
          </div>
          <ErrLine text={v.e3.error ?? ""} />
          <Scroll>
            <table className="t-table">
              <thead><tr><th>Stream</th><th>Interface</th><th style={{ textAlign: "right" }}>Count</th><th style={{ textAlign: "right" }}>Rate</th><th style={{ textAlign: "right" }} title="The gNB sends the bridge about 10 a second (E3_INTERVAL_MS); the rest are skipped for this page only. The dApps get every one.">Skipped (thinned)</th><th style={{ textAlign: "right" }}>Last seq</th><th style={{ textAlign: "right" }}>Age</th></tr></thead>
              <tbody>
                {Object.entries(v.streams ?? {}).map(([k, s]) => (
                  <tr key={k}>
                    <td className="t-mono">{k}</td>
                    <td className="t-mono">{s.interface ?? "—"}</td>
                    <td className="t-mono" style={{ textAlign: "right" }}>{(s.count ?? 0).toLocaleString()}</td>
                    <td className="t-mono" style={{ textAlign: "right" }}>{n1(s.rate_hz)} Hz</td>
                    <td className="t-mono" style={{ textAlign: "right" }}>{s.dropped}</td>
                    <td className="t-mono" style={{ textAlign: "right" }}>{s.last_seq}</td>
                    <td className="t-mono" style={{ textAlign: "right" }}>{n1(s.age_s)} s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          {v.spectrum?.error ? (
            <ErrLine text={`Spectrum: ${v.spectrum.error}`} />
          ) : v.spectrum?.prb_power_db ? (
            <div>
              <div className="t-faint" style={{ marginBottom: 4 }}>UL power per PRB ({v.spectrum.nof_prb} PRBs, {n1(v.spectrum.age_s)} s old)</div>
              {v.spectrum.prb_power_db.some((x) => x != null)
                ? <Spectrum db={v.spectrum.prb_power_db} />
                : <span className="t-faint">No UL power on any PRB (rfsim UEs idle, or no UE): send UL traffic and it shows here.</span>}
            </div>
          ) : (
            <span className="t-faint">No spectrum yet: a Class C spectrum dApp (ref_spectrum_cpu) publishes it.</span>
          )}
          <SensingView x={v.srs_isac} />
          <DappLog d={d} log={v.log ?? []} />
        </div>
      )}
    </Card>
  );
}

// the E3 stream each Class C interface consumes, as the bridge's log lines name it
const STREAM_OF: Record<number, string> = { 0x00010001: "spectrum", 0x00010002: "srs-isac" };
const utc = (ms: number) => new Date(ms).toISOString().slice(11, 19);

/** One dApp's log: what its stream carried (the bridge's lines for its interface), its incidents and, for Class B
 *  (no E3 stream), its counters every 3 s. "All" is the bridge's whole log. Times are UTC, as the bridge's. */
function DappLog({ d, log }: { d: Du; log: string[] }) {
  const [pick, setPick] = useState("all");
  const i = d.instances.find((x) => x.instance === pick);
  const ifs = i ? (d.packages.find((p) => p.package_id === i.package_id)?.interfaces ?? []) : [];
  const words = ifs.map((f) => STREAM_OF[f.id]).filter(Boolean);
  const isB = ifs.some((f) => f.class === "B");
  const inc = useRanPoll<{ incidents: Incident[] }>(i ? `/api/dapps/incidents?${duQ(d)}` : null, 3000);
  const met = useRanPoll<Metrics>(i && isB ? `/api/dapps/metrics?${duQ(d)}&instance=${i.instance}` : null, 3000);
  const prev = useRef<Metrics | null>(null);
  const [bLines, setBLines] = useState<string[]>([]);
  useEffect(() => { prev.current = null; setBLines([]); }, [pick]);
  useEffect(() => {
    const m = met.data;
    if (!m || (prev.current && prev.current.at >= m.at)) return;
    if (prev.current) {
      const b = classB(prev.current, m);
      const line = `${utc(m.at)} scheduler  ${n1(b.perSec, 0)} calls/s  accepted ${b.acceptedShare == null ? "—" : (100 * b.acceptedShare).toFixed(1)} %  `
        + `${b.nsPerCall == null ? "—" : (b.nsPerCall / 1000).toFixed(2)} µs per call`;
      setBLines((l) => [...l.slice(-299), line]);
    }
    prev.current = m;
  }, [met.data]);

  let lines = log;
  if (i) {
    const mine = (inc.data?.incidents ?? []).filter((x) => x.instance === i.instance)
      .map((x) => `${utc(x.timestamp_ns / 1e6)} incident #${x.id}  ${x.cause}  ${x.action}  ${x.detail}`);
    lines = [...log.filter((l) => l.slice(9).startsWith("E3 ") || words.includes(l.slice(9).split(/\s+/)[0])), ...mine, ...bLines]
      .sort((a, b) => a.slice(0, 8).localeCompare(b.slice(0, 8)));
  }
  const empty = !i ? "Nothing yet." : isB ? "Reading its counters…" : words.length ? "Nothing from its stream yet." : "This dApp has no E3 stream; its incidents show here.";
  return (
    <div>
      <div className="t-row" style={{ gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
        <span className="t-faint">Log of</span>
        <select className="t-input" style={{ width: "auto", margin: 0 }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="dApp">
          <option value="all">every dApp (the bridge)</option>
          {d.instances.map((x) => <option key={x.instance} value={x.instance}>{x.name.replace(/^org\.ocudu\.reference\./, "")} · {x.state}</option>)}
        </select>
      </div>
      <Term title={i ? `${i.name} (${[...words, ...(isB ? ["class B counters"] : []), "incidents"].join(", ")}; UTC)` : "what the dApps see (e3bridge, a line a second per stream; UTC)"}
        text={lines.slice().reverse().join("\n") || empty} />
    </div>
  );
}

/** SRS-ISAC (ref_srs_isac_cpu and friends): the channel the bridge reads from classc.srs_isac */
function SensingView({ x }: { x?: Sensing | null }) {
  if (!x) return <span className="t-faint">No SRS sensing yet: an SRS-ISAC dApp (ref_srs_isac_cpu) publishes it once a UE sends periodic SRS.</span>;
  if (x.error) return <ErrLine text={`SRS sensing: ${x.error}`} />;
  const still = x.variation_db == null || x.variation_db < -60;
  return (
    <div>
      <div className="t-faint" style={{ marginBottom: 4 }}>SRS sensing ({n1(x.age_s)} s old, RNTI {x.rnti ? `0x${x.rnti.toString(16)}` : "untagged"}, ports {x.ports}, {x.points} tones)</div>
      <dl className="t-kv" style={{ marginBottom: 8 }}>
        <dt>RSRP / SNR</dt><dd className="t-mono">{n1(x.rsrp_db)} dB / {n1(x.snr_db)} dB</dd>
        <dt>Timing advance / CFO</dt><dd className="t-mono">{x.ta_ns} ns / {x.cfo_hz} Hz</dd>
        <dt>Strongest path</dt><dd className="t-mono">{n1(x.peak_delay_ns)} ns <span className="t-faint">(~{n1(x.peak_range_m)} m bistatic)</span></dd>
        <dt>Channel movement</dt><dd className="t-mono">{still ? "static" : `${n1(x.variation_db)} dB`} <span className="t-faint">(over the last 20 s)</span></dd>
      </dl>
      {x.delay_profile_db?.length ? <Spectrum db={x.delay_profile_db} unit="dB rel." floor={-40} xLabel={(k) => `${n1(k * (x.delay_step_ns ?? 0), 0)} ns`} first="0 ns" /> : null}
    </div>
  );
}

/** Power per PRB as bars, plain SVG in the chart tokens (components/tossi/ran/charts). */
function Spectrum({ db: raw, unit = "dB", xLabel = (k: number) => `PRB ${k}`, first = "PRB 0", floor }: {
  db: (number | null)[]; unit?: string; xLabel?: (k: number) => string; first?: string; floor?: number;
}) {
  // drawn at the page's own pixel width (text stays its size), every bar clipped to the plot
  const [W, setW] = useState(720);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const got = raw.filter((x): x is number => x != null);
  if (!got.length) return null;
  const H = 160, L = 40, B = 18, T = 6;
  const lo = Math.max(Math.floor(Math.min(...got) / 10) * 10, floor ?? -Infinity);
  const hi = Math.max(Math.ceil(Math.max(...got) / 10) * 10, lo + 10);
  const y = (v: number) => Math.min(H - B, Math.max(T, T + (H - T - B) * (1 - (v - lo) / (hi - lo))));
  const w = (W - L) / raw.length;
  return (
    <div ref={box} className="t-ranchart">
      <svg viewBox={`0 0 ${W} ${H}`} style={{ height: H, overflow: "hidden" }} role="img" aria-label={`${lo} to ${hi} ${unit}`}>
        {[lo, (lo + hi) / 2, hi].map((v) => (
          <g key={v}>
            <line className="t-ranchart__grid" x1={L} x2={W} y1={y(v)} y2={y(v)} />
            <text className="t-ranchart__tick" x={L - 6} y={y(v) + 4} textAnchor="end">{v}</text>
          </g>
        ))}
        {raw.map((v, k) => v == null ? null : (
          <rect key={k} x={L + k * w} y={y(v)} width={Math.max(1, w - 1)} height={H - B - y(v)} style={{ fill: ONE }}>
            <title>{`${xLabel(k)}: ${v.toFixed(1)} ${unit}`}</title>
          </rect>
        ))}
        <text className="t-ranchart__tick" x={L} y={H - 4}>{first}</text>
        <text className="t-ranchart__tick" x={W} y={H - 4} textAnchor="end">{first === "PRB 0" ? raw.length - 1 : xLabel(raw.length - 1)}</text>
      </svg>
    </div>
  );
}

/** ocudu-dappctl's own output on the DU (ran-live runs it in the pod): inventory, health, incidents, jobs. */
function Dappctl({ d }: { d: Du }) {
  const [cmd, setCmd] = useState("inventory");
  const q = useRanPoll<{ cmd: string; output: string; exit: number }>(`/api/dapps/raw?${duQ(d)}&cmd=${cmd}`, 5000);
  return (
    <Card bar="steel" style={{ marginTop: 16 }}>
      <CardHead title="dappctl" actions={<Seg options={["inventory", "health", "incidents", "jobs"].map((v) => ({ value: v, label: v }))} value={cmd} onChange={setCmd} label="dappctl command" />} />
      <div className="t-card__body">
        <Term title={q.data?.cmd ?? `ocudu-dappctl ${cmd}`} text={q.data?.output ?? (q.isError ? "Could not be read." : "Reading…")} />
      </div>
    </Card>
  );
}
