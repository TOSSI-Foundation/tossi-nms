"use client";

import Link from "next/link";
import { Card, CardHead, Pill, Stat, clock, type Tone } from "@/components/tossi/ui";
import { notConnected } from "@/utils/cluster/api";
import { useA1, useE2, useInfoTypes, useNodes, usePlatform, useRapps, useRicAlarms, useWarnings, useXapps } from "@/utils/cluster/hooks";
import { attentionRows, plural, type NodeView, type PlatformKey, type PlatformView, PLATFORMS } from "@/utils/cluster/model";
import { Dashboards } from "./Dashboards";
import { ResourceCard } from "./ResourceCard";
import { A1Card, AppsCard, AttentionCard, E2Card } from "./PlatformParts";

const STATE: Record<string, { tone: Tone; word: string }> = { ok: { tone: "ok", word: "Running" }, starting: { tone: "warn", word: "Starting" }, failing: { tone: "danger", word: "Degraded" }, none: { tone: "idle", word: "Not deployed" } };

type Tile = { key: PlatformKey; icon: "servers" | "radio" | "coordinator" | "cpu"; href?: string; fact: string[] };

function PlatformTile({ t }: { t: Tile }) {
  const { view } = usePlatform(t.key);
  const s = STATE[view?.health ?? "none"];
  const body = <Stat icon={t.icon} label={PLATFORMS[t.key].title} bar={view?.health === "failing" ? "rose" : view?.health === "ok" ? "leaf" : "navy"} value={view ? <Pill tone={s.tone}>{s.word}</Pill> : "Reading…"} sub={view && [`${view.up} of ${plural(view.total, "pod")} ready`, ...t.fact].flatMap((l, i) => (i ? [<br key={i} />, l] : [l]))} />;
  return t.href ? <Link href={t.href} style={{ color: "inherit", textDecoration: "none" }}>{body}</Link> : body;
}

function Tiles() {
  const a1 = useA1().data;
  const e2 = useE2().data;
  const xapps = useXapps().data;
  const nodes = useNodes().data;
  const warnings = useWarnings().data;
  const up = a1?.rics.filter((r) => r.available).length ?? 0;
  const ready = nodes?.filter((n) => n.ready).length ?? 0;
  const facts: Tile[] = [
    { key: "smo", icon: "servers", href: "/smo/components", fact: a1 ? [`A1: ${up} of ${plural(a1.rics.length, "RIC")} available`, plural(a1.policies, "policy", "policies")] : [] },
    { key: "ric", icon: "radio", href: "/ric/components", fact: e2 ? [`E2: ${e2.filter((n) => n.connected).length} of ${plural(e2.length, "node")} connected`, plural(xapps?.length ?? 0, "xApp")] : [] },
    { key: "unms", icon: "coordinator", href: "/smo/unms/console", fact: ["Operator console"] },
    { key: "system", icon: "cpu", fact: nodes ? [`${plural(ready, "node")} ready · ${nodes[0]?.version ?? ""}`, `${plural(warnings?.length ?? 0, "warning")} in the last hour`] : [] },
  ];
  return <div className="t-grid t-ov-metrics" style={{ margin: 0 }}>{facts.map((t) => <PlatformTile key={t.key} t={t} />)}</div>;
}

function Details({ views }: { views: PlatformView[] }) {
  const nodes = useNodes();
  const alarms = useRicAlarms();
  const warnings = useWarnings();
  const rows = attentionRows(views, nodes.data ?? [], alarms.data ?? [], warnings.data ?? []);
  return (
    <>
      <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <E2Card q={useE2()} />
        <A1Card q={useA1()} />
        <AppsCard xapps={useXapps()} rapps={useRapps()} infoTypes={useInfoTypes()} />
      </div>
      {views.length === 4 && <AttentionCard rows={rows} />}
    </>
  );
}

function Unreachable({ error }: { error: Error }) {
  return (
    <Card>
      <CardHead title="Platform" />
      <div className="t-stack" style={{ gap: 6, padding: "0 16px 16px" }}>
        <span>{error.message}</span>
        {notConnected(error) && <span className="t-faint">The NMS reads the cluster with its in-cluster identity, or with the kubeconfig of the user it runs as. See Live platform data in BUILD.md.</span>}
      </div>
    </Card>
  );
}

function clusterMeta(nodes: NodeView[] | undefined, at: number) {
  const names = nodes?.length ? `Cluster ${nodes[0].name}${nodes.length > 1 ? ` +${nodes.length - 1}` : ""} · ${nodes.length} node${nodes.length === 1 ? "" : "s"}` : "";
  return [names, at ? `updated ${clock(at)}` : ""].filter(Boolean).join(" · ");
}

export function PlatformStatus() {
  const smo = usePlatform("smo");
  const views = [smo.view, usePlatform("ric").view, usePlatform("unms").view, usePlatform("system").view].flatMap((v) => (v ? [v] : []));
  const nodes = useNodes().data;
  if (smo.error && !smo.view) return <Unreachable error={smo.error} />;
  return (
    <div className="t-stack" style={{ gap: 16 }}>
      <Card>
        <CardHead title="Platform" meta={clusterMeta(nodes, smo.at)} />
        <div style={{ padding: "0 16px 16px" }}><Tiles /></div>
        <Dashboards />
      </Card>
      <ResourceCard />
      {smo.view && <Details views={views} />}
    </div>
  );
}
