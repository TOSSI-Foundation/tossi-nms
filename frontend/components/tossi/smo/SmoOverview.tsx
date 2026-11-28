"use client";

import { AssistBox } from "@/components/tossi/AssistBox";
import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { HealthPill, SmoProblem, TargetPick } from "./common";
import { OpsNoticeBanner } from "./SmoOps";
import { ComponentsTable, LinksCard, StateBanner } from "./SmoParts";
import { healthOf, since, upText, useSmoStatus, useTargets } from "@/utils/smo/api";

const SUB = "The O-RAN SC SMO on the selected cluster: what is installed, whether it runs, and where to open it.";

/** TOSSI SMO, Overview: the state of the SMO on the selected cluster, its choices, its links, and what is not up. */
export function SmoOverview() {
  const t = useTargets();
  const target = t.data?.selected;
  const s = useSmoStatus(target);
  if (t.error && !t.data) return <SmoProblem error={t.error} what="clusters" />;
  if (s.error && !s.data) return <SmoProblem error={s.error} what="status" />;
  const st = s.data;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";

  return (
    <>
      <PageHead title="SMO" sub={SUB} actions={<TargetPick />} />
      <AssistBox domain="smo" label="the SMO" />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="State" value={<HealthPill h={h} />} sub={here && st?.flavour ? `Flavour ${st.flavour}` : "Nothing deployed here"} bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="servers" label="Components" value={here ? upText(comps).replace(" components up", "") : "—"} sub={here ? "up" : undefined} />
        <Stat icon="clock" label={h === "starting" ? "Installing for" : "Up for"} value={here ? since(st?.since) : "—"} sub={st?.accepted ? "kept as it is by the operator" : undefined} />
      </div>

      <StateBanner status={st} />
      <OpsNoticeBanner />

      {!here ? (
        <Card>
          <CardHead title="Components" />
          <Empty
            icon="coordinator"
            title="No SMO on this cluster"
            action={
              <Link href="/smo/deploy" className="t-btn t-btn--primary t-btn--sm">
                Deploy the SMO
              </Link>
            }
          >
            Nothing is installed in the onap, nonrtric or smo namespaces of {target ?? "this cluster"}. Choose what to install on the Deploy page.
          </Empty>
        </Card>
      ) : (
        <>
          <LinksCard links={st?.links} />
          <Card>
            <CardHead
              title={h === "ok" ? "Components" : "Components that are not up"}
              actions={
                <Link href="/smo/components" className="t-btn t-btn--sm">
                  All components
                </Link>
              }
            />
            <div className="t-card__body">
              <ComponentsTable components={comps} only="not-up" />
            </div>
          </Card>
        </>
      )}
    </>
  );
}
