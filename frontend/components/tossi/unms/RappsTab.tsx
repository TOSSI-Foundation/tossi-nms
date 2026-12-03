// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { useUnmsQuery } from "./api";
import { RAPP_TEXT, RAPP_TONE, toRapps, type Rapp, type RappRaw } from "./logic";
import { Gate, Updated, asList, useUnmsSite } from "./shared";

function RappCard({ r }: { r: Rapp }) {
  return (
    <Card className="t-stack" style={{ gap: 10, padding: 16 }}>
      <div className="t-row" style={{ justifyContent: "space-between", gap: 10 }}>
        <span className="t-card__title">{r.name}</span>
        <Pill tone={RAPP_TONE[r.status]}>{RAPP_TEXT[r.status]}</Pill>
      </div>
      <div className="t-faint t-mono">{`${r.version ? (r.version.startsWith("v") ? r.version : `v${r.version}`) : "no version"}${r.namespace ? ` · ${r.namespace}` : ""}`}</div>
      {r.problem && <div className="t-faint">{r.problem}</div>}
      {r.url ? (
        <a className="t-btn t-btn--sm t-btn--primary" href={r.url} target="_blank" rel="noreferrer">
          Open
        </a>
      ) : (
        <button type="button" className="t-btn t-btn--sm" disabled title="No dashboard URL published for this rApp">
          No dashboard
        </button>
      )}
    </Card>
  );
}

export function RappsTab() {
  const q = useUnmsQuery<RappRaw[]>("/rapps/live", 30_000);
  const { host } = useUnmsSite();
  const rapps = toRapps(asList<RappRaw>(q.data), host);
  return (
    <Card>
      <CardHead title="rApp catalog" meta={`${rapps.length} registered`} actions={<Updated at={q.dataUpdatedAt} />} />
      <Gate q={q} what="the rApps">
        {() =>
          rapps.length ? (
            <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", padding: 16 }}>
              {rapps.map((r) => <RappCard key={r.id} r={r} />)}
            </div>
          ) : (
            <Empty icon="coordinator" title="No rApps">UNMS lists no registered rApp.</Empty>
          )
        }
      </Gate>
    </Card>
  );
}
