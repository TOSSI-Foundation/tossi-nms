// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { ReactNode } from "react";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";

// What runs now, at the top of every Deploy page (operator 2026-11-26: "in RAN, SMO, Near-RT RIC I can't see what's
// running ... show what's running, where; not too detailed, not too big, clean, clear, to the point"). Always shown:
// one line per running thing (what, which kind, on which server, its state), or one line saying nothing runs.
export type RunRow = { key: string; what: string; kind?: string; where: string; address?: string; state: string; onOpen?: () => void };

const TONE: Record<string, "ok" | "warn" | "danger" | "info"> = {
  healthy: "ok", deployed: "ok", running: "ok", deploying: "info", starting: "info", partial: "warn", degraded: "warn", failing: "danger", failed: "danger",
};

const FINE = new Set(["healthy", "deployed", "running"]);

export function RunningCard({ rows, loading, empty }: { rows: RunRow[]; loading?: boolean; empty: ReactNode }) {
  return (
    <Card className="t-deploycard t-boxcard t-running" style={{ marginBottom: 16 }}>
      <CardHead title={loading || rows.length ? "Deployed" : "Not deployed yet"}
        meta={loading ? "Reading" : rows.length ? "By the TOSSI deploy agents, monitored by TOSSI Agents" : undefined} />
      <div className="t-card__body t-running__body">
        {!loading && rows.length === 0 && <div className="t-faint">{empty}</div>}
        {rows.map((r) => {
          const line = (
            <>
              <span className="t-running__what">
                <b>{r.what}</b>
                {r.kind && <span className="t-running__kind">{r.kind}</span>}
                <span className="t-faint">
                  on <b className="t-running__where">{r.where}</b>
                  {r.address && r.address !== r.where && <span className="t-mono"> · {r.address}</span>}
                </span>
              </span>
              <span className="t-row" style={{ gap: 8 }}>
                {/* exceptions only: a part that is fine says nothing */}
                {!FINE.has(r.state) && <Pill tone={TONE[r.state] ?? "info"} dot={false}>{r.state}</Pill>}
                {r.onOpen && <Icon.chevronRight size={15} />}
              </span>
            </>
          );
          return r.onOpen ? (
            <button key={r.key} type="button" className="t-running__row is-link" onClick={r.onOpen} title={`Open ${r.what}`}>{line}</button>
          ) : (
            <div key={r.key} className="t-running__row">{line}</div>
          );
        })}
      </div>
    </Card>
  );
}

// The SMO and Near-RT RIC pages: every server whose agent reports its part installed (a phase other than idle).
type Look = { name: string; host?: boolean; address?: string; facts?: { phase?: string } };

// Q128 (operator 2026-11-29): a row opens that server on this page (its state, its Stop); the one shown has no link.
export function Running({ what, servers, label, selected, onOpen }: {
  what: string; servers: Look[] | undefined; label: (name: string) => string; selected?: string; onOpen?: (server: string) => void;
}) {
  const up = (servers ?? []).filter((s) => s.facts?.phase && s.facts.phase !== "idle");
  return (
    <RunningCard
      loading={!servers}
      rows={up.map((s) => ({
        key: s.name, what, where: s.address || label(s.name), state: s.facts?.phase ?? "",
        kind: s.name === selected ? "shown below" : undefined,
        onOpen: onOpen && s.name !== selected ? () => onOpen(s.name) : undefined,
      }))}
      empty={`No ${what} deployed on any server yet.`}
    />
  );
}
