// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Empty, PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { SourceActions, SmoProblem, TargetPick } from "./common";
import { ComponentTiles, LinksCard, StateBanner } from "./SmoParts";
import { healthOf, notUp, since, upText, type Health } from "@/utils/smo/api";
import { useOpsNotifications } from "@/utils/smo/ops-api";
import { useSmoView } from "@/utils/smo/view";

const SUB = "The O-RAN SC SMO on the selected server: what is installed, whether it runs, and where to open it.";

// the summary's answer, by the SMO's state
const TITLE: Record<Health, string> = {
  none: "No SMO on this server",
  starting: "The SMO is being installed",
  ok: "The SMO is running",
  partial: "The SMO is up with problems",
  degraded: "A component of the SMO is down",
  failing: "The SMO is failing",
};

/** TOSSI SMO, Overview (redesign 2026-12-06, the Core pages' parts): the SMO's state in a sentence with its counts, what
 *  needs attention, its dashboards, and the components that are not up. */
export function SmoOverview() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useSmoView();
  const ops = useOpsNotifications(10_000).data ?? [];
  if (error) return <SmoProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";
  const down = notUp(comps);
  const questions = ops.filter((x) => x.kind === "question").length;
  const notices = ops.filter((x) => x.kind === "notice").length;

  const lines = here
    ? [
        `${upText(comps)}${down.length ? `: not up ${down.slice(0, 3).map((c) => c.name).join(", ")}${down.length > 3 ? ` and ${down.length - 3} more` : ""}` : ""}.`,
        st?.flavour ? `Flavour ${st.flavour}${st.accepted ? ", kept as it is by the operator" : ""}.` : "Read from the cluster.",
      ]
    : [`Nothing is installed in the onap, nonrtric or smo namespaces of ${target ?? "this server"}.`];
  const tallies: Tally[] = here
    ? [
        { k: "up", label: "Components up", n: comps.length - down.length, unit: `of ${comps.length}`, means: "Every pod ready" },
        { k: "down", label: "Not up", n: down.length, tone: down.length ? "danger" : undefined, means: down.length ? "Starting or failed" : "None" },
        { k: "since", label: h === "starting" ? "Installing for" : "Up for", n: null, text: since(st?.since), means: st?.since ? (st.accepted ? "Kept as it is" : "Since the last install") : "Not known from the cluster" },
        {
          k: "ops",
          label: "Awaiting operator",
          n: questions,
          tone: questions ? "warn" : undefined,
          href: "/smo/ops",
          means: notices ? `${notices} fix${notices > 1 ? "es" : ""} announced` : "On SMO operations",
          title: "Questions the SMO operations agent asks an operator",
        },
      ]
    : [];

  return (
    <>
      <PageHead title="SMO" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="SMO" missing="deploying, the server list and the install history" pick={<TargetPick />} />} />
      <Summary id="smo-head" title={st?.stopping ? "The SMO is stopping" : TITLE[h]} lines={lines} tallies={tallies} />
      <div className="t-smo-page">
        {!fromCluster && <StateBanner status={st} />}
        {!here ? (
          <section className="t-core-sec">
            <Empty
              icon="coordinator"
              title="No SMO on this server"
              action={
                <Link href="/smo/deploy" className="t-btn t-btn--primary t-btn--sm">
                  Deploy the SMO
                </Link>
              }
            >
              Choose what to install on the Deploy page.
            </Empty>
          </section>
        ) : (
          <>
            <section className="t-core-sec" aria-labelledby="smo-comps-h">
              <div className="t-core-sec__head">
                <h2 id="smo-comps-h">Components</h2>
                <p>{down.length ? `${down.length} not up, shown first.` : "Every component has its pods ready."}</p>
                <Link href="/smo/components" className="t-btn t-btn--sm">
                  Components and pods
                </Link>
              </div>
              <ComponentTiles components={comps} />
            </section>
            <LinksCard links={st?.links} />
          </>
        )}
      </div>
    </>
  );
}
