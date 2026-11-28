"use client";

// Agents › Control: every agent and TOSSI service on this server — running or why not — and start / stop / restart, through
// the core deploy agent (GET /api/deploy/agents, POST /api/deploy/agents/<name>/<action>, admin). Works when the agents
// themselves are down: that is when it is needed (operator 2026-11-28: "if I want to spawn any agent myself").
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";

type Row = { name: string; kind: "deployment" | "service"; state: string; why?: string; image?: string; wanted?: number; ready?: number; active?: string; controllable?: boolean };
type Listing = { namespace: string; agents: Row[]; services: Row[]; errors: string[] };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export function AgentControl({ admin }: { admin: boolean }) {
  const q = useQuery<Listing>({
    queryKey: ["deploy", "agents"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/agents", { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`the core deploy agent answered ${r.status}`);
      return r.json();
    },
    refetchInterval: 5000,
    retry: false,
  });
  const [note, setNote] = useState("");
  const act = async (name: string, action: string) => {
    setNote(`${action} ${name}…`);
    const r = await fetch(`/api/deploy/agents/${encodeURIComponent(name)}/${action}`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: "{}",
    });
    const j = await r.json().catch(() => ({}));
    setNote(r.ok ? `${name}: ${action} sent` : `${name}: ${j.why || j.detail || `answered ${r.status}`}`);
    q.refetch();
  };
  const rows: Row[] = [...(q.data?.agents ?? []), ...(q.data?.services ?? [])];
  const tone = (r: Row) => (r.state === "running" || r.state === "active" ? "ok" : r.state === "stopped" || r.state === "inactive" ? "idle" : "danger");
  return (
    <Card bar="steel" style={{ marginTop: 16 }}>
      <CardHead title="Control" meta={<span className="t-faint">start, stop or restart an agent or a TOSSI service on this server</span>} />
      <div className="t-card__body">
        {q.isError && <div className="t-banner t-banner--warn">{(q.error as Error).message}</div>}
        {(q.data?.errors ?? []).map((e) => <div key={e} className="t-banner t-banner--warn">{e}</div>)}
        {note && <div className="t-faint" style={{ marginBottom: 8 }}>{note}</div>}
        <table className="t-table">
          <thead><tr><th>Name</th><th>Kind</th><th>State</th><th>Why</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td className="t-mono">{r.name}</td>
                <td>{r.kind === "deployment" ? "agent" : "service"}</td>
                <td><Pill tone={tone(r)}>{r.kind === "deployment" ? `${r.state} ${r.ready ?? 0}/${r.wanted ?? 0}` : r.state}</Pill></td>
                <td className="t-faint">{r.why || ""}</td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  {(r.kind === "deployment" ? r.wanted === 0 : r.state !== "running") && (
                    <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => act(r.name, "start")}>Start</button>
                  )}{" "}
                  <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => act(r.name, "restart")}>Restart</button>{" "}
                  {r.controllable !== false && (r.kind === "deployment" ? (r.wanted ?? 0) > 0 : r.state === "running") && (
                    <ConfirmAction label="Stop" className="t-btn t-btn--sm" disabled={!admin} question={`Stop ${r.name}?`}
                      detail="It stops until you start it again here." yes="Yes, stop it" onConfirm={() => act(r.name, "stop")} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
