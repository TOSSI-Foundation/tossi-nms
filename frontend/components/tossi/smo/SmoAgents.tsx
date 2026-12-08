// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { Tone } from "@/components/tossi/ui";
import { Summary, State, type Tally } from "@/components/tossi/Summary";
import { useOpsStatus } from "@/utils/smo/ops-api";
import { useSmoStatus, useTargets as useSmoTargets } from "@/utils/smo/api";
import { useRegistration, useRicStatus, useTargets as useRicTargets } from "@/utils/ric/api";
import { useXappStatus } from "@/utils/xapp/api";
import { useRans } from "@/utils/o1/api";
import { useAgentControl } from "@/utils/services";

// The SMO team's agents (Agents, SMO agents; operator 2026-12-08): the two that watch and repair a running SMO and a
// running Near-RT RIC, and the four that deploy and connect them. One list (useSmoFamily) for this tab and the Overview's
// topology, so both count the same agents. Each says what its own API or, for the Near-RT RIC ops agent (no API in the
// NMS), its service says. The two ops agents run only while their SMO or Near-RT RIC runs: their deploy agent starts
// and stops them (TOSSI-DEPLOY deps/smo-ops, deps/ric).

export type SmoMember = {
  key: string;
  name: string;
  role: string;
  group: "watch" | "deploy";
  word: string;
  tone: Tone;
  rows: [string, ReactNode][];
  links: { href: string; label: string }[];
};

const down = (e: unknown) => (e instanceof Error ? e.message : "not answering");
const where = (t?: string | null) => (!t || t === "host" ? "this server" : t);
// a deploy agent's state says only a problem of what it deployed; its rows name what it deployed
const problem = (p?: string | null) => (p === "failing" ? "Its deploy is failing" : p === "degraded" || p === "partial" ? "What it deployed is degraded" : "");

export function useSmoFamily(): SmoMember[] {
  const ac = useAgentControl();
  const svc = (unit: string) => (ac.data?.services ?? []).find((x) => x.name.replace(/\.service$/, "") === unit);
  const ops = useOpsStatus(10_000);
  const smoT = useSmoTargets();
  const smo = useSmoStatus(smoT.data?.selected, 10_000).data;
  const ricT = useRicTargets();
  const ric = useRicStatus(ricT.data?.selected, 10_000).data;
  const rics = useRegistration(20_000).data?.rics ?? [];
  const xapp = useXappStatus(10_000);
  const o1 = useRans(10_000);

  // an ops agent with no answer: off while nothing runs for it to watch is as designed, off while it runs is a problem
  const opsOff = (unit: string, stack: string, running: boolean | undefined): Pick<SmoMember, "word" | "tone" | "rows"> => {
    const s = svc(unit);
    if (!s) return { word: ac.isPending ? "Reading" : "Not known", tone: "idle", rows: [["Service", ac.isError ? down(ac.error) : "not listed by Agent Control"]] };
    if (s.on) return { word: "Running", tone: "ok", rows: [["Service", "running"]] };
    return running
      ? { word: `Off while the ${stack} runs`, tone: "warn", rows: [["Service", `off, so the ${stack} is not monitored`]] }
      : { word: "Off", tone: "idle", rows: [["Service", `starts with the ${stack}`]] };
  };

  const o = ops.data;
  const smoOps: SmoMember = {
    key: "smo-ops", name: "SMO ops agent", role: "Monitors and repairs the SMO", group: "watch",
    links: [{ href: "/smo/ops", label: "Ops agent" }],
    ...(o
      ? {
          word: o.error ? "In error" : o.governance.frozen ? "Kill switch on" : "Reporting",
          tone: (o.error ? "danger" : o.governance.frozen ? "warn" : "ok") as Tone,
          rows: [
            ["Monitors", o.namespaces.length ? o.namespaces.join(", ") : "no SMO yet"],
            ["Incidents", `${o.incidents.open} open${o.incidents.waiting_for_operator ? `, ${o.incidents.waiting_for_operator} awaiting an admin` : ""}`],
            ["Learned fixes", String(o.learned)],
          ] as [string, ReactNode][],
        }
      : opsOff("tossi-smo-ops", "SMO", smo?.deployed)),
  };
  const ricOps: SmoMember = {
    key: "ric-ops", name: "Near-RT RIC ops agent", role: "Monitors and repairs the Near-RT RIC", group: "watch",
    links: [{ href: "/ric/overview", label: "Near-RT RIC" }],
    ...opsOff("tossi-ric-ops", "Near-RT RIC", ric?.deployed),
  };
  const deployer = (key: string, name: string, role: string, t: typeof smoT, s: typeof smo | typeof ric, rows: [string, ReactNode][], links: SmoMember["links"]): SmoMember => {
    const answering = !!t.data;
    return {
      key, name, role, group: "deploy", links,
      word: !answering ? (t.isPending ? "Reading" : "Not answering") : s?.stopping ? "Stopping" : s?.deploying ? "Deploying" : problem(s?.phase) || "Reporting",
      tone: !answering ? (t.isPending ? "idle" : "warn") : s?.deploying || s?.stopping ? "info" : problem(s?.phase) ? "warn" : "ok",
      rows: answering ? rows : [["Agent", t.isPending ? "…" : down(t.error)]],
    };
  };
  const smoDeploy = deployer("smo-deploy", "SMO deploy agent", "Installs and removes the SMO", smoT, smo,
    [["Server", where(smoT.data?.selected)], ["SMO", smo?.deployed ? smo.flavour ?? "deployed" : "not deployed"]],
    [{ href: "/smo/deploy", label: "Deploy" }, { href: "/smo/components", label: "Components" }]);
  const ricDeploy = deployer("ric-deploy", "Near-RT RIC deploy agent", "Installs and removes the Near-RT RIC", ricT, ric,
    [["Server", where(ricT.data?.selected)], ["In the SMO", rics.length ? `${rics.filter((r) => r.available).length} of ${rics.length} available` : "none registered"]],
    [{ href: "/ric/deploy", label: "Deploy" }, { href: "/ric/components", label: "Components" }]);
  const x = xapp.data;
  const xappDeploy: SmoMember = {
    key: "xapp-deploy", name: "xApp deploy agent", role: "Installs and removes xApps", group: "deploy",
    links: [{ href: "/apps/xapps", label: "xApps" }],
    word: x ? "Reporting" : xapp.isPending ? "Reading" : "Not answering",
    tone: x ? "ok" : xapp.isPending ? "idle" : "warn",
    rows: x
      ? [["Server", where(x.target)], ["Near-RT RIC", x.ric?.installed ? [x.ric.release, x.ric.phase].filter(Boolean).join(", ") || "installed" : "not installed"]]
      : [["Agent", xapp.isPending ? "…" : down(xapp.error)]],
  };
  const rans = o1.data;
  const bad = (rans ?? []).filter((r) => r.phase === "failing" || r.phase === "degraded").length;
  const o1Agent: SmoMember = {
    key: "o1", name: "O1 integration agent", role: "Connects RANs to the SMO over O1", group: "deploy",
    links: [{ href: "/smo/o1/overview", label: "O1 overview" }, { href: "/smo/o1/setup", label: "Setup" }],
    word: !rans ? (o1.isPending ? "Reading" : "Not answering") : bad ? `${bad} RAN${bad > 1 ? "s" : ""} with problems` : "Reporting",
    tone: !rans ? (o1.isPending ? "idle" : "warn") : bad ? "warn" : "ok",
    rows: rans
      ? [["RANs", rans.length ? rans.map((r) => r.name).slice(0, 3).join(", ") + (rans.length > 3 ? ` and ${rans.length - 3} more` : "") : "none"]]
      : [["Agent", o1.isPending ? "…" : down(o1.error)]],
  };
  return [smoOps, ricOps, smoDeploy, ricDeploy, xappDeploy, o1Agent];
}

