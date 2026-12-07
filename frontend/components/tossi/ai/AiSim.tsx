// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// AI studio › Simulation: an AI-RAN stack over a scene's Sionna ray-traced channel (the ISAC simulation service,
// isac-sim app/ai_ran.py): keep the scene's channel, run the stack's CU + DU + UEs over it (the RAN deploy agent deploys
// it from the charts), and record the DU's metrics beside the link's numbers. The DU's datasets and the recordings both
// land in the data lake. Scenes are drawn on TOSSI RAN › Scenario builder.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardHead, Empty, Field, Kv, Pill, Seg, stamp } from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { useRanPoll } from "@/utils/ran/api";
import { mapApi, pollJob, type SceneMeta } from "@/components/tossi/skyline/lib/mapApi";
import { type Lake, type Model, rowsText, size } from "./data";

const SIM = "/api/ran/isac-sim/api/ai";
type Export = { id: string; scene_id: string; t: number; files: string[]; summary: Record<string, unknown> & { kpi?: Record<string, unknown> } };
type Status = {
  state: "idle" | "starting" | "running" | "stopping" | "failed";
  settings_pending?: boolean;
  steps: { t: number; text: string; ok: boolean }[];
  run_id?: string; stack?: string; ml_mode?: string; scene_id?: string; model?: string | null; ues?: string; rows: number;
  link?: { paths?: number; gain_db?: number; rms_delay_spread_s?: number };
};
const STACKS = [
  { value: "ai-ran-bsr", label: "BSR periodicity", modes: ["collect", "shadow", "closed-loop"] },
  { value: "ai-ran-csi", label: "Predictive CSI", modes: ["collect", "shadow", "closed-loop"] },
  { value: "ai-ran-mcs", label: "UL MCS", modes: ["collect", "closed-loop"] },
];
const MODE = { collect: "Collect", shadow: "Shadow", "closed-loop": "Closed loop" } as Record<string, string>;
const STATE: Record<Status["state"], ["ok" | "info" | "warn" | "danger" | "idle", string]> = {
  idle: ["idle", "Not running"], starting: ["info", "Starting"], running: ["ok", "Recording"], stopping: ["info", "Stopping"], failed: ["danger", "Failed"],
};

async function sim<T>(path: string, json?: unknown): Promise<T> {
  const r = await fetch(`${SIM}${path}`, json === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error || b.detail || `${r.status} ${r.statusText}`);
  return b as T;
}

