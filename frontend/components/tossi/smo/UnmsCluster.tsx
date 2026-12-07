// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Card, CardHead, Empty, PageHead, Pill } from "@/components/tossi/ui";
import { useDeployments, useNamespaces, usePlatform } from "@/utils/cluster/hooks";
import { POD_TEXT, POD_TONE, SourceActions } from "./common";
import { Fact } from "./UnmsParts";

const NS = "tossi-unms";
export const SUB = "Install, restart and fix UNMS, the SMO operations portal, and AIF, the gateway that signs its agents' tool calls.";
export const MISSING = "AIF, deploying, restarting, passwords and delegations";
const WITH_AGENT = [
  "Deploy, redeploy and restart UNMS",
  "Change the operator password",
  "AIF: its containers, restart and removal",
  "Agent delegations: expiry, renewal and lifetime",
  "Issues found on the server, with their fixes",
  "Job activity and logs",
  "Destroy UNMS and AIF",
];

function WithAgent() {
  return (
    <Card>
      <CardHead title="With the SMO deploy agent" meta="available when the agent answers" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <div className="t-faint">AIF runs on the server outside the cluster, so its state and every management action come from the SMO deploy agent.</div>
        <ul className="t-unms-with">{WITH_AGENT.map((w) => <li key={w}>{w}</li>)}</ul>
      </div>
    </Card>
  );
}

function UnmsFacts() {
  const view = usePlatform("unms").view;
  const images = useDeployments(NS).data;
  const pods = (view?.namespaces ?? []).flatMap((n) => n.pods).filter((p) => p.state !== "completed");
  const pod = pods.find((p) => p.state === "running") ?? pods[0];
  const image = ((images ?? []).find((d) => d.Name.includes("unms")) ?? (images ?? [])[0])?.Images?.split(",")[0];
  const host = typeof window === "undefined" ? "" : window.location.hostname;
  const url = `http://${host}:3000`;
  if (!view) return <span className="t-faint">Reading UNMS…</span>;
  return (
    <>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        {pod ? <Pill tone={POD_TONE[pod.state]}>{POD_TEXT[pod.state]}</Pill> : <Pill tone="idle">No pod</Pill>}
        <a className="t-link" href={url} target="_blank" rel="noreferrer">{url}</a>
        <Link className="t-link" href="/apps/unms/console">UNMS console</Link>
      </div>
      <dl className="t-unms-facts">
        <Fact k="Image" v={image || "—"} mono />
        <Fact k="Pod" v={pod?.name ?? "—"} mono />
        <Fact k="Ready" v={pod?.ready ?? "—"} />
        <Fact k="Restarts" v={pod ? pod.restarts : "—"} />
        <Fact k="Up for" v={pod?.age || "—"} />
      </dl>
    </>
  );
}

export function UnmsCluster() {
  const ns = useNamespaces();
  const head = <PageHead title="UNMS overview" sub={SUB} actions={<SourceActions agentDown fromCluster agent="SMO" missing={MISSING} pick={null} />} />;
  if (!ns.data) return <>{head}<span className="t-faint">{ns.error?.message ?? "Reading UNMS…"}</span></>;
  if (!ns.data.names.includes(NS)) return <>{head}<Card><Empty icon="coordinator" title="UNMS is not installed on this cluster" /></Card></>;
  return (
    <>
      {head}
      <Card>
        <CardHead title="UNMS" meta="the SMO operations portal with its agents" />
        <div className="t-card__body t-stack" style={{ gap: 12 }}>
          <UnmsFacts />
        </div>
      </Card>
      <WithAgent />
    </>
  );
}
