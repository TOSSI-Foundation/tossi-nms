// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Empty } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { healthOf, ricApi, ricLinks, upText, useRicAdmin, useRicRefresh, type Registration, type Status } from "@/utils/ric/api";

// the components table and tiles are the SMO pages' (the same component shape)
export { ComponentsTable, ComponentTiles } from "@/components/tossi/smo/SmoParts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** the RIC's own Deploy page: the tab "TOSSI NRT RIC" of the Deploy page */
export const DEPLOY_HREF = "/ric/deploy";   // its own Deploy page, never the all-in-one one

/** What needs attention while the RIC is not simply running: being installed, up with problems, a component down, or
 *  failing; each problem component with its hint, and the operator's choices at the right. */
export function StateBanner({ status }: { status: Status | undefined }) {
  const h = healthOf(status);
  const { admin, why } = useRicAdmin();
  const refresh = useRicRefresh();
  const router = useRouter();
  const [err, setErr] = useState("");
  if (!status || h === "none" || h === "ok") return null;
  const problems = status.problems ?? [];
  const canKeep = !!status.can_accept && (h === "partial" || h === "failing");
  const canReinstall = h === "partial" || h === "degraded" || h === "failing";
  const title = h === "starting" ? "Installing" : h === "failing" ? `Failing: ${status.reason || "the RIC did not come up"}` : "Components that need attention";
  const note =
    h === "starting" ? `${status.cycle ? `Attempt ${status.cycle} of ${status.max_cycles ?? 2}. ` : ""}Nothing is judged until the install has ended.`
    : h === "partial" ? `Up with problems: ${upText(status.components)}. Running components are operational; the remaining components require operator action.`
    : h === "degraded" ? (status.accepted ? "Kept as it is. These components are still not up." : "A component that was up is down now.")
    : "";
  return (
    <section className={`t-core-sec t-smo-state is-${h}`} role="status" aria-labelledby="ric-state-h">
      <div className="t-core-sec__head">
        <h2 id="ric-state-h">{title}</h2>
        {note && <p>{note}</p>}
        <span className="t-smo-state__act">
          {h === "starting" && (
            <Link href={DEPLOY_HREF} className="t-btn t-btn--sm">
              Follow it on Deploy
            </Link>
          )}
          {canKeep && (
            <button
              type="button"
              className="t-btn t-btn--sm t-btn--primary"
              disabled={!admin}
              title={admin ? "Keep what is up; the agent goes on watching it" : why}
              onClick={async () => {
                setErr("");
                try {
                  await ricApi("/accept", { target: status.target });
                  refresh();
                } catch (e) {
                  setErr(msg(e));
                }
              }}
            >
              Keep it as it is
            </button>
          )}
          {h === "failing" && (
            <Link href={DEPLOY_HREF} className="t-btn t-btn--sm">
              Deploy again
            </Link>
          )}
          {canReinstall && (
            <ConfirmAction
              label="Reinstall"
              className="t-btn t-btn--sm"
              disabled={!admin}
              title={admin ? undefined : why}
              question="Reinstall the whole RIC?"
              detail="The RIC is removed first: everything in it (xApps, A1 policies, data) is wiped, then it is installed again. A reinstall cannot bring back an image that no longer exists."
              yes="Yes, wipe it and reinstall"
              onConfirm={async () => {
                await ricApi("/reinstall", { confirm: "reinstall", target: status.target });
                refresh();
                router.push(DEPLOY_HREF);
              }}
            />
          )}
        </span>
      </div>
      {problems.length > 0 && h !== "starting" && (
        <ul className="t-smo-problems">
          {problems.map((p) => (
            <li key={p.name}>
              <span className="t-smo-problems__mark" aria-hidden />
              <b className="t-mono">{p.name}</b>
              <span>{p.hint || p.why}</span>
            </li>
          ))}
        </ul>
      )}
      {err && <ErrLine text={err} />}
    </section>
  );
}

