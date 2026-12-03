// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Card, CardHead, Empty, Pill, Stat } from "@/components/tossi/ui";
import { useUnmsQuery } from "./api";
import { ageText, overview, pollMs, restartsOf, statusText, statusTone, toRapps, type Comp, type Prefs, type RappRaw, type Ric } from "./logic";
import { Gate, Updated, asList, useUnmsSite } from "./shared";

type Q = { data?: unknown; error: Error | null };

function tile(q: Q, value: string, sub: string, bad: boolean) {
  if (q.data === undefined) return { value: "—", sub: q.error ? q.error.message : "Reading…", bar: q.error ? ("rose" as const) : ("navy" as const) };
  return { value, sub, bar: bad ? ("rose" as const) : ("leaf" as const) };
}

function Tiles({ o, rq, hq, iq }: { o: ReturnType<typeof overview>; rq: Q; hq: Q; iq: Q }) {
  const a = tile(rq, String(o.rapps), `${o.active} active`, o.rapps > o.active);
  const b = tile(hq, `${o.healthy}/${o.installed}`, o.down ? `${o.down} down` : "healthy", o.down > 0);
  const c = tile(iq, `${o.ricsUp}/${o.rics}`, `up, ${o.elements} elements`, o.ricsUp < o.rics);
  const d = tile(rq, `${o.podsRunning}/${o.pods}`, "running", o.podsRunning < o.pods);
  return (
    <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
      <Stat icon="coordinator" label="rApps" {...a} />
      <Stat icon="servers" label="SMO health" {...b} />
      <Stat icon="radio" label="Near-RT RICs" {...c} />
      <Stat icon="cpu" label="Pods" {...d} />
    </div>
  );
}

function Components({ comps }: { comps: Comp[] }) {
  if (!comps.length) return <Empty icon="servers" title="No SMO components">UNMS reports none.</Empty>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t-table">
        <thead>
          <tr>{["Component", "Age / restarts", "Status"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {comps.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td className="t-mono">{`${ageText(c.details?.ageSeconds)}${restartsOf(c) > 0 ? ` ↻${restartsOf(c)}` : ""}`}</td>
              <td><Pill tone={statusTone(c)}>{statusText(c)}</Pill></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Rics({ rics }: { rics: Ric[] }) {
  if (!rics.length) return <Empty icon="radio" title="No Near-RT RICs">UNMS reports none.</Empty>;
  return (
    <div className="t-stack" style={{ gap: 10, padding: "0 16px 16px" }}>
      {rics.map((r) => (
        <div key={r.id} className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div>{r.name}</div>
            <div className="t-faint t-mono">{`${r.address ?? ""} · ${r.managedElements?.length ?? 0} elements · ${r.policyTypes?.length ?? 0} policy types`}</div>
          </div>
          <Pill tone={r.status === "AVAILABLE" ? "ok" : "danger"}>{r.status === "AVAILABLE" ? "Available" : "Unavailable"}</Pill>
        </div>
      ))}
    </div>
  );
}

export function OverviewTab() {
  const prefs = useUnmsQuery<Prefs>("/portal/preferences", 300_000);
  const ms = pollMs(prefs.data?.healthPollMs, 30_000);
  const { host } = useUnmsSite();
  const rq = useUnmsQuery<RappRaw[]>("/rapps/live", ms);
  const hq = useUnmsQuery<Comp[]>("/health/smo", ms);
  const iq = useUnmsQuery<Ric[]>("/rics", ms);
  const comps = asList<Comp>(hq.data);
  const rics = asList<Ric>(iq.data);
  const o = overview(toRapps(asList<RappRaw>(rq.data), host), comps, rics);
  const at = Math.max(rq.dataUpdatedAt, hq.dataUpdatedAt, iq.dataUpdatedAt);
  return (
    <div className="t-stack" style={{ gap: 16 }}>
      <Tiles o={o} rq={rq} hq={hq} iq={iq} />
      <div className="t-row" style={{ gap: 12 }}><Updated at={at} /></div>
      <Card>
        <CardHead title="SMO component status" meta={`${o.healthy} of ${o.installed} healthy`} />
        <Gate q={hq} what="the SMO components">{() => <Components comps={comps} />}</Gate>
      </Card>
      <Card>
        <CardHead title="Near-RT RIC status" meta={`${o.ricsUp} of ${o.rics} available`} />
        <Gate q={iq} what="the Near-RT RICs">{() => <Rics rics={rics} />}</Gate>
      </Card>
    </div>
  );
}
