// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI Core › Sensing: the SenF (TS 23.137) from its own KPIs (its /metrics, read by the NMS backend in
// GET /api/core/status) — gNBs sensing over Ns, measurements, AF subscriptions — then its settings and a test. No TOSSI
// Agents needed. Redesign 2026-12-05 (tossi-nms-ui-research/CORE-DESIGN.md).
import Link from "next/link";
import { PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { useCoreStatus } from "@/utils/coreStatus";
import { SenfSettings, useSensingGnbs } from "@/components/tossi/SenfSettings";
import { SenfTest } from "@/components/tossi/SenfTest";

const num = (v: unknown) => (typeof v === "number" ? v : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function SensingPage() {
  const q = useCoreStatus();
  const gq = useSensingGnbs();
  const senf = q.data?.nfs.find((x) => x.nf === "senf");
  const k = senf?.kpis ?? {};
  const deployed = !!senf && senf.why !== "not deployed";
  const kpis = !!senf?.answers && !senf.why;
  const gnbs = num(k.gnbs);

  const title = q.isPending
    ? "Reading the SenF…"
    : q.isError
      ? "SenF state unknown"
      : !deployed
        ? "The SenF is not deployed"
        : !senf?.answers
          ? "The SenF is not answering"
          : !kpis
            ? "The SenF is running without publishing KPIs"
            : `The SenF is running, ${gnbs === 0 ? "no gNB" : plural(gnbs ?? 0, "gNB")} sensing`;
  const areas = (gq.data?.gnbs ?? []).filter((g) => g.areas[0]);
  const lines = [
    q.isError && `The NMS could not reach TOSSI Core (${(q.error as Error).message}).`,
    senf && !deployed && <>It comes with TOSSI Core. Deploy TOSSI Core from the <Link href="/core/deploy">Deploy</Link> page.</>,
    deployed && !senf?.answers && senf?.why && `${senf.why.charAt(0).toUpperCase()}${senf.why.slice(1)}.`,
    deployed && senf?.answers && senf.why && `The SenF ${senf.why}.`,
    areas.length > 0 &&
      areas
        .slice(0, 2)
        .map((g) => `${g.name || g.id} senses within ${(g.areas[0].radius_m || 3000).toLocaleString()} m of ${g.areas[0].lat.toFixed(5)}, ${g.areas[0].lon.toFixed(5)}.`)
        .join(" "),
    deployed && "Sensing starts only when an authorized application (AF) asks through the NEF. Until then the gNBs stay connected with no measurements.",
  ];
  const tallies: Tally[] = kpis
    ? [
        { k: "gnbs", label: "gNBs sensing", n: gnbs, tone: gnbs ? "ok" : undefined, means: "Connected over Ns" },
        { k: "meas", label: "Measurements", n: num(k.measurements), means: "Received from the gNBs" },
        { k: "subs", label: "Requests", n: num(k.subscriptions), means: "Open requests from applications" },
      ]
    : [];

  return (
    <>
      <PageHead
        title="Sensing (SenF)"
        sub="The SenF uses gNBs to detect and track objects for applications that ask through the NEF."
        actions={<button type="button" className="t-btn" onClick={() => { q.refetch(); gq.refetch(); }}>Refresh</button>}
      />
      <Summary id="senf-head" title={title} lines={lines} source="From the SenF's KPIs, read by the NMS every 10 seconds." tallies={tallies} />
      <SenfSettings />
      <SenfTest />
      <p className="t-core-note">
        How it works (TS 23.137): an application asks the NEF&apos;s <span className="t-mono">3gpp-sensing</span> API to sense an area. The NEF passes the
        request to the SenF, the SenF asks its gNBs over Ns, and their measurements come back as tracked objects. The SenF accepts only the applications
        allowed in its settings.
      </p>
    </>
  );
}