export function AiSim() {
  const { admin, why } = useRanAdmin();
  const status = useRanPoll<Status>("/api/isac-sim/api/ai/sim/status", 3000);
  const models = useRanPoll<{ models: Model[] }>("/api/deploy/ml/models", 15000).data?.models ?? [];
  const lake = useRanPoll<Lake>("/api/isac-sim/api/ai/datasets", 10000);
  const [scenes, setScenes] = useState<SceneMeta[] | null>(null);
  const [scene, setScene] = useState("");
  const [stack, setStack] = useState("ai-ran-csi");
  const [mode, setMode] = useState("collect");
  const [model, setModel] = useState("");
  const [ues, setUes] = useState("1");
  const [exports, setExports] = useState<Export[]>([]);
  const [exporting, setExporting] = useState("");
  const [err, setErr] = useState("");
  const st = status.data;
  const busy = st && ["starting", "running", "stopping"].includes(st.state);
  const spec = STACKS.find((s) => s.value === stack)!;

  useEffect(() => {
    mapApi.scenes().then((r) => {
      if (Array.isArray(r)) {
        const built = r.filter((s) => s.built);
        setScenes(built);
        setScene((x) => x || built[0]?.scene_id || "");
      } else setScenes([]);
    });
  }, []);
  const readExports = (id: string) => (id ? sim<{ exports: Export[] }>(`/scenes/${id}/exports`).then((r) => setExports(r.exports)).catch(() => setExports([])) : setExports([]));
  useEffect(() => { readExports(scene); }, [scene]);
  useEffect(() => { if (!spec.modes.includes(mode)) setMode("collect"); }, [stack, mode, spec.modes]);
  const feature = { "ai-ran-bsr": "bsr_ml", "ai-ran-csi": "csi_ml", "ai-ran-mcs": "ml_mcs" }[stack];
  const fit = models.filter((m) => m.feature === feature);
  const recordings = useMemo(() => (lake.data?.datasets ?? []).filter((d) => d.feature === "recording"), [lake.data]);

  if (status.error && !st)
    return (
      <Card>
        <Empty icon="radio" title="The simulation service is not connected">
          AI studio&apos;s simulation runs on the TOSSI ISAC simulation service (isac-sim, on a host with the Sionna environment):
          {" "}{status.error.message}. Set TOSSI_ISAC_SIM_URL for the NMS.
        </Empty>
      </Card>
    );

  const exportNow = async () => {
    setErr("");
    setExporting("Starting…");
    try {
      const j = await sim<{ job_id: string }>("/channel-export", { scene_id: scene });
      const end = await pollJob(j.job_id, (x) => setExporting(x.message ?? "Working…"));
      if ("ok" in end && end.ok === false) setErr(`Export: ${end.error}`);
      else if ("state" in end && end.state !== "done") setErr(`Export: ${end.error ?? end.message ?? end.state}`);
      readExports(scene);
      lake.refetch();
    } catch (e) {
      setErr(`Export: ${(e as Error).message}`);
    } finally {
      setExporting("");
    }
  };
  const start = () => sim("/sim/start", { scene_id: scene, stack, ml_mode: mode, model: model || null, ues }).then(() => status.refetch()).catch((e: Error) => setErr(`Start: ${e.message}`));
  const stop = () => sim("/sim/stop", {}).then(() => status.refetch()).catch((e: Error) => setErr(`Stop: ${e.message}`));
  const latest = exports[0];
  const kpi = (latest?.summary?.kpi ?? latest?.summary ?? {}) as Record<string, unknown>;
  const num = (v: unknown, unit = "", d = 2) => (typeof v === "number" ? `${Number(v.toPrecision(4)).toFixed(d).replace(/\.?0+$/, "")}${unit}` : "—");

  return (
    <>
      <div className="t-ai-sim">
        <Card bar="teal">
          <CardHead title="Scene and run" meta={st && <Pill tone={STATE[st.state][0]}>{STATE[st.state][1]}{st.state === "running" ? ` · ${rowsText(st.rows)} rows` : ""}</Pill>} />
          <div className="t-ai-form">
            {scenes && !scenes.length ? (
              <Empty icon="site" title="No built scene yet" action={<Link className="t-btn t-btn--primary" href="/ran/scenario-builder">Open the scenario builder</Link>}>
                Draw an area, place the gNB and UEs and build the scene; then come back to run an AI-RAN stack over it.
              </Empty>
            ) : (
              <>
                <Field label="Scene" hint={<Link href="/ran/scenario-builder">Edit scenes on the scenario builder</Link>}>
                  <select className="t-input" value={scene} disabled={!!busy} onChange={(e) => setScene(e.target.value)}>
                    {(scenes ?? []).map((s) => <option key={s.scene_id} value={s.scene_id}>{s.name || s.city || s.scene_id}{s.nof_buildings ? ` · ${s.nof_buildings} buildings` : ""}</option>)}
                  </select>
                </Field>
                <Field label="AI-RAN stack">
                  <Seg options={STACKS.map(({ value, label }) => ({ value, label }))} value={stack} onChange={(v) => !busy && setStack(v)} label="Stack" />
                </Field>
                <Field label="ML mode">
                  <Seg options={spec.modes.map((m) => ({ value: m, label: MODE[m] }))} value={mode} onChange={(v) => !busy && setMode(v)} label="ML mode" />
                </Field>
                <div className="t-ai-params">
                  <Field label="Model" hint={mode === "collect" ? "not used while collecting" : fit.length ? undefined : "none trained yet: the DU's built-in seed"}>
                    <select className="t-input" style={{ width: 240 }} value={model} disabled={!!busy || mode === "collect"} onChange={(e) => setModel(e.target.value)}>
                      <option value="">Built-in seed</option>
                      {fit.map((m) => <option key={m.id} value={m.id}>{m.name ?? m.id}</option>)}
                    </select>
                  </Field>
                  <Field label="Simulated UEs">
                    <select className="t-input" value={ues} disabled={!!busy} onChange={(e) => setUes(e.target.value)}>
                      {["1", "2", "4"].map((n) => <option key={n}>{n}</option>)}
                    </select>
                  </Field>
                </div>
                <div className="t-row" style={{ gap: 8 }}>
                  <button type="button" className="t-btn t-btn--primary" disabled={!admin || !!busy || !scene || !latest} title={why || (!latest ? "Export the scene's channel first" : "")} onClick={start}>
                    Run over this scene
                  </button>
                  <button type="button" className="t-btn" disabled={!admin || !st || (st.state === "idle" && !st.settings_pending) || st.state === "stopping"} title={why || (st?.settings_pending && st.state === "idle" ? "An earlier run's stack settings are not put back yet" : "")} onClick={stop}>Stop</button>
                </div>
              </>
            )}
            <ErrLine text={err} />
            {st && st.steps.length > 0 && (
              <ul className="t-ai-steps" aria-live="polite">
                {st.steps.map((s, i) => (
                  <li key={i} className={s.ok ? undefined : "t-ran-err"}><span className="t-faint t-mono">{stamp(s.t * 1000).slice(-8)}</span> {s.text}</li>
                ))}
              </ul>
            )}
          </div>
        </Card>
        <Card bar="sea">
          <CardHead title="Channel" meta={<span className="t-faint">the gNB → UE link the DU runs over</span>}
            actions={<button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin || !scene || !!exporting || !!busy} title={why} onClick={exportNow}>{exporting ? "Exporting…" : "Export channel"}</button>} />
          <div className="t-ai-form">
            {exporting && <p className="t-faint">{exporting}</p>}
            {!latest ? (
              <Empty icon="signal" title="No channel kept for this scene">Export channel traces the scene and keeps its paths (a, tau), a paths CSV and the link&apos;s KPIs.</Empty>
            ) : (
              <>
                <Kv rows={[
                  ["Kept", stamp(latest.t * 1000)],
                  ["Gain", num(kpi.gain_db ?? kpi.path_gain_db, " dB", 1)],
                  ["RMS delay spread", typeof kpi.rms_delay_spread_s === "number" ? `${num((kpi.rms_delay_spread_s as number) * 1e9, " ns", 1)}` : "—"],
                  ["Coherence bandwidth", typeof kpi.coherence_bandwidth_hz === "number" ? num((kpi.coherence_bandwidth_hz as number) / 1e6, " MHz", 2) : "—"],
                  ["Paths", String(kpi.paths ?? kpi.n_paths ?? "—")],
                ]} />
                <div className="t-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  {latest.files.map((f) => (
                    <a key={f} className="t-btn t-btn--sm t-btn--ghost" href={`${SIM}/datasets/file?id=${encodeURIComponent(`sim:${latest.scene_id}/ai/${latest.id}/${f}`)}`} download>{f}</a>
                  ))}
                </div>
                {st?.state === "running" && st.link && <p className="t-faint">In the DU now: {st.link.paths} paths, {num(st.link.gain_db, " dB", 1)} (the strongest path at 0 dB in the taps).</p>}
              </>
            )}
          </div>
        </Card>
      </div>
      <div className="t-ai-dock">
        <Card bar="steel">
          <CardHead title="Recordings" meta={<span className="t-faint">the DU&apos;s per-UE metrics beside the link&apos;s numbers, one row per report</span>}
            actions={<Link className="t-btn t-btn--sm t-btn--ghost" href="/ran/ai-studio?view=main">Open the data lake</Link>} />
          {!recordings.length ? (
            <Empty icon="journal" title="No recordings yet">A run over a scene records here; the DU&apos;s own datasets of the run go to the data lake as for any AI-RAN run.</Empty>
          ) : (
            <Scroll>
              <table className="t-table">
                <thead><tr><th>Recording</th><th>Stack</th><th style={{ textAlign: "right" }}>Rows</th><th style={{ textAlign: "right" }}>Size</th><th>Written</th><th><span className="u-off-screen">Download</span></th></tr></thead>
                <tbody>
                  {recordings.map((d) => (
                    <tr key={d.id}>
                      <td className="t-mono">{d.file}</td>
                      <td>{d.release}</td>
                      <td style={{ textAlign: "right" }} className="t-mono">{rowsText(d.rows)}</td>
                      <td style={{ textAlign: "right" }} className="t-mono">{size(d.bytes)}</td>
                      <td>{stamp(d.mtime * 1000)}</td>
                      <td className="t-ai-actions"><a className="t-btn t-btn--sm t-btn--ghost" href={`${SIM}/datasets/file?id=${encodeURIComponent(d.id)}`} download>Download</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Scroll>
          )}
        </Card>
      </div>
    </>
  );
}
