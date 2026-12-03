// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Seg } from "@/components/tossi/ui";
import { DL, Legend, LineChart, ONE, S3, UL, type Series } from "@/components/tossi/ran/charts";
import { hex, useRanPoll } from "@/utils/ran/api";

type Sample = { t: number } & Record<string, number | null | undefined>;
const WINDOWS = { "2 min": 120, "5 min": 300, "10 min": 600 } as const;
type Win = keyof typeof WINDOWS;

type Kpi = { title: string; unit: string; series: (Series & { get: (s: Sample) => number | null | undefined })[]; fmt?: (v: number) => string; min?: number };
const whole = (v: number) => v.toFixed(0);

// One entry per KPI: how to read it from a sample and which series it charts. A KPI with no data is left out.
// DL is teal and UL orange, as on every RAN chart; a second uplink series (PUCCH, MAC CE) takes the third colour.
const KPIS: Kpi[] = [
  { title: "SNR", unit: "dB", series: [{ key: "pusch", label: "PUSCH", color: UL, get: (s) => s.snr }, { key: "pucch", label: "PUCCH", color: S3, get: (s) => s.pucch_snr }] },
  { title: "CQI", unit: "", min: 0, series: [{ key: "cqi", label: "CQI", color: ONE, get: (s) => s.cqi }], fmt: whole },
  { title: "MCS", unit: "", min: 0, series: [{ key: "dl", label: "Downlink", color: DL, get: (s) => s.dl_mcs }, { key: "ul", label: "Uplink", color: UL, get: (s) => s.ul_mcs }], fmt: whole },
  {
    title: "BLER",
    unit: "%",
    min: 0,
    series: [
      { key: "dl", label: "Downlink", color: DL, get: (s) => (s.dl_bler == null ? null : 100 * s.dl_bler) },
      { key: "ul", label: "Uplink", color: UL, get: (s) => (s.ul_bler == null ? null : 100 * s.ul_bler) },
    ],
  },
  {
    title: "Bitrate",
    unit: "Mbit/s",
    min: 0,
    series: [
      { key: "dl", label: "Downlink", color: DL, get: (s) => (s.dl == null ? null : s.dl / 1e6) },
      { key: "ul", label: "Uplink", color: UL, get: (s) => (s.ul == null ? null : s.ul / 1e6) },
    ],
  },
  { title: "PUSCH RSRP", unit: "dB", series: [{ key: "rsrp", label: "RSRP", color: ONE, get: (s) => s.rsrp }] },
  { title: "SSB RSRP", unit: "dBm", series: [{ key: "v", label: "RSRP", color: ONE, get: (s) => s.ssb_rsrp }] },
  { title: "SSB RSRQ", unit: "dB", series: [{ key: "v", label: "RSRQ", color: ONE, get: (s) => s.ssb_rsrq }] },
  { title: "SSB SINR", unit: "dB", series: [{ key: "v", label: "SINR", color: ONE, get: (s) => s.ssb_sinr }] },
  { title: "Power headroom", unit: "dB", series: [{ key: "phr", label: "PHR", color: ONE, get: (s) => s.phr }] },
  { title: "Rank", unit: "", min: 0, series: [{ key: "dl", label: "Downlink", color: DL, get: (s) => s.ri }, { key: "ul", label: "Uplink", color: UL, get: (s) => s.ul_ri }], fmt: whole },
  { title: "Timing advance", unit: "ns", series: [{ key: "ta", label: "TA", color: ONE, get: (s) => s.ta_ns }], fmt: whole },
  { title: "PRBs used", unit: "per report", min: 0, series: [{ key: "dl", label: "Downlink", color: DL, get: (s) => s.dl_prbs }, { key: "ul", label: "Uplink", color: UL, get: (s) => s.ul_prbs }], fmt: whole },
  {
    title: "Buffer",
    unit: "bytes",
    min: 0,
    series: [
      { key: "dl", label: "DL buffer", color: DL, get: (s) => s.dl_bs },
      { key: "ul", label: "UL BSR", color: UL, get: (s) => s.bsr },
    ],
    fmt: (v) => (v >= 1e3 ? `${(v / 1e3).toFixed(0)}k` : v.toFixed(0)),
  },
  { title: "HARQ feedback delay", unit: "slots", min: 0, series: [{ key: "pusch", label: "PUSCH", color: UL, get: (s) => s.pusch_harq_delay }, { key: "pucch", label: "PUCCH", color: S3, get: (s) => s.pucch_harq_delay }] },
  { title: "Decoding delay", unit: "slots", min: 0, series: [{ key: "crc", label: "CRC", color: UL, get: (s) => s.crc_delay }, { key: "ce", label: "MAC CE", color: S3, get: (s) => s.ce_delay }] },
  { title: "SR to PUSCH", unit: "slots", min: 0, series: [{ key: "sr", label: "SR → grant", color: ONE, get: (s) => s.sr_delay }] },
  { title: "Invalid HARQ reports", unit: "per report", min: 0, series: [{ key: "v", label: "Invalid HARQ", color: ONE, get: (s) => s.bad_harq }], fmt: whole },
  { title: "RLC DL SDU latency", unit: "µs", min: 0, series: [{ key: "v", label: "Latency", color: ONE, get: (s) => s.rlc_latency_us }], fmt: whole },
  { title: "RLC losses", unit: "per report", min: 0, series: [{ key: "drop", label: "Dropped SDUs", color: DL, get: (s) => s.rlc_drops }, { key: "lost", label: "Lost PDUs", color: UL, get: (s) => s.rlc_lost }], fmt: whole },
];

