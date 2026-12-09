// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Shared pieces of the ML Training pages: run status, progress, the loss and metric charts, dataset sources and the
// states a page shows before it has data.

import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { DatasetSourceKind, MlDataset, RunStatus } from "@/utils/ml";
import { fetchLiveSnapshot } from "@/utils/agents/live";
import { standing } from "@/utils/agents/hooks";
import type { AgentsSnapshot } from "@/utils/agents/types";
import { AgentsOffline, Card, CardHead, Empty, Pill, ago, clock, isUtc, stamp, stampZ, useNow, type Tone } from "../ui";
import { AgentGlyph } from "../agentsUi";
import { Icon, type IconName } from "../Icon";
import { known, asWords } from "@/utils/lookup";

// ------------------------------------------------------------------ formatting

const nf = (d: number) => new Intl.NumberFormat("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d });

/** a metric in its unit, with a space before it as everywhere in the NMS: 92.5 %, 0.871, 33 s, 2,460 ms. `trim` drops
 *  a ".0" (a gate of 88 % reads "88 %") */
export function fmtMetric(v: number | null | undefined, unit: string, trim = false): string {
  if (v === null || v === undefined) return "—";
  if (unit === "%") return `${nf(trim && Number.isInteger(v) ? 0 : 1).format(v)} %`;
  if (unit === "") return nf(trim ? 2 : 3).format(v);
  return `${nf(Number.isInteger(v) ? 0 : 1).format(v)} ${unit}`;
}

/**
 * a label inside a sentence: "Root-cause accuracy" becomes "root-cause accuracy". A first word that is an acronym or
 * holds a digit (F1, BLER, RRC, p95) keeps its case.
 */
export const inSentence = (s: string) => (/^[A-Z][a-z]+(?:[\s,-]|$)/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

const IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?)\b/;

/** text from the agents with its IP addresses set in mono, as identifiers are everywhere else */
export function Idents({ text }: { text: string }) {
  const parts = text.split(IPV4);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <span key={i} className="t-mono">
            {p}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

/** the difference between two values of one metric, in words a reader can say: "2.8 pts", "180 ms" */
export function fmtDelta(d: number, unit: string): string {
  const a = Math.abs(d);
  if (unit === "%") return `${nf(1).format(a)} pts`;
  if (unit === "") return nf(3).format(a);
  return `${nf(Number.isInteger(a) ? 0 : 1).format(a)} ${unit}`;
}

export const fmtCount = (n: number) => (n >= 1e6 ? `${nf(2).format(n / 1e6)} M` : nf(0).format(n));
export const fmtMb = (mb: number) => (mb >= 1000 ? `${nf(1).format(mb / 1024)} GB` : mb < 10 ? `${nf(1).format(mb)} MB` : `${nf(0).format(mb)} MB`);
// Times follow the NMS's one rule (components/tossi/ui): 24-hour, in this browser's zone or in UTC as the operator
// chose. A time on its own carries its zone (fmtWhenZ); a list names the zone once, in its header.
/** 1 Nov */
export const fmtDay = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: isUtc() ? "UTC" : undefined }) : "—");
/** 13:40:02; "" with no time */
export const fmtClock = (iso?: string) => (iso ? clock(iso) : "");
/** 1 Nov, 13:40: in a list whose header names the zone */
export const fmtWhen = (iso?: string) => (iso ? stamp(iso).replace(/:\d\d$/, "") : "—");
/** 1 Nov 2026, 13:40:02 IST: a time on its own */
export const fmtWhenZ = (iso?: string) => (iso ? stampZ(iso) : "—");
/** a share of a whole: 92 %, with one decimal under 10 % (3.1 %), as the datasets console shows it */
export const pctShare = (v: number) => {
  const p = v * 100;
  return `${nf(p > 0 && p < 9.95 ? 1 : 0).format(p)} %`;
};

// ------------------------------------------------------------------ run status

