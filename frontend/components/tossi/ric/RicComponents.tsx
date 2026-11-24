"use client";

import { useState } from "react";
import { Card, CardHead, Empty, PageHead, Pill, Seg } from "@/components/tossi/ui";
import { POD_TEXT, POD_TONE, RicProblem, TargetPick } from "./common";
import { ComponentsTable, ForeignBanner, LinksCard } from "./RicParts";
import { NAMESPACES, podCounts, serverLabel, upText, useRicStatus, useTargets } from "@/utils/ric/api";

const SUB = "Every component of the Near-RT RIC on the selected server, and its pods. Read only.";

/** TOSSI NRT RIC, Components: the RIC as its components (with the routes to open), and every pod of its namespaces. */
export function RicComponents() {
  const t = useTargets();
  const target = t.data?.selected;
  const s = useRicStatus(target);
  const [ns, setNs] = useState<string>("all");
  if (t.error && !t.data) return <RicProblem error={t.error} what="servers" />;
  if (s.error && !s.data) return <RicProblem error={s.error} what="status" />;
  const st = s.data;
  const comps = (st?.components ?? []).filter((c) => ns === "all" || c.namespace === ns);
  const groups = (st?.namespaces ?? []).filter((n) => ns === "all" || n.name === ns);
  const counts = Object.fromEntries(NAMESPACES.map((n) => [n, (st?.components ?? []).filter((c) => c.namespace === n).length]));
  const none = !st?.namespaces?.some((n) => n.pods.length);

  return (
    <>
      <PageHead title="Near-RT RIC components" sub={SUB} actions={<TargetPick />} />
      <ForeignBanner status={st} />
      <Seg
        label="Namespace"
        value={ns}
        onChange={setNs}
        options={[{ value: "all", label: "All" }, ...NAMESPACES.map((n) => ({ value: n, label: n }))]}
        counts={{ all: (st?.components ?? []).length, ...counts }}
      />
      {none ? (
        <Card>
          <CardHead title="Components" />
          <Empty icon="servers" title="No RIC components">{`Nothing runs in the ricplt, ricinfra or ricxapp namespaces of ${serverLabel(target ?? "host")}.`}</Empty>
        </Card>
      ) : (
        <>
          <LinksCard reg={st?.registration} />
          <Card>
            <CardHead title="Components" meta={upText(st?.components)} />
            <div className="t-card__body">
              <ComponentsTable components={comps} />
            </div>
          </Card>
          <Card>
            <CardHead title="Pods" meta="every pod, by namespace" />
            <div className="t-card__body t-stack" style={{ gap: 12 }}>
              {groups
                .filter((n) => n.pods.length)
                .map((n) => {
                  const k = podCounts(n.pods);
                  return (
                    <details key={n.name}>
                      <summary>
                        <span className="t-mono">{n.name}</span> <span className="t-faint">{`${k.running} of ${k.total} up`}</span>
                      </summary>
                      <div className="t-ran-scroll">
                        <table className="t-table">
                          <thead>
                            <tr>{["Pod", "Ready", "State", "Restarts"].map((h) => <th key={h}>{h}</th>)}</tr>
                          </thead>
                          <tbody>
                            {n.pods.map((p) => (
                              <tr key={p.name}>
                                <td className="t-mono">{p.name}</td>
                                <td className="t-mono">{p.ready}</td>
                                <td><Pill tone={POD_TONE[p.state]}>{POD_TEXT[p.state]}</Pill></td>
                                <td>{p.restarts}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  );
                })}
            </div>
          </Card>
        </>
      )}
    </>
  );
}
