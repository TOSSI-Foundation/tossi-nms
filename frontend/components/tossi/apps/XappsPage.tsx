"use client";

// INTELLIGENT RAN APPS › xApps (operator 2026-11-28): the xApps of the Near-RT RIC on one page — install, remove,
// settings and each one's state (the same cards as the RIC's Deploy page), the RIC they run on, the gNBs that reach it
// over E2, and the A1 policies the xApps act on.
import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { HealthPill, RicProblem } from "@/components/tossi/ric/common";
import { DEPLOY_HREF } from "@/components/tossi/ric/RicParts";
import { RicE2Nodes, RicXapps } from "@/components/tossi/ric/RicE2";
import { RicA1Policies } from "@/components/tossi/ric/RicA1";
import { healthOf, useXapps } from "@/utils/ric/api";
import { useRicView } from "@/utils/ric/view";

export function XappsPage() {
  const { status: st, error, pending } = useRicView();
  const x = useXapps();
  if (error) return <RicProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const h = healthOf(st);
  const list = x.data?.xapps ?? [];
  const installed = list.filter((a) => a.installed);
  const running = installed.filter((a) => a.pods > 0 && a.ready === a.pods);

  return (
    <>
      <PageHead title="xApps" sub="Apps on the Near-RT RIC: install, settings and state of each, the gNBs they see over E2, and their A1 policies." />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="Near-RT RIC" value={<HealthPill h={h} />} sub={h === "none" ? "Deploy it on TOSSI NRT RIC" : st?.release ? `Release ${st.release}` : undefined}
          bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="bolt" label="Installed" value={x.data?.ok ? `${installed.length} of ${list.length}` : "—"} sub="xApps in the catalog" />
        <Stat icon="activity" label="Running" value={x.data?.ok ? `${running.length} of ${installed.length}` : "—"} sub="installed xApps ready" />
        <Stat icon="servers" label="A1 policy types" value={x.data?.ok ? String(new Set(installed.flatMap((a) => a.a1_types)).size) : "—"} sub="served by the installed xApps" />
      </div>

      {h === "none" ? (
        <Card>
          <CardHead title="xApps" />
          <Empty icon="coordinator" title="No Near-RT RIC is running"
            action={<Link href={DEPLOY_HREF} className="t-btn t-btn--primary t-btn--sm">Deploy the Near-RT RIC</Link>}>
            xApps run on the Near-RT RIC: deploy it first, then install them here.
          </Empty>
        </Card>
      ) : (
        <>
          <RicXapps />
          <RicE2Nodes />
          <RicA1Policies />
        </>
      )}
    </>
  );
}
