"use client";

import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Stat } from "@/components/tossi/ui";
import { HealthPill, RicProblem, TargetPick } from "./common";
import { ComponentsTable, DEPLOY_HREF, ForeignBanner, LinksCard, RegistrationCard, StateBanner } from "./RicParts";
import { RicE2Nodes } from "./RicE2";
import { healthOf, serverLabel, since, upText, useRicStatus, useTargets } from "@/utils/ric/api";

const SUB = "The O-RAN SC Near-RT RIC on the selected server: whether it runs, what the SMO reads of it, and where to open it.";

/** TOSSI NRT RIC, Overview: the state of the RIC on the selected server, its registration, its links, and what is not up. */
export function RicOverview() {
  const t = useTargets();
  const target = t.data?.selected;
  const s = useRicStatus(target);
  if (t.error && !t.data) return <RicProblem error={t.error} what="servers" />;
  if (s.error && !s.data) return <RicProblem error={s.error} what="status" />;
  const st = s.data;
  const h = healthOf(st);
  const comps = st?.components ?? [];
  const here = h !== "none";

  return (
    <>
      <PageHead title="Near-RT RIC" sub={SUB} actions={<TargetPick />} />
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="State" value={<HealthPill h={h} />} sub={here && st?.release ? `Release ${st.release}` : st?.foreign ? "A RIC is here that this agent did not install" : "Nothing deployed here"} bar={h === "failing" ? "rose" : h === "ok" ? "leaf" : "navy"} />
        <Stat icon="servers" label="Components" value={here ? upText(comps).replace(" components up", "") : "—"} sub={here ? "up" : undefined} />
        <Stat icon="clock" label={h === "starting" ? "Installing for" : "Up for"} value={here ? since(st?.since) : "—"} sub={st?.accepted ? "kept as it is by the operator" : undefined} />
      </div>

      <StateBanner status={st} />
      <ForeignBanner status={st} />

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
      ) : (
        <>
          <RegistrationCard reg={st?.registration} smoUrl={st?.smo_url} />
          <LinksCard reg={st?.registration} />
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
        </>
      )}
    </>
  );
}
