// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI Core › Sensing: the SenF (TS 23.137) from its own KPIs (its /metrics, read by the NMS backend in
// GET /api/core/status) — gNBs sensing over Ns, measurements, AF subscriptions. No TOSSI Agents needed.
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import { useCoreStatus } from "@/utils/coreStatus";
import { SenfSettings } from "@/components/tossi/SenfSettings";
import { SenfTest } from "@/components/tossi/SenfTest";

const n = (v: unknown) => (typeof v === "number" ? String(v) : "—");

export default function SensingPage() {
  const q = useCoreStatus();
  const senf = q.data?.nfs.find((x) => x.nf === "senf");
  const k = senf?.kpis ?? {};
  const deployed = senf && senf.why !== "not deployed";
  return (
    <div className="t-sensing-page">
      <PageHead title="Sensing (SenF)" sub="The core's sensing function: the gNBs that sense for it, what they measure, and the AFs that ask through the NEF." />
      <Card bar={deployed && !senf?.answers ? "rose" : "steel"}>
        <CardHead title="SenF" meta={senf ? <Pill tone={senf.answers ? (senf.why ? "warn" : "ok") : deployed ? "danger" : "idle"}>{senf.answers ? (senf.why ? "running, no KPIs" : "answering") : senf.why ?? "not answering"}</Pill> : undefined} />
        <div className="t-card__body">
          {q.isError && <div className="t-banner t-banner--warn">The NMS could not reach the core ({(q.error as Error).message}).</div>}
          {q.isPending && <div className="t-faint">Reading the SenF…</div>}
          {senf && !deployed && <div className="t-faint">The SenF is not deployed with this core. It comes with TossiCore (Deploy › TossiCore).</div>}
          {senf?.answers && senf.why && <div className="t-banner t-banner--warn">The SenF {senf.why}.</div>}
          {senf?.answers && !senf.why && (
            <div className="t-sensing__nums">
              <div><b>{n(k.gnbs)}</b><span>gNBs sensing (Ns)</span></div>
              <div><b>{n(k.measurements)}</b><span>measurements</span></div>
              <div><b>{n(k.subscriptions)}</b><span>AF subscriptions</span></div>
            </div>
          )}
        </div>
      </Card>

      <SenfSettings />
      <SenfTest />

      <Card bar="steel" style={{ marginTop: 16 }}>
        <CardHead title="How sensing starts" />
        <div className="t-card__body" style={{ fontSize: 14.5, lineHeight: 1.55 }}>
          Sensing is on demand (TS 23.137): an AF asks the NEF&apos;s <span className="t-mono">3gpp-sensing</span> API to sense an area; the NEF picks
          the SenF, the SenF asks its gNBs over Ns, and their measurements come back as tracked objects. Until an AF asks, a gNB stays connected
          with 0 measurements. The SenF accepts only the AFs the operator authorized in its site settings.
        </div>
      </Card>
    </div>
  );
}
