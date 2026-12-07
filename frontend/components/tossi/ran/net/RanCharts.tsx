// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Seg, Term } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { DL, Legend, LineChart, ONE, S3, UL, type Series } from "@/components/tossi/ran/charts";
import { hex, mbps, pct, type Cell, type Sample, type Ue } from "@/utils/ran/api";
import { cqiOf, cqiPoor, sliceText, withUnit } from "./common";

const n = (v: number | null | undefined, d = 1) => (typeof v === "number" ? v.toFixed(d) : "—");
/**
 * A value of the latest report. The UEs' quality (CQI, SNR, MCS, BLER) is none when that report has no UE: never the
 * quality of UEs gone since. BLER needs 20 transport blocks in a report, so a quiet second takes the newest of the 10 s
 * before it.
 */
export const latest = (h: Sample[], k: string) => {
  const end = h[h.length - 1];
  if (!end || (BY_UES.has(k) && !(end.ues > 0))) return undefined;
  return [...h].reverse().find((s) => end.t - s.t <= 10 && typeof s[k] === "number")?.[k] as number | undefined;
};
const toPct = (h: Sample[]) =>
  h.map((s) => ({
    ...s,
    dl_bler: s.dl_bler == null ? null : 100 * s.dl_bler,
    ul_bler: s.ul_bler == null ? null : 100 * s.ul_bler,
    dl: s.dl / 1e6,
    ul: s.ul / 1e6,
  }));

/** A value that needs a look: an alert mark beside it, and the words for a screen reader. */
export function Bad({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <span className="t-ran-bad">
      <Icon.alert size={13} width={2.6} />
      {children}
      <span className="u-off-screen"> (needs a look)</span>
    </span>
  );
}

/** One time series card: its title, a legend for two or more series and the chart, or "Not reported". */
export function ChartCard({
  title,
  unit,
  data,
  series,
  min,
  fmt,
  height = 150,
}: {
  title: string;
  unit?: string;
  data: Sample[];
  series: Series[];
  min?: number;
  fmt?: (v: number) => string;
  height?: number;
}) {
  const seen = series.filter((s) => data.some((d) => typeof d[s.key] === "number"));
  return (
    <figure className="t-ran-chart">
      <figcaption className="t-ran-chart__head">
        <span className="t-ran-chart__title">
          {title}
          {unit && <span className="t-ran-chart__unit"> {unit}</span>}
        </span>
        <Legend series={seen} />
      </figcaption>
      {seen.length ? (
        <LineChart data={data} series={seen} unit={unit} min={min} fmt={fmt} height={height} />
      ) : (
        <div className="t-ran-chart__none">Not reported</div>
      )}
    </figure>
  );
}

