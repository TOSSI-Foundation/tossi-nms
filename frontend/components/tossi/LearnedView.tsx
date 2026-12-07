// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import type { Incident, LearnedFix } from "@/utils/agents/types";
import { useMlDatasets } from "@/utils/ml";
import { AgentsOffline, Card, Empty, Pill, ago, stampZ } from "@/components/tossi/ui";
import { AgentsReading } from "@/components/tossi/agentsUi";
import { MlStale, Scroll } from "@/components/tossi/ml/MlUi";
import { type ConPartTone } from "@/components/tossi/console/Console";

const reuseTone = (success: number): ConPartTone => (success >= 90 ? "teal" : success >= 60 ? "warn" : "danger");

export function LearnedView({ head }: { head: ReactNode }) {
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  // the training data's own record of learned fixes, dropped ones included (Datasets)
  const ds = useMlDatasets().data?.find((d) => d.id === "learned-fixes");
  if (!data)
    return (
      <>
        {head}
        {q.isPending ? <AgentsReading bar="rose" /> : <AgentsOffline what="learned fixes" bar="rose" />}
      </>
    );
  return (
    <>
      {head}
      <MlStale q={q} what="incident counts" />
      <Card>
        {data.learned.length === 0 ? (
          <Empty icon="learned" title={data.learnedListed === false ? "Learned fixes not listed here yet" : "No learned fix reported"}>
            {data.learnedListed === false
              ? "This NMS does not read the agents' learned fixes yet."
              : "The agents have not learned a fix yet."}
            {ds && (
              <>
                {" "}
                Training data:{" "}
                <Link href={`/ml/datasets?id=${encodeURIComponent(ds.id)}`}>{ds.name}</Link>.
              </>
            )}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>Fault</th>
                  <th>Fix</th>
                  <th>Stack</th>
                  <th>Reused</th>
                  <th>Success</th>
                  <th>Last verified</th>
                  <th>Learned</th>
                </tr>
              </thead>
              <tbody>
                {data.learned.map((f) => (
                  <tr key={f.id}>
                    <td style={{ maxWidth: 320 }}>
                      <div className="t-cell-title">{f.fault}</div>
                      <div className="t-cell-sub t-mono">{f.id}</div>
                    </td>
                    <td style={{ maxWidth: 300, fontSize: 15.5 }}>{f.fix}</td>
                    <td><span className="t-tag">{f.stack}</span></td>
                    <td className="t-num">{f.uses}×</td>
                    <td>
                      <Pill tone={f.success >= 90 ? "ok" : f.success >= 60 ? "warn" : "danger"}>{f.success} %</Pill>
                    </td>
                    <td className="t-muted t-num" style={{ fontSize: 15.5, whiteSpace: "nowrap" }} title={stampZ(f.lastVerified)}>
                      {ago(f.lastVerified)}
                    </td>
                    <td>
                      {f.learnedFrom ? (
                        <Link href={`/agents/incidents?id=${encodeURIComponent(f.learnedFrom)}`} className="t-mono" style={{ fontSize: 14.5 }}>{f.learnedFrom}</Link>
                      ) : (
                        <span className="t-faint">{f.firstLearned ? ago(f.firstLearned) : "—"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
    </>
  );
}
