"use client";

import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { AssistBox } from "@/components/tossi/AssistBox";
import Link from "next/link";
import { useState } from "react";
import { Card, CardHead, Field, Kv, PageHead, Pill, Stat } from "@/components/tossi/ui";
import { O1Problem, PhasePill } from "./common";
import { HopChain, HopTable, NoRans, ProblemCard, StateBanner, Timeline } from "./O1Parts";
import { failed } from "@/utils/cluster/view";
import { firstProblem, hopCounts, since, useO1Config, useRanStatus, useRans } from "@/utils/o1/api";

const SUB = "The RANs connected to the SMO over O1: whether each one works, link by link from the gNB to the performance data, and what to fix first.";

/** TOSSI O1, Overview: every RAN with its phase, and for the chosen one the data path, the first broken link and the timeline. */
export function O1Overview() {
  const rans = useRans();
  const cfg = useO1Config();
  const [pick, setPick] = useState<string | null>(null);
  const list = rans.data ?? [];
  const name = pick && list.some((r) => r.name === pick) ? pick : list[0]?.name;
  const s = useRanStatus(name);
  if (failed(rans)) return <O1Problem error={rans.error} what="RANs" />;
  const st = s.data;
  const counts = hopCounts(st?.hops);
  const first = firstProblem(st?.hops);
  const ran = st?.ran ?? list.find((r) => r.name === name);

  return (
    <>
      <PageHead
        title="O1 integration"
        sub={SUB}
        actions={
          list.length > 1 ? (
            <Field label="RAN">
              <select className="t-input t-mono" value={name} onChange={(e) => setPick(e.target.value)}>
                {list.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : undefined
        }
      />
      <AssistBox domain="o1" label="O1" />
      {!list.length ? (
        <>
          <div className="t-grid t-ov-metrics">
            <ServiceSwitch unit="tossi-o1-agent" label="O1 agent" what="the O1 agent" invalidate={["o1"]} stopDetail="The O1 links to the RANs are not watched or changed until it is started again." />
          </div>
          <NoRans />
        </>
      ) : (
        <>
          <div className="t-grid t-ov-metrics">
            <Stat icon="coordinator" label="State" value={<PhasePill phase={st?.phase ?? ran?.phase} />} sub={name} bar={st?.phase === "failing" ? "rose" : st?.phase === "healthy" ? "leaf" : "navy"} />
            <Stat icon="servers" label="Links that work" value={st?.hops?.length ? `${counts.ok} of ${counts.total}` : "—"} sub={counts.problems ? `${counts.problems} broken` : counts.unknown ? `${counts.unknown} cannot be seen` : undefined} />
            <Stat icon="clock" label={st?.phase === "deploying" ? "Connecting for" : "Connected for"} value={st?.phase === "healthy" || st?.phase === "degraded" ? since(st?.since) : "—"} />
            <ServiceSwitch unit="tossi-o1-agent" label="O1 agent" what="the O1 agent" invalidate={["o1"]} stopDetail="The O1 links to the RANs are not watched or changed until it is started again." />
          </div>

          <StateBanner status={st} />

          <Card>
            <CardHead
              title="The data path"
              meta={st?.hops_at ? `looked at ${since(st.hops_at)} ago` : undefined}
              actions={
                <Link href="/o1/setup" className="t-btn t-btn--sm">
                  Check, deploy, verify
                </Link>
              }
            />
            <div className="t-card__body t-stack" style={{ gap: 14 }}>
              <HopChain hops={st?.hops} />
              <ProblemCard hop={first} />
              <HopTable hops={st?.hops} />
            </div>
          </Card>

          <Card>
            <CardHead title="This RAN" />
            <div className="t-card__body">
              <Kv
                rows={[
                  ["Node's IP (SDNC reaches it here)", <span key="n" className="t-mono">{ran?.node_ip ?? "—"}</span>],
                  ["gNB (remote control)", <span key="g" className="t-mono">{ran ? `${ran.ws_host}:${ran.ws_port}` : "—"}</span>],
                  ["NETCONF NodePort", <span key="p" className="t-mono">{ran?.netconf_node_port ?? "—"}</span>],
                  ["PM consumer", ran?.pm_target ? <span key="m" className="t-mono">{ran.pm_target}</span> : <Pill key="m" tone="idle">None: PM is off</Pill>],
                  ["Images", <span key="i" className="t-mono">{`${(st?.images ?? cfg.data?.images)?.netconf ?? "—"} · ${(st?.images ?? cfg.data?.images)?.adapter ?? "—"}`}</span>],
                ]}
              />
            </div>
          </Card>

          <Card>
            <CardHead title="What happened" />
            <div className="t-card__body">
              <Timeline events={st?.events} />
            </div>
          </Card>
        </>
      )}
    </>
  );
}
