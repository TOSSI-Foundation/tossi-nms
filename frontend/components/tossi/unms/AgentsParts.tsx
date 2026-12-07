// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Empty, Pill, ago, dur, useNow } from "../ui";
import { unmsSend } from "./api";
import { Updated } from "./shared";
import { isWaiting, orderRuns, runSeconds, statusTone, statusWord, waitingCount } from "./agentsModel";
import type { Agent, AgentRun, Dispatched, Governance } from "./agentsModel";

export function GiveTask({ onStarted }: { onStarted: (id: string) => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const out = await unmsSend<Dispatched>("POST", "/agents/dispatch", { question: text.trim() });
      if (!out.run) setMsg({ bad: true, text: out.why || "No agent matched this task. Try describing what to check or change." });
      else {
        setText("");
        onStarted(out.run.id);
        void qc.invalidateQueries({ queryKey: ["unms"] });
      }
    } catch (e) {
      setMsg({ bad: true, text: e instanceof Error ? e.message : "Could not send the task" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card bar="teal">
      <CardHead title="Give UNMS a task" meta="the agent is selected automatically" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <textarea className="t-input" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Task for UNMS" placeholder="For example: why is the A1 policy service restarting?" />
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="t-btn t-btn--primary" disabled={busy || !text.trim()} onClick={send}>
            {busy ? "Sending..." : "Send to UNMS"}
          </button>
          {msg && <span role="alert" className={msg.bad ? "t-muted" : undefined}>{msg.text}</span>}
        </div>
      </div>
    </Card>
  );
}

export function AgentList({ agents, gov, error }: { agents?: Agent[]; gov?: Governance; error?: string }) {
  const meta = gov ? `autonomy ${gov.autonomy}${gov.label ? ` (${gov.label})` : ""}${gov.frozen ? ", frozen" : ""}` : undefined;
  return (
    <Card bar="navy">
      <CardHead title="Agents" meta={meta} />
      {error && <div className="t-banner t-banner--down" role="alert">{error}</div>}
      {!agents ? (
        error ? null : <p className="t-card__body t-muted">Reading the agents...</p>
      ) : !agents.length ? (
        <Empty title="No agents listed">UNMS did not return any agents.</Empty>
      ) : (
        <ul className="t-card__body t-stack" style={{ gap: 8, listStyle: "none", margin: 0 }}>
          {agents.map((a) => (
            <li key={a.id} title={a.goal}>
              <b>{a.name}</b>
              <div className="t-muted">{a.role}{a.toolCount != null ? ` · ${a.toolCount} tools` : ""}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function RunList({ runs, selected, onSelect, at }: { runs?: AgentRun[]; selected: string | null; onSelect: (id: string) => void; at: number }) {
  const now = useNow(5000);
  const waiting = waitingCount(runs ?? []);
  return (
    <Card bar="sky">
      <CardHead title="Runs" meta={waiting > 0 ? <Pill tone="warn">{`${waiting} awaiting operator`}</Pill> : runs ? `${runs.length} recent` : undefined} actions={<Updated at={at} />} />
      {!runs ? (
        <p className="t-card__body t-muted">Reading the runs...</p>
      ) : runs.length === 0 ? (
        <Empty title="No runs yet">Give UNMS a task and its run appears here.</Empty>
      ) : (
        <table className="t-table t-unms-runs">
          <thead>
            <tr><th>Agent</th><th>Task</th><th>Status</th><th>Started</th><th>Took</th></tr>
          </thead>
          <tbody>
            {orderRuns(runs).map((r) => (
              <RunRow key={r.id} r={r} now={now} on={r.id === selected} onSelect={onSelect} />
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function RunRow({ r, now, on, onSelect }: { r: AgentRun; now: number; on: boolean; onSelect: (id: string) => void }) {
  const nowrap = { whiteSpace: "nowrap" as const };
  return (
    <tr
      className={`is-clickable${on ? " is-selected" : ""}`}
      tabIndex={0}
      aria-selected={on}
      onClick={() => onSelect(r.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(r.id);
        }
      }}
      style={isWaiting(r) ? { background: "var(--warn-bg)" } : undefined}
    >
      <td style={nowrap}>{r.agentName}</td>
      <td title={r.task} style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.task}</td>
      <td style={nowrap}><Pill tone={statusTone(r.status)}>{statusWord(r)}</Pill></td>
      <td style={nowrap}>{ago(r.startedAt, now)}</td>
      <td style={nowrap}>{dur(runSeconds(r, now))}</td>
    </tr>
  );
}
