// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useState } from "react";
import { PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { O1Problem } from "./common";
import { HopChain, HopTable, NoRans, ProblemCard, Timeline, stateLines } from "./O1Parts";
import { failed } from "@/utils/cluster/view";
import { PHASE_TEXT, firstProblem, hopCounts, since, useO1Config, useRanStatus, useRans } from "@/utils/o1/api";

const SUB = "The RANs connected to the SMO over O1: whether each one works, link by link from the gNB to the performance data, and what to fix first.";

/** TOSSI O1, Overview (redesign 2026-12-06, the Core pages' parts): for the chosen RAN, its state with the links that
 *  work, the data path with the first broken link explained, the RAN's details and what happened to it. */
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
  const phase = st?.phase ?? ran?.phase ?? "idle";
  const images = st?.images ?? cfg.data?.images;
  const up = phase === "healthy" || phase === "degraded";
  const tallies: Tally[] = [
    { k: "ok", label: "Links that work", n: st?.hops?.length ? counts.ok : null, unit: st?.hops?.length ? `of ${counts.total}` : undefined, means: "gNB to performance data" },
    { k: "broken", label: "Broken", n: st?.hops?.length ? counts.problems : null, tone: counts.problems ? "danger" : undefined, means: first ? `First: ${first.title}` : "None" },
    { k: "unseen", label: "Not looked at", n: st?.hops?.length ? counts.unknown : null, means: counts.unknown ? "An earlier link is broken" : "None" },
    { k: "since", label: phase === "deploying" ? "Connecting for" : "Connected for", n: null, text: up || phase === "deploying" ? since(st?.since) : "—", means: up ? "Since every check first passed" : "Not connected" },
  ];
  const picker =
    list.length > 1 ? (
      <label className="t-o1-pick">
        <span>RAN</span>
        <select className="t-input t-mono" value={name} onChange={(e) => setPick(e.target.value)}>
          {list.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
    ) : undefined;
  const info: [string, React.ReactNode][] = [
    ["Node's IP", <span key="n" className="t-mono">{ran?.node_ip ?? "—"}</span>],
    ["gNB, remote control", <span key="g" className="t-mono">{ran ? `${ran.ws_host}:${ran.ws_port}` : "—"}</span>],
    ["NETCONF node port", <span key="p" className="t-mono">{ran?.netconf_node_port ?? "—"}</span>],
    ["PM consumer", ran?.pm_target ? <span key="m" className="t-mono">{ran.pm_target}</span> : "None: PM is off"],
    ["NETCONF server image", <span key="i1" className="t-mono">{images?.netconf ?? "—"}</span>],
    ["O1 adapter image", <span key="i2" className="t-mono">{images?.adapter ?? "—"}</span>],
  ];

  return (
    <>
      <PageHead title="O1 integration" sub={SUB} actions={picker} />
      {!list.length ? (
        <NoRans />
      ) : (
        <>
          <Summary id="o1-head" title={`${name}: ${PHASE_TEXT[phase]}`} lines={stateLines(st)} tallies={tallies} />
          <div className="t-smo-page">
            <section className="t-core-sec" aria-labelledby="o1-path-h">
              <div className="t-core-sec__head">
                <h2 id="o1-path-h">The data path</h2>
                <p>{st?.hops_at ? `Looked at ${since(st.hops_at)} ago.` : "Not looked at yet."}</p>
                <Link href="/smo/o1/setup" className="t-btn t-btn--sm">
                  Check, deploy, verify
                </Link>
              </div>
              <div className="t-o1-path">
                <HopChain hops={st?.hops} />
                <ProblemCard hop={first} />
              </div>
              <HopTable hops={st?.hops} />
            </section>
            <div className="t-o1-pair">
              <section className="t-core-sec" aria-labelledby="o1-ran-h">
                <div className="t-core-sec__head">
                  <h2 id="o1-ran-h">This RAN</h2>
                  <p>The node&apos;s IP is where SDNC reaches it.</p>
                </div>
                <dl className="t-o1-facts">
                  {info.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
              <section className="t-core-sec" aria-labelledby="o1-what-h">
                <div className="t-core-sec__head">
                  <h2 id="o1-what-h">What happened</h2>
                  <p>The newest last.</p>
                </div>
                <Timeline events={st?.events} />
              </section>
            </div>
          </div>
        </>
      )}
      <div className="t-smo-page">
      </div>
    </>
  );
}
