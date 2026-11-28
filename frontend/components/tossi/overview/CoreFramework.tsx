"use client";

// Core and framework as the NMS reads them itself (operator 2026-11-27: "from the core's KPIs or API, not dependent on
// my agents"): each core NF's own KPI endpoint, and whether each service the NMS uses answers. Problems only, with
// their reason; healthy parts are counted, not listed.
import Link from "next/link";
import { Card, CardHead } from "@/components/tossi/ui";
import { useCoreStatus, useFrameworkStatus } from "@/utils/coreStatus";

const n = (v: unknown) => (typeof v === "number" ? String(v) : "—");

export function CoreFramework() {
  const core = useCoreStatus();
  const fw = useFrameworkStatus();
  const c = core.data;
  const deployed = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const down = deployed.filter((x) => !x.answers);
  const f = fw.data;
  const svcDown = (f?.services ?? []).filter((s) => s.set && !s.answers);
  const coreLine = core.isError
    ? "The NMS could not reach the core"
    : !c
      ? "Reading the core…"
      : `${c.summary.answering} of ${c.summary.nfs} network functions answering · ${n(c.summary.gnbs_connected)} gNB connected · ${n(c.summary.pdu_sessions)} PDU sessions`;
  const fwLine = fw.isError
    ? "The NMS could not check the services"
    : !f
      ? "Checking the services…"
      : svcDown.length
        ? `${svcDown.length} of ${f.services.filter((s) => s.set).length} services not answering`
        : `all ${f.services.filter((s) => s.set).length} services answer`;
  const bad = down.length + svcDown.length;
  return (
    <Card bar={bad ? "rose" : "steel"} style={{ marginBottom: 16 }}>
      <CardHead title="Core and framework" meta={<span className="t-faint">from the core&apos;s own KPIs · works without TOSSI Agents</span>} />
      <div className="t-card__body t-corefw">
        <div className="t-corefw__line">
          <b>TossiCore</b>
          <span>{coreLine}</span>
        </div>
        {down.map((x) => (
          <div key={x.nf} className="t-corefw__bad">
            {x.nf.toUpperCase()}: {x.why ?? "not answering"}
          </div>
        ))}
        <div className="t-corefw__line">
          <b>Framework</b>
          <span>{fwLine}</span>
        </div>
        {svcDown.map((s) => (
          <div key={s.env} className="t-corefw__bad">{s.name}: {s.why ?? "not answering"}</div>
        ))}
        {!bad && c && f && <div className="t-faint" style={{ fontSize: 13.5 }}>Everything the NMS reaches answers. <Link href="/agents">Agents</Link> add diagnosis and repair on top.</div>}
      </div>
    </Card>
  );
}
