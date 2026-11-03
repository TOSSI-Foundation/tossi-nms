"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/utils/auth";
import { gateCheck, lastReportAt, runOrder, runSilentFor, useMlDatasets, useMlEvaluations, useMlRuns, type MlEvalModel, type MlRun, type MlRuns, type RunStatus } from "@/utils/ml";
import { Card, CardHead, Drawer, Empty, Kv, PageHead, Pill, Seg, Term, ago, dur, useNow, zoneOf } from "@/components/tossi/ui";
import { ConLine, ConMeters, ConShare, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";
import { Icon } from "@/components/tossi/Icon";
import { Idents, LineChart, Progress, RunStatusPill, Scroll, Sparkline, fmtClock, fmtMetric, fmtWhen, fmtWhenZ, inSentence, mlState, MlStale, runStatusLabel } from "@/components/tossi/ml/MlUi";

const SUB =
  "TOSSI trains the models its agents use on this network's own data: KPI telemetry, labelled incidents, change outcomes and learned fixes. Those models decide what the agents diagnose, which alarms they set aside as noise and which fixes they run, so a new version replaces the one in use only after it passes evaluation and an admin approves it.";

type View = "active" | "finished" | "all";
const ACTIVE = (r: MlRun) => r.status === "running" || r.status === "queued";
const WEEK = 7 * 86_400_000;
const MONTH = 30 * 86_400_000;

const secondsBetween = (a?: string, b?: string | number) => (a ? Math.max(0, ((typeof b === "number" ? b : b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime()) / 1000) : 0);
const leftOf = (r: MlRun, now: number) => (r.etaAt ? (new Date(r.etaAt).getTime() - now) / 1000 : null);
/**
 * What is left of a running run, in words, from the agents' own estimate: "about 15 min left". "finishing" only once it
 * is nearly done; past its estimate short of that, it says so rather than promising an end. "" when there is no
 * estimate. A run that stopped reporting is told apart by runSilentFor, never by this.
 */
const leftText = (r: MlRun, now: number) => {
  const s = leftOf(r, now);
  if (s === null) return "";
  if (s > 30) return `about ${dur(Math.round(s / 60) * 60)} left`;
  return r.progress >= 0.95 ? "finishing" : "past its estimated end";
};
const upperFirst = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : "");
/** "No progress for 22 min": a running run that has not reported for longer than it should */
const silentText = (r: MlRun, now: number) => {
  const last = lastReportAt(r);
  return runSilentFor(r, now) !== null && last ? `No progress for ${ago(last, now).replace(/ ago$/, "")}` : "";
};
const where = (r: MlRun) => (r.unit === "epoch" ? `epoch ${r.done} of ${r.total}` : `epoch ${r.epoch} of ${r.epochs}`);
/** what a queued run waits for, by the name of the run that holds its slot */
const waitText = (r: MlRun, runs: MlRun[]) => {
  const b = r.waitingFor ? runs.find((x) => x.id === r.waitingFor) : undefined;
  return b ? `Waits for ${b.name}` : "Waits for a training slot";
};

/** the version a run made, and what became of it */
function versionState(r: MlRun, models: MlEvalModel[] | null | undefined) {
  if (!r.modelOut || !models) return null;
  const m = models.find((x) => x.id === r.modelOut!.model);
  const v = m?.versions.find((x) => x.version === r.modelOut!.version);
  if (!m || !v) return null;
  const pending = m.decision?.state === "awaiting-approval" && m.decision.version === v.version;
  return { model: m, version: v, pending };
}

function ModelCell({ r, models, folded }: { r: MlRun; models: MlEvalModel[] | null | undefined; folded?: boolean }) {
  if (!r.modelOut || r.status === "failed" || r.status === "cancelled") return folded ? null : <span className="t-faint">—</span>;
  // folded under the status on narrower screens: only what a finished run made, and what became of it
  if (folded && ACTIVE(r)) return null;
  const vs = versionState(r, models);
  return (
    <div className={folded ? "t-ml-model t-ml-model--folded" : "t-ml-model"}>
      <span className={`t-mono${ACTIVE(r) ? " t-faint" : ""}`} style={{ whiteSpace: "nowrap" }}>
        {r.modelOut.model} {r.modelOut.version}
      </span>
      {ACTIVE(r) ? (
        <span className="t-cell-sub">when it finishes</span>
      ) : vs?.pending ? (
        <Pill tone="rose">Needs you</Pill>
      ) : vs?.version.state === "deployed" ? (
        <span className="t-tag t-ml-deployed">In use</span>
      ) : vs?.version.state === "retired" ? (
        <span className="t-cell-sub">Retired</span>
      ) : vs?.version.state === "candidate" ? (
        <span className="t-cell-sub">{vs.model.decision?.state === "declined" && vs.model.decision.version === vs.version.version ? "Declined" : "Candidate, not in use"}</span>
      ) : models && !vs ? (
        <span className="t-cell-sub" title="TOSSI Agents report no evaluation of this version, so nothing says whether the agents use it">
          Not evaluated
        </span>
      ) : null}
    </div>
  );
}

function StatusCell({ r, runs, models, now }: { r: MlRun; runs: MlRun[]; models: MlEvalModel[] | null | undefined; now: number }) {
  const silent = r.status === "running" ? silentText(r, now) : "";
  const left = r.status === "running" && !silent ? leftText(r, now) : "";
  return (
    <div className="t-ml-status">
      <RunStatusPill status={r.status} />
      {r.status === "running" && (
        <>
          <Progress value={r.progress} label={`${r.name}: ${Math.round(r.progress * 100)} % done`} />
          <span className="t-cell-sub t-num">
            {Math.round(r.progress * 100)} %{left && ` · ${left}`}
          </span>
          {silent && <span className="t-ml-silent">{silent}</span>}
        </>
      )}
      {r.status === "queued" && <span className="t-cell-sub">{waitText(r, runs)}</span>}
      {r.status === "failed" && r.error && <span className="t-cell-sub">{r.error.split(/[.(]/)[0]}</span>}
      {r.status === "cancelled" && <span className="t-cell-sub">{r.cancelReason?.split(":")[0] ?? "Cancelled"}</span>}
      <ModelCell r={r} models={models} folded />
    </div>
  );
}

const STATUS_TONE: Record<RunStatus, ConPartTone> = { running: "teal", queued: "info", succeeded: "ok", failed: "danger", cancelled: "idle" };
const BY_STATUS: RunStatus[] = ["running", "queued", "succeeded", "failed", "cancelled"];
/** "2 running · 1 queued · 2 succeeded": every status in a list of runs, in that order */
const byStatus = (rs: MlRun[]) =>
  BY_STATUS.map((st) => [st, rs.filter((r) => r.status === st).length] as const)
    .filter(([, n]) => n > 0)
    .map(([st, n]) => `${n} ${runStatusLabel(st).toLowerCase()}`)
    .join(" · ");

/** the run the console charts: the running run furthest along, else the newest finished one */
function leadRun(runs: MlRun[]) {
  const charted = (r: MlRun) => r.evals.values.length > 1 || r.curve.loss.values.length > 1;
  const ended = (r: MlRun) => new Date(r.endedAt ?? 0).getTime();
  return (
    runs.filter((r) => r.status === "running" && charted(r)).sort((a, b) => b.progress - a.progress)[0] ??
    runs.filter((r) => r.status === "succeeded" && charted(r)).sort((a, b) => ended(b) - ended(a))[0]
  );
}

// the lead run's result against its promotion gate as it trains; its loss when it reports no result
function LeadChart({ r }: { r: MlRun }) {
  const m = r.metric;
  const x = r.unit === "epoch" ? "epoch" : "step";
  const axis = (xs: number[]) => [`${x} ${xs[0].toLocaleString("en-GB")}`, `${x} ${xs[xs.length - 1].toLocaleString("en-GB")}${r.status === "running" ? ", now" : ""}`];
  const title = `${r.taskLabel}${r.status === "running" ? ", training now" : ""}`;
  if (m && r.evals.values.length > 1)
    return (
      <ConLine
        title={title}
        series={[{ name: inSentence(m.label), values: r.evals.values }]}
        unit={m.unit === "" ? "" : ` ${m.unit}`}
        decimals={m.unit === "%" ? 1 : m.unit === "" ? 3 : 0}
        axis={axis(r.evals.x)}
        mark={m.gate !== null ? { value: m.gate, label: "gate" } : undefined}
      />
    );
  return (
    <ConLine
      title={title}
      series={[
        { name: "training loss", values: r.curve.loss.values },
        { name: "validation", values: r.curve.valLoss.values },
      ]}
      decimals={3}
      axis={axis(r.curve.loss.x)}
    />
  );
}

function RunsConsole({ data, models, stale, now, isAdmin }: { data: MlRuns; models: MlEvalModel[] | null | undefined; stale: boolean; now: number; isAdmin: boolean }) {
  const { trainer } = data;
  const runs = [...data.runs].sort(runOrder);
  const running = runs.filter((r) => r.status === "running");
  const queued = runs.filter((r) => r.status === "queued").length;
  const silent = running.filter((r) => runSilentFor(r, now) !== null);
  const week = runs.filter((r) => now - new Date(r.startedAt ?? r.createdAt ?? 0).getTime() < WEEK);
  const finished = runs.filter((r) => (r.status === "succeeded" || r.status === "failed") && now - new Date(r.endedAt ?? 0).getTime() < MONTH);
  const ok = finished.filter((r) => r.status === "succeeded").length;
  const cancelled = runs.filter((r) => r.status === "cancelled" && now - new Date(r.endedAt ?? 0).getTime() < MONTH).length;
  const gpu = week.reduce((n, r) => n + r.gpuHours, 0);
  const waiting = models ? models.filter((m) => m.decision?.state === "awaiting-approval").length : null;
  const lead = leadRun(runs);
  const title = running.length
    ? `${running.length} ${running.length === 1 ? "model" : "models"} training now${queued ? `, ${queued} queued` : ""}`
    : queued
      ? `Nothing training, ${queued} queued`
      : "No training running";
  const counters: ConCounter[] = [
    {
      key: "now",
      label: "training now",
      value: running.length,
      of: trainer?.slots ?? null,
      tone: silent.length ? "warn" : "none",
      stale,
      title: trainer ? `${Math.min(running.length, trainer.slots)} of ${trainer.slots} training slots in use` : undefined,
    },
    { key: "queued", label: "queued", value: queued, stale },
    { key: "week", label: "runs this week", value: week.length, stale, title: byStatus(week) || "No run started in the last 7 days" },
    {
      key: "rate",
      label: "success rate, 30 days",
      value: finished.length ? Math.round((100 * ok) / finished.length) : null,
      unit: "%",
      stale,
      title: finished.length ? `${ok} of ${finished.length} finished runs${cancelled ? ` · ${cancelled} cancelled, not counted` : ""}` : "No finished runs",
    },
    { key: "gpu", label: "GPU hours this week", value: Math.round(gpu * 10) / 10, decimals: 1, unit: "h", stale, title: "GPU hours of the runs started in the last 7 days" },
    { key: "wait", label: isAdmin ? "waiting for your approval" : "waiting for an admin", value: waiting, tone: waiting ? "attn" : "none", stale, href: "/ml/evaluations", title: "Model versions that wait for an admin to promote or decline them" },
  ];
  return (
    <Console
      label="Training at a glance"
      title={title}
      sub={
        <>
          {trainer && (
            <>
              On <span className="t-mono">{trainer.host}</span> · {trainer.accelerator} · {trainer.slots} training {trainer.slots === 1 ? "slot" : "slots"}
            </>
          )}
          {silent.map((r) => (
            <span key={r.id}>
              {trainer ? " · " : ""}
              <span className="t-mono">{r.name}</span>: {silentText(r, now).toLowerCase()}
            </span>
          ))}
        </>
      }
      counters={counters}
    >
      {lead && <LeadChart r={lead} />}
      <ConShare
        title="Runs by status"
        unit={runs.length === 1 ? "run" : "runs"}
        parts={BY_STATUS.map((st) => ({ key: st, label: runStatusLabel(st).toLowerCase(), value: runs.filter((r) => r.status === st).length, tone: STATUS_TONE[st] }))}
      />
      <ConMeters
        title="Active runs"
        meta={trainer ? `${Math.min(running.length, trainer.slots)} of ${trainer.slots} slots` : undefined}
        rows={runs.filter(ACTIVE).map((r) => ({
          key: r.id,
          label: r.status === "queued" ? `${r.taskLabel}, queued` : r.taskLabel,
          value: r.status === "queued" ? null : Math.round(r.progress * 100),
          unit: " %",
          tone: (runSilentFor(r, now) !== null ? "warn" : "teal") as ConPartTone,
          title: r.status === "running" ? [where(r), silentText(r, now) || leftText(r, now)].filter(Boolean).join(" · ") : waitText(r, runs),
        }))}
      />
    </Console>
  );
}

/** the loss chart in words, for screen readers: from its first value to its last, per series */
function lossLabel(r: MlRun, xLabel: string, f: (v: number) => string) {
  const end = (v: number[]) => (v.length ? f(v[v.length - 1]) : "—");
  const t = r.curve.loss.values;
  return `Loss by ${xLabel.toLowerCase()}: training loss ${t.length ? `from ${f(t[0])} to ${end(t)}` : "not reported"}, validation loss ${r.curve.valLoss.values.length ? `to ${end(r.curve.valLoss.values)}` : "not reported"}`;
}

function RunDrawer({ r, runs, models, datasetName, now, onClose }: { r: MlRun | null; runs: MlRun[]; models: MlEvalModel[] | null | undefined; datasetName: (id: string) => string; now: number; onClose: () => void }) {
  const vs = r ? versionState(r, models) : null;
  const gates = vs ? gateCheck(vs.model, vs.version) : null;
  const blocker = r?.waitingFor ? runs.find((x) => x.id === r.waitingFor) : undefined;
  const m = r?.metric;
  const fmtLoss = (v: number) => (v === 0 ? "0" : v < 0.1 ? v.toFixed(3) : v.toFixed(2));
  const fmtM = (v: number) => (m ? fmtMetric(v, m.unit) : String(v));
  const fmtTick = (v: number) => (m ? fmtMetric(v, m.unit, true) : String(v));
  // a run that stopped early keeps its full x axis, so the chart shows how far it got
  const xMax = r && r.status !== "succeeded" ? r.total : undefined;
  const xLabel = r?.unit === "epoch" ? "Epoch" : "Step";
  return (
    <Drawer
      wide
      open={!!r}
      onClose={onClose}
      tone={r?.status === "failed" ? "down" : undefined}
      title={r?.taskLabel}
      head={
        r && (
          <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <RunStatusPill status={r.status} />
            <span className="t-tag t-mono">{r.name}</span>
            <span className="t-faint" style={{ fontSize: 14.5 }}>
              <span className="t-mono">{r.id}</span> · started by {r.by === "schedule" ? "the retraining schedule" : r.by}
              {r.startedAt ? ` · ${ago(r.startedAt, now)}` : r.createdAt ? ` · queued ${ago(r.createdAt, now)}` : ""}
            </span>
          </div>
        )
      }
      foot={
        r && vs ? (
          <Link className={`t-btn${vs.pending ? " t-btn--primary" : ""}`} href={`/ml/evaluations?model=${encodeURIComponent(vs.model.id)}`}>
            {vs.pending ? "Review the promotion" : "See its evaluation"} <Icon.chevronRight size={15} />
          </Link>
        ) : undefined
      }
    >
      {r && (
        <>
          {r.status === "running" && (
            <div className="t-ml-runprog">
              <div className="t-ml-runprog__line">
                <span className="t-ml-runprog__pct">{Math.round(r.progress * 100)} %</span>
                <span className="t-muted t-num">
                  {r.unit === "step" ? `Step ${r.done.toLocaleString("en-GB")} of ${r.total.toLocaleString("en-GB")} · ` : ""}
                  {where(r)[0].toUpperCase() + where(r).slice(1)}
                </span>
                {silentText(r, now) ? (
                  <span className="t-ml-silent t-ml-runprog__left" title={`Last report ${fmtWhenZ(lastReportAt(r))}`}>
                    {silentText(r, now)} · last report {fmtClock(lastReportAt(r)).slice(0, 5)} {zoneOf()}
                  </span>
                ) : (
                  leftText(r, now) && (
                    <span className="t-muted t-num t-ml-runprog__left">
                      {upperFirst(leftText(r, now))}
                      {r.etaAt && (leftOf(r, now) ?? 0) > 30 ? ` · ends around ${fmtClock(r.etaAt).slice(0, 5)} ${zoneOf(r.etaAt)}` : ""}
                    </span>
                  )
                )}
              </div>
              <Progress wide value={r.progress} label={`${Math.round(r.progress * 100)} % done`} />
            </div>
          )}
          {r.status === "queued" && (
            <div className="t-banner">
              <Icon.clock size={18} />
              <span>
                Waits for a training slot.{" "}
                {blocker
                  ? `It starts when ${blocker.name} finishes${!silentText(blocker, now) && (leftOf(blocker, now) ?? 0) > 30 ? `, ${leftText(blocker, now).replace("about", "in about").replace(" left", "")}` : ""}.`
                  : "It starts when a slot is free."}
              </span>
            </div>
          )}
          {r.status === "failed" && r.error && (
            <div className="t-banner t-banner--down">
              <Icon.x size={18} />
              <span>
                <Idents text={r.error} />
              </span>
            </div>
          )}
          {r.status === "cancelled" && r.cancelReason && (
            <div className="t-banner">
              <Icon.info size={18} />
              <span>
                <Idents text={r.cancelReason} />
              </span>
            </div>
          )}
          {vs?.pending && (
            <div className="t-ml-needs">
              <Pill tone="rose">Needs you</Pill>
              <span>
                <span className="t-mono">
                  {vs.model.id} {vs.version.version}
                </span>{" "}
                {gates?.failed.length
                  ? `fails ${gates.failed.length === 1 ? "a promotion gate" : `${gates.failed.length} promotion gates`} and waits for an admin's decision.`
                  : gates?.unmeasured.length
                    ? `has no result yet for ${gates.unmeasured.length === 1 ? "a promotion gate" : `${gates.unmeasured.length} promotion gates`} and waits for an admin's decision.`
                    : "passed every promotion gate and waits for an admin to promote it."}
              </span>
            </div>
          )}

          {(r.curve.loss.values.length > 1 || r.curve.valLoss.values.length > 1) && (
            <div className={m && r.evals.values.length > 1 ? "t-grid t-grid--2 t-ml-charts" : "t-ml-charts"}>
              <section>
                <div className="t-section-title">Loss</div>
                <LineChart
                  label={lossLabel(r, xLabel, fmtLoss)}
                  xLabel={xLabel}
                  xMax={xMax}
                  fromZero
                  format={fmtLoss}
                  series={[
                    { name: "Training", ...r.curve.loss },
                    { name: "Validation", ...r.curve.valLoss, emphasis: true },
                  ]}
                />
              </section>
              {m && r.evals.values.length > 1 && (
                <section>
                  <div className="t-section-title">{m.label}</div>
                  <LineChart
                    label={`${m.label} by ${xLabel.toLowerCase()}, from ${fmtM(r.evals.values[0])} to ${fmtM(r.evals.values[r.evals.values.length - 1])}${m.gate !== null ? `; the promotion gate is ${fmtM(m.gate)}` : ""}`}
                    xLabel={xLabel}
                    xMax={xMax}
                    format={fmtM}
                    tickFormat={fmtTick}
                    threshold={m.gate !== null ? { value: m.gate, label: `Gate ${fmtTick(m.gate)}` } : undefined}
                    legendRow
                    series={[{ name: m.label, ...r.evals, emphasis: true }]}
                  />
                </section>
              )}
            </div>
          )}

          <Kv
            rows={[
              ["Why", r.trigger ? <Idents key="w" text={r.trigger} /> : "—"],
              ["Base model", <span key="b" className="t-mono">{r.baseModel}</span>],
              ["Method", /\bLoRA\b/.test(r.method) ? <Term key="m" t="LoRA">{r.method}</Term> : r.method || "—"],
              [
                "Trained on",
                <span key="d" className="t-ml-links">
                  {r.datasets.map((d) => (
                    <Link key={d} href={`/ml/datasets?id=${encodeURIComponent(d)}`}>
                      {datasetName(d)}
                    </Link>
                  ))}
                </span>,
              ],
              ["Trainer", <span key="t" className="t-mono">{r.trainer || "—"}</span>],
              ...((r.startedAt
                ? [
                    ["Started", fmtWhenZ(r.startedAt)],
                    [r.status === "running" ? "Running for" : "Took", dur(secondsBetween(r.startedAt, r.status === "running" ? now : r.endedAt))],
                    ["GPU time", r.gpuHours ? `${r.gpuHours.toFixed(1)} h` : "—"],
                  ]
                : [["Queued", r.createdAt ? fmtWhenZ(r.createdAt) : "—"]]) as [string, string][]),
              [
                "Model",
                r.modelOut ? (
                  <span key="m">
                    <span className="t-mono">
                      {r.modelOut.model} {r.modelOut.version}
                    </span>
                    {r.status === "running" || r.status === "queued" ? " when it finishes" : ""}
                  </span>
                ) : r.status === "failed" ? (
                  "Nothing was saved"
                ) : (
                  "None"
                ),
              ],
              ...(m && m.value !== null
                ? ([["Result", `${fmtMetric(m.value, m.unit)} ${inSentence(m.label)}${r.status === "running" ? " so far" : ""}${m.gate !== null ? ` · gate ${fmtTick(m.gate)}` : ""}`]] as [string, string][])
                : []),
            ]}
          />

          {r.checkpoints.length > 0 && (
            <div className="t-ml-section">
              <div className="t-section-title">Checkpoints</div>
              <div className="t-ml-frame">
                <Scroll>
                  <table className="t-table t-ml-table--static">
                    <thead>
                      <tr>
                        <th>Checkpoint</th>
                        <th className="t-ml-r">Training loss</th>
                        <th className="t-ml-r">Validation loss</th>
                        {m && <th className="t-ml-r">{m.label}</th>}
                        <th className="t-ml-r">Time ({zoneOf()})</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.checkpoints.map((c) => (
                        <tr key={c.label}>
                          <td>{c.label}</td>
                          <td className="t-ml-r t-num">{c.loss === null ? "—" : fmtLoss(c.loss)}</td>
                          <td className="t-ml-r t-num">{c.valLoss === null ? "—" : fmtLoss(c.valLoss)}</td>
                          {m && <td className="t-ml-r t-num">{fmtMetric(c.metric, m.unit)}</td>}
                          <td className="t-ml-r t-num t-muted" style={{ whiteSpace: "nowrap" }}>
                            {fmtWhen(c.at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Scroll>
              </div>
            </div>
          )}

          {r.hyper.length > 0 && (
            <div className="t-ml-section">
              <div className="t-section-title">Hyper-parameters</div>
              <dl className="t-ml-hyper">
                {r.hyper.map(([k, v]) => (
                  <div key={k}>
                    <dt className="t-mono">{k}</dt>
                    <dd className="t-mono">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          {r.logs.length > 0 && (
            <div className="t-ml-section">
              <div className="t-section-title">Log</div>
              <div className="t-term">
                <div className="t-term__head">
                  <span>
                    {r.name} · {r.trainer} · times in {zoneOf()}
                  </span>
                  <span className="t-term__state">{runStatusLabel(r.status).toLowerCase()}</span>
                </div>
                <pre className="t-term__body">
                  {r.logs.map((l, i) => (
                    <div key={i} className={`t-term__line${l.level === "ok" ? " is-ok" : l.level === "error" ? " is-bad" : ""}`}>
                      <span className="t-term__time">{fmtClock(l.at)}</span>
                      {l.level === "warn" ? "warning: " : ""}
                      {l.text}
                    </div>
                  ))}
                </pre>
              </div>
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}

function RunsInner() {
  const now = useNow(10_000);
  const q = useMlRuns();
  const evals = useMlEvaluations();
  const datasets = useMlDatasets();
  const params = useSearchParams();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const [view, setView] = useState<View>("all");
  const [family, setFamily] = useState("all");

  const head = <PageHead title="Training runs" sub={SUB} />;
  const state = mlState(q, "training runs", "kpis", "Training runs");
  if (state || !q.data)
    return (
      <>
        {head}
        {state}
      </>
    );

  const data = q.data;
  const runs = [...data.runs].sort(runOrder);
  const byView = runs.filter((r) => (view === "all" ? true : view === "active" ? ACTIVE(r) : !ACTIVE(r)));
  const shown = byView.filter((r) => family === "all" || r.family === family);
  const families = Array.from(new Set(runs.map((r) => r.family)));
  const open = runs.find((r) => r.id === params.get("id")) ?? null;
  const href = (r: MlRun) => `/ml/runs?id=${encodeURIComponent(r.id)}`;
  const datasetName = (id: string) => datasets.data?.find((d) => d.id === id)?.name ?? id;

  return (
    <>
      {head}
      <RunsConsole data={data} models={evals.data} stale={q.isError} now={now} isAdmin={isAdmin} />
      <MlStale q={q} what="training runs" />

      <div className="t-row" style={{ marginBottom: 16, gap: 14, flexWrap: "wrap" }}>
        <Seg<View>
          options={[
            { value: "active", label: "Active" },
            { value: "finished", label: "Finished" },
            { value: "all", label: "All" },
          ]}
          value={view}
          onChange={setView}
          counts={{ active: runs.filter(ACTIVE).length, finished: runs.filter((r) => !ACTIVE(r)).length, all: runs.length }}
        />
        {families.length > 1 && (
          <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button className={`t-chipbtn${family === "all" ? " is-on" : ""}`} aria-pressed={family === "all"} onClick={() => setFamily("all")}>
              Every model <b>{byView.length}</b>
            </button>
            {families.map((f) => (
              <button key={f} className={`t-chipbtn${family === f ? " is-on" : ""}`} aria-pressed={family === f} onClick={() => setFamily(family === f ? "all" : f)}>
                {f} <b>{byView.filter((r) => r.family === f).length}</b>
              </button>
            ))}
          </div>
        )}
      </div>

      <Card>
        <CardHead title={view === "active" ? "Active runs" : view === "finished" ? "Finished runs" : "All runs"} meta={`${shown.length}`} />
        {shown.length === 0 ? (
          <Empty icon="kpis" title={runs.length ? "Nothing here" : "No training runs yet"}>
            {runs.length ? "No runs match this filter." : "Runs show here when TOSSI trains a model on this network's data."}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table t-ml-table">
              <thead>
                <tr>
                  <th>Run</th>
                  <th className="t-ml-col-base">Base model</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th>Result</th>
                  <th className="t-ml-col-loss">Loss</th>
                  <th className="t-ml-col-model">Model</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  // the run's name is a real link (new tab, copy link, read as a link); the rest of the row is a pointer shortcut to it
                  <tr key={r.id} className="is-clickable" onClick={() => router.push(href(r))}>
                    <td style={{ minWidth: 200, maxWidth: 240 }}>
                      <Link className="t-ml-rowlink" href={href(r)} onClick={(e) => e.stopPropagation()}>
                        {r.taskLabel}
                      </Link>
                      <div className="t-cell-sub">
                        <span className="t-mono">{r.name}</span> · <span className="t-mono">{r.id}</span>
                      </div>
                    </td>
                    <td className="t-ml-col-base">
                      <div className="t-mono t-ml-ident">{r.baseModel}</div>
                      <div className="t-cell-sub" title={r.datasets.map(datasetName).join(", ")}>
                        {r.datasets.length} {r.datasets.length === 1 ? "dataset" : "datasets"}
                      </div>
                    </td>
                    <td style={{ minWidth: 160 }}>
                      <StatusCell r={r} runs={runs} models={evals.data} now={now} />
                    </td>
                    <td className="t-num" style={{ whiteSpace: "nowrap" }}>
                      {r.startedAt ? <span title={fmtWhenZ(r.startedAt)}>{ago(r.startedAt, now)}</span> : <span className="t-faint">Not yet</span>}
                      <div className="t-cell-sub">
                        {r.status === "running"
                          ? `running ${dur(secondsBetween(r.startedAt, now))}`
                          : r.status === "queued"
                            ? `queued ${r.createdAt ? ago(r.createdAt, now) : ""}`
                            : r.startedAt
                              ? `took ${dur(secondsBetween(r.startedAt, r.endedAt))}`
                              : ""}
                      </div>
                    </td>
                    <td className="t-num" style={{ minWidth: 120, maxWidth: 160 }}>
                      {r.metric && r.metric.value !== null ? (
                        <>
                          <span className="t-ml-value">{fmtMetric(r.metric.value, r.metric.unit)}</span>
                          <div className="t-cell-sub">
                            {r.metric.label}
                            {r.status === "running" ? ", so far" : ""}
                          </div>
                        </>
                      ) : (
                        <span className="t-faint">—</span>
                      )}
                    </td>
                    <td className="t-ml-col-loss">
                      <Sparkline width={72} values={r.curve.loss.values} total={r.status !== "succeeded" ? Math.round(r.curve.loss.values.length / Math.max(r.progress, 0.01)) : undefined} />
                    </td>
                    <td className="t-ml-col-model">
                      <ModelCell r={r} models={evals.data} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>

      <RunDrawer r={open} runs={runs} models={evals.data} datasetName={datasetName} now={now} onClose={() => router.push("/ml/runs")} />
    </>
  );
}

export default function TrainingRunsPage() {
  return (
    <Suspense fallback={null}>
      <RunsInner />
    </Suspense>
  );
}
