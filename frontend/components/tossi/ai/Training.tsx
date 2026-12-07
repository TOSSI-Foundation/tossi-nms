// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// AI studio › ML model training: pick datasets of the data lake and train an AI-RAN model on them (a Kubernetes Job of the
// tossi-ran-ml image, run by the RAN deploy agent), keep and compare the models (benchmarks), put one on a stack in
// shadow or closed loop; the ML agent beside it does the same on request, each change after an admin's approval.
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Card, CardHead, Empty, Field, Pill, Seg, stamp } from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { AgentChat } from "@/components/tossi/ran/tabs/RanDeployAgent";
import { JobLog, type Job } from "@/components/tossi/ran/tabs/RanStacks";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { download } from "@/components/tossi/ran/ops/shared";
import { ranApi, useRanPoll, useRanRefresh } from "@/utils/ran/api";
import { type Benchmark, type Dataset, type Lake, type Model, FEATURE, featureLabel, rowsText, runTime, size } from "./data";

type Spec = { variant: string; label?: string; file: string; args: string[]; gpu?: boolean };
type StackMl = { feature: string; prefix: string; hot_swap: boolean; modes: string[]; models: Spec[] };
type Ml = { models: Model[]; stacks: Record<string, StackMl>; runs_dir: boolean; image: string; image_cuda: string | null };
type Configs = { settings: Record<string, string> };

const FEATS = [
  { value: "bsr", label: "BSR periodicity" },
  { value: "csi", label: "Predictive CSI" },
  { value: "mcs", label: "UL MCS" },
] as const;
type Feat = (typeof FEATS)[number]["value"];
type Left = "datasets" | "models" | "benchmarks";
const MODE_WORD: Record<string, string> = { collect: "Collect", shadow: "Shadow", "closed-loop": "Closed loop" };
const CHIPS = ["Which datasets are worth training on?", "Is the newest BSR model better than the seed?", "Put the best CSI model on ai-ran-csi in shadow mode"];
const stackOf = (f: string | null) => (f ? FEATURE[f]?.stack : undefined);
const keyMetric = (m: Model) => {
  const e = Object.entries(m.metrics ?? {})[0];
  return e ? `${e[0]} ${e[1]}` : "—";
};

export function Training() {
  const { admin, why } = useRanAdmin();
  const params = useSearchParams();
  const refresh = useRanRefresh();
  const lake = useRanPoll<Lake>("/api/ai/datasets", 15000);
  const ml = useRanPoll<Ml>("/api/deploy/ml/models", 10000);
  const benches = useRanPoll<{ benchmarks: Benchmark[] }>("/api/deploy/ml/benchmarks", 15000);
  const jobs = useRanPoll<Job[]>("/api/deploy/jobs?limit=30", 3000);
  const [left, setLeft] = useState<Left>("datasets");
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState("");

  const mine = (jobs.data ?? []).filter((j) => j.action === "train" || j.stack.startsWith("ai-ran-"));
  const job = mine.find((j) => j.id === jobId) ?? mine[0];

  return (
    <>
      <div className="t-ai-studio">
        <Card bar="teal">
          <CardHead
            title={<Seg options={[
              { value: "datasets" as Left, label: "Datasets" },
              { value: "models" as Left, label: "Models" },
              { value: "benchmarks" as Left, label: "Benchmarks" },
            ]} value={left} onChange={setLeft}
              counts={{ datasets: (lake.data?.datasets ?? []).filter((d) => stackOf(d.feature) && d.kind === "csv").length, models: ml.data?.models.length, benchmarks: benches.data?.benchmarks.length }}
              label="Training" />}
            meta={ml.data ? <span className="t-faint">image {ml.data.image}{ml.data.image_cuda ? " (+ CUDA)" : ""}</span> : undefined}
          />
          <ErrLine text={err} />
          {ml.error && !ml.data ? (
            <Empty icon="info" title="The RAN deploy agent has no ML training">
              {ml.error.message}. Training, models and benchmarks live in the TOSSI RAN deploy agent (tossi-ran-helm agent):
              run a build that has /api/deploy/ml.
            </Empty>
          ) : left === "datasets" ? (
            <Datasets lake={lake.data} ml={ml.data} preselect={params.get("ds")} admin={admin} why={why} setErr={setErr}
              onStarted={(id) => { setJobId(id); jobs.refetch(); }} />
          ) : left === "models" ? (
            <Models ml={ml.data} admin={admin} why={why} setErr={setErr} onChanged={refresh} onJob={(id) => { setJobId(id); jobs.refetch(); }} />
          ) : (
            <Benchmarks list={benches.data?.benchmarks} models={ml.data?.models ?? []} admin={admin} why={why} onChanged={refresh} />
          )}
        </Card>
        <Card bar="sea">
          <CardHead title="ML agent" meta={<span className="t-faint">changes wait for an admin&apos;s approval</span>} />
          <div className="t-card__body t-ran-agent">
            <AgentChat base="/api/deploy/agent/ml" admin={admin} why={why} chips={CHIPS}
              hint="Ask the ML agent about the datasets, to train on a set of them, to compare models or to put one in shadow mode." />
          </div>
        </Card>
      </div>
      <div className="t-ai-dock">
        <Card bar="steel">
          <CardHead
            title="Jobs"
            meta={<span className="t-faint">training and AI-RAN deploys of the RAN deploy agent, one at a time</span>}
            actions={mine.length > 1 ? (
              <select className="t-input" style={{ margin: 0, width: "auto" }} value={job?.id ?? ""} onChange={(e) => setJobId(e.target.value)} aria-label="Job">
                {mine.map((j) => <option key={j.id} value={j.id}>{j.action} · {j.stack} · {stamp(j.started * 1000)} · {j.state}</option>)}
              </select>
            ) : undefined}
          />
          <div className="t-card__body">
            <JobLog job={job} admin={admin} why={why}
              onCancel={(id) => ranApi(`/api/deploy/jobs/${id}/cancel`, { method: "POST", json: {} }).then(() => jobs.refetch()).catch((e: Error) => setErr(e.message))} />
          </div>
        </Card>
      </div>
    </>
  );
}

