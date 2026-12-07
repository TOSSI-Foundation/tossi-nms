// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import type { IconType } from "react-icons";
import {
  LuArchive, LuArrowLeftRight, LuBoxes, LuChartColumn, LuClipboardList, LuCloud, LuCpu, LuDatabase, LuEye, LuFileCheck, LuFileCheck2, LuFileDown, LuGlobe, LuHardDrive,
  LuInbox, LuKeyRound, LuLayers, LuMap, LuMessagesSquare, LuPackage, LuPuzzle, LuRadioTower, LuRepeat, LuShieldCheck, LuSlidersHorizontal, LuSquareTerminal, LuWrench, LuZap,
  LuActivity, LuBell, LuBellRing, LuLayoutGrid, LuListChecks, LuNetwork, LuRoute, LuSettings2,
} from "react-icons/lu";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { COMPONENT_TEXT, COMPONENT_TONE, POD_TEXT, POD_TONE } from "./common";
import { healthOf, linkUrl, notUp, podCounts, smoApi, upText, useSmoAdmin, useSmoRefresh, type Component, type Links, type Namespace, type Status } from "@/utils/smo/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What needs attention while the SMO is not simply running: being installed, up with problems, a component down, or
 *  failing; each problem component with its hint, and the operator's choices at the right. */
