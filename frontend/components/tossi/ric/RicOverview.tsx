// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Empty, PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { SourceActions, RicProblem, TargetPick } from "./common";
import { ComponentTiles, DEPLOY_HREF, ForeignBanner, LinksCard, RegistrationCard, StateBanner } from "./RicParts";
import { RicE2Nodes } from "./RicE2";
import { healthOf, notUp, serverLabel, since, upText, type Health } from "@/utils/ric/api";
import { useRicView } from "@/utils/ric/view";

const SUB = "The O-RAN SC Near-RT RIC on the selected server: whether it runs, what the SMO reads of it, and where to open it.";
const TITLE: Record<Health, string> = {
  none: "No Near-RT RIC on this server",
  starting: "The Near-RT RIC is being installed",
  ok: "The Near-RT RIC is running",
  partial: "The Near-RT RIC is up with problems",
  degraded: "A component of the Near-RT RIC is down",
  failing: "The Near-RT RIC is failing",
};

function NoRic({ target }: { target: string | undefined }) {
  return (
    <section className="t-core-sec">
      <Empty
        icon="coordinator"
        title="No RIC deployed by this agent here"
        action={
          <Link href={DEPLOY_HREF} className="t-btn t-btn--primary t-btn--sm">
            Deploy the Near-RT RIC
          </Link>
        }
      >
        Nothing of this agent is installed in the ricplt, ricinfra or ricxapp namespaces of {serverLabel(target ?? "host")}. Choose the server and deploy on the Deploy page.
      </Empty>
    </section>
  );
}

/** TOSSI NRT RIC, Overview (redesign 2026-12-06, the Core pages' parts): the RIC's state with its counts, what needs
 *  attention, its E2 nodes, its components as tiles, what the SMO reads of it and the routes to open it. */
export function RicOverview() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useRicView();
  if (error) return <RicProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";
  const down = notUp(comps);
  const title = st?.stopping ? "The Near-RT RIC is stopping" : !here && st?.foreign ? "A Near-RT RIC runs here that this agent did not install" : TITLE[h];
  const lines = here || st?.foreign
    ? [
        `${upText(comps)}${down.length ? `: not up ${down.slice(0, 3).map((c) => c.name).join(", ")}${down.length > 3 ? ` and ${down.length - 3} more` : ""}` : ""}.`,
        here ? (st?.release ? `Release ${st.release}${st.accepted ? ", kept as it is by the operator" : ""}.` : "Read from the cluster.") : "A RIC is here that this agent did not install: it is shown, never changed.",
      ]
    : [`Nothing of this agent runs on ${serverLabel(target ?? "host")}.`];
  const tallies: Tally[] =
    here || st?.foreign
      ? [
          { k: "up", label: "Components up", n: comps.length - down.length, unit: `of ${comps.length}`, means: "Every pod ready" },
          { k: "down", label: "Not up", n: down.length, tone: down.length ? "danger" : undefined, means: down.length ? "Starting or failed" : "None" },
          { k: "since", label: h === "starting" ? "Installing for" : "Up for", n: null, text: here ? since(st?.since) : "—", means: st?.since ? "Since the last install" : "Not known from the cluster" },
          {
            k: "a1",
            label: "A1 for the SMO",
            n: null,
            text: fromCluster || !st?.registration ? "—" : st.registration.available ? "Available" : "Not available",
            tone: st?.registration && !st.registration.available ? "warn" : undefined,
            means: fromCluster ? "Read from the agent" : st?.registration ? `Registered as ${st.registration.name}` : "Not registered yet",
          },
        ]
      : [];

  return (
    <>
      <PageHead title="Near-RT RIC" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="Near-RT RIC" missing="deploying, registration with the SMO and the server list" pick={<TargetPick />} />} />
      <Summary id="ric-head" title={title} lines={lines} tallies={tallies} />
      <div className="t-smo-page">
        {!fromCluster && <StateBanner status={st} />}
        {!fromCluster && <ForeignBanner status={st} />}
        {!here && !st?.foreign ? (
          <NoRic target={target} />
        ) : (
          <>
            {here && <RicE2Nodes />}
            <section className="t-core-sec" aria-labelledby="ric-comps-h">
              <div className="t-core-sec__head">
                <h2 id="ric-comps-h">Components</h2>
                <p>{down.length ? `${down.length} not up, shown first.` : "Every component has its pods ready."}</p>
                <Link href="/ric/components" className="t-btn t-btn--sm">
                  Components and pods
                </Link>
              </div>
              <ComponentTiles components={comps} />
            </section>
            {here && !fromCluster && <RegistrationCard reg={st?.registration} smoUrl={st?.smo_url} />}
            {here && !fromCluster && <LinksCard reg={st?.registration} />}
          </>
        )}
      </div>
    </>
  );
}
