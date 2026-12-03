// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Tell one agent "this problem is happening" (operator 2026-11-28): the MDO hands the words to this agent over A2A-T; it
// investigates from its own live telemetry and answers here (POST/GET /api/agents/api/v1/agents/report(s)).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentsGet, agentsPost } from "@/utils/agents/live";
import { Pill } from "@/components/tossi/ui";

type Report = { id: string; agent: string; text: string; status: "investigating" | "answered" | "failed"; answer: string; next_step?: string; fault?: string; at: number };

export function ReportProblem({ agent, admin }: { agent: string; admin: boolean }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const q = useQuery<{ reports: Report[] }>({
    queryKey: ["agents", "reports", agent],
    queryFn: () => agentsGet(`reports?agent=${encodeURIComponent(agent)}`) as Promise<{ reports: Report[] }>,
    refetchInterval: (x) => ((x.state.data?.reports ?? []).some((r) => r.status === "investigating") ? 3000 : 20000),
    retry: false,
  });
  const send = async () => {
    const r = await agentsPost("report", { agent, text: text.trim() });
    if (r.ok === false) setNote(String(r.error || "not taken"));
    else {
      setText("");
      setNote("");
      q.refetch();
    }
  };
  return (
    <div>
      <div className="t-section-title">Report a problem to this agent</div>
      <textarea className="t-input" rows={2} style={{ width: "100%" }} placeholder="What is happening, in your words (e.g. phones on the ISAC stack get no internet)"
        value={text} onChange={(e) => setText(e.target.value)} disabled={!admin} />
      <div className="t-row" style={{ gap: 8, marginTop: 6 }}>
        <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || !text.trim()} onClick={send}>Send to this agent</button>
        {note && <span className="t-faint">{note}</span>}
      </div>
      {(q.data?.reports ?? []).slice(0, 5).map((r) => (
        <div key={r.id} className="t-box" style={{ padding: "8px 12px", marginTop: 8 }}>
          <div className="t-row" style={{ gap: 8 }}>
            <span style={{ flex: 1 }}>{r.text}</span>
            <Pill tone={r.status === "answered" ? "ok" : r.status === "failed" ? "danger" : "info"}>{r.status}</Pill>
          </div>
          {r.answer && <div className="t-muted" style={{ marginTop: 6, fontSize: 14.5, whiteSpace: "pre-wrap" }}>{r.answer}</div>}
          {r.next_step && <div style={{ marginTop: 4, fontSize: 14 }}><b>Next:</b> {r.next_step}</div>}
        </div>
      ))}
    </div>
  );
}
