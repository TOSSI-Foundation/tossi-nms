// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Empty, PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { PodsSec } from "@/components/tossi/smo/SmoParts";
import { SourceActions, RicProblem, TargetPick } from "./common";
import { ComponentTiles, ComponentsTable, ForeignBanner } from "./RicParts";
import { notUp, podCounts, serverLabel, upText } from "@/utils/ric/api";
import { useRicView } from "@/utils/ric/view";

const SUB = "Every component of the Near-RT RIC on the selected server, and its pods. Read only.";

/** TOSSI NRT RIC, Components (redesign 2026-12-06): the summary's counts pick a namespace, or what is not up; the components
 *  as tiles and every pod of the RIC's namespaces below. The routes to open are on the Overview. */
export function RicComponents() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useRicView();
  const [pick, setPick] = useState<string>("");
  if (error) return <RicProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const all = st?.components ?? [];
  const present = (st?.namespaces ?? []).map((n) => n.name);
  const down = notUp(all);
  const comps = pick === "down" ? down : all.filter((c) => !pick || c.namespace === pick);
  const groups = (st?.namespaces ?? []).filter((n) => !pick || pick === "down" || n.name === pick);
  const none = !st?.namespaces?.some((n) => n.pods.length);
  const pods = podCounts((st?.namespaces ?? []).flatMap((n) => n.pods));
  const tallies: Tally[] = [
    ...present.map((n) => {
      const cs = all.filter((c) => c.namespace === n);
      const off = notUp(cs).length;
      return { k: n, label: n, n: cs.length, means: off ? `${off} not up` : "All up", tone: off ? ("danger" as const) : undefined };
    }),
    { k: "down", label: "Not up", n: down.length, tone: down.length ? "danger" : undefined, means: down.length ? "Starting or failed" : "None" },
  ];

  return (
    <>
      <PageHead title="Near-RT RIC components" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="Near-RT RIC" missing="deploying, registration with the SMO and the server list" pick={<TargetPick />} />} />
      {none ? (
        <div className="t-smo-page">
          {!fromCluster && <ForeignBanner status={st} />}
          <section className="t-core-sec">
            <Empty icon="servers" title="No RIC components">{`Nothing runs in the ricplt, ricinfra or ricxapp namespaces of ${serverLabel(target ?? "host")}.`}</Empty>
          </section>
        </div>
      ) : (
        <>
          <Summary
            id="ric-comp-head"
            title={upText(all)}
            lines={[`In the ${present.join(", ")} namespaces. ${pods.running} of ${pods.total} pods running.`]}
            tallies={tallies}
            value={pick}
            onPick={(k) => setPick(k === pick ? "" : k)}
            label="Show these components"
          />
          <div className="t-smo-page">
            {!fromCluster && <ForeignBanner status={st} />}
            <section className="t-core-sec" aria-labelledby="ric-comps-h">
              <div className="t-core-sec__head">
                <h2 id="ric-comps-h">{pick === "down" ? "Components that are not up" : pick ? `Components in ${pick}` : "Components"}</h2>
                <p>{pick ? `${comps.length} of ${all.length}. Select the count again to show every component.` : "The ones that are not up first. Point at a component for its Kubernetes name and pods."}</p>
              </div>
              {pick === "down" && !comps.length ? <ComponentsTable components={comps} only="not-up" /> : <ComponentTiles components={comps} />}
            </section>
            <PodsSec groups={groups} />
          </div>
        </>
      )}
    </>
  );
}