/** a member's state as the other tabs show an agent's: its word, its colour */
export const memberState = (m: SmoMember) => <State tone={m.tone === "info" ? "warn" : m.tone === "rose" ? "warn" : (m.tone as "ok" | "warn" | "danger" | "idle")}>{m.word}</State>;
export const memberBad = (m: SmoMember) => m.tone === "warn" || m.tone === "danger";

const GROUPS: { key: SmoMember["group"]; title: string; about?: string }[] = [
  { key: "watch", title: "Monitor and repair", about: "Each runs only while its SMO or Near-RT RIC runs." },
  { key: "deploy", title: "Install and connect" },
];

export function SmoAgents() {
  const all = useSmoFamily();
  const bad = all.filter(memberBad);
  const running = all.filter((m) => m.tone === "ok" || m.tone === "info");
  const idle = all.filter((m) => m.tone === "idle");
  const tallies: Tally[] = [
    { k: "all", label: "Agents", n: all.length, means: "From the SMO team" },
    { k: "run", label: "Running", n: running.length, tone: running.length ? "ok" : undefined, means: `Of ${all.length}` },
    { k: "idle", label: "Off or waiting", n: idle.length, means: idle.length ? "Nothing to monitor yet" : "None" },
    { k: "bad", label: "Need attention", n: bad.length, tone: bad.length ? "danger" : undefined, means: bad.length ? bad.map((m) => m.name).slice(0, 2).join(", ") : "None" },
  ];
  return (
    <div className="t-smo-page t-agfam">
      <Summary
        id="smo-agents-head"
        title={bad.length ? `${plural(bad.length, "SMO agent")} need${bad.length === 1 ? "s" : ""} attention` : "No SMO agent needs attention"}
        lines={[]}
        tallies={tallies}
      />
      {GROUPS.map((g) => (
        <section key={g.key} className="t-core-sec" aria-labelledby={`smo-${g.key}-h`}>
          <div className="t-core-sec__head">
            <h2 id={`smo-${g.key}-h`}>{g.title}</h2>
            {g.about && <p>{g.about}</p>}
          </div>
          <table className="t-alm-table t-smoag">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">State</th>
                <th scope="col">Details</th>
                <th scope="col">Open</th>
              </tr>
            </thead>
            <tbody>
              {all.filter((m) => m.group === g.key).map((m) => (
                <tr key={m.key}>
                  <td>
                    <span className="t-smoag__name">{m.name}</span>
                    <span className="t-smoag__role">{m.role}</span>
                  </td>
                  <td>{memberState(m)}</td>
                  <td className="t-smoag__rows">
                    {m.rows.map(([label, value]) => (
                      <div key={label}>
                        <span>{`${label}: `}</span>
                        {value}
                      </div>
                    ))}
                  </td>
                  <td className="t-smoag__links">
                    {m.links.map((l) => <Link key={l.href} href={l.href}>{l.label}</Link>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