const stats = (xs: number[]) => ({ last: xs[xs.length - 1], min: Math.min(...xs), max: Math.max(...xs), avg: xs.reduce((a, b) => a + b, 0) / xs.length });
const fmtOf = (k: Kpi) => k.fmt ?? ((v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)));

/** Live radio metrics of one UE, rfsim or real, from the gNB's scheduler reports and the UE's measurement reports. */
export function UeDashboard({ rnti, title }: { rnti: number; title?: string }) {
  const [win, setWin] = useState<Win>("5 min");
  const { data, error } = useRanPoll<{ series: Sample[] }>(`/api/logs/ue?rnti=${rnti}&since_s=${WINDOWS[win]}`, 2000);
  const rows0 = data?.series ?? [];
  const kpis = KPIS.map((k) => {
    const rows: Sample[] = rows0.map((s) => ({ t: s.t, ...Object.fromEntries(k.series.map((x) => [x.key, x.get(s)])) }));
    const seen = k.series.filter((x) => rows.some((r) => typeof r[x.key] === "number"));
    return { ...k, rows, seen };
  }).filter((k) => k.seen.length);
  return (
    <section className="t-ran-uekpi" aria-label={`${title ?? "Radio KPIs"} of RNTI ${hex(rnti)}`}>
      <div className="t-ran-uekpi__head">
        <span className="t-ran-uekpi__title">
          {title ?? "UE"} <span className="t-mono t-muted">RNTI {hex(rnti)}</span>
        </span>
        <Seg options={Object.keys(WINDOWS) as Win[]} value={win} onChange={setWin} />
      </div>
      {!data ? (
        <div className="t-ran-chart__none" role={error ? "alert" : undefined}>
          {error ? `Could not read this UE's reports: ${error.message}` : "Reading this UE's reports…"}
        </div>
      ) : !kpis.length ? (
        <div className="t-ran-chart__none">No reports for this UE in the last {win}.</div>
      ) : (
        <>
          <ul className="t-ran-uekpi__stats">
            {kpis.flatMap((k) =>
              k.seen.map((x) => {
                const st = stats(k.rows.map((r) => r[x.key]).filter((v): v is number => typeof v === "number"));
                const f = fmtOf(k);
                return (
                  <li key={k.title + x.key} style={{ borderTopColor: x.color }}>
                    <span className="t-ran-tiles__label">
                      {k.title}
                      {k.seen.length > 1 ? ` · ${x.label}` : ""}
                    </span>
                    <span className="t-ran-uekpi__last">
                      {f(st.last)}
                      {k.unit && <span className="t-ran-tiles__unit"> {k.unit}</span>}
                    </span>
                    <span className="t-ran-uekpi__range">
                      min {f(st.min)} · max {f(st.max)} · avg {f(st.avg)}
                    </span>
                  </li>
                );
              }),
            )}
          </ul>
          <div className="t-ran-charts t-ran-charts--ue">
            {kpis.map((k) => (
              <figure key={k.title} className="t-ran-chart">
                <figcaption className="t-ran-chart__head">
                  <span className="t-ran-chart__title">
                    {k.title}
                    {k.unit && <span className="t-ran-chart__unit"> {k.unit}</span>}
                  </span>
                  <Legend series={k.seen} />
                </figcaption>
                <LineChart data={k.rows} series={k.seen} unit={k.unit} min={k.min} fmt={k.fmt} height={150} />
              </figure>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
