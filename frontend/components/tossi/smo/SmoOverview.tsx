// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { AssistBox } from "@/components/tossi/AssistBox";
import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { SourceActions, HealthPill, SmoProblem, TargetPick } from "./common";
import { OpsNoticeBanner } from "./SmoOps";
import { ComponentsTable, LinksCard, StateBanner } from "./SmoParts";
import { healthOf, since, upText } from "@/utils/smo/api";
import { useSmoView } from "@/utils/smo/view";

const SUB = "The O-RAN SC SMO on the selected cluster: what is installed, whether it runs, and where to open it.";

/** TOSSI SMO, Overview: the state of the SMO on the selected cluster, its choices, its links, and what is not up. */
export function SmoOverview() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useSmoView();
  if (error) return <SmoProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";

  return (
    <>
      <PageHead title="SMO" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="SMO" missing="deploying, the server list and the install history" pick={<TargetPick />} />} />
      <AssistBox domain="smo" label="the SMO" />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="State" value={<HealthPill h={h} stopping={!!st?.stopping} />} sub={here ? (st?.flavour ? `Flavour ${st.flavour}` : "Read from the cluster") : "Nothing deployed here"} bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="servers" label="Components" value={here ? upText(comps).replace(" components up", "") : "—"} sub={here ? "up" : undefined} />
        <Stat icon="clock" label={h === "starting" ? "Installing for" : "Up for"} value={here ? since(st?.since) : "—"} sub={st?.accepted ? "kept as it is by the operator" : undefined} />
      </div>

      {!fromCluster && <StateBanner status={st} />}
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
