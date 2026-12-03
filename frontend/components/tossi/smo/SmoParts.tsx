// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { COMPONENT_TEXT, COMPONENT_TONE, POD_TEXT, POD_TONE } from "./common";
import { healthOf, linkUrl, notUp, podCounts, smoApi, upText, useSmoAdmin, useSmoRefresh, type Component, type Links, type Namespace, type Status } from "@/utils/smo/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The words and the choices for the SMO as it is: running, up with problems, a component down, failing, or being installed. */
export function StateBanner({ status }: { status: Status | undefined }) {
  const h = healthOf(status);
  const { admin, why } = useSmoAdmin();
  const refresh = useSmoRefresh();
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
    : `Failing: ${status.reason || "the SMO did not come up"}`;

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
            <Link href="/smo/deploy" className="t-btn t-btn--sm">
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
                  await smoApi("/accept", {});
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
              question="Reinstall the whole SMO?"
              detail="The SMO is removed first: everything in it (policies, rApps, data) is wiped, then it is installed again with the same choice. A reinstall cannot bring back an image that no longer exists: to leave a component out, use Change what is installed."
              yes="Yes, wipe it and reinstall"
              onConfirm={async () => {
                await smoApi("/reinstall", { confirm: "reinstall" });
                refresh();
                router.push("/smo/deploy");
              }}
            />
          )}
          {h === "failing" && (
            <Link href="/smo/deploy" className="t-btn t-btn--sm">
              Deploy again
            </Link>
          )}
          {(h === "partial" || h === "degraded") && (
            <Link href="/smo/deploy" className="t-btn t-btn--sm">
              Change what is installed
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

/** The dashboards the SMO offers, as links; the other exposed services listed with their ports. */
export function LinksCard({ links }: { links: Links | undefined }) {
  if (!links || (!links.links.length && !links.other.length)) return null;
  return (
    <Card>
      <CardHead title="Open the dashboards" meta="on this server, at the address you opened this page by" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        {links.links.map((l) => {
          const url = linkUrl(l.url, links.host_ips, typeof window !== "undefined" ? window.location.hostname : "");
          return (
            <a key={l.url} className="t-smo-link" href={url} target="_blank" rel="noreferrer noopener">
              <b>{l.label}</b>
              <span className="t-mono t-faint">{url}</span>
            </a>
          );
        })}
        {links.other.length > 0 && (
          <details>
            <summary className="t-faint">{`Other exposed services (${links.other.length})`}</summary>
            <table className="t-table">
              <thead>
                <tr>{["Service", "Namespace", "Port", "Node port"].map((h) => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {links.other.map((o) => (
                  <tr key={`${o.namespace}/${o.service}/${o.node_port}`}>
                    <td className="t-mono">{o.service}</td>
                    <td className="t-mono">{o.namespace}</td>
                    <td>{o.port}</td>
                    <td className="t-mono">{o.node_port}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>
    </Card>
  );
}

/** The SMO as its components, the ones that are not up first. */
export function ComponentsTable({ components, only }: { components: Component[] | undefined; only?: "not-up" }) {
  const list = only === "not-up" ? notUp(components) : [...(components ?? [])].sort((a, b) => (a.state === b.state ? 0 : a.state === "failed" ? -1 : a.state === "starting" && b.state === "running" ? -1 : 1));
  if (!list.length) return <Empty icon="servers" title={only === "not-up" ? "Every component is up" : "No components"}>{only === "not-up" ? "Nothing is waiting or failing." : "Nothing runs in the SMO's namespaces."}</Empty>;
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

export function PodsCard({ groups }: { groups: Namespace[] }) {
  return (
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
  );
}
