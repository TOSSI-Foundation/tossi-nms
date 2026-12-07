// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Pill, Term, zoneOf, type Tone } from "@/components/tossi/ui";
import { SevBadge } from "@/components/tossi/Severity";
import { clockS, plmnText, type CellCfg } from "@/utils/ran/api";

// Series colours, one fixed order (never cycled): downlink, uplink, a third series. Each theme has its own steps in
// _tokens.scss (--series-1..3), checked for colour-blind separation and contrast on its surfaces and on the console.
export const DL = "var(--series-1)";
export const UL = "var(--series-2)";
export const S3 = "var(--series-3)";
/** a single series: the chart line colour */
export const ONE = "var(--chart-line)";

// ITU-T X.733 severities: critical (service down), major (degraded), minor (may degrade); colour never stands alone,
// the pill carries an icon and the word
export const SEVERITY: Record<string, { tone: Tone; label: string }> = {
  critical: { tone: "danger", label: "Critical" },
  major: { tone: "danger", label: "Major" },
  minor: { tone: "warn", label: "Minor" },
  info: { tone: "idle", label: "Info" },
};
/** An alarm's or event's severity in words: X.733 has no "info" alarm, so the backend's "info" on an alarm reads as a
 *  warning; an event keeps "Info" (it is a notice, not a fault). */
export const severityOf = (a: { kind: string; severity: string }) =>
  a.kind === "alarm" && a.severity === "info" ? { tone: "idle" as Tone, label: "Warning" } : SEVERITY[a.severity] ?? { tone: "idle" as Tone, label: a.severity };

/** An alarm's or event's severity as the rest of the NMS shows it (the X.733 badge); an "info" event is a notice. */
export function RanSeverity({ a }: { a: { kind: string; severity: "critical" | "major" | "minor" | "info" } }) {
  if (a.kind === "event" && a.severity === "info")
    return (
      <Pill tone="idle" dot={false}>
        Info
      </Pill>
    );
  return <SevBadge s={a.severity === "info" ? "warning" : a.severity} />;
}

export const PROC_TONE: Record<string, Tone> = { running: "ok", stopping: "warn", stopped: "idle", failed: "danger" };

export type Series = { key: string; label: string; color: string };