function Datasets({ lake, ml, preselect, admin, why, setErr, onStarted }: {
  lake?: Lake; ml?: Ml; preselect: string | null; admin: boolean; why: string; setErr: (s: string) => void; onStarted: (id: string) => void;
}) {
  const all = useMemo(() => (lake?.datasets ?? []).filter((d) => d.kind === "csv" && stackOf(d.feature)), [lake]);
  const first = all.find((d) => d.id === preselect);
  const [feat, setFeat] = useState<Feat>((first?.feature as Feat) ?? "bsr");
  const [sel, setSel] = useState<Set<string>>(new Set(first ? [first.id] : []));
  const seeded = useRef(!!first);
  useEffect(() => {                                     // the data lake answered after the page opened with ?ds=
    if (seeded.current || !preselect) return;
    const d = all.find((x) => x.id === preselect);
    if (d) {
      seeded.current = true;
      setFeat(d.feature as Feat);
      setSel(new Set([d.id]));
    }
  }, [all, preselect]);
  const stack = stackOf(feat)!;
  const spec = ml?.stacks[stack];
  const [variant, setVariant] = useState("");
  const model = spec?.models.find((m) => m.variant === variant) ?? spec?.models[0];
  const [args, setArgs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const shown = all.filter((d) => d.feature === feat);
  const picked = shown.filter((d) => sel.has(d.id));
  const rows = picked.reduce((a, d) => a + (d.rows ?? 0), 0);
  const flip = (id: string) => setSel((s) => (s.delete(id) ? new Set(s) : new Set(s.add(id))));
  const badArg = Object.entries(args).find(([, v]) => v.trim() && !Number.isFinite(Number(v)));

  const train = async () => {
    setErr("");
    setBusy(true);
    try {
      const params = Object.fromEntries(Object.entries(args).filter(([k, v]) => v.trim() && model?.args.includes(k)).map(([k, v]) => [k, Number(v)]));
      const j = await ranApi<Job>("/api/deploy/ml/train", { method: "POST", json: { stack, variant: model?.variant, datasets: picked.map((d) => d.id), params } });
      onStarted(j.id);
    } catch (e) {
      setErr(`Train: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="t-ai-bar">
        <Seg options={FEATS.map((f) => ({ ...f }))} value={feat} onChange={(f) => { setFeat(f); setSel(new Set()); setVariant(""); setArgs({}); }}
          counts={Object.fromEntries(FEATS.map((f) => [f.value, all.filter((d) => d.feature === f.value).length]))} label="Feature" />
      </div>
      {lake && !lake.runs_dir ? (
        <Empty icon="dataset" title="Runs are not being saved">The live RAN backend keeps datasets only when TOSSI_RAN_RUNS_DIR names a folder.</Empty>
      ) : !shown.length ? (
        <Empty icon="dataset" title={lake ? `No ${featureLabel(feat)} datasets yet` : "Reading the data lake…"}>
          {lake && `Deploy ${stack} (Deploy › TOSSI RAN, AI-RAN) with ML mode Collect: its DU's datasets appear here about a minute after it writes them.`}
        </Empty>
      ) : (
        <div className="t-ai-tall">
          <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" aria-label="All" checked={picked.length === shown.length} onChange={(e) => setSel(new Set(e.target.checked ? shown.map((d) => d.id) : []))} />
                  </th>
                  <th>Dataset</th>
                  <th>Run</th>
                  <th style={{ textAlign: "right" }}>Rows</th>
                  <th>Written</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d: Dataset) => (
                  <tr key={d.id} className="t-ai-row" onClick={() => flip(d.id)}>
                    <td><input type="checkbox" checked={sel.has(d.id)} onChange={() => flip(d.id)} onClick={(e) => e.stopPropagation()} aria-label={d.file} /></td>
                    <td className="t-mono">{d.file}</td>
                    <td>{d.release} <span className="t-faint">· {stamp(runTime(d))}</span></td>
                    <td style={{ textAlign: "right" }} className="t-mono">{rowsText(d.rows)}</td>
                    <td>{stamp(d.mtime * 1000)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        </div>
      )}
      {spec && (
        <div className="t-ai-form" style={{ paddingTop: 12 }}>
          <div className="t-ai-params">
            <Field label="Model">
              <select className="t-input" value={model?.variant ?? ""} onChange={(e) => { setVariant(e.target.value); setArgs({}); }}>
                {spec.models.map((m) => <option key={m.variant} value={m.variant}>{m.label ?? m.variant}{m.gpu ? " (GPU when there is one)" : ""}</option>)}
              </select>
            </Field>
            {model?.args.map((a) => (
              <Field key={a} label={a}>
                <input className="t-input" inputMode="decimal" placeholder="default" value={args[a] ?? ""} onChange={(e) => setArgs({ ...args, [a]: e.target.value })} />
              </Field>
            ))}
          </div>
        </div>
      )}
      <div className="t-ai-foot">
        <span>{picked.length ? <><b>{picked.length} selected</b> · {rowsText(rows)} rows · trains {stack}</> : <b>None selected</b>}</span>
        <button type="button" className="t-btn t-btn--primary" disabled={!admin || !picked.length || busy || !!badArg || !model}
          title={why || (badArg ? `${badArg[0]} must be a number` : "")} onClick={train}>
          {busy ? "Starting…" : "Train…"}
        </button>
      </div>
    </>
  );
}

function Models({ ml, admin, why, setErr, onChanged, onJob }: {
  ml?: Ml; admin: boolean; why: string; setErr: (s: string) => void; onChanged: () => void; onJob: (id: string) => void;
}) {
  const [use, setUse] = useState<Model | null>(null);
  const [drop, setDrop] = useState<Model | null>(null);
  const [up, setUp] = useState(false);
  if (!ml) return <Empty icon="spinner" title="Reading the models" />;
  return (
    <>
      <div className="t-ai-bar">
        <span className="t-faint">Trained here or uploaded; a stack runs one with its MODEL setting (Use on stack).</span>
        <button type="button" className="t-btn t-btn--sm" style={{ marginLeft: "auto" }} disabled={!admin} title={why} onClick={() => setUp(true)}>+ Upload model</button>
      </div>
      {!ml.models.length ? (
        <Empty icon="trainRun" title="No models yet">Train one on the Datasets tab, or upload a .model file.</Empty>
      ) : (
        <div className="t-ai-tall">
          <Scroll>
            <table className="t-table">
              <thead>
                <tr><th>Model</th><th>Stack</th><th>Created</th><th style={{ textAlign: "right" }}>Rows</th><th>Held-out</th><th style={{ textAlign: "right" }}>Size</th><th><span className="u-off-screen">Actions</span></th></tr>
              </thead>
              <tbody>
                {ml.models.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.name ?? m.id} <span className="t-faint t-mono">{m.id}</span>
                      {m.source === "uploaded" && <> <Pill tone="info" dot={false}>uploaded</Pill></>}
                      {(m.in_use_by ?? []).map((s) => <Pill key={s} tone="ok" dot={false}>on {s}</Pill>)}
                    </td>
                    <td>{m.stack} <span className="t-faint">· {m.variant}{m.gpu ? " · GPU" : ""}</span></td>
                    <td>{stamp(m.created * 1000)}</td>
                    <td style={{ textAlign: "right" }} className="t-mono">{rowsText(m.rows)}</td>
                    <td className="t-mono" title={JSON.stringify({ ...m.metrics, ...m.baselines })}>{keyMetric(m)}</td>
                    <td style={{ textAlign: "right" }} className="t-mono">{size(m.bytes)}</td>
                    <td className="t-ai-actions">
                      <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() =>
                        ranApi<{ name: string; content: string }>(`/api/deploy/ml/models/${m.id}/file`).then((f) => download(f.name, f.content, "application/json")).catch((e: Error) => setErr(e.message))}>Download</button>
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why} onClick={() => setUse(m)}>Use on stack</button>
                      <button type="button" className="t-btn t-btn--sm t-btn--ghost t-btn--danger" disabled={!admin || !!m.in_use_by?.length}
                        title={why || (m.in_use_by?.length ? "In use: set another MODEL on the stack first" : "")} onClick={() => setDrop(m)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        </div>
      )}
      {use && <UseModel m={use} spec={ml.stacks[use.stack]} onClose={() => setUse(null)} onDone={(id) => { setUse(null); onChanged(); if (id) onJob(id); }} />}
      {up && <Upload ml={ml} onClose={() => setUp(false)} onDone={() => { setUp(false); onChanged(); }} />}
      {drop && (
        <ConfirmBox question={`Delete model ${drop.name ?? drop.id}?`} detail="Its file and training log go. Benchmarks that name it stay." yes="Yes, delete the model"
          onCancel={() => setDrop(null)}
          onYes={async () => { await ranApi(`/api/deploy/ml/models/${drop.id}`, { method: "DELETE" }); setDrop(null); onChanged(); }} />
      )}
    </>
  );
}

/** Put a model on its stack: the ML mode and MODEL settings (merged with the stack's own), then deploy. */
function UseModel({ m, spec, onClose, onDone }: { m: Model; spec?: StackMl; onClose: () => void; onDone: (job?: string) => void }) {
  const modes = (spec?.modes ?? ["shadow"]).filter((x) => x !== "collect");
  const [mode, setMode] = useState(modes[0] ?? "closed-loop");
  const [err, setErr] = useState("");
  const save = async () => {
    setErr("");
    try {
      const c = await ranApi<Configs>(`/api/deploy/stacks/${m.stack}/configs`);
      await ranApi(`/api/deploy/stacks/${m.stack}/settings`, { method: "PUT", json: { settings: { ...c.settings, ML_MODE: mode, MODEL: m.id } } });
      const j = await ranApi<Job>(`/api/deploy/stacks/${m.stack}/all`, { method: "POST", json: {} });
      onDone(j.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <ConfirmBox
      danger={false}
      question={`Run ${m.name ?? m.id} on ${m.stack}?`}
      detail={
        <>
          <Seg options={modes.map((x) => ({ value: x, label: MODE_WORD[x] ?? x }))} value={mode} onChange={setMode} label="ML mode" />
          <p className="t-faint" style={{ marginTop: 8 }}>
            {mode === "shadow" ? "The model runs beside the baseline and is logged, not acted on." : "The model's decisions act on the cell."}{" "}
            {spec?.hot_swap ? "The DU reloads the model without a restart." : "The DU restarts to load it."} The stack is deployed now with it.
          </p>
          <ErrLine text={err} />
        </>
      }
      yes="Save and deploy"
      onCancel={onClose}
      onYes={save}
    />
  );
}

function Upload({ ml, onClose, onDone }: { ml: Ml; onClose: () => void; onDone: () => void }) {
  const stacks = Object.keys(ml.stacks);
  const [stack, setStack] = useState(stacks[0] ?? "");
  const [variant, setVariant] = useState(ml.stacks[stacks[0]]?.models[0]?.variant ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  return (
    <ConfirmBox
      danger={false}
      question="Upload a model"
      detail={
        <div className="t-ai-form" style={{ padding: 0 }}>
          <Field label="Stack">
            <select className="t-input" value={stack} onChange={(e) => { setStack(e.target.value); setVariant(ml.stacks[e.target.value]?.models[0]?.variant ?? ""); }}>
              {stacks.map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Model">
            <select className="t-input" value={variant} onChange={(e) => setVariant(e.target.value)}>
              {(ml.stacks[stack]?.models ?? []).map((m) => <option key={m.variant} value={m.variant}>{m.label ?? m.variant} ({m.file})</option>)}
            </select>
          </Field>
          <Field label="Name"><input className="t-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" /></Field>
          <Field label="File" hint="the DU's .model file (JSON), at most 900 KB">
            <input type="file" accept=".model,.json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <ErrLine text={err} />
        </div>
      }
      yes="Upload"
      onCancel={onClose}
      onYes={async () => {
        setErr("");
        if (!file) return setErr("select a file");
        try {
          await ranApi("/api/deploy/ml/models", { method: "POST", json: { stack, variant, name: name || file.name, content: await file.text() } });
          onDone();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    />
  );
}

function Benchmarks({ list, models, admin, why, onChanged }: { list?: Benchmark[]; models: Model[]; admin: boolean; why: string; onChanged: () => void }) {
  const [drop, setDrop] = useState<Benchmark | null>(null);
  if (!list) return <Empty icon="spinner" title="Reading the benchmarks" />;
  if (!list.length)
    return <Empty icon="evaluation" title="No benchmarks yet">A CSI model gets one as it trains (against zero-order hold); the ML agent records others from job logs.</Empty>;
  const nameOf = (id: string) => models.find((m) => m.id === id)?.name ?? id;
  return (
    <div className="t-ai-tall t-ai-form" style={{ paddingTop: 4 }}>
      {list.map((b) => {
        const mdl = b.results.find((r) => r.model)!;
        const others = b.results.filter((r) => !r.model);
        const best = others.reduce((a, r) => (b.lower_is_better ? Math.min(a, r.value) : Math.max(a, r.value)), b.lower_is_better ? Infinity : -Infinity);
        const beats = b.lower_is_better ? mdl.value < best : mdl.value > best;
        const pct = Number.isFinite(best) && best !== 0 ? Math.abs((mdl.value - best) / best) * 100 : null;
        const max = Math.max(...b.results.map((r) => Math.abs(r.value))) || 1;
        return (
          <div key={b.id}>
            <div className="t-row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
              <b>{b.stack}</b>
              <span className="t-faint">{nameOf(b.model)} · {b.metric}{b.unit ? ` (${b.unit})` : ""} · {b.lower_is_better ? "lower is better" : "higher is better"} · {b.kind} · {stamp(b.t * 1000)}</span>
              <Pill tone={beats ? "ok" : "warn"}>{beats ? "Beats" : "Below"} the baseline{pct != null ? ` by ${pct.toFixed(1)} %` : ""}</Pill>
              <button type="button" className="t-btn t-btn--sm t-btn--ghost t-btn--danger" style={{ marginLeft: "auto" }} disabled={!admin} title={why} onClick={() => setDrop(b)}>Delete</button>
            </div>
            <div className="t-ai-bars">
              {b.results.map((r) => (
                <div key={r.name} className={`t-ai-bars__row${r.model ? " is-model" : ""}`} title={r.note}>
                  <span>{r.name}</span>
                  <span className="t-ai-bars__track"><span className="t-ai-bars__fill" style={{ display: "block", width: `${(Math.abs(r.value) / max) * 100}%` }} /></span>
                  <span className="t-mono" style={{ textAlign: "right" }}>{r.value}</span>
                </div>
              ))}
            </div>
            {b.data && <div className="t-faint" style={{ fontSize: 13, marginTop: 4 }}>{b.data}{b.rows ? ` · ${rowsText(b.rows)} rows` : ""}</div>}
          </div>
        );
      })}
      {drop && (
        <ConfirmBox question="Delete this benchmark?" yes="Yes, delete it" onCancel={() => setDrop(null)}
          onYes={async () => { await ranApi(`/api/deploy/ml/benchmarks/${drop.id}`, { method: "DELETE" }); setDrop(null); onChanged(); }} />
      )}
    </div>
  );
}
