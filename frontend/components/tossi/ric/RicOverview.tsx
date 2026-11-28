"use client";

import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { AssistBox } from "@/components/tossi/AssistBox";
import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { SourceActions, HealthPill, RicProblem, TargetPick } from "./common";
import { ComponentsTable, DEPLOY_HREF, ForeignBanner, LinksCard, RegistrationCard, StateBanner } from "./RicParts";
import { RicE2Nodes } from "./RicE2";
import { healthOf, serverLabel, since, upText } from "@/utils/ric/api";
import { useRicView } from "@/utils/ric/view";

const SUB = "The O-RAN SC Near-RT RIC on the selected server: whether it runs, what the SMO reads of it, and where to open it.";

function NoRic({ target }: { target: string | undefined }) {
  return (
    <Card>
      <CardHead title="Components" />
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
    </Card>
  );
}

/** TOSSI NRT RIC, Overview: the state of the RIC on the selected server, its registration, its links, and what is not up. */
export function RicOverview() {
  const { target, status: st, error, agentDown, fromCluster, pending } = useRicView();
  if (error) return <RicProblem error={error} what="status" />;
  if (pending) return <div className="t-faint">Reading…</div>;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";

  return (
    <>
      <PageHead title="Near-RT RIC" sub={SUB} actions={<SourceActions agentDown={agentDown} fromCluster={fromCluster} agent="Near-RT RIC" missing="deploying, registration with the SMO and the server list" pick={<TargetPick />} />} />
      <AssistBox domain="ric" label="the Near-RT RIC" />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="State" value={<HealthPill h={h} />} sub={here ? (st?.release ? `Release ${st.release}` : "Read from the cluster") : st?.foreign ? "A RIC is here that this agent did not install" : "Nothing deployed here"} bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="servers" label="Components" value={here ? upText(comps).replace(" components up", "") : "—"} sub={here ? "up" : undefined} />
        <Stat icon="clock" label={h === "starting" ? "Installing for" : "Up for"} value={here ? since(st?.since) : "—"} sub={st?.accepted ? "kept as it is by the operator" : undefined} />
        <ServiceSwitch unit="tossi-ric-deploy" what="the Near-RT RIC deploy agent" invalidate={["ric"]} stopDetail="Deploying, xApps, A1 policies and the RIC ops agent stop until it is started again; a running RIC keeps running." />
      </div>

      {!fromCluster && <StateBanner status={st} />}
      {!fromCluster && <ForeignBanner status={st} />}

      {!here && st?.foreign ? (
        <Card>
          <CardHead
            title="Components"
            meta={upText(comps)}
            actions={
              <Link href="/ric/components" className="t-btn t-btn--sm">
                All components
              </Link>
            }
          />
          <div className="t-card__body">
            <ComponentsTable components={comps} />
          </div>
        </Card>
      ) : !here ? (
        <NoRic target={target} />
      ) : (
        <>
          <RicE2Nodes />
          <Card>
            <CardHead
              title={h === "ok" ? "Components" : "Components that are not up"}
              actions={
                <Link href="/ric/components" className="t-btn t-btn--sm">
                  All components
                </Link>
              }
            />
            <div className="t-card__body">
              <ComponentsTable components={comps} only="not-up" />
            </div>
          </Card>
          {!fromCluster && <RegistrationCard reg={st?.registration} smoUrl={st?.smo_url} />}
          {!fromCluster && <LinksCard reg={st?.registration} />}
        </>
      )}
    </>
  );
}
