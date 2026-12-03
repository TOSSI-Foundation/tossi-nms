// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Stat, stamp, zoneOf } from "@/components/tossi/ui";
import { useUnmsQuery } from "./api";
import { auditPath, mostAccessed, num, type AuditPage, type AuditStats } from "./logic";
import { Gate, Updated } from "./shared";

function Tiles({ s }: { s: AuditStats }) {
  return (
    <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
      <Stat icon="audit" label="Total accesses" value={num(s.totalAccesses).toLocaleString()} />
      <Stat icon="clock" label="Today" value={num(s.todayAccesses).toLocaleString()} />
      <Stat icon="users" label="Unique users" value={num(s.uniqueUsers).toLocaleString()} />
      <Stat icon="coordinator" label="Most accessed rApp" value={mostAccessed(s)} sub={s.mostAccessedRapp?.count ? `${s.mostAccessedRapp.count} accesses` : undefined} />
    </div>
  );
}

function Rows({ p }: { p: AuditPage }) {
  if (!p.logs?.length) return <Empty icon="audit" title="No audit entries">Nothing has been recorded yet.</Empty>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t-table">
        <thead>
          <tr>{[`Time (${zoneOf()})`, "Operator", "Action", "Target", "Address"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {p.logs.map((l) => (
            <tr key={l.id}>
              <td className="t-mono">{stamp(l.timestamp)}</td>
              <td>{l.username || "—"}</td>
              <td>{l.action || "—"}</td>
              <td>{l.rappName || "—"}</td>
              <td className="t-mono">{l.ipAddress || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pager({ p, onPage }: { p: AuditPage["pagination"]; onPage: (n: number) => void }) {
  return (
    <div className="t-row" style={{ justifyContent: "space-between", padding: 16 }}>
      <button type="button" className="t-btn t-btn--sm" disabled={p.page <= 1} onClick={() => onPage(p.page - 1)}>Previous</button>
      <span className="t-faint">{`Page ${p.page} of ${Math.max(p.totalPages, 1)} (${p.total} total)`}</span>
      <button type="button" className="t-btn t-btn--sm" disabled={p.page >= p.totalPages} onClick={() => onPage(p.page + 1)}>Next</button>
    </div>
  );
}

export function AuditTab() {
  const [page, setPage] = useState(1);
  const sq = useUnmsQuery<AuditStats>("/audits/stats", 30_000);
  const lq = useUnmsQuery<AuditPage>(auditPath(page), 30_000);
  return (
    <div className="t-stack" style={{ gap: 16 }}>
      <Gate q={sq} what="the audit summary">{(s) => <Tiles s={s} />}</Gate>
      <Card>
        <CardHead title="Access history" actions={<Updated at={lq.dataUpdatedAt} />} />
        <Gate q={lq} what="the audit entries">
          {(p) => (
            <>
              <Rows p={p} />
              <Pager p={p.pagination} onPage={setPage} />
            </>
          )}
        </Gate>
      </Card>
    </div>
  );
}
