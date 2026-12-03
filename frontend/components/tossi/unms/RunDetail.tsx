// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Empty, Pill } from "../ui";
import { unmsSend, useUnmsQuery } from "./api";
import { allowedActions, detailMs, needsConfirm, statusTone, statusWord } from "./agentsModel";
import type { AgentRun, RunAction, Turn } from "./agentsModel";

const LABEL: Record<RunAction, string> = { approve: "Approve", deny: "Deny", cancel: "Stop run", revert: "Revert", provide: "Attach file", choose: "Run selected" };
const clip = (v: unknown, n: number) => {
  const s = typeof v === "string" ? v : JSON.stringify(v) ?? "";
  return s.length > n ? `${s.slice(0, n)}...` : s;
};

function Steps({ turns }: { turns: Turn[] }) {
  const steps = turns.filter((t) => t.tool);
  if (!steps.length) return <p className="t-muted">No tool calls yet.</p>;
  return (
    <ol className="t-stack" style={{ gap: 8, paddingLeft: 18, margin: 0 }}>
      {steps.map((t) => (
        <li key={t.turn}>
          <span className="t-mono">{t.tool}</span> <span className="t-muted t-mono">{clip(t.input ?? {}, 90)}</span>
          {t.thought && <div>{t.thought}</div>}
          {t.observation && (
            <details>
              <summary className="t-muted t-mono">{clip(t.observation, 120)}</summary>
              <pre className="t-mono" style={{ whiteSpace: "pre-wrap", maxHeight: 280, overflow: "auto" }}>{t.raw || t.observation}</pre>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

function Controls({ run, id }: { run: AgentRun; id: string }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<RunAction | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = run.pending?.options ?? [];
  useEffect(() => setPicked(options.find((o) => o.recommended)?.value ?? options[0]?.value ?? ""), [run.turns?.length, run.status]);
  const act = async (a: RunAction) => {
    setBusy(true);
    setError(null);
    try {
      await unmsSend("POST", `/agents/runs/${encodeURIComponent(id)}/${a}`, a === "choose" ? { value: picked } : undefined);
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ["unms"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The action failed");
    } finally {
      setBusy(false);
    }
  };
  const acts = allowedActions(run);
  if (!acts.length) return null;
  return (
    <div className="t-stack" style={{ gap: 10 }}>
      {run.pending?.prompt && <p>{run.pending.prompt}</p>}
      {acts.includes("choose") && (
        <fieldset disabled={busy} style={{ border: 0, padding: 0 }}>
          <legend className="t-muted">Proposed options</legend>
          {options.map((o) => (
            <label key={o.value} style={{ display: "block" }}>
              <input type="radio" name={`opt-${id}`} checked={picked === o.value} onChange={() => setPicked(o.value)} /> {o.label}
              {o.recommended ? " (recommended)" : ""}
              {o.why && <span className="t-muted"> {o.why}</span>}
            </label>
          ))}
        </fieldset>
      )}
      {acts.includes("provide") && <p className="t-muted">This run needs a CSAR file. Attach it on the full website, or stop the run.</p>}
      <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
        {acts.filter((a) => a !== "provide").map((a) =>
          confirm === a ? (
            <span key={a} className="t-row" style={{ gap: 6 }}>
              {LABEL[a]}? <button type="button" className="t-btn t-btn--sm t-btn--solid t-btn--danger" disabled={busy} onClick={() => act(a)}>Yes</button>
              <button type="button" className="t-btn t-btn--sm" disabled={busy} onClick={() => setConfirm(null)}>No</button>
            </span>
          ) : (
            <button key={a} type="button" className={`t-btn${a === "approve" || a === "choose" ? " t-btn--primary" : ""}`} disabled={busy || (a === "choose" && !picked)} onClick={() => (needsConfirm(a) ? setConfirm(a) : act(a))}>
              {a === "revert" ? `Revert ${(run.undo ?? []).map((u) => u.label).join("; ")}` : LABEL[a]}
            </button>
          ),
        )}
      </div>
      {error && <div className="t-banner t-banner--down" role="alert">{error}</div>}
    </div>
  );
}

export function RunDetail({ id, admin, aif }: { id: string; admin: boolean; aif: boolean }) {
  const [ms, setMs] = useState<number | undefined>(3000);
  const q = useUnmsQuery<AgentRun>(`/agents/runs/${encodeURIComponent(id)}`, ms);
  const run = q.data;
  useEffect(() => setMs(detailMs(run)), [run?.status]);
  if (q.error && !run) return <div className="t-banner t-banner--down" role="alert">{q.error.message}</div>;
  if (!run) return <Empty title="Loading the run" />;
  return (
    <Card bar="teal">
      <CardHead title={run.agentName} meta={<Pill tone={statusTone(run.status)}>{statusWord(run)}</Pill>} />
      <div className="t-card__body t-stack" style={{ gap: 14 }}>
        <p><b>Task:</b> {run.task}</p>
        {run.pending?.kind === "approval" && (
          <p>Wants to run <span className="t-mono">{run.pending.tool}</span> <span className="t-muted t-mono">{clip(run.pending.input ?? {}, 160)}</span></p>
        )}
        {admin && <Controls run={run} id={id} />}
        <Steps turns={run.turns ?? []} />
        {run.summary && <div><b>Final answer</b><p style={{ whiteSpace: "pre-wrap" }}>{run.summary}</p></div>}
        {run.reverted && <p>Reverted: {run.reverted}</p>}
        {aif && <small className="t-muted">Every tool call this run makes is checked and signed by AIF as agent <span className="t-mono">{run.agentId}</span>{run.autonomy ? `, at autonomy ${run.autonomy}` : ""}.</small>}
      </div>
    </Card>
  );
}
