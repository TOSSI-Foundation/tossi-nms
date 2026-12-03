// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, PageHead, Seg } from "@/components/tossi/ui";
import { PodsCard } from "@/components/tossi/smo/SmoParts";
import { FoldCard, SourceActions, RicProblem, TargetPick } from "./common";
import { ComponentsTable, ForeignBanner, LinksCard } from "./RicParts";
import { serverLabel, upText } from "@/utils/ric/api";
import { useRicView } from "@/utils/ric/view";

const SUB = "Every component of the Near-RT RIC on the selected server, and its pods. Read only.";

/** TOSSI NRT RIC, Components: the RIC as its components (with the routes to open), and every pod of its namespaces. */
export function RicComponents() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useRicView();
  const [ns, setNs] = useState<string>("all");
  if (error) return <RicProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const present = (st?.namespaces ?? []).map((n) => n.name);
  const comps = (st?.components ?? []).filter((c) => ns === "all" || c.namespace === ns);
  const groups = (st?.namespaces ?? []).filter((n) => ns === "all" || n.name === ns);
  const counts = Object.fromEntries(present.map((n) => [n, (st?.components ?? []).filter((c) => c.namespace === n).length]));
  const none = !st?.namespaces?.some((n) => n.pods.length);

  return (
    <>
      <PageHead title="Near-RT RIC components" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="Near-RT RIC" missing="deploying, registration with the SMO and the server list" pick={<TargetPick />} />} />
      {!fromCluster && <ForeignBanner status={st} />}
      <Seg
        label="Namespace"
        value={ns}
        onChange={setNs}
        options={[{ value: "all", label: "All" }, ...present.map((n) => ({ value: n, label: n }))]}
        counts={{ all: (st?.components ?? []).length, ...counts }}
      />
      {none ? (
        <Card>
          <CardHead title="Components" />
          <Empty icon="servers" title="No RIC components">{`Nothing runs in the ricplt, ricinfra or ricxapp namespaces of ${serverLabel(target ?? "host")}.`}</Empty>
        </Card>
      ) : (
        <>
          {!fromCluster && <LinksCard reg={st?.registration} />}
          <FoldCard id="ric-components" title="Components" meta={upText(st?.components)}>
            <ComponentsTable components={comps} />
          </FoldCard>
          <PodsCard groups={groups} />
        </>
      )}
    </>
  );
}