/** Bars of one report (PRBs per TDD slot, the latency histogram); `warn` marks bars past a limit, named in `note`. */
export function BarChart({
  title,
  values,
  labels,
  unit,
  color = ONE,
  warn,
  note,
}: {
  title: string;
  values?: number[];
  labels?: string[];
  unit?: string;
  color?: string;
  warn?: boolean[];
  note?: ReactNode;
}) {
  if (!values?.length) return null;
  const max = Math.max(1, ...values);
  const name = (i: number) => labels?.[i] ?? String(i);
  return (
    <figure className="t-ran-chart">
      <figcaption className="t-ran-chart__head">
        <span className="t-ran-chart__title">
          {title}
          {unit && <span className="t-ran-chart__unit"> {unit}</span>}
        </span>
        {note && <span className="t-ran-chart__note">{note}</span>}
      </figcaption>
      <div className="t-ran-bars" role="img" aria-label={`${title}: ${values.map((v, i) => `${name(i)} ${v}${warn?.[i] ? " (over the limit)" : ""}`).join(", ")}`}>
        {values.map((v, i) => (
          <div key={i} className="t-ran-bars__col" title={`${name(i)}: ${v}`}>
            <span className="t-ran-bars__v">{v || ""}</span>
            <span
              className={`t-ran-bars__bar${warn?.[i] ? " is-warn" : ""}`}
              style={{ height: `${(100 * v) / max}%`, ...(warn?.[i] ? {} : { background: color }) }}
            />
            <span className="t-ran-bars__l">{name(i)}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

export type Tile = { label: string; value: ReactNode; unit?: string; bad?: boolean; accent?: string; title?: string };

/** Headline numbers in a row of tiles; a series colour on top ties a tile to its chart, an alert mark flags it. */
export function Tiles({ items }: { items: Tile[] }) {
  return (
    <ul className="t-ran-tiles">
      {items.map((x) => (
        <li key={x.label} className={x.bad ? "is-bad" : undefined} style={x.accent && !x.bad ? { borderTopColor: x.accent } : undefined} title={x.title}>
          <span className="t-ran-tiles__label">{x.label}</span>
          <span className="t-ran-tiles__value">
            <Bad on={!!x.bad}>{x.value}</Bad>
            {x.unit && x.value !== "—" && <span className="t-ran-tiles__unit"> {x.unit}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** How far back the scheduler-health tiles look (scheduler latency, late HARQs). Judged on one 1 s report, their marks
 *  came and went every few seconds; TOSSI Agents' DU agent judges late HARQs over its 30 s report as well. */
const HEALTH_S = 30;

/** Late HARQs that need a look, as TOSSI Agents' DU agent judges them: 1 % or more of the DL and UL slots their reports
 *  cover. Any at all when those slots are not known. */
export const lateNeedsLook = (late: number, slots?: number) => (slots ? late >= 0.01 * slots : late > 0);

/** The DL and UL slots one scheduler report covers, summed over `cells`; undefined when one of them does not say. */
export function reportSlots(cells: Cell[]) {
  let t = 0;
  for (const c of cells) {
    const dl = c.metrics.nof_dl_slots, ul = c.metrics.nof_ul_slots;
    if (typeof dl !== "number" || typeof ul !== "number") return undefined;
    t += dl + ul;
  }
  return t || undefined;
}

/** Headline numbers of a cell from its latest report, or of the network when `many` (aggregate() of the reporting
 *  cells: rates and counts summed, PRB usage weighted by the PRBs each cell offers, quality weighted by each cell's UEs).
 *  Scheduler latency and late HARQs are judged over the last 30 s; `slots`: the DL and UL slots one report covers. */
export function cellTiles(h: Sample[], many = false, slots?: number): Tile[] {
  const v = (k: string) => latest(h, k);
  const end = h[h.length - 1];
  const recent = end ? h.filter((s) => end.t - s.t < HEALTH_S) : [];
  const late = recent.some((s) => typeof s.late_dl === "number" || typeof s.late_ul === "number")
    ? recent.reduce((t, s) => t + (s.late_dl ?? 0) + (s.late_ul ?? 0), 0)
    : undefined;
  const worst = Math.max(-Infinity, ...recent.map((s) => (typeof s.lat_max === "number" ? s.lat_max : -Infinity)));
  const sum = many ? "Summed over the reporting cells, latest report" : "Latest report";
  const byUe = many ? "Weighted by each reporting cell's UEs, latest report" : "Over the cell's UEs, latest report";
  return [
    { label: "UEs", value: v("ues") ?? "—", title: sum },
    { label: "DL", value: mbps(v("dl")), unit: "Mbit/s", accent: DL, title: sum },
    { label: "UL", value: mbps(v("ul")), unit: "Mbit/s", accent: UL, title: sum },
    { label: "DL PRB usage", value: n(v("dl_prb"), 0), unit: "%", accent: DL, title: many ? "PRBs used of all the reporting cells' DL PRBs (each cell's PRBs times its DL slots), latest report" : "Share of the cell's PRBs scheduled, latest report" },
    { label: "UL PRB usage", value: n(v("ul_prb"), 0), unit: "%", accent: UL, title: many ? "PRBs used of all the reporting cells' UL PRBs (each cell's PRBs times its UL slots), latest report" : "Share of the cell's PRBs scheduled, latest report" },
    { label: "DL BLER", value: pct(v("dl_bler")), bad: (v("dl_bler") ?? 0) > 0.1, title: `Marked above 10 %, the level of the backend's alarm on one UE. ${byUe}` },
    { label: "UL BLER", value: pct(v("ul_bler")), bad: (v("ul_bler") ?? 0) > 0.1, title: `Marked above 10 %, the level of the backend's alarm on one UE. ${byUe}` },
    { label: "Average CQI", value: n(cqiOf(v("cqi"))), bad: cqiPoor(v("cqi")), title: `0 to 15, higher is better. Marked below 7; the backend's Low CQI alarm is below 5. ${byUe}` },
    { label: "Average PUSCH SNR", value: n(v("snr")), unit: "dB", bad: (v("snr") ?? 99) < 5, title: `Marked below 5 dB; the backend's Low SNR alarm is below 3 dB. ${byUe}` },
    { label: "Average MCS DL / UL", value: `${n(v("dl_mcs"), 0)} / ${n(v("ul_mcs"), 0)}`, title: `Higher carries more bits. ${byUe}` },
    { label: "Scheduler latency", value: n(v("lat_avg"), 0), unit: "µs", bad: worst > 400, title: `The average, latest report; marked while the maximum passed 400 µs in the last ${HEALTH_S} s` },
    {
      label: "Late HARQs",
      value: late ?? "—",
      bad: late !== undefined && lateNeedsLook(late, slots && slots * recent.length),
      title: `DL and UL, in the last ${HEALTH_S} s${many ? ", summed over the reporting cells" : ""}; marked ${
        slots ? "at 1 % of those reports' slots or more, as TOSSI Agents' DU agent judges them" : "above 0"
      }`,
    },
  ];
}

const bytes = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}k` : v.toFixed(0));
const whole = (v: number) => v.toFixed(0);

/** Every time series a cell reports, one card each, then the bars of its latest report. */
const CELL_GROUPS = ["Throughput", "Link quality", "Load", "Scheduling"] as const;
type CellGroup = (typeof CELL_GROUPS)[number];

export function CellCharts({ history, cell }: { history: Sample[]; cell?: Cell }) {
  const [group, setGroup] = useState<CellGroup | "All">("Throughput");
  const h = toPct(history);
  const m = cell?.metrics;
  const pattern = cell?.config?.tdd?.pattern;
  const slotLabels = (vals?: number[]) => vals?.map((_, i) => (pattern?.length === vals.length ? `${i}${pattern[i]}` : String(i)));
  const pdsch = m?.pdsch_prbs_used_per_tdd_slot_idx as number[] | undefined;
  const pusch = m?.pusch_prbs_used_per_tdd_slot_idx as number[] | undefined;
  const hist = m?.latency_histogram as number[] | undefined;
  // the cell's charts in groups, as a UE's radio KPIs are (one group at a time, or all)
  const charts: [CellGroup, ReactNode][] = [
    ["Throughput", <ChartCard key="Throughput" title="Throughput" unit="Mbit/s" data={h} min={0} series={[{ key: "dl", label: "DL", color: DL }, { key: "ul", label: "UL", color: UL }]} />],
    ["Throughput", <ChartCard key="Connected UEs" title="Connected UEs" data={h} min={0} fmt={whole} series={[{ key: "ues", label: "UEs", color: ONE }]} />],
    ["Throughput", <ChartCard key="Buffers" title="Buffers" unit="bytes" data={h} min={0} fmt={bytes} series={[{ key: "dl_bs", label: "DL buffer", color: DL }, { key: "bsr", label: "UL BSR", color: UL }]} />],
    ["Link quality", <ChartCard key="BLER" title="BLER" unit="%" data={h} min={0} series={[{ key: "dl_bler", label: "DL", color: DL }, { key: "ul_bler", label: "UL", color: UL }]} />],
    ["Link quality", <ChartCard key="Average CQI" title="Average CQI" data={h} min={0} series={[{ key: "cqi", label: "CQI", color: ONE }]} />],
    ["Link quality", <ChartCard key="Average MCS" title="Average MCS" data={h} min={0} series={[{ key: "dl_mcs", label: "DL", color: DL }, { key: "ul_mcs", label: "UL", color: UL }]} />],
    ["Link quality", <ChartCard key="Average PUSCH SNR" title="Average PUSCH SNR" unit="dB" data={h} series={[{ key: "snr", label: "SNR", color: ONE }]} />],
    ["Load", <ChartCard key="PRB usage" title="PRB usage" unit="%" data={h} min={0} series={[{ key: "dl_prb", label: "DL", color: DL }, { key: "ul_prb", label: "UL", color: UL }]} />],
    ["Load", <ChartCard key="PUCCH RB usage" title="PUCCH RB usage" unit="avg" data={h} min={0} series={[{ key: "pucch_rb", label: "PUCCH RBs", color: ONE }]} />],
    ["Load", <BarChart key="DL PRBs per TDD slot" title="DL PRBs per TDD slot" unit="latest report" values={pdsch} labels={slotLabels(pdsch)} color={DL} />],
    ["Load", <BarChart key="UL PRBs per TDD slot" title="UL PRBs per TDD slot" unit="latest report" values={pusch} labels={slotLabels(pusch)} color={UL} />],
    [
      "Scheduling",
      <ChartCard
        key="Scheduler latency"
        title="Scheduler latency"
        unit="µs"
        data={h}
        min={0}
        fmt={whole}
        series={[
          { key: "lat_avg", label: "Average", color: DL },
          { key: "lat_max", label: "Max", color: S3 },
        ]}
      />,
    ],
    [
      "Scheduling",
      <BarChart
        key="Scheduler latency histogram"
        title="Scheduler latency histogram"
        unit="slots per 50 µs bin"
        values={hist}
        labels={hist?.map((_, i) => `${i * 50}`)}
        warn={hist?.map((_, i) => i >= 8)}
        note={
          <>
            <i className="t-ran-chart__warnkey" /> 400 µs and over
          </>
        }
      />,
    ],
    // five failure counters are two charts, so no chart needs more than three series colours
    [
      "Scheduling",
      <ChartCard
        key="Late HARQs"
        title="Late HARQs"
        unit="per report"
        data={h}
        min={0}
        fmt={whole}
        series={[
          { key: "late_dl", label: "DL", color: DL },
          { key: "late_ul", label: "UL", color: UL },
        ]}
      />,
    ],
    [
      "Scheduling",
      <ChartCard
        key="Allocation failures"
        title="Allocation failures"
        unit="per report"
        data={h}
        min={0}
        fmt={whole}
        series={[
          { key: "pdcch_fail", label: "PDCCH", color: DL },
          { key: "uci_fail", label: "UCI", color: UL },
          { key: "err_ind", label: "Error indications", color: S3 },
        ]}
      />,
    ],
    [
      "Scheduling",
      <ChartCard
        key="Random access"
        title="Random access"
        unit="per report"
        data={h}
        min={0}
        fmt={whole}
        series={[
          { key: "prach", label: "PRACH preambles", color: DL },
          { key: "msg3_ok", label: "Msg3 ok", color: UL },
          { key: "msg3_nok", label: "Msg3 failed", color: S3 },
        ]}
      />,
    ],
  ];
  const shown = group === "All" ? charts : charts.filter(([g]) => g === group);
  return (
    <div className="t-ran-cellcharts">
      <Seg
        label="Chart group"
        options={[...CELL_GROUPS, "All"] as (CellGroup | "All")[]}
        value={group}
        onChange={setGroup}
        counts={Object.fromEntries([...CELL_GROUPS.map((g) => [g, charts.filter(([x]) => x === g).length]), ["All", charts.length]])}
      />
      <div className="t-ran-charts">
        {shown.map(([, el]) => el)}
      </div>
    </div>
  );
}

const SUM = new Set(["dl", "ul", "ues", "prach", "msg3_ok", "msg3_nok", "late_dl", "late_ul", "pdcch_fail", "uci_fail", "err_ind", "dl_bs", "bsr"]);
const MAX = new Set(["lat_max"]);
// channel quality counts per UE, so a busy cell weighs more than a quiet one; PRB usage counts per PRB the cell offers
// in that direction (its PRBs times its DL or UL slots per report), so a 100 MHz cell weighs more than a 20 MHz one, and a
// TDD pattern with more UL slots weighs more in the uplink
const BY_UES = new Set(["cqi", "snr", "dl_mcs", "ul_mcs", "dl_bler", "ul_bler"]);

/**
 * Network-wide series, per whole second: throughput, UEs, buffers and counters summed; PRB usage weighted by the PRBs
 * each cell offers (PRBs used over PRBs offered); CQI, SNR, MCS and BLER weighted by each cell's UEs; the worst
 * scheduler latency the maximum. Seconds at either end that not every cell has reported yet are left out, so the latest
 * value never shows half a network.
 */
export function aggregate(cells: Cell[]): Sample[] {
  if (cells.length === 1) return cells[0].history;
  const by = new Map<number, { n: number; v: Record<string, number>; w: Record<string, number> }>();
  for (const c of cells) {
    const m = (k: string) => (typeof c.metrics[k] === "number" && (c.metrics[k] as number) > 0 ? (c.metrics[k] as number) : 1);
    // the PRBs a cell offers per report in each direction
    const offered: Record<string, number> = { dl_prb: m("nof_prbs") * m("nof_dl_slots"), ul_prb: m("nof_prbs") * m("nof_ul_slots") };
    for (const s of c.history) {
      const k = Math.round(s.t);
      const b = by.get(k) ?? { n: 0, v: {}, w: {} };
      b.n += 1;
      const ues = typeof s.ues === "number" ? s.ues : 0;
      for (const [key, x] of Object.entries(s)) {
        if (key === "t" || typeof x !== "number") continue;
        if (SUM.has(key)) b.v[key] = (b.v[key] ?? 0) + x;
        else if (MAX.has(key)) b.v[key] = Math.max(b.v[key] ?? -Infinity, x);
        else {
          const wt = BY_UES.has(key) ? ues : offered[key] ?? 1;
          // a cell with no UE has no say in the network's channel quality
          if (wt <= 0) continue;
          b.v[key] = (b.v[key] ?? 0) + x * wt;
          b.w[key] = (b.w[key] ?? 0) + wt;
        }
      }
      by.set(k, b);
    }
  }
  const bins = Array.from(by.entries()).sort((a, b) => a[0] - b[0]);
  const full = Math.max(0, ...bins.map(([, b]) => b.n));
  let i = 0, j = bins.length;
  while (i < j && bins[i][1].n < full) i++;
  while (j > i && bins[j - 1][1].n < full) j--;
  return bins.slice(i, j).map(([t, { v, w }]) => {
    const out: Sample = { t, dl: 0, ul: 0, ues: 0 };
    for (const [key, x] of Object.entries(v)) out[key] = key in w ? x / w[key] : x;
    return out;
  });
}

// header, the value it sorts by, the glossary entry that explains it
const COLS: [string, keyof Ue | null, string?][] = [
  ["RNTI", "rnti", "RNTI"],
  ["PCI", "pci", "PCI"],
  ["Slice", "sst", "S-NSSAI"],
  ["CQI", "cqi", "CQI"],
  ["RI", null, "RI"],
  ["DL MCS", "dl_mcs", "MCS"],
  ["UL MCS", "ul_mcs", "MCS"],
  ["DL Mbit/s", "dl_brate"],
  ["UL Mbit/s", "ul_brate"],
  ["DL BLER", "dl_bler", "BLER"],
  ["UL BLER", "ul_bler", "BLER"],
  ["PUSCH SNR", "pusch_snr_db", "SNR"],
  ["PUSCH RSRP", "pusch_rsrp_db", "PUSCH RSRP"],
  ["PHR", null, "PHR"],
  ["TA", null, "TA"],
];

/** Every UE in the given cells, sortable by its numbers; a click (or the RNTI button) opens it. */
export function UeList({
  cells,
  sel,
  onSel,
  action,
}: {
  cells: Cell[];
  sel?: number;
  onSel: (u: Ue, c: Cell) => void;
  action?: (u: Ue, c: Cell) => ReactNode;
}) {
  // by RNTI unless asked: a live sort by rate would move rows under the pointer every second
  const [sort, setSort] = useState<{ key: keyof Ue; asc: boolean }>({ key: "rnti", asc: true });
  const val = (u: Ue) => {
    const v = u[sort.key] as number | null | undefined;
    return typeof v === "number" && !(sort.key === "cqi" && cqiOf(v) === undefined) ? v : null;
  };
  const rows = cells
    .flatMap((c) => c.ues.map((u) => ({ u, c })))
    .sort((a, b) => {
      const x = val(a.u), y = val(b.u);
      // a UE without the value goes last either way
      if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
      return sort.asc ? x - y : y - x;
    });
  // a number column sorts highest first; the identity columns lowest first; a second click turns it round
  const order = (k: keyof Ue) =>
    setSort((s) => (s.key === k ? { key: k, asc: !s.asc } : { key: k, asc: k === "rnti" || k === "pci" || k === "sst" }));
  if (!rows.length) return <Empty icon="phone" title="No UE connected" />;
  const x = (u: Ue, k: string) => (u as unknown as Record<string, number | null | undefined>)[k];
  const td = (v: ReactNode, bad = false) => <td>{<Bad on={bad}>{v}</Bad>}</td>;
  return (
    <div className="t-ran-scroll" tabIndex={0} role="region" aria-label="UE list, scrolls sideways">
      <table className="t-table t-ran-uelist">
        <thead>
          <tr>
            {COLS.map(([c, k, g]) => (
              <th key={c} aria-sort={k ? (k === sort.key ? (sort.asc ? "ascending" : "descending") : "none") : undefined}>
                {k ? (
                  <button type="button" className={`t-ran-sort${k === sort.key ? " is-on" : ""}`} onClick={() => order(k)} title={`Sort by ${c}`}>
                    {g ? <Term t={g}>{c}</Term> : c}
                    {k === sort.key && (sort.asc ? <Icon.chevronDown size={12} width={2.4} style={{ transform: "rotate(180deg)" }} /> : <Icon.chevronDown size={12} width={2.4} />)}
                  </button>
                ) : g ? (
                  <Term t={g}>{c}</Term>
                ) : (
                  c
                )}
              </th>
            ))}
            {action && (
              <th>
                <span className="u-off-screen">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ u, c }) => (
            <tr key={`${c.endpoint}/${u.rnti}`} className={`is-clickable${sel === u.rnti ? " is-selected" : ""}`} onClick={() => onSel(u, c)}>
              <td>
                <button
                  type="button"
                  className="t-ran-rnti t-mono"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSel(u, c);
                  }}
                  aria-label={`Open UE ${hex(u.rnti)}`}
                >
                  {hex(u.rnti)}
                </button>
              </td>
              <td>{c.pci}</td>
              <td>{sliceText(u)}</td>
              {td(n(cqiOf(u.cqi), 0), cqiPoor(u.cqi))}
              <td>
                {n(u.dl_ri, 0)}/{n(u.ul_ri, 0)}
              </td>
              {td(n(u.dl_mcs, 0))}
              {td(n(u.ul_mcs, 0), (u.ul_mcs ?? 28) < 4)}
              <td>{mbps(u.dl_brate)}</td>
              <td>{mbps(u.ul_brate)}</td>
              {td(pct(u.dl_bler), (u.dl_bler ?? 0) > 0.1)}
              {td(pct(u.ul_bler), (u.ul_bler ?? 0) > 0.1)}
              {td(withUnit(u.pusch_snr_db, "dB"), (u.pusch_snr_db ?? 99) < 5)}
              <td>{withUnit(u.pusch_rsrp_db, "dB")}</td>
              <td>{withUnit(x(u, "last_phr"), "dB", 0)}</td>
              <td>{withUnit(x(u, "ta_ns"), "ns", 0)}</td>
              {action && <td onClick={(e) => e.stopPropagation()}>{action(u, c)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A card with a title, an optional note and actions in its head. */
export function Section({ title, meta, actions, children }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHead title={title} meta={meta} actions={actions} />
      <div className="t-card__body">{children}</div>
    </Card>
  );
}
