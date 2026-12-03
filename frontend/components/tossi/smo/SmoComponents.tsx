// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, PageHead, Seg } from "@/components/tossi/ui";
import { FoldCard, SourceActions, SmoProblem, TargetPick } from "./common";
import { ComponentsTable, LinksCard, PodsCard } from "./SmoParts";
import { upText } from "@/utils/smo/api";
import { useSmoView } from "@/utils/smo/view";

const SUB = "Every component of the SMO on the selected cluster, and its pods. Read only.";

/** TOSSI SMO, Components: the SMO as its components (with the dashboards to open), and every pod of the SMO namespaces. */
export function SmoComponents() {
  const { target, status: st, error, agentDown, pending, fromCluster } = useSmoView();
  const [ns, setNs] = useState<string>("all");
  if (error) return <SmoProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const present = (st?.namespaces ?? []).map((n) => n.name);
  const comps = (st?.components ?? []).filter((c) => ns === "all" || c.namespace === ns);
  const groups = (st?.namespaces ?? []).filter((n) => ns === "all" || n.name === ns);
  const counts = Object.fromEntries(present.map((n) => [n, (st?.components ?? []).filter((c) => c.namespace === n).length]));
  const none = !st?.namespaces?.some((n) => n.pods.length);

  return (
    <>
      <PageHead title="SMO components" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="SMO" missing="deploying, the server list and the install history" pick={<TargetPick />} />} />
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
          <Empty icon="servers" title="No SMO components">{`Nothing runs in the onap, nonrtric or smo namespaces of ${target ?? "this cluster"}.`}</Empty>
        </Card>
      ) : (
        <>
          <LinksCard links={st?.links} />
          <FoldCard id="smo-components" title="Components" meta={upText(st?.components)}>
            <ComponentsTable components={comps} />
          </FoldCard>
          <PodsCard groups={groups} />
        </>
      )}
    </>
  );
}