export function StateBanner({ status }: { status: Status | undefined }) {
  const h = healthOf(status);
  const { admin, why } = useSmoAdmin();
  const refresh = useSmoRefresh();
  const router = useRouter();
  const [err, setErr] = useState("");
  if (!status || h === "none" || h === "ok") return null;
  const problems = status.problems ?? [];
  const canKeep = !!status.can_accept && (h === "partial" || h === "failing");
  const canReinstall = h === "partial" || h === "degraded" || h === "failing";
  const title = h === "starting" ? "Installing" : h === "failing" ? "Failing" : "Components that need attention";
  const note =
    h === "starting" ? `${status.cycle ? `Attempt ${status.cycle} of ${status.max_cycles ?? 2}. ` : ""}Nothing is judged until the install has ended.`
    : h === "partial" ? `Up with problems: ${upText(status.components)}. Running components are operational; the others require operator action.`
    : h === "degraded" ? (status.accepted ? "Kept as it is. These components are still not up." : "A component that was up is down now.")
    : `${status.reason || "The SMO did not come up"}.`;
  return (
    <section className={`t-core-sec t-smo-state is-${h}`} role="status" aria-labelledby="smo-state-h">
      <div className="t-core-sec__head">
        <h2 id="smo-state-h">{h === "failing" ? `Failing: ${status.reason || "the SMO did not come up"}` : title}</h2>
        {h !== "failing" && <p>{note}</p>}
        <span className="t-smo-state__act">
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
          {(h === "partial" || h === "degraded") && (
            <Link href="/smo/deploy" className="t-btn t-btn--sm">
              Change what is installed
            </Link>
          )}
          {h === "failing" && (
            <Link href="/smo/deploy" className="t-btn t-btn--sm">
              Deploy again
            </Link>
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

/** The dashboards the SMO offers, as links; the other exposed services listed with their ports. */
export function LinksCard({ links }: { links: Links | undefined }) {
  if (!links || (!links.links.length && !links.other.length)) return null;
  return (
    <section className="t-core-sec" aria-labelledby="smo-links-h">
      <div className="t-core-sec__head">
        <h2 id="smo-links-h">Dashboards</h2>
        <p>On this server, at the address used to open this page.</p>
      </div>
      <table className="t-alm-table t-smo-links">
        <tbody>
          {links.links.map((l) => {
            const url = linkUrl(l.url, links.host_ips, typeof window !== "undefined" ? window.location.hostname : "");
            return (
              <tr key={l.url}>
                <td className="t-smo-links__name">{l.label}</td>
                <td>
                  <a className="t-mono" href={url} target="_blank" rel="noreferrer noopener">
                    {url}
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {links.other.length > 0 && (
        <details className="t-smo-more">
          <summary>{`Other exposed services, ${links.other.length}`}</summary>
          <table className="t-alm-table">
            <thead>
              <tr>
                {["Service", "Namespace", "Port", "Node port"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {links.other.map((o) => (
                <tr key={`${o.namespace}/${o.service}/${o.node_port}`}>
                  <td className="t-mono">{o.service}</td>
                  <td className="t-mono">{o.namespace}</td>
                  <td className="t-num">{o.port}</td>
                  <td className="t-mono">{o.node_port}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

const DOT: Record<string, "ok" | "warn" | "danger" | "idle"> = { ok: "ok", warn: "warn", danger: "danger", idle: "idle", info: "idle" };

/** The SMO as its components, the ones that are not up first. */
export function ComponentsTable({ components, only }: { components: Component[] | undefined; only?: "not-up" }) {
  const list = only === "not-up" ? notUp(components) : [...(components ?? [])].sort((a, b) => (a.state === b.state ? 0 : a.state === "failed" ? -1 : a.state === "starting" && b.state === "running" ? -1 : 1));
  if (!list.length)
    return (
      <Empty icon="servers" title={only === "not-up" ? "Every component is up" : "No components"}>
        {only === "not-up" ? "Nothing is waiting or failing." : "Nothing runs in the SMO's namespaces."}
      </Empty>
    );
  return (
    <div className="t-alm-scroll">
      <table className="t-alm-table t-smo-table">
        <thead>
          <tr>
            <th scope="col">Component</th>
            <th scope="col">Namespace</th>
            <th scope="col" className="is-num">
              Pods ready
            </th>
            <th scope="col">State</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={`${c.namespace}/${c.name}`}>
              <td className="t-mono">{c.name}</td>
              <td className="t-mono t-smo-table__ns">{c.namespace}</td>
              <td className="t-num is-num">{`${c.up} of ${c.total}`}</td>
              <td>
                <State tone={DOT[COMPONENT_TONE[c.state]] ?? "idle"}>{COMPONENT_TEXT[c.state]}</State>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every pod of the namespaces given, in one table that scrolls in its box. */
export function PodsSec({ groups }: { groups: Namespace[] }) {
  const pods = groups.flatMap((n) => n.pods.map((p) => ({ ...p, ns: n.name })));
  const order: Record<string, number> = { failed: 0, pending: 1, running: 2, completed: 3 };
  const sorted = [...pods].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.ns.localeCompare(b.ns) || a.name.localeCompare(b.name));
  const k = podCounts(pods);
  return (
    <section className="t-core-sec" aria-labelledby="smo-pods-h">
      <div className="t-core-sec__head">
        <h2 id="smo-pods-h">Pods</h2>
        <p>{`${k.running} of ${k.total} running${k.failed ? `, ${k.failed} failed` : ""}${k.pending ? `, ${k.pending} starting` : ""}. The ones that are not running first.`}</p>
      </div>
      {!sorted.length ? (
        <Empty icon="servers" title="No pods">
          Nothing runs in these namespaces.
        </Empty>
      ) : (
        <div className="t-logs-scroll t-smo-pods">
          <table className="t-alm-table t-smo-table">
            <thead>
              <tr>
                <th scope="col">Pod</th>
                <th scope="col">Namespace</th>
                <th scope="col" className="is-num">
                  Ready
                </th>
                <th scope="col">State</th>
                <th scope="col" className="is-num">
                  Restarts
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((p) => (
                <tr key={`${p.ns}/${p.name}`}>
                  <td className="t-mono">{p.name}</td>
                  <td className="t-mono t-smo-table__ns">{p.ns}</td>
                  <td className="t-mono is-num">{p.ready}</td>
                  <td>
                    <State tone={DOT[POD_TONE[p.state]] ?? "idle"}>{POD_TEXT[p.state]}</State>
                  </td>
                  <td className="t-num is-num">{p.restarts || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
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

// each SMO component by what it is: its name as the O-RAN SC docs say it, and an icon (Lucide, as react-icons/lu)
const KNOWN: [RegExp, string, IconType][] = [
  // the Near-RT RIC's platform (ric-plt), before the SMO's: "vespamgr" is not the VES collector
  [/e2term/, "E2 Termination", LuArrowLeftRight],
  [/e2mgr/, "E2 Manager", LuNetwork],
  [/rtmgr/, "Routing Manager", LuRoute],
  [/submgr/, "Subscription Manager", LuListChecks],
  [/appmgr/, "App Manager", LuLayoutGrid],
  [/a1mediator/, "A1 Mediator", LuShieldCheck],
  [/o1mediator/, "O1 Mediator", LuSettings2],
  [/alarmmanager|alarmmgr/, "Alarm Manager", LuBell],
  [/vespamgr/, "VES Manager", LuInbox],
  [/dbaas/, "Database (dbaas)", LuDatabase],
  [/alertmanager/, "Prometheus Alert Manager", LuBellRing],
  [/prometheus/, "Prometheus", LuActivity],
  [/tiller-secret/, "Tiller secret", LuKeyRound],
  [/tiller/, "Tiller, the xApp deployer", LuPackage],
  [/^ricxapp-/, "xApp", LuBoxes],
  // the SMO
  [/rappmanager/, "rApp Manager", LuCpu],
  [/policymanagement/, "A1 Policy Management Service", LuShieldCheck],
  [/acm-?runtime|policy-clamp-runtime/, "ACM Runtime", LuSquareTerminal],
  [/informationservice/, "Information Coordinator Service", LuDatabase],
  [/chartmuseum/, "ChartMuseum", LuArchive],
  [/nonrtricgateway/, "Non-RT RIC Gateway", LuArrowLeftRight],
  [/minio/, "MinIO", LuCloud],
  [/capif/, "CAPIF Core", LuGlobe],
  [/servicemanager/, "Service Manager", LuSlidersHorizontal],
  [/kong/, "Kong Gateway", LuHardDrive],
  [/controlpanel/, "Control Panel", LuClipboardList],
  [/topology|teiv/, "Topology", LuMap],
  [/dme/, "DME Participant", LuPuzzle],
  [/dmaap/, "DMaaP Adapter Service", LuRepeat],
  [/a1-?sim/, "A1 Simulator", LuRadioTower],
  [/sdnc/, "SDNC", LuWrench],
  [/policy-api/, "Policy API", LuFileCheck],
  [/policy-pap/, "Policy PAP", LuFileCheck2],
  [/kafka|strimzi/, "Kafka", LuZap],
  [/ves/, "VES Collector", LuInbox],
  [/keycloak/, "Keycloak", LuKeyRound],
  [/influx/, "InfluxDB", LuChartColumn],
  [/\bopa\b|opa-/, "OPA", LuEye],
  [/^dfc|datafile/, "Data File Collector", LuFileDown],
  [/pmlog/, "PM Log", LuMessagesSquare],
  [/mariadb/, "MariaDB", LuDatabase],
  [/onap-postgres/, "ONAP PostgreSQL", LuDatabase],
  [/smo-postgres/, "SMO PostgreSQL", LuDatabase],
  [/nonrtric-postgres/, "Non-RT RIC PostgreSQL", LuDatabase],
  [/postgres/, "PostgreSQL", LuDatabase],
  [/cps/, "CPS Core", LuLayers],
  [/bundle/, "Bundle Server", LuPackage],
];
/** a component's name and icon; an unknown one keeps its Kubernetes name. A simulator's index stays ("A1 Simulator 1"). */
function knownOf(name: string): { label: string; Icon: IconType } {
  const n = name.toLowerCase();
  const hit = KNOWN.find(([re]) => re.test(n));
  if (!hit) return { label: name, Icon: LuBoxes };
  const idx = /a1-?sim/.test(n) ? n.match(/-(\d+)$/)?.[1] : undefined;
  // an xApp by its own name ("ricxapp-kpimon": "xApp kpimon")
  if (hit[1] === "xApp") return { label: `xApp ${n.replace(/^ricxapp-/, "")}`, Icon: hit[2] };
  return { label: idx != null ? `${hit[1]} ${idx}` : hit[1], Icon: hit[2] };
}

/** The SMO's (or the Near-RT RIC's) components as tiles: an icon, the component's name and its state; the ones not up first. */
export function ComponentTiles({ components }: { components: Component[] | undefined }) {
  const order: Record<string, number> = { failed: 0, starting: 1, running: 2 };
  const list = [...(components ?? [])].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));
  if (!list.length)
    return (
      <Empty icon="servers" title="No components">
        Nothing runs in these namespaces.
      </Empty>
    );
  return (
    <ul className="t-smo-tiles">
      {list.map((c) => {
        const { label, Icon } = knownOf(c.name);
        return (
          <li key={`${c.namespace}/${c.name}`} className={`t-smo-tile is-${c.state}`} title={`${c.name} in ${c.namespace}: ${c.up} of ${c.total} pods ready`}>
            <Icon className="t-smo-tile__icon" aria-hidden />
            <b>{label}</b>
            <State tone={DOT[COMPONENT_TONE[c.state]] ?? "idle"}>{COMPONENT_TEXT[c.state]}</State>
            {c.state !== "running" && <small>{`${c.up} of ${c.total} pods ready`}</small>}
          </li>
        );
      })}
    </ul>
  );
}

