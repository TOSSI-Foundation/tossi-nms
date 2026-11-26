"use client";

import { Card, CardHead, Pill } from "@/components/tossi/ui";

// What runs now, at the top of a Deploy page as TossiCore has it (operator 2026-11-25: "when my stack is running in RAN,
// ISAC, SMO or Near-RT RIC, show at the top that it runs, like in core"): every server whose agent reports its part
// installed (a phase other than idle), with that phase. Nothing runs: no card.
type Look = { name: string; host?: boolean; address?: string; facts?: { phase?: string } };

const TONE: Record<string, "ok" | "warn" | "danger" | "info"> = { healthy: "ok", deploying: "info", partial: "warn", degraded: "warn", failing: "danger" };

export function Running({ what, servers, label }: { what: string; servers: Look[] | undefined; label: (name: string) => string }) {
  const up = (servers ?? []).filter((s) => s.facts?.phase && s.facts.phase !== "idle");
  if (!up.length) return null;
  return (
    <Card className="t-deploycard t-boxcard" style={{ marginBottom: 16 }}>
      <CardHead title="Running" meta={`${what} deployed by this NMS`} />
      <div className="t-card__body" style={{ display: "grid", gap: 10 }}>
        {up.map((s) => (
          <div key={s.name} className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
            <span>
              <b>{what} on {label(s.name)}</b>
              {s.address && <span className="t-mono t-faint"> · {s.address}</span>}
            </span>
            <Pill tone={TONE[s.facts?.phase ?? ""] ?? "info"} dot={false}>{s.facts?.phase}</Pill>
          </div>
        ))}
      </div>
    </Card>
  );
}
