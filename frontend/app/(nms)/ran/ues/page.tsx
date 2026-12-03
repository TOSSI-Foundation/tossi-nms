// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { RanNetTabs } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";
import { Console, ConCells, ConShare, type ConCounter, type ConPart, type ConPartTone } from "@/components/tossi/console/Console";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { cqiOf, cqiParts, cqiPoor, lastKnown, sliceText } from "@/components/tossi/ran/net/common";
import { ueBad, UeExplorer, useRanUes, ueWeak, type UeInfo } from "@/components/tossi/ran/net/UeExplorer";
import { agoS, clockS, hex, mbps, pct } from "@/utils/ran/api";

// two named slices get the two identity colours (no status colour), the rest fold into "other slices"
const SLICE_TONES: ConPartTone[] = ["teal", "info"];

/** A slice is its SST and SD together: two slices may share an SST. */
const sliceOf = (u: UeInfo) => (typeof u.metrics.sst !== "number" ? null : u.metrics.sd == null ? `SST ${u.metrics.sst}` : `S-NSSAI ${sliceText(u.metrics)}`);

/** UEs by slice (SST and SD): the two largest by name, the rest as "other slices"; UEs with no slice are counted in the note. */
function sliceShare(ues: UeInfo[]) {
  const by = new Map<string, number>();
  let none = 0;
  for (const u of ues) {
    const k = sliceOf(u);
    if (k) by.set(k, (by.get(k) ?? 0) + 1);
    else none += 1;
  }
  const top = Array.from(by.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const parts: ConPart[] = top.slice(0, 2).map(([name, v], i) => ({ key: name, label: name, value: v, tone: SLICE_TONES[i] }));
  const rest = top.slice(2).reduce((t, [, v]) => t + v, 0);
  if (rest) parts.push({ key: "other", label: "other slices", value: rest, tone: "idle" });
  return { parts, note: none ? <span>{`${none} without a slice`}</span> : undefined };
}

function UesConsole({ ues, failing }: { ues: UeInfo[]; failing: boolean }) {
  const live = ues.filter((u) => u.live);
  const left = ues.length - live.length;
  const bad = live.filter((u) => ueBad(u.metrics));
  const lowCqi = live.filter((u) => cqiPoor(u.metrics.cqi));
  // the backend's latest report of any UE, connected or gone (what the page shows), not when this browser last asked
  const latest = ues.reduce((t, u) => Math.max(t, u.last), 0);
  const sum = (f: (u: UeInfo) => number | undefined) => live.reduce((t, u) => t + (f(u) ?? 0), 0);
  const counters: ConCounter[] = [
    { key: "live", label: "UEs connected", value: live.length, stale: failing },
    { key: "left", label: "left in the last 15 min", value: left, stale: failing, title: "Reported in the last 15 minutes, not in the latest report" },
    { key: "dl", label: "downlink, connected UEs", value: sum((u) => u.metrics.dl_brate) / 1e6, decimals: 1, unit: " Mbit/s", stale: failing, title: "Summed over the connected UEs, latest report" },
    { key: "ul", label: "uplink, connected UEs", value: sum((u) => u.metrics.ul_brate) / 1e6, decimals: 1, unit: " Mbit/s", stale: failing, title: "Summed over the connected UEs, latest report" },
    { key: "bler", label: "BLER over 10 %", value: bad.length, tone: bad.length ? "danger" : live.length ? "ok" : "none", stale: failing, title: "Connected UEs with DL or UL BLER over 10 %" },
    { key: "cqi", label: "CQI below 7", value: lowCqi.length, tone: lowCqi.length ? "warn" : live.length ? "ok" : "none", stale: failing, title: "Connected UEs with a CQI from 1 to 6 (the backend's Low CQI alarm is below 5)" },
  ];
  const cells: ConPart[] = ues.map((u) => {
    const m = u.metrics;
    const b = ueBad(m), low = ueWeak(m);
    return {
      key: `${u.endpoint}/${u.rnti}`,
      label: hex(u.rnti),
      value: 1,
      tone: !u.live ? "idle" : b ? "danger" : low ? "warn" : failing ? "idle" : "ok",
      title: `${hex(u.rnti)}${u.imsi ? ` (IMSI ${u.imsi})` : ""} on PCI ${u.pci}: ${
        u.live
          ? `connected, DL ${mbps(m.dl_brate)} / UL ${mbps(m.ul_brate)} Mbit/s, CQI ${cqiOf(m.cqi) ?? "—"}, SNR ${m.pusch_snr_db == null ? "—" : `${m.pusch_snr_db.toFixed(0)} dB`}, BLER ${pct(m.dl_bler)} / ${pct(m.ul_bler)}`
          : `left ${agoS(u.last)}`
      }`,
    };
  });
  const slices = sliceShare(live);
  const title = !ues.length ? "No UE reported yet" : live.length ? `${live.length === 1 ? "1 UE" : `${live.length} UEs`} connected` : "No UE connected now";
  const sub = bad.length ? `${bad.length} with BLER over 10 %` : live.length ? "No connected UE with BLER over 10 %" : left ? `${left} left in the last 15 minutes` : undefined;
  return (
    <Console
      ran
      label="UEs at a glance"
      title={lastKnown(title, failing)}
      sub={sub}
      side={failing ? "TOSSI RAN not answering" : latest ? `Latest report ${clockS(latest)}` : "No UE report yet"}
      counters={counters}
    >
      {live.length > 0 && <ConShare title="Connected UEs by CQI" parts={cqiParts(live.map((u) => u.metrics))} unit="UEs" />}
      {slices.parts.length > 0 && <ConShare title="Connected UEs by slice" parts={slices.parts} unit="UEs" note={slices.note} />}
      <ConCells
        title="Every UE of the last 15 minutes"
        cells={cells}
        meta={`${live.length} connected · ${bad.length} BLER over 10 % · ${live.filter((u) => !ueBad(u.metrics) && ueWeak(u.metrics)).length} low CQI or SNR · ${left} left`}
        wide
        empty="No UE reported yet"
      />
    </Console>
  );
}

function Ues() {
  const q = useRanUes();
  const ues = q.data?.ues;
  return (
    <>
      <PageHead
        title="RAN overview"
        sub="UEs seen in the last 15 minutes."
      />
      <RanNetTabs />
      {!ues ? (
        q.error ? (
          <RanProblem error={q.error} what="UEs" />
        ) : (
          <Card>
            <Empty icon="phone" title="Reading the UEs" />
          </Card>
        )
      ) : (
        <>
          <UesConsole ues={ues} failing={q.isError} />
          <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
          <UeExplorer />
        </>
      )}
    </>
  );
}

// TOSSI RAN: every UE, with its call flow, logs and radio KPIs (the RAN UI's UEs).
export default function RanUesPage() {
  return (
    <div className="t-ran-net">
      <Suspense fallback={null}>
        <Ues />
      </Suspense>
    </div>
  );
}