type PillIcon = (p: { size?: number; width?: number }) => JSX.Element;

/** a circle struck through: stopped on purpose (the shared icon set has no stop glyph) */
function Stopped({ size = 20, width = 1.7 }: { size?: number; width?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="8" />
      <path d="M6.6 17.4L17.4 6.6" />
    </svg>
  );
}

const STATUS: Record<RunStatus, { label: string; tone: Tone; icon?: PillIcon }> = {
  queued: { label: "Queued", tone: "idle", icon: Icon.clock },
  running: { label: "Running", tone: "info" },
  succeeded: { label: "Succeeded", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "idle", icon: Stopped },
};
export const runStatusLabel = (s: RunStatus) => known(STATUS, s, (k) => ({ label: asWords(k), tone: "idle" as Tone })).label;

export function RunStatusPill({ status }: { status: RunStatus }) {
  const s = STATUS[status];
  return (
    <Pill tone={s.tone} icon={s.icon}>
      {s.label}
    </Pill>
  );
}

// ------------------------------------------------------------------ progress and small marks

/** progress in teal on a quiet track */
export function Progress({ value, label, wide }: { value: number; label: string; wide?: boolean }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className={`t-ml-progress${wide ? " t-ml-progress--wide" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}>
      <span style={{ width: `${v * 100}%` }} />
    </div>
  );
}

/** a share as a thin bar, for label coverage */
export function Share({ value }: { value: number }) {
  return (
    <span className="t-ml-share" aria-hidden>
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </span>
  );
}

/** the loss curve in a table row: one teal line, no fill, no axes */
export function Sparkline({ values, total, width = 88, height = 24 }: { values: number[]; total?: number; width?: number; height?: number }) {
  if (values.length < 2) return <span className="t-faint">—</span>;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const n = Math.max(values.length - 1, (total ?? 0) - 1);
  const pts = values.map((v, i) => `${(i / n) * (width - 2) + 1},${hi === lo ? height / 2 : height - 2 - ((v - lo) / (hi - lo)) * (height - 4)}`).join(" ");
  return (
    <svg className="t-ml-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <polyline points={pts} />
    </svg>
  );
}

// ------------------------------------------------------------------ line chart

export type ChartSeries = { name: string; x: number[]; values: number[]; emphasis?: boolean };

function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (hi - lo < 1e-9) {
    lo -= Math.abs(lo) * 0.1 || 1;
    hi += Math.abs(hi) * 0.1 || 1;
  }
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= Math.ceil(hi / step) * step + step / 2; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** the width of an element, followed as it resizes; a callback ref, so it attaches whenever the element mounts */
export function useWidth<T extends HTMLElement>(fallback: number) {
  const [w, setW] = useState(fallback);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    o.observe(el);
    ro.current = o;
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, w] as const;
}

/**
 * Training curves. One axis. The series that matters is teal (--chart-line), any other is a quiet grey line; a legend
 * names them when there are two. A promotion gate is a dashed rule with its label. Hover or arrow keys show every
 * series at one x. The page always shows the same values in a table too, so nothing here is hover-only.
 */
export function LineChart({
  series,
  xLabel,
  xMax,
  format,
  tickFormat,
  threshold,
  fromZero,
  height = 184,
  label,
  legendRow,
}: {
  series: ChartSeries[];
  xLabel: string;
  /** extend the x axis to here, e.g. the total steps of a run still in progress */
  xMax?: number;
  format: (v: number) => string;
  /** axis ticks, when they read better rounder than the values (88% rather than 88.0%) */
  tickFormat?: (v: number) => string;
  threshold?: { value: number; label: string };
  fromZero?: boolean;
  height?: number;
  /** what the chart shows, for screen readers */
  label: string;
  /** keep the legend's row even with one series, so two charts side by side share their axes' height */
  legendRow?: boolean;
}) {
  const [box, width] = useWidth<HTMLDivElement>(520);
  const [hover, setHover] = useState<number | null>(null);
  const tipId = useId();
  const drawn = series.filter((s) => s.values.length > 0);
  // hover and keys step through the points of a series that has a line: the teal one when it has one
  const lines = drawn.filter((s) => s.values.length > 1);
  const base = lines.find((s) => s.emphasis) ?? lines[0];

  const geo = (() => {
    const xs = drawn.flatMap((s) => s.x);
    const ys = drawn.flatMap((s) => s.values).concat(threshold ? [threshold.value] : []);
    const x0 = Math.min(...xs);
    const x1 = Math.max(xMax ?? -Infinity, ...xs);
    const ticksY = niceTicks(fromZero ? 0 : Math.min(...ys), Math.max(...ys));
    const ticksX = niceTicks(x0, x1, Math.max(2, Math.min(6, Math.floor(width / 110)))).filter((t) => t >= x0 && t <= x1);
    const pad = { l: 48, r: 60, t: 10, b: 26 };
    const pw = width - pad.l - pad.r;
    const ph = height - pad.t - pad.b;
    const yLo = ticksY[0];
    const yHi = ticksY[ticksY.length - 1];
    const sx = (x: number) => pad.l + (x1 === x0 ? pw / 2 : ((x - x0) / (x1 - x0)) * pw);
    const sy = (y: number) => pad.t + ph - ((y - yLo) / (yHi - yLo || 1)) * ph;
    return { x0, x1, ticksX, ticksY, pad, pw, ph, sx, sy };
  })();

  if (!base)
    return (
      <div className="t-ml-chart">
        {legendRow && <div className="t-ml-chart__legend" aria-hidden />}
        <div className="t-ml-chart__plot t-ml-chart--empty" style={{ height }}>
          No points yet
        </div>
      </div>
    );

  const { ticksX, ticksY, pad, sx, sy, pw } = geo;
  const path = (s: ChartSeries) => s.values.map((v, i) => `${i ? "L" : "M"}${sx(s.x[i]).toFixed(1)},${sy(v).toFixed(1)}`).join("");
  const last = base.values.length - 1;
  const at = hover ?? null;
  const ax = at === null ? 0 : sx(base.x[at]);
  const valueAt = (s: ChartSeries, x: number) => {
    const i = s.x.indexOf(x);
    return i === -1 ? null : s.values[i];
  };

  const pick = (e: PointerEvent<SVGRectElement>) => {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const px = e.clientX - r.left + pad.l;
    let best = 0;
    for (let i = 1; i < base.x.length; i++) if (Math.abs(sx(base.x[i]) - px) < Math.abs(sx(base.x[best]) - px)) best = i;
    setHover(best);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const d = e.key === "ArrowLeft" ? -1 : 1;
      setHover((h) => Math.max(0, Math.min(last, (h ?? last) + d)));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setHover(e.key === "Home" ? 0 : last);
    } else if (e.key === "Escape") setHover(null);
  };

  // end labels: the teal series always, a second one only when it does not collide
  const ends = drawn
    .map((s) => ({ s, y: sy(s.values[s.values.length - 1]), x: sx(s.x[s.x.length - 1]) }))
    .sort((a, b) => Number(!!b.s.emphasis) - Number(!!a.s.emphasis));
  const shownEnds = ends.filter((e, i) => i === 0 || Math.abs(e.y - ends[0].y) >= 14);
  const tipLeft = Math.min(Math.max(ax + 12, 0), width - 188);

  return (
    <div className="t-ml-chart">
      {drawn.length > 1 ? (
        <div className="t-ml-chart__legend">
          {drawn.map((s) => (
            <span key={s.name} className="t-ml-chart__key">
              <svg width="16" height="8" aria-hidden>
                <line x1="1" y1="4" x2="15" y2="4" className={s.emphasis ? "t-ml-line" : "t-ml-line t-ml-line--quiet"} />
              </svg>
              {s.name}
            </span>
          ))}
        </div>
      ) : (
        legendRow && <div className="t-ml-chart__legend" aria-hidden />
      )}
      <div
        ref={box}
        className="t-ml-chart__plot"
        tabIndex={0}
        role="img"
        aria-label={label}
        aria-describedby={at !== null ? tipId : undefined}
        onKeyDown={key}
        onFocus={() => setHover((h) => h ?? last)}
        onBlur={() => setHover(null)}
      >
        <svg width={width} height={height} aria-hidden>
          {ticksY.map((t) => (
            <g key={`y${t}`}>
              <line x1={pad.l} x2={pad.l + pw} y1={sy(t)} y2={sy(t)} className="t-ml-grid" />
              <text x={pad.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="t-ml-tick">
                {(tickFormat ?? format)(t)}
              </text>
            </g>
          ))}
          {ticksX.map((t) => (
            <text key={`x${t}`} x={sx(t)} y={height - 6} textAnchor="middle" className="t-ml-tick">
              {t.toLocaleString("en-GB")}
            </text>
          ))}
          <text x={pad.l + pw + 24} y={height - 6} className="t-ml-tick">
            {xLabel}
          </text>
          {threshold && (
            <g>
              <line x1={pad.l} x2={pad.l + pw} y1={sy(threshold.value)} y2={sy(threshold.value)} className="t-ml-threshold" />
              {/* at the left, above the rule: curves start low there, so the label stays clear of them */}
              <text x={pad.l + 6} y={sy(threshold.value) - 5} className="t-ml-tick t-ml-tick--gate">
                {threshold.label}
              </text>
            </g>
          )}
          {drawn
            .filter((s) => !s.emphasis)
            .map((s) => (
              <path key={s.name} d={path(s)} className="t-ml-line t-ml-line--quiet" />
            ))}
          {drawn
            .filter((s) => s.emphasis)
            .map((s) => (
              <path key={s.name} d={path(s)} className="t-ml-line" />
            ))}
          {at === null &&
            shownEnds.map((e) => (
              <g key={e.s.name}>
                {e.s.emphasis && <circle cx={e.x} cy={e.y} r={4} className="t-ml-dot" />}
                <text x={e.x + 8} y={e.y} dy="0.32em" className="t-ml-endlabel">
                  {format(e.s.values[e.s.values.length - 1])}
                </text>
              </g>
            ))}
          {at !== null && (
            <g>
              <line x1={ax} x2={ax} y1={pad.t} y2={pad.t + geo.ph} className="t-ml-cross" />
              {drawn.map((s) => {
                const v = valueAt(s, base.x[at]);
                return v === null ? null : <circle key={s.name} cx={ax} cy={sy(v)} r={4} className={s.emphasis ? "t-ml-dot" : "t-ml-dot t-ml-dot--quiet"} />;
              })}
            </g>
          )}
          <rect
            x={pad.l}
            y={0}
            width={pw}
            height={height}
            fill="transparent"
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
        {at !== null && (
          <div id={tipId} className="t-ml-tip" role="status" style={{ left: tipLeft, top: 4 }}>
            <div className="t-ml-tip__head">
              {xLabel} {base.x[at].toLocaleString("en-GB")}
            </div>
            {drawn.map((s) => {
              const v = valueAt(s, base.x[at]);
              return (
                <div key={s.name} className="t-ml-tip__row">
                  <svg width="12" height="8" aria-hidden>
                    <line x1="1" y1="4" x2="11" y2="4" className={s.emphasis ? "t-ml-line" : "t-ml-line t-ml-line--quiet"} />
                  </svg>
                  <b>{v === null ? "—" : format(v)}</b>
                  <span>{s.name}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ dataset source and kind

const SOURCE_ICON: Partial<Record<DatasetSourceKind, IconName>> = { incidents: "incidents", changes: "changes", journal: "journal" };

export function SourceLabel({ source }: { source: MlDataset["source"] }) {
  const ico = SOURCE_ICON[source.kind];
  const I = ico ? Icon[ico] : null;
  return (
    <span className="t-ml-source">
      {source.kind === "core" || source.kind === "ran" ? (
        <AgentGlyph domain={source.kind} size={20} />
      ) : (
        I && (
          <span className="t-ml-source__ico">
            <I size={16} />
          </span>
        )
      )}
      <span>{source.label}</span>
    </span>
  );
}

export const KIND_LABEL: Record<MlDataset["kind"], string> = { timeseries: "Time series", events: "Labelled events", text: "Text" };

// Hashed or masked identifiers are pseudonymised, not anonymous (GDPR art. 4(5)): the data is still personal data, so
// only a dataset with none reads as clear, and one nobody has checked yet is a warning.
const PII_PILL: Record<MlDataset["pii"]["state"], { label: string; tone: Tone }> = {
  none: { label: "No personal data", tone: "ok" },
  hashed: { label: "IMSIs hashed", tone: "idle" },
  masked: { label: "Names masked", tone: "idle" },
  review: { label: "Not checked", tone: "warn" },
};
const PSEUDONYMISED = "Hashed or masked IDs are still personal data.";

export function PiiPill({ pii }: { pii: MlDataset["pii"] }) {
  const p = PII_PILL[pii.state];
  const why = pii.state === "hashed" || pii.state === "masked" ? `${pii.text.replace(/\.\s*$/, "")}. ${PSEUDONYMISED}` : pii.text;
  return (
    <span title={why}>
      <Pill tone={p.tone} icon={pii.state === "review" ? undefined : Icon.shield}>
        {p.label}
      </Pill>
    </span>
  );
}

// ------------------------------------------------------------------ states before data

// ML training is a part of TOSSI Agents that can fail while the rest of them answers: its reads fail ("agents ml/runs:
// 502") while the agents' own read answers. Its failure then reads as its own, never as TOSSI Agents not connected or
// down, which the alarm bar, Alarms and the agents pages would contradict. `alone`: why, once the agents' own read
// answered; `settling`: an ML read failed while the agents' own read has not settled yet.
function useMlFailure(error: unknown): { alone: string; settling: boolean } {
  // the agents' own read, watched and never fetched from here (enabled: false): the shell's reads keep it current, so
  // this follows it as it settles without asking TOSSI Agents again on mount (a live observer of a failed query would).
  // Its failure stands while it is asked again (useAgents' rule), so a hung TOSSI Agents never reads as settling.
  const agents = standing(["agents", "snapshot"], useQuery<AgentsSnapshot>({ queryKey: ["agents", "snapshot"], queryFn: fetchLiveSnapshot, enabled: false })).status;
  const why = error instanceof Error ? error.message : "";
  const ml = /^agents ml\//.test(why) && !/: 503$/.test(why);
  return { alone: ml && agents === "success" ? why : "", settling: ml && agents === "pending" };
}

/** An ML page with nothing to show yet because a read failed: TOSSI Agents not connected or not answering
 *  (AgentsOffline), or only their ML training not answering */
function MlOffline({ what, error }: { what: string; error: unknown }) {
  const { alone, settling } = useMlFailure(error);
  if (settling)
    return (
      <Card>
        <div className="t-ml-wait" role="status">
          <Icon.spinner size={16} className="t-spin" /> Asking TOSSI Agents for {what}…
        </div>
      </Card>
    );
  if (!alone) return <AgentsOffline what={what} />;
  return (
    <Card>
      <CardHead title="ML training not answering" />
      <Empty
        icon="agents"
        title={`No ${what} to show now`}
        action={
          <Link className="t-btn" href="/agents">
            Go to Agents
          </Link>
        }
      >
        {`TOSSI Agents answer this NMS, but their ML training has not answered since the page opened (${alone}): ${what} show here once it answers. The other TOSSI Agents pages read as usual.`}
      </Empty>
    </Card>
  );
}

/**
 * What a page shows while it has no data: asking, not connected (an error before any answer), or connected without
 * ML training (TOSSI Agents answered without the list). Returns null once there is data, also when a later poll
 * failed: the page then shows its last answer under <MlStale>.
 */
export function mlState<T>(q: UseQueryResult<T | null>, what: string, icon: IconName, title: string): ReactNode | null {
  if (q.isPending)
    return (
      <Card>
        <div className="t-ml-wait" role="status">
          <Icon.spinner size={16} className="t-spin" /> Asking TOSSI Agents for {what}…
        </div>
      </Card>
    );
  // no list to fall back on: an error before any answer, or an earlier "no ML training" answer that can no longer be confirmed
  if (q.isError && (q.data === undefined || q.data === null)) return <MlOffline what={what} error={q.error} />;
  if (q.data === null)
    return (
      <Card>
        <CardHead title={title} meta="TOSSI Agents connected" />
        <Empty icon={icon} title={`No ${what} yet`}>
          No {what} reported yet. They show here once TOSSI trains models on this network&apos;s data.
        </Empty>
      </Card>
    );
  return null;
}

/**
 * Above a page's data once TOSSI Agents stop answering: what is below is their last answer, and Retry asks again.
 * The page keeps polling slowly on its own, so the banner goes once they answer.
 */
export function MlStale({ q, what }: { q: UseQueryResult<unknown>; what: string }) {
  // an ML read failing while TOSSI Agents answer: their ML training stopped, not the agents
  const alone = !!useMlFailure(q.error).alone;
  if (!q.isError || q.data === undefined || q.data === null) return null;
  return <StaleBanner updatedAt={q.dataUpdatedAt} what={what} alone={alone} fetching={q.isFetching} retry={() => void q.refetch()} />;
}

// its own clock, so only the banner re-renders as the time ticks
function StaleBanner({ updatedAt, what, alone, fetching, retry }: { updatedAt: number; what: string; alone: boolean; fetching: boolean; retry: () => void }) {
  const now = useNow(10_000);
  const since = updatedAt ? ago(new Date(updatedAt).toISOString(), now).replace(/ ago$/, "") : "";
  return (
    <div className="t-banner t-banner--warn t-ml-banner" title={updatedAt ? `Last answer from TOSSI Agents: ${stampZ(updatedAt)}` : undefined}>
      <Icon.info size={16} />
      {/* only the fixed sentence is announced; the time ticks, so it stays outside the alert */}
      <span className="t-ml-banner__text">
        <span role="alert">{alone ? "TOSSI Agents answer, but their ML training stopped answering." : "TOSSI Agents stopped answering."}</span>{" "}
        {since ? `Not updated for ${since}; the` : "The"} {what} below are from {alone ? "its" : "their"} last answer.
      </span>
      <button type="button" className="t-btn t-btn--sm" disabled={fetching} onClick={retry}>
        {fetching ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}

/**
 * A horizontally scrolling frame, so a wide table never widens the page. It is also the size container the ML tables
 * query to drop or fold columns, so from 1024 px up nothing scrolls. When a table still does not fit (a phone), its
 * scrollbar stays visible, even with overlay scrollbars, and the frame takes keyboard focus so arrow keys scroll it.
 */
export function Scroll({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(false);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => setOver(el.scrollWidth > el.clientWidth + 1);
    const o = new ResizeObserver(check);
    o.observe(el);
    if (el.firstElementChild) o.observe(el.firstElementChild);
    ro.current = o;
    check();
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return (
    <div className={`t-ml-scroll${over ? " is-over" : ""}`} ref={ref} tabIndex={over ? 0 : undefined} role={over ? "region" : undefined} aria-label={over ? "Table, scrolls sideways" : undefined}>
      {children}
    </div>
  );
}