/** A Near-RT RIC runs on the server that this agent did not install (a hand-made one): its pods are shown, and only shown. */
export function ForeignBanner({ status }: { status: Status | undefined }) {
  if (!status?.foreign) return null;
  return (
    <div className="t-smo-note is-warn" role="status">
      <b>A Near-RT RIC runs here that this agent did not install.</b>
      It is shown read only: the agent never takes it over, changes it or removes it. To have it managed here, remove it first and deploy it from the Deploy
      page.
    </div>
  );
}

/** The addresses a person opens to see the RIC answer: the routes the agent itself checks before it calls the RIC healthy. */
export function LinksCard({ reg }: { reg: Registration | null | undefined }) {
  const links = ricLinks(reg);
  if (!links.length) return null;
  return (
    <section className="t-core-sec" aria-labelledby="ric-links-h">
      <div className="t-core-sec__head">
        <h2 id="ric-links-h">Open the RIC</h2>
        <p>Its Kong, on the server&apos;s address: the routes the agent checks.</p>
      </div>
      <div className="t-alm-scroll">
        <table className="t-alm-table t-smo-links">
          <thead>
            <tr>
              <th scope="col">Route</th>
              <th scope="col">Address</th>
              <th scope="col">What it answers</th>
            </tr>
          </thead>
          <tbody>
            {links.map((l) => (
              <tr key={l.url}>
                <td className="t-smo-links__name">{l.label}</td>
                <td>
                  <a className="t-mono" href={l.url} target="_blank" rel="noreferrer noopener">
                    {l.url}
                  </a>
                </td>
                <td className="t-ric-links__note">{l.note.replace(/^./, (x) => x.toUpperCase())}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** What the SMO deploy agent reads to put this RIC into the PMS configuration: the A1 address (in the cluster, or through Kong from
 *  another one), the adapter class the PMS needs for the A1 Mediator, and the ports. */
export function RegistrationCard({ reg, smoUrl }: { reg: Registration | null | undefined; smoUrl?: string }) {
  const head = (state?: React.ReactNode) => (
    <div className="t-core-sec__head">
      <h2 id="ric-reg-h">What the SMO reads</h2>
      <p>The SMO deploy agent reads this and puts the RIC into the Policy Management Service.</p>
      {state && <span className="t-smo-state__act">{state}</span>}
    </div>
  );
  if (!reg)
    return (
      <section className="t-core-sec" aria-labelledby="ric-reg-h">
        {head()}
        <Empty icon="coordinator" title="Not registered">
          A RIC is registered once it is deployed. The SMO deploy agent reads the registration and puts the RIC into the Policy Management Service.
        </Empty>
      </section>
    );
  const rows: [string, React.ReactNode][] = [
    ["Name in the PMS", <span key="n" className="t-mono">{reg.name}</span>],
    ["A1 address in this cluster", <span key="i" className="t-mono">{reg.a1.in_cluster_url}</span>],
    ["A1 address from another cluster", <span key="e" className="t-mono">{reg.a1.external_url || "—"}</span>],
    ["Adapter class", <span key="c" className="t-mono">{reg.a1.adapter_class}</span>],
    ["Kong, HTTP and TLS", <span key="k" className="t-mono">{`${reg.ports.kong_http} and ${reg.ports.kong_tls}`}</span>],
    ["O1 NETCONF", <span key="o" className="t-mono">{reg.ports.o1_netconf}</span>],
    ["E2 SCTP", <span key="p" className="t-mono">{reg.ports.e2term_sctp}</span>],
    ["Release", <span key="r" className="t-mono">{`${reg.release} (${reg.sha.slice(0, 8)})`}</span>],
    ["Cluster", <span key="s" className="t-mono">{reg.cluster_server || reg.cluster_uid}</span>],
    ...(smoUrl ? ([["SMO address, a setting", <span key="m" className="t-mono">{smoUrl}</span>]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <section className="t-core-sec" aria-labelledby="ric-reg-h">
      {head(<State tone={reg.available ? "ok" : "warn"}>{reg.available ? "Available" : "Not available now"}</State>)}
      <dl className="t-o1-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
