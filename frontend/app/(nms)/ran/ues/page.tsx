// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useState } from "react";
import { RanNetTabs } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";
import { ConShare, type ConPart, type ConPartTone } from "@/components/tossi/console/Console";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { cqiParts, lastKnown, sliceText } from "@/components/tossi/ran/net/common";
import { inFilter, ueBad, UeExplorer, useRanUes, ueWeak, type UeFilter, type UeInfo } from "@/components/tossi/ran/net/UeExplorer";
import { agoS } from "@/utils/ran/api";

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

/** The UEs' status strip (H2): how many are connected and whether any needs a look, the rates, and the shares by CQI and by
 *  slice. Every UE is in the list below it. */
function UesSummary({ ues, failing, filter, onFilter }: { ues: UeInfo[]; failing: boolean; filter: UeFilter; onFilter: (f: UeFilter) => void }) {
  const live = ues.filter((u) => u.live);
  const left = ues.length - live.length;
  const bad = live.filter((u) => ueBad(u.metrics));
  const weak = live.filter((u) => !ueBad(u.metrics) && ueWeak(u.metrics));
  // the backend's latest report of any UE, connected or gone (what the page shows), not when this browser last asked
  const latest = ues.reduce((t, u) => Math.max(t, u.last), 0);
  const sum = (f: (u: UeInfo) => number | undefined) => live.reduce((t, u) => t + (f(u) ?? 0), 0);
  const old = failing ? "Last known" : undefined;
  const n = (f: UeFilter) => ues.filter((u) => inFilter(u, f)).length;
  const tallies: Tally[] = [
    { k: "all", label: "All UEs", n: ues.length, means: "In the last 15 minutes" },
    { k: "connected", label: "Connected", n: live.length, means: old ?? "In the latest report" },
    { k: "bad", label: "BLER over 10 %", n: n("bad"), tone: n("bad") ? "danger" : undefined, means: old ?? "DL or UL", title: "Connected UEs with DL or UL BLER over 10 %" },
    { k: "weak", label: "Low CQI or SNR", n: n("weak"), tone: n("weak") ? "warn" : undefined, means: old ?? "CQI below 7 or SNR below 5 dB", title: "Connected UEs with a CQI from 1 to 6 or a PUSCH SNR below 5 dB, and BLER under 10 % (the backend's Low CQI alarm is below 5)" },
    { k: "left", label: "Left", n: left, means: "Not in the latest report", title: "Reported in the last 15 minutes, not in the latest report" },
  ];
  const rates = live.length ? `Together ${(sum((u) => u.metrics.dl_brate) / 1e6).toFixed(1)} Mbit/s down and ${(sum((u) => u.metrics.ul_brate) / 1e6).toFixed(1)} Mbit/s up.` : "";
  const slices = sliceShare(live);
  const title = !ues.length ? "No UE reported yet" : live.length ? `${live.length === 1 ? "1 UE" : `${live.length} UEs`} connected` : "No UE connected now";
  const sub = [
    bad.length ? `${bad.length} with BLER over 10 %` : live.length ? "No connected UE with BLER over 10 %" : "",
    weak.length ? `${weak.length} with a low CQI or SNR` : "",
    left ? `${left} left in the last 15 minutes` : "",
  ].filter(Boolean);
  const shares = live.length > 0 || slices.parts.length > 0;
  return (
    <Summary
      id="ues-head"
      title={lastKnown(title, failing)}
      lines={[sub.length ? `${sub.join(", ")}.`.replace(/^./, (x) => x.toUpperCase()) : "", rates]}
      source={failing ? "TOSSI RAN is not answering. These are its last answers." : latest ? `From the TOSSI RAN backend. Last report ${agoS(latest)}.` : "No UE report yet."}
      tallies={tallies}
      value={filter}
      onPick={(k) => onFilter(k === filter ? "all" : (k as UeFilter))}
      label="Show UEs"
    >
      {shares && (
        <div className="t-sum-pair">
          {live.length > 0 && <ConShare title="Connected UEs by CQI" parts={cqiParts(live.map((u) => u.metrics))} unit="UEs" />}
          {slices.parts.length > 0 && <ConShare title="Connected UEs by slice" parts={slices.parts} unit="UEs" note={slices.note} />}
        </div>
      )}
    </Summary>
  );
}

function Ues() {
  const q = useRanUes();
  const ues = q.data?.ues;
  // the list below shows what the summary's count picks
  const [filter, setFilter] = useState<UeFilter>("all");
  return (
    <>
      <PageHead
        title="RAN overview"
        sub="UEs seen in the last 15 minutes. Select a UE for its radio KPIs, call flow and logs."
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
          <UesSummary ues={ues} failing={q.isError} filter={filter} onFilter={setFilter} />
          <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
          <UeExplorer filter={filter} onFilter={setFilter} />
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