/** The legend of a chart with two or more series. */
export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <div className="t-ranchart__legend">
      {series.map((s) => (
        <span key={s.key}>
          <i style={{ background: s.color }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

const fmtDefault = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));

/** Any metrics over time with a hover crosshair: one y-axis, gaps where a series has no value. */
export function LineChart({
  data,
  series,
  height = 190,
  unit = "",
  fmt = fmtDefault,
  min,
  empty = "No data yet",
}: {
  data: ({ t: number } & Record<string, number | null | undefined>)[];
  series: Series[];
  height?: number;
  unit?: string;
  fmt?: (v: number) => string;
  min?: number;
  empty?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  // drawn at its real pixel width, so the axis text keeps its size on narrow screens
  const [W, setW] = useState(640);
  const box = useRef<HTMLDivElement>(null);
  const pts = data.filter((d) => series.some((s) => typeof d[s.key] === "number"));
  const drawn = pts.length >= 2;
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [drawn]);
  if (!drawn) return <div className="t-ranchart__empty">{empty}</div>;

  const H = height, L = 44, R = 16, T = 10, B = 22;
  const vals = pts.flatMap((d) => series.map((s) => d[s.key]).filter((v): v is number => typeof v === "number"));
  let lo = min ?? Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) {
    hi += 1;
    lo = min ?? lo - 1;
  }
  const pad = (hi - lo) * 0.08;
  hi += pad;
  if (min === undefined) lo -= pad;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = (k: string) => {
    let d = "", pen = false;
    for (const p of pts) {
      const v = p[k];
      if (typeof v !== "number") {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(p.t).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    }
    return d;
  };
  const ticks = [lo, (lo + hi) / 2, hi];
  const h = hover != null ? pts[hover] : null;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (t1 - t0);
    let best = 0;
    pts.forEach((d, i) => {
      if (Math.abs(d.t - t) < Math.abs(pts[best].t - t)) best = i;
    });
    setHover(best);
  };
  const last = pts[pts.length - 1];
  return (
    <div ref={box} className="t-ranchart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ height: H }}
        onPointerDown={onMove}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${series.map((s) => s.label).join(" and ")} from ${clockS(t0)} to ${clockS(t1)} ${zoneOf(t1 * 1000)}${unit ? `, in ${unit}` : ""}, latest ${series
          .filter((s) => typeof last[s.key] === "number")
          .map((s) => `${s.label} ${fmt(last[s.key] as number)}`)
          .join(", ")}`}
      >
        {ticks.map((v, i) =>
          i > 0 && fmt(v) === fmt(ticks[i - 1]) ? null : (
            <g key={i}>
              <line className="t-ranchart__grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
              <text className="t-ranchart__tick" x={L - 8} y={y(v) + 4} textAnchor="end">
                {fmt(v)}
              </text>
            </g>
          ),
        )}
        <text className="t-ranchart__tick" x={L} y={H - 4}>
          {clockS(t0)}
        </text>
        {/* the zone once, on the latest time: every chart's axis reads in it */}
        <text className="t-ranchart__tick" x={W - R} y={H - 4} textAnchor="end">
          {`${clockS(t1)} ${zoneOf(t1 * 1000)}`}
        </text>
        {series.map((s) => (
          <path key={s.key} className="t-ranchart__line" d={path(s.key)} style={{ stroke: s.color }} />
        ))}
        {h && (
          <g>
            <line className="t-ranchart__cross" x1={x(h.t)} x2={x(h.t)} y1={T} y2={H - B} />
            {series.map(
              (s) =>
                typeof h[s.key] === "number" && (
                  <circle key={s.key} className="t-ranchart__dot" cx={x(h.t)} cy={y(h[s.key] as number)} r={4} style={{ fill: s.color }} />
                ),
            )}
          </g>
        )}
      </svg>
      {h && (
        <div
          className="t-ranchart__tip"
          // right of the crosshair on the chart's left half, left of it on the right half: it never leaves the chart
          style={x(h.t) / W > 0.5 ? { right: `${(1 - x(h.t) / W) * 100}%` } : { left: `${(x(h.t) / W) * 100}%` }}
        >
          <div className="t-ranchart__tip-time">{clockS(h.t)}</div>
          {series.map(
            (s) =>
              typeof h[s.key] === "number" && (
                <div key={s.key}>
                  <i style={{ background: s.color }} /> {s.label} <b>{fmt(h[s.key] as number)}</b> {unit}
                </div>
              ),
          )}
        </div>
      )}
    </div>
  );
}

/** DL/UL throughput over time, in Mbit/s. */
export function ThroughputChart({ data, height = 190 }: { data: { t: number; dl: number; ul: number }[]; height?: number }) {
  return (
    <LineChart
      data={data.map((d) => ({ t: d.t, dl: d.dl / 1e6, ul: d.ul / 1e6 }))}
      height={height}
      unit="Mbit/s"
      min={0}
      series={[
        { key: "dl", label: "DL", color: DL },
        { key: "ul", label: "UL", color: UL },
      ]}
    />
  );
}

/** The configured cell in operator terms: its network (PLMN, TAC), band, bandwidth and PRBs, numerology, carrier,
 *  duplex and TDD pattern, antennas. `prbs` is the scheduler's count, when the cell reports one. */
export function CellConfig({ cfg, prbs }: { cfg?: CellCfg | null; prbs?: number }) {
  if (!cfg)
    return <div className="t-rancfg__none">Cell configuration unknown: this gNB was not started from a config the RAN backend can read.</div>;
  // the gNB's config gives the DL carrier as an NR-ARFCN at the carrier's centre; the backend turns it into MHz
  const facts: { k: string; label: ReactNode; v: ReactNode }[] = [
    { k: "plmn", label: <Term t="PLMN" />, v: plmnText(cfg.plmn) },
    { k: "tac", label: <Term t="TAC" />, v: cfg.tac == null ? "—" : String(cfg.tac) },
    { k: "band", label: "Band", v: `n${cfg.band}` },
    { k: "bw", label: "Bandwidth", v: `${cfg.bw_mhz} MHz${prbs ? `, ${prbs} PRBs` : ""}` },
    { k: "scs", label: <Term t="SCS" />, v: `${cfg.scs_khz} kHz` },
    { k: "freq", label: "DL centre frequency", v: cfg.dl_mhz ? `${cfg.dl_mhz} MHz` : "—" },
    { k: "arfcn", label: <><Term t="NR-ARFCN" /> (DL)</>, v: String(cfg.dl_arfcn) },
    { k: "duplex", label: "Duplex", v: <Term t={cfg.duplex} /> },
    { k: "ant", label: "Antennas", v: `${cfg.antennas_dl}T${cfg.antennas_ul}R` },
  ];
  return (
    <div className="t-rancfg">
      <dl className="t-rancfg__facts">
        {facts.map((f) => (
          <div key={f.k}>
            <dt>{f.label}</dt>
            <dd>{f.v}</dd>
          </div>
        ))}
      </dl>
      {cfg.tdd && (
        <div className="t-rancfg__tdd">
          <span className="t-rancfg__tdd-label">TDD pattern</span>
          <span className="t-rancfg__pattern" aria-label={`TDD pattern ${cfg.tdd.pattern.split("").join(" ")}`}>
            {cfg.tdd.pattern.split("").map((c, i) => (
              <b key={i} className={`is-${c.toLowerCase()}`}>
                {c}
              </b>
            ))}
          </span>
          <span className="t-rancfg__tdd-note">
            {cfg.tdd.period_slots} slots = {((cfg.tdd.period_slots * 15) / cfg.scs_khz).toFixed(cfg.scs_khz > 15 ? 1 : 0)} ms. D downlink, S
            special ({cfg.tdd.dl_symbols} DL / {cfg.tdd.ul_symbols} UL symbols), U uplink.
            {cfg.tdd.default ? " The OCUDU default." : ""}
          </span>
        </div>
      )}
    </div>
  );
}
