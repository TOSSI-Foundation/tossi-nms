// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, CardHead, Empty, Kv, Pill } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { COMPONENT_TEXT, COMPONENT_TONE } from "./common";
import { healthOf, notUp, ricApi, ricLinks, upText, useRicAdmin, useRicRefresh, type Component, type Registration, type Status } from "@/utils/ric/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** the RIC's own Deploy page: the tab "Tossi NRT RIC" of the Deploy page */
export const DEPLOY_HREF = "/ric/deploy";   // its own Deploy page, never the all-in-one one

/** The words and the choices for the RIC as it is: running, up with problems, a component down, failing, or being installed. */
export function StateBanner({ status }: { status: Status | undefined }) {
  const h = healthOf(status);
  const { admin, why } = useRicAdmin();
  const refresh = useRicRefresh();
  const router = useRouter();
  const [err, setErr] = useState("");
  if (!status || h === "none" || h === "ok") return null;
  const problems = status.problems ?? [];
  const tone = h === "failing" ? "down" : h === "starting" ? "" : "warn";
  const canKeep = !!status.can_accept && (h === "partial" || h === "failing");
  const canReinstall = h === "partial" || h === "degraded" || h === "failing";

  const head =
    h === "starting" ? `Installing${status.cycle ? `: attempt ${status.cycle} of ${status.max_cycles ?? 2}` : ""}. Nothing is judged until the install has ended.`
    : h === "partial" ? `Up with problems: ${upText(status.components)}. What is up works; you decide what to do about the rest.`
    : h === "degraded" ? (status.accepted ? "Kept as it is. These components are still not up." : "A component that was up is down now.")
    : `Failing: ${status.reason || "the RIC did not come up"}`;

  return (
    <div className={`t-banner t-banner--slim ${tone ? `t-banner--${tone}` : ""} t-smo-banner`} role="status">
      <div className="t-smo-banner__body">
        <div>{head}</div>
        {problems.length > 0 && (h === "partial" || h === "degraded" || h === "failing") && (
          <ul className="t-smo-problems">
            {problems.map((p) => (
              <li key={p.name}>
                <b className="t-mono">{p.name}</b>
                <span>{p.hint || p.why}</span>
              </li>
            ))}
          </ul>
        )}
        <ErrLine text={err} />
        <div className="t-row t-smo-banner__btns">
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
          {h === "failing" && (
            <Link href={DEPLOY_HREF} className="t-btn t-btn--sm">
              Deploy again
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

/** The addresses a person opens to see the RIC answer: the routes the agent itself checks before it calls the RIC healthy. */
/** A Near-RT RIC runs on the server that this agent did not install (a hand-made one): its pods are shown, and only shown. */
export function ForeignBanner({ status }: { status: Status | undefined }) {
  if (!status?.foreign) return null;
  return (
    <div className="t-banner t-banner--slim t-banner--warn" role="status">
      A Near-RT RIC runs here that this agent did not install. It is shown read only: the agent never takes it over, changes it or removes it. To
      have it managed here, remove it first and deploy it from the Deploy page.
    </div>
  );
}

export function LinksCard({ reg }: { reg: Registration | null | undefined }) {
  const links = ricLinks(reg);
  if (!links.length) return null;
  return (
    <Card>
      <CardHead title="Open the RIC" meta="its Kong, on the server's address: the routes the agent checks" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        {links.map((l) => (
          <a key={l.url} className="t-smo-link" href={l.url} target="_blank" rel="noreferrer noopener">
            <b>{l.label}</b>
            <span className="t-mono t-faint">{l.url}</span>
            <span className="t-faint">{l.note}</span>
          </a>
        ))}
      </div>
    </Card>
  );
}

/** What the SMO deploy agent reads to put this RIC into the PMS configuration: the A1 address (in the cluster, or through Kong from
 *  another one), the adapter class the PMS needs for the A1 Mediator, and the ports. */
export function RegistrationCard({ reg, smoUrl }: { reg: Registration | null | undefined; smoUrl?: string }) {
  if (!reg)
    return (
      <Card>
        <CardHead title="What the SMO reads" meta="the registration of this RIC" />
        <div className="t-card__body">
          <Empty icon="coordinator" title="Not registered">
            A RIC is registered once it is deployed. The SMO deploy agent reads the registration and puts the RIC into the Policy Management Service.
          </Empty>
        </div>
      </Card>
    );
  return (
    <Card>
      <CardHead
        title="What the SMO reads"
        meta="the SMO deploy agent reads this and puts the RIC into the Policy Management Service"
        actions={<Pill tone={reg.available ? "ok" : "warn"}>{reg.available ? "Available" : "Not available now"}</Pill>}
      />
      <div className="t-card__body">
        <Kv
          rows={[
            ["Name in the PMS", <span key="n" className="t-mono">{reg.name}</span>],
            ["A1 address in this cluster", <span key="i" className="t-mono">{reg.a1.in_cluster_url}</span>],
            ["A1 address from another cluster", <span key="e" className="t-mono">{reg.a1.external_url || "—"}</span>],
            ["Adapter class", <span key="c" className="t-mono">{reg.a1.adapter_class}</span>],
            ["Kong (HTTP / TLS)", <span key="k" className="t-mono">{`${reg.ports.kong_http} / ${reg.ports.kong_tls}`}</span>],
            ["O1 NETCONF · E2 SCTP", <span key="p" className="t-mono">{`${reg.ports.o1_netconf} · ${reg.ports.e2term_sctp}`}</span>],
            ["Release", <span key="r" className="t-mono">{`${reg.release} (${reg.sha.slice(0, 8)})`}</span>],
            ["Cluster", <span key="s" className="t-mono">{reg.cluster_server || reg.cluster_uid}</span>],
            ...(smoUrl ? ([["SMO address (a setting)", <span key="m" className="t-mono">{smoUrl}</span>]] as [string, React.ReactNode][]) : []),
          ]}
        />
      </div>
    </Card>
  );
}

/** The RIC as its components, the ones that are not up first. */
export function ComponentsTable({ components, only }: { components: Component[] | undefined; only?: "not-up" }) {
  const list = only === "not-up" ? notUp(components) : [...(components ?? [])].sort((a, b) => (a.state === b.state ? 0 : a.state === "failed" ? -1 : a.state === "starting" && b.state === "running" ? -1 : 1));
  if (!list.length) return <Empty icon="servers" title={only === "not-up" ? "Every component is up" : "No components"}>{only === "not-up" ? "Nothing is waiting or failing." : "Nothing runs in the RIC's namespaces."}</Empty>;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead>
          <tr>{["Component", "Namespace", "Up", "State"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={`${c.namespace}/${c.name}`}>
              <td className="t-mono">{c.name}</td>
              <td className="t-mono">{c.namespace}</td>
              <td>{`${c.up}/${c.total}`}</td>
              <td>
                <Pill tone={COMPONENT_TONE[c.state]}>{COMPONENT_TEXT[c.state]}</Pill>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
