// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState, type ReactNode } from "react";
import { Card, CardHead, CopyCode, dur as duration, Empty, Field, PageHead, Pill, Seg, useNow, zoneOf, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { AgentGlyph } from "@/components/tossi/agentsUi";
import { useAgents } from "@/utils/agents/hooks";
import { ConCells, ConMeters, ConShare, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import {
  GRANT_LABEL,
  agoS,
  clockS,
  hex,
  ranApi,
  stampS,
  useRanPoll,
  useRanRefresh,
  type Agent as RanAgent,
  type AgentsState,
  type ChatMsg,
  type Episode,
  type LedgerRec,
  type LlmConn,
  type LlmView,
  type Pending,
  type Stage,
} from "@/utils/ran/api";
import { ErrLine, useRanAdmin } from "./RanTab";
import { ConfirmAction, ConfirmBox } from "../Confirm";
import { lastKnown } from "../net/common";
import { fullTime } from "../ops/shared";

// The RAN tab of Agents: TOSSI RAN's own agentic layer (nms/backend/app/agents in the OCUDU-RAN tree). A supervisor takes
// the operator's intents and spins up one layer specialist (PHY, MAC, RLC, PDCP, RRC, slice, RU, healer) per problem;
// every change goes through the AuthZ gateway into a hash-chained ledger, and the Assurance agent checks each one and
// rolls back what makes the network worse. The kill switch stops them all.

const SUB =
  "AI agents for the RAN. The supervisor takes an intent and assigns a specialist agent to each problem.";

// what each change tool does, in words, and what approving it costs (the RAN backend's configure tools); `stops`: it can
// take service from UEs, so approving it asks with a red Yes
const CHANGE: Record<string, { what: string; impact?: string; stops?: boolean }> = {
  set_ssb_power: { what: "Change a cell's SSB power", impact: "The cell's coverage changes at once: UEs at its edge may gain or lose it.", stops: true },
  set_ru_gain: { what: "Change a radio unit's gain", impact: "Every cell on that radio unit changes power at once.", stops: true },
  set_gnb_config: { what: "Change the gNB's config" },
  set_ue_sched: { what: "Change one UE's scheduling", impact: "Only that UE is affected." },
  set_la_policy: { what: "Change a cell's link adaptation", impact: "Every UE on that cell: its MCS, and so its throughput, may change." },
  handover_ue: { what: "Hand a UE over to another cell", impact: "That UE moves cell; if the target does not take it, it may drop and reconnect.", stops: true },
  set_mobility_report_config: { what: "Change the UEs' measurement reports", impact: "What the UEs measure and report, and so when handovers start." },
  bar_cell: { what: "Bar a cell", impact: "The UEs on it stay; no new UE can camp on it.", stops: true },
  unbar_cell: { what: "Unbar a cell", impact: "New UEs can camp on the cell again." },
  lock_cell: { what: "Lock a cell", impact: "The cell stops serving: every UE on it is released.", stops: true },
  unlock_cell: { what: "Unlock a cell", impact: "The cell goes back on air and UEs can attach to it again." },
  release_ue: { what: "Release a UE", impact: "That UE is disconnected and has to reconnect.", stops: true },
  set_slice_ratio: { what: "Change a slice's PRB share", impact: "Every UE in that slice on that DU gets the new share at once." },
  set_ru_time_offset: { what: "Change a radio unit's timing offset", impact: "A wrong offset takes every cell on that radio unit off the air.", stops: true },
  restart_process: { what: "Restart a RAN process", impact: "Its cells go off the air while it restarts: their UEs drop and reattach.", stops: true },
  set_dapp_config: { what: "Change a dApp's config", impact: "The dApp on that DU runs with the new values from the next slot; in authority mode the scheduler follows it." },
  set_dapp_state: { what: "Activate or deactivate a dApp", impact: "Deactivated, the DU's conventional path takes over at once; activated, the dApp's results are used from the next slot." },
};

const OUTCOME_TONE: Record<string, Tone> = {
  executed: "ok",
  verified: "ok",
  approved: "ok",
  ok: "ok",
  recommended: "warn",
  awaiting_approval: "warn",
  no_effect: "idle",
  declined: "idle",
  denied: "danger",
  error: "danger",
  rolled_back: "danger",
};
const toneOf = (outcome: string): Tone => OUTCOME_TONE[outcome] ?? "idle";
// a grant this page does not know: its number
const grantWord = (g: number) => GRANT_LABEL[g] ?? `grant ${g}`;

const STATUS_TONE: Record<string, Tone> = { idle: "ok", running: "info", error: "danger" };

const fmt = (v: unknown) => (typeof v === "number" ? (Math.abs(v) < 10 ? v.toFixed(3) : v.toFixed(1)) : String(v ?? "—"));
// the KPIs a change is judged on, by the backend's metric names: in words, and their values in the NMS's units (BLER a
// fraction becomes %, a bitrate in bit/s becomes Mbit/s); a KPI this page does not know keeps its name and number
const KPI_WORD: Record<string, string> = { ul_bler: "UL BLER", dl_bler: "DL BLER", pusch_snr_db: "PUSCH SNR", dl_brate: "DL bitrate", ul_brate: "UL bitrate", cqi: "CQI" };
const kpiWord = (k: unknown) => KPI_WORD[String(k)] ?? String(k ?? "");
const kpiValue = (k: unknown, v: unknown) =>
  typeof v !== "number"
    ? fmt(v)
    : /bler/.test(String(k))
      ? `${(100 * v).toFixed(1)} %`
      : /brate/.test(String(k))
        ? `${(v / 1e6).toFixed(1)} Mbit/s`
        : /snr|_db$/.test(String(k))
          ? `${v.toFixed(1)} dB`
          : fmt(v);
/** A change's scope in words: "PCI 2", "RNTI 0x4604". */
const scopeWord = (scope: Record<string, unknown>) =>
  Object.entries(scope)
    .map(([k, v]) => (k === "pci" ? `PCI ${String(v)}` : k === "rnti" && typeof v === "number" ? `RNTI ${hex(v)}` : `${k} ${String(v)}`))
    .join(", ") || "the network";

const TOOL_LABEL: Record<string, string> = {
  list_cells: "Read cells",
  list_ues: "Read UEs",
  get_alarms: "Read alarms",
  explain_ue: "Explain the UE",
  search_logs: "Search logs",
  list_actions: "Past actions",
  explain_action: "Explain an action",
  what_if: "What-if check",
  list_processes: "Read processes",
  list_servers: "Read servers",
  get_ru_state: "Ask the radio (M-plane)",
  get_gnb_config: "Read gNB config",
  get_slice_status: "Read slices",
  get_cell_status: "Read cell status",
};
const label = (tool?: string, input?: Record<string, unknown>) =>
  tool === "get_kpi"
    ? `KPI ${String(input?.kpi ?? "")}`
    : tool === "get_layer_telemetry"
      ? `Telemetry ${String(input?.layer ?? "")}`
      : tool?.startsWith("set_") || tool === "handover_ue"
        ? `Change: ${tool}`
        : TOOL_LABEL[tool ?? ""] ?? tool ?? "";
const secs = (t: number) => duration(Date.now() / 1000 - t);
const doing = (e: Episode, s: AgentsState) => {
  const n = e.now;
  if (!n) return "Finishing";
  if (n.doing === "thinking") return `Waiting for the model · ${secs(n.since)}`;
  if (n.tool === "assign_task") return `Waiting for ${String(n.input?.agent ?? "a specialist")} · ${secs(n.since)}`;
  return `${label(n.tool, n.input)} · ${secs(n.since)}${s.killed ? " · stopping" : ""}`;
};
const trigger = (e: Episode) => e.triggers[0]?.replace("task from the supervisor: ", "").replace("operator question: ", "") ?? "";

function Args({ args }: { args: Record<string, unknown> }) {
  return (
    <div className="t-ran-args t-mono">
      {Object.entries(args).map(([k, v]) => (
        <span key={k}>
          {k}=<b>{typeof v === "object" ? JSON.stringify(v) : String(v)}</b>
        </span>
      ))}
    </div>
  );
}

const STAGE_MARK: Partial<Record<Stage["state"], string>> = { done: "✓ ", failed: "✕ " };
const STAGE_WORD: Record<Stage["state"], string> = {
  done: "done",
  active: "in progress",
  waiting: "awaiting operator",
  pending: "not yet",
  failed: "failed",
  skipped: "skipped",
};

/** The journey of one piece of work, from the events recorded for it. */
function Stages({ stages }: { stages?: Stage[] }) {
  if (!stages) return null;
  return (
    <ol className="t-ran-stages" aria-label="Stages">
      {stages.map((x) => (
        <li key={x.key} className={`is-${x.state}`} title={STAGE_WORD[x.state]}>
          <span aria-hidden>{STAGE_MARK[x.state] ?? ""}</span>
          {x.label}
          {x.detail ? `: ${x.detail}` : ""}
          <span className="u-off-screen">, {STAGE_WORD[x.state]}</span>
        </li>
      ))}
    </ol>
  );
}

const stepClass = (st: string) => (st === "ok" ? "is-ok" : `is-${toneOf(st)}`);

function Steps({ e }: { e: Episode }) {
  const shown = e.steps.filter((x) => x.tool !== "assign_task");
  if (!shown.length) return null;
  return (
    <div className="t-ran-steps">
      {shown.map((x, i) => (
        <span key={i} title={x.reason ?? ""} className={`t-mono ${stepClass(x.status)}`}>
          {label(x.tool, x.input)}
          {x.status === "ok" ? "" : ` · ${x.status}`}
        </span>
      ))}
    </div>
  );
}

function SpecialistRun({ e, live }: { e: Episode; live: boolean }) {
  return (
    <div className={`t-ran-run${live ? " is-live" : ""}`}>
      <div className="t-row t-ran-run__head">
        <b>{e.agent}</b>
        {live && <Pill tone="info">working</Pill>}
        <span className="t-faint">{Math.round((e.usage.in + e.usage.out) / 1000)}k tokens</span>
      </div>
      <div className="t-ran-run__task">{trigger(e)}</div>
      <Steps e={e} />
      {e.steps
        .filter((x) => x.thought)
        .slice(-2)
        .map((x, i) => (
          <div key={i} className="t-ran-run__thought">
            {x.thought}
          </div>
        ))}
      {e.summary && <div className="t-ran-run__summary">{e.summary}</div>}
    </div>
  );
}

/** What a decision did, said once its card has gone: sent, approved but not applied, or declined. */
type Said = { tone: "ok" | "warn"; text: string };

function PendingCard({ p, onDone, admin, why }: { p: Pending; onDone: (said: Said) => void; admin: boolean; why: string }) {
  // the decision being sent, for its button's words
  const [busy, setBusy] = useState<"" | "approve" | "decline">("");
  const [err, setErr] = useState("");
  const c = CHANGE[p.tool];
  // the change in words, with the cell or UE it is for when its arguments name one
  const pci = p.args.pci, rnti = p.args.rnti;
  const what = `${c?.what ?? p.tool}${typeof pci === "number" ? ` on PCI ${pci}` : typeof rnti === "number" ? ` for RNTI ${hex(rnti)}` : ""}`;
  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "decline");
    try {
      const r = await ranApi<{ status?: string; error?: string; reason?: string; result?: { applied?: boolean; note?: string } }>(`/api/agents/pending/${p.id}`, {
        method: "POST",
        json: { approve },
      });
      if (r.status === "error" || r.status === "denied") setErr(r.error || r.reason || r.status);
      else if (!approve) onDone({ tone: "ok", text: `Declined: ${what}.` });
      // the backend says when it did not apply an approved change (the sample RAN applies none): said as it is
      else if (r.result?.applied === false) onDone({ tone: "warn", text: `Approved, but not applied: ${what}${r.result.note ? ` (${r.result.note})` : ""}.` });
      else onDone({ tone: "ok", text: `Approved and sent: ${what}.${p.expected_effect ? ` Assurance checks ${kpiWord(p.expected_effect.kpi)} over the next ${p.expected_effect.within_s} s.` : ""}` });
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy("");
  };
  const e = p.expected_effect;
  // a config change restarts the gNB: every UE drops, so its confirm says so
  const restarts = p.tool === "set_gnb_config";
  return (
    <div className="t-box t-ran-pending">
      <div className="t-row" style={{ flexWrap: "wrap" }}>
        <Pill tone="rose">{p.mode === "recommend" ? "Recommendation" : "Needs approval"}</Pill>
        <span style={{ fontWeight: 700 }}>{CHANGE[p.tool]?.what ?? p.tool}</span>
        {CHANGE[p.tool] && <span className="t-mono t-faint">{p.tool}</span>}
        <span className="t-faint">
          from {p.principal} · {agoS(p.created)}
        </span>
      </div>
      <Args args={p.args} />
      {restarts && <div className="t-ran-warn">Approving edits the gNB config (backup kept) and restarts it: every UE drops.</div>}
      {!restarts && CHANGE[p.tool]?.impact && <div className="t-ran-warn">{`If approved: ${CHANGE[p.tool].impact}`}</div>}
      {p.rationale && (
        <div>
          <b>Why:</b> {p.rationale}
        </div>
      )}
      {e && (
        <div className="t-muted">
          <b>Expects</b> {kpiWord(e.kpi)} to go <b>{e.direction}</b> within {e.within_s} s on {scopeWord(e.scope)}
          {p.confidence != null && <> · confidence {(p.confidence * 100).toFixed(0)} %</>}
        </div>
      )}
      <div className="t-ran-held">Held because: {p.reason}</div>
      <div className="t-row" style={{ flexWrap: "wrap" }}>
        {/* an approval changes the network as a lock or a stop on its own page does, so it asks the same way: red when
            it can take service from UEs */}
        <ConfirmAction
          label="Approve & apply"
          className="t-btn t-btn--primary t-btn--sm"
          disabled={!!busy || !admin}
          title={why || undefined}
          danger={restarts || !!c?.stops}
          yes={restarts ? "Yes, change it and restart the gNB" : "Yes, approve and apply"}
          question={restarts ? "Apply this change and restart the gNB?" : `${what}: approve and apply?`}
          detail={restarts ? "The gNB restarts now and every UE drops and reattaches." : c?.impact ?? "It applies at once."}
          onConfirm={() => decide(true)}
        />
        <button type="button" className="t-btn t-btn--sm" disabled={!!busy || !admin} title={why || undefined} onClick={() => decide(false)}>
          {busy === "decline" ? "Sending…" : "Decline"}
        </button>
      </div>
      <ErrLine text={err} />
    </div>
  );
}

function RightNow({ s }: { s: AgentsState }) {
  const n = s.next;
  const idle = s.live.length === 0;
  return (
    <Card>
      <CardHead title="Right now" actions={<Pill tone={idle ? "idle" : "info"}>{idle ? "idle" : `${s.live.length} working`}</Pill>} />
      <div className="t-card__body t-ran-stack">
        {s.pending.length > 0 && (
          <div className="t-ran-warn">
            {s.pending.length === 1 ? "1 decision awaits approval" : `${s.pending.length} decisions await approval`}, listed below.
          </div>
        )}
        {s.assurance.map((w) => (
          <div key={w.action_id}>
            <b>Assurance</b> is checking <span className="t-mono">{w.tool}</span> on {kpiWord(w.kpi)}: verdict in {Math.max(0, w.deadline - Date.now() / 1000).toFixed(0)} s
          </div>
        ))}
        {[...s.live]
          .sort((a, b) => a.t - b.t)
          .map((e) => (
            <div key={e.id} className="t-ran-now">
              <b className={e.agent === "supervisor" ? "is-cap" : "is-up"}>{e.agent}</b>
              <span style={{ fontWeight: 600 }}>{doing(e, s)}</span>
              <span className="t-faint">
                turn {e.turn ?? 1} of 10 · running {secs(e.t)}
              </span>
              <span className="t-ran-now__what">
                {e.chat ? "Operator question" : e.parent ? "Task" : "Cycle"}: {trigger(e)}
              </span>
            </div>
          ))}
        {idle && (
          <div>
            {n.why}
            {n.at ? ` · next look in ${Math.max(0, (n.at - Date.now() / 1000) / 60).toFixed(0)} min` : ""}
          </div>
        )}
        {!!n.seeing?.length && (
          <div className="t-ran-args t-mono">
            <span className="t-faint">Detectors see:</span>
            {n.seeing.slice(0, 6).map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

function Bubble({ m, s, all, live }: { m: ChatMsg; s: AgentsState; all: Episode[]; live: Set<string> }) {
  const ep = all.find((e) => e.id === m.episode);
  const kids = all.filter((e) => e.parent === m.episode).sort((x, y) => x.t - y.t);
  const busy = m.status === "queued" || m.status === "working";
  const working = kids.filter((k) => live.has(k.id)).map((k) => k.agent);
  return (
    <div className="t-ran-chat__pair">
      <div className="t-ran-chat__q">{m.q}</div>
      <div className="t-ran-chat__a">
        {busy && (
          <div className="t-row" style={{ flexWrap: "wrap" }}>
            <Pill tone={s.killed && m.status === "queued" ? "danger" : "info"}>
              {m.status === "queued" ? (s.killed ? "held by the kill switch" : "starting") : "working on it"}
            </Pill>
            <span className="t-faint">
              asked {agoS(m.t)}
              {working.length ? ` · ${working.join(", ")} working` : ""}
            </span>
          </div>
        )}
        {m.status === "error" && <div className="t-ran-err">{m.answer}</div>}
        {m.status === "answered" && <div className="t-ran-pre">{m.answer}</div>}
        {ep && <Stages stages={s.progress[ep.id]} />}
        {ep && busy && <Steps e={ep} />}
        {busy && kids.map((k) => <SpecialistRun key={k.id} e={k} live={live.has(k.id)} />)}
        {!busy && (kids.length > 0 || !!ep?.steps.length) && (
          <details>
            <summary className="t-faint">
              How it worked this out{kids.length ? ` · ${kids.map((k) => k.agent).join(", ")}` : ""}
            </summary>
            <div className="t-ran-stack" style={{ marginTop: 8 }}>
              {ep && <Steps e={ep} />}
              {kids.map((k) => (
                <SpecialistRun key={k.id} e={k} live={false} />
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

function Supervisor({ s, llm, onChange, admin, why }: { s: AgentsState; llm: LlmView | null; onChange: () => void; admin: boolean; why: string }) {
  const a = s.agents.find((x) => x.name === "supervisor");
  const [ask, setAsk] = useState("");
  const [err, setErr] = useState("");
  const [toAct, setToAct] = useState(false);
  if (!a) return null;
  const act = (p: Promise<unknown>) =>
    p
      .then(() => {
        setErr("");
        onChange();
      })
      .catch((e: Error) => setErr(e.message));
  const state = s.killed ? "stopped" : a.status === "running" ? "running" : a.status === "error" ? "error" : s.intents.length ? "watching" : "waiting for an intent";
  const send = (goal: string) => {
    if (!goal.trim()) return;
    act(ranApi("/api/agents-ask", { method: "POST", json: { goal } }));
    setAsk("");
  };
  const live = new Set(s.live.map((e) => e.id));
  const all = [...s.episodes.filter((e) => !live.has(e.id)), ...s.live];
  const tokens = s.agents.reduce((n, x) => n + x.tokens_today, 0);
  const grant = (g: number) => act(ranApi("/api/agents-authority", { method: "POST", json: { grant: g } }));
  const stateTone: Tone = s.killed ? "danger" : a.status === "idle" && !s.intents.length ? "idle" : STATUS_TONE[a.status] ?? "idle";
  // asking spends the model's tokens and can start specialists: admins only, as Intent on the TOSSI side
  const askWhy = !admin ? "Only admins can ask the RAN agents." : s.killed ? "The kill switch is engaged" : undefined;
  return (
    <Card>
      <CardHead
        title="Supervisor"
        meta={`${Math.round(tokens / 1000)}k tokens today`}
        actions={<Pill tone={stateTone}>{state}</Pill>}
      />
      <div className="t-card__body t-ran-stack">
        <div className="t-muted">Picks a specialist for each intent. It never changes the network itself.</div>
        <div className="t-ran-fields">
          <Field label="Authority of the team">
            {admin && !s.killed ? (
              <Seg
                options={GRANT_LABEL.map((g, i) => ({ value: String(i), label: g }))}
                value={String(a.grant)}
                onChange={(v) => {
                  const g = Number(v);
                  if (g === a.grant) return;
                  if (g === 2) setToAct(true);
                  else grant(g);
                }}
              />
            ) : (
              <span className="t-tag" title={s.killed ? "The kill switch holds every grant at Observe until it is released" : why}>
                {grantWord(a.grant)}
                {s.killed ? " · held by the kill switch" : ""}
              </span>
            )}
          </Field>
          {llm && (
            <Field label="LLM">
              <select
                className="t-input"
                value={llm.default}
                disabled={!admin}
                title={why || undefined}
                onChange={(e) => act(ranApi("/api/agents-llm-use", { method: "POST", json: { connection: e.target.value } }))}
              >
                <option value="">none chosen</option>
                {llm.connections.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {toAct && (
          <ConfirmBox
            danger={false}
            question="Let specialists act on their own within policy (L2)?"
            detail="High-risk tools still require operator approval, and Assurance rolls back failed changes."
            yes="Yes, let them act"
            onCancel={() => setToAct(false)}
            onYes={async () => {
              await grant(2);
              setToAct(false);
            }}
          />
        )}
        {(a.last_summary || a.error) && (
          <div className="t-ran-verdict">
            <div className="t-faint">
              {a.error ? "Last run failed" : "Latest verdict"}
              {a.last_run ? ` · ${agoS(a.last_run)}` : ""}
            </div>
            {a.error ? <span className="t-ran-err">{a.error}</span> : <div className="t-ran-pre">{a.last_summary}</div>}
          </div>
        )}
        {a.grant === 0 && !s.killed && (
          <div className="t-ran-warn">Observe only: changes are refused. Set Recommend to approve proposals.</div>
        )}
        {s.chat.length > 0 && (
          <div className="t-ran-chat" aria-label="Questions and answers">
            {s.chat.slice(-6).map((m) => (
              <Bubble key={m.id} m={m} s={s} all={all} live={live} />
            ))}
          </div>
        )}
        <form
          className="t-ran-ask"
          onSubmit={(e) => {
            e.preventDefault();
            send(ask);
          }}
        >
          <input
            className="t-input"
            value={ask}
            disabled={!admin}
            title={admin ? undefined : askWhy}
            onChange={(e) => setAsk(e.target.value)}
            aria-label="Ask the supervisor"
            placeholder="Ask the supervisor, e.g. why is my UL BLER so high?"
          />
          <button type="submit" className="t-btn t-btn--primary" disabled={!admin || s.killed || !ask.trim()} title={askWhy}>
            <Icon.send size={15} /> Ask
          </button>
          <button
            type="button"
            className="t-btn"
            disabled={!admin || s.killed}
            title={askWhy}
            onClick={() => send("Review the network against my intents now.")}
          >
            <Icon.play size={14} /> Review now
          </button>
        </form>
        <ErrLine text={err} />
      </div>
    </Card>
  );
}

function Cycles({ s }: { s: AgentsState }) {
  const live = new Set(s.live.map((e) => e.id));
  const all = [...s.episodes.filter((e) => !live.has(e.id)), ...s.live];
  const cycles = all
    .filter((e) => e.agent === "supervisor" && !e.chat)
    .sort((x, y) => y.t - x.t)
    .slice(0, 10);
  return (
    <Card>
      <CardHead title="Supervisor activity" meta={cycles.length ? `latest ${cycles.length}` : undefined} />
      {cycles.length === 0 ? (
        <Empty icon="agents" title="No cycles yet">
          Add an intent and the supervisor starts work.
        </Empty>
      ) : (
        <div className="t-ran-cycles">
          {cycles.map((c) => {
            const kids = all.filter((e) => e.parent === c.id).sort((x, y) => x.t - y.t);
            const running = live.has(c.id);
            return (
              <details key={c.id} open={running}>
                <summary>
                  {running && <Pill tone="info">working</Pill>}
                  <span className="t-faint">{agoS(c.t)} · </span>
                  {c.triggers[0]}
                  {kids.length > 0 && <b> → {kids.map((k) => k.agent).join(", ")}</b>}
                </summary>
                <div className="t-ran-stack">
                  <Stages stages={s.progress[c.id]} />
                  <Steps e={c} />
                  {kids.map((k) => (
                    <SpecialistRun key={k.id} e={k} live={live.has(k.id)} />
                  ))}
                  {c.summary && <div className="t-ran-pre">{c.summary}</div>}
                </div>
              </details>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function Assurance({ s }: { s: AgentsState }) {
  return (
    <Card>
      <CardHead title="Assurance: changes under observation" meta={s.assurance.length ? `${s.assurance.length} monitored` : undefined} />
      {s.assurance.length === 0 ? (
        <Empty icon="shield" title="No changes under verification">
          No change is being verified right now.
        </Empty>
      ) : (
        <div className="t-ran-scroll">
          <table className="t-table">
            <thead>
              <tr>
                {["Tool", "By", "KPI", "Before", "Now", "Verdict in"].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.assurance.map((w) => (
                <tr key={w.action_id}>
                  <td className="t-mono">{w.tool}</td>
                  <td className="t-mono">{w.principal}</td>
                  <td>
                    {kpiWord(w.kpi)} <span aria-label={w.direction === "up" ? "should go up" : "should go down"}>{w.direction === "up" ? "↑" : "↓"}</span>
                  </td>
                  <td>{kpiValue(w.kpi, w.pre)}</td>
                  <td>{kpiValue(w.kpi, w.last)}</td>
                  <td>{Math.max(0, w.deadline - Date.now() / 1000).toFixed(0)} s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Intents({ s, refresh, admin, why }: { s: AgentsState; refresh: () => void; admin: boolean; why: string }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const run = (p: Promise<unknown>) =>
    p
      .then(() => {
        setErr("");
        refresh();
      })
      .catch((e: Error) => setErr(e.message));
  return (
    <Card>
      <CardHead title="Operator intents" meta={s.intents.length ? `${s.intents.length}, highest first` : undefined} />
      <div className="t-card__body t-ran-stack">
        <div className="t-faint">Say what must be true, with a number.</div>
        <form
          className="t-ran-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            run(ranApi("/api/agents-intents", { method: "POST", json: { text } }).then(() => setText("")));
          }}
        >
          <input
            className="t-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={!admin}
            title={why || undefined}
            placeholder="e.g. keep slice SST 1 DL above 20 Mbit/s; never let cell 1 UL BLER go above 10 %"
            aria-label="New intent"
          />
          <button type="submit" className="t-btn t-btn--primary" disabled={!admin || !text.trim()} title={why || undefined}>
            <Icon.plus size={15} /> Add
          </button>
        </form>
        <ErrLine text={err} />
        {s.intents.length === 0 ? (
          <div className="t-faint">No intents. Add one and the supervisor starts work.</div>
        ) : (
          <ol className="t-ran-intents">
            {s.intents.map((i) => (
              <li key={i.id}>
                <span className="t-ran-intents__text">{i.text}</span>
                <ConfirmAction
                  label="Remove"
                  yes="Yes, remove it"
                  question={<>Remove the intent &ldquo;{i.text}&rdquo;?</>}
                  detail="The supervisor stops judging it."
                  disabled={!admin}
                  title={why || undefined}
                  onConfirm={() => run(ranApi(`/api/agents-intents/${i.id}`, { method: "DELETE" }))}
                />
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

// ETSI GS ENI 059 clause 5.8.3.5; classes 3 and 4 need explicit operator authorization.
const DATA_CLASS = ["public network info", "operational data", "subscriber data", "operator policy & config"] as const;
// The MCP server is the RAN backend's own /mcp, on its port: the NMS does not pass it on.
const MCP_URL = "http://<RAN server>:8100/mcp";
const CLIENT_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

function McpClients({ s, refresh, admin, why }: { s: AgentsState; refresh: () => void; admin: boolean; why: string }) {
  const [name, setName] = useState("");
  const [grant, setGrant] = useState(0);
  const [dataClass, setDataClass] = useState(2);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [err, setErr] = useState("");
  // a client raised to Act, or created with it, changes the network on its own: it is asked first, as the team's Act is
  const [toAct, setToAct] = useState<string | null>(null);
  const [newAct, setNewAct] = useState(false);
  const clients = s.principals.filter((p) => p.kind === "mcp");
  const nameOk = CLIENT_NAME.test(name);
  const create = async () => {
    try {
      const r = await ranApi<{ token: string }>("/api/agents-principals", { method: "POST", json: { name, grant, data_class: dataClass } });
      setCreated({ name, token: r.token });
      setName("");
      setErr("");
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const update = (id: string, body: Record<string, unknown>) =>
    ranApi(`/api/agents-principals/${encodeURIComponent(id)}`, { method: "POST", json: body })
      .then(refresh)
      .catch((e: Error) => setErr(e.message));
  return (
    <Card>
      <CardHead title="MCP clients" meta={`${clients.length} ${clients.length === 1 ? "client" : "clients"}`} />
      <div className="t-card__body t-ran-stack">
        <div className="t-muted">
          MCP clients use the RAN through <span className="t-mono">/mcp</span>, with the selected grant and data class. Classes 3 and 4 open
          subscriber data: give them only when needed.
        </div>
        <form
          className="t-ran-fields"
          onSubmit={(e) => {
            e.preventDefault();
            if (nameOk && grant === 2) setNewAct(true);
            else if (nameOk) create();
          }}
        >
          <Field label="Client name" hint={name && !nameOk ? "Letters, digits and _ . - only, at most 40" : undefined}>
            <input className="t-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-mcp-client" disabled={!admin} />
          </Field>
          <Field label="Grant">
            <select className="t-input" value={grant} onChange={(e) => setGrant(Number(e.target.value))} disabled={!admin}>
              {GRANT_LABEL.map((g, i) => (
                <option key={g} value={i}>
                  {g}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Data class (ETSI ENI 059)">
            <select className="t-input" value={dataClass} onChange={(e) => setDataClass(Number(e.target.value))} disabled={!admin}>
              {DATA_CLASS.map((c, i) => (
                <option key={c} value={i + 1}>
                  {i + 1} · {c}
                </option>
              ))}
            </select>
          </Field>
          <div className="t-ran-fields__go">
            <button type="submit" className="t-btn t-btn--primary" disabled={!admin || !nameOk} title={why || undefined}>
              Create token
            </button>
          </div>
        </form>
        <ErrLine text={err} />
        {newAct && (
          <ConfirmBox
            danger={false}
            question={`Create ${name} with Act, so it acts on its own within policy (L2)?`}
            detail="Its token can make changes without asking; risky ones still need approval."
            yes="Yes, create it"
            onCancel={() => setNewAct(false)}
            onYes={async () => {
              await create();
              setNewAct(false);
            }}
          />
        )}
        {toAct && (
          <ConfirmBox
            danger={false}
            question={`Let ${toAct} act on its own within policy (L2)?`}
            detail="It can then make changes through the gateway without confirmation; high-risk tools still require operator approval."
            yes="Yes, let it act"
            onCancel={() => setToAct(null)}
            onYes={async () => {
              await update(toAct, { name: clients.find((c) => c.id === toAct)?.name ?? toAct, grant: 2 });
              setToAct(null);
            }}
          />
        )}
        {created && (
          <div className="t-ran-once" role="status">
            <div className="t-row" style={{ justifyContent: "space-between" }}>
              <b>Token for {created.name}: shown once, copy it now</b>
              <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => setCreated(null)} aria-label="Hide the token">
                <Icon.x size={15} />
              </button>
            </div>
            <CopyCode text={JSON.stringify({ mcpServers: { "tossi-ran": { type: "http", url: MCP_URL, headers: { Authorization: `Bearer ${created.token}` } } } }, null, 2)} />
            <div className="t-faint">
              Add this to the MCP client&apos;s settings, with the RAN server&apos;s address in place of <span className="t-mono">&lt;RAN server&gt;</span>.
            </div>
          </div>
        )}
        {clients.length > 0 && (
          <div className="t-ran-scroll">
            <table className="t-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Grant</th>
                  <th>Data class</th>
                  <th>Created</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {clients.map((p) => (
                  <tr key={p.id}>
                    <td className="t-mono" style={{ fontWeight: 600 }}>
                      {p.id}
                    </td>
                    <td>
                      {admin && !s.killed ? (
                        <Seg
                          options={GRANT_LABEL.map((g, i) => ({ value: String(i), label: g }))}
                          value={String(p.grant)}
                          onChange={(v) => (Number(v) === 2 ? setToAct(p.id) : update(p.id, { name: p.name ?? p.id, grant: Number(v) }))}
                        />
                      ) : (
                        <span title={s.killed ? "The kill switch holds every grant at Observe until it is released" : why}>
                          {grantWord(p.grant)}
                          {s.killed ? " · held by the kill switch" : ""}
                        </span>
                      )}
                    </td>
                    <td>
                      <select
                        className="t-input"
                        aria-label={`Data class of ${p.id}`}
                        title="Highest ETSI ENI 059 data class this client may read or change"
                        value={p.data_class}
                        disabled={!admin}
                        onChange={(e) => update(p.id, { name: p.name ?? p.id, grant: p.grant, data_class: Number(e.target.value) })}
                      >
                        {DATA_CLASS.map((c, i) => (
                          <option key={c} value={i + 1}>
                            class {i + 1} · {c}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="t-faint">{agoS(p.created)}</td>
                    <td style={{ textAlign: "right" }}>
                      <ConfirmAction
                        label="Revoke"
                        yes={`Yes, revoke ${p.id}`}
                        question={`Revoke ${p.id}?`}
                        detail="Its token stops working at once."
                        disabled={!admin}
                        title={why || undefined}
                        onConfirm={() =>
                          ranApi(`/api/agents-principals/${encodeURIComponent(p.id)}`, { method: "DELETE" })
                            .then(refresh)
                            .catch((e: Error) => setErr(e.message))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

const NO_FORM = { name: "", provider: "", base_url: "", model: "", api_key: "" };

function LlmCard({ llm, onChange, admin, why }: { llm: LlmView; onChange: () => void; admin: boolean; why: string }) {
  const [f, setF] = useState(NO_FORM);
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState("");
  const [tests, setTests] = useState<Record<string, { ok: boolean | null; text: string }>>({});
  const act = (p: Promise<unknown>) =>
    p
      .then(() => {
        setErr("");
        onChange();
      })
      .catch((e: Error) => setErr(e.message));
  // the key goes to the RAN backend only; it is never read back (the list says "set" or "none")
  const save = () =>
    act(
      ranApi(`/api/agents-llm/${encodeURIComponent(f.name)}`, { method: "PUT", json: { provider: f.provider, base_url: f.base_url, model: f.model, api_key: f.api_key } }).then(() => {
        setF(NO_FORM);
        setEditing(false);
      }),
    );
  const test = async (c: LlmConn) => {
    setTests((t) => ({ ...t, [c.name]: { ok: null, text: "testing…" } }));
    const r = await ranApi<{ ok: boolean; reply?: string; error?: string }>(`/api/agents-llm/${encodeURIComponent(c.name)}/test`, { method: "POST" }).catch(
      (e: Error) => ({ ok: false, error: e.message, reply: undefined }),
    );
    setTests((t) => ({ ...t, [c.name]: r.ok ? { ok: true, text: `works: "${r.reply ?? ""}"` } : { ok: false, text: r.error ?? "failed" } }));
  };
  const openai = f.provider === "openai";
  return (
    <Card>
      <CardHead title="LLM connections" meta={<span className="t-mono">keys stored in {llm.file}</span>} />
      {llm.connections.length === 0 ? (
        <Empty icon="cpu" title="No connection yet">
          Add one below: nothing runs until a connection is set as default or selected on an agent.
        </Empty>
      ) : (
        <div className="t-ran-scroll">
          <table className="t-table">
            <thead>
              <tr>
                {["Name", "Provider", "Model", "URL", "API key", ""].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {llm.connections.map((c) => (
                <tr key={c.name}>
                  <td style={{ fontWeight: 600 }}>
                    <span className="t-row">
                      {c.name}
                      {c.name === llm.default && (
                        <Pill tone="ok" dot={false}>
                          default
                        </Pill>
                      )}
                    </span>
                  </td>
                  <td>{c.provider === "openai" ? "OpenAI-compatible" : c.provider}</td>
                  <td className="t-mono">{c.model}</td>
                  <td className="t-mono">{c.base_url || "—"}</td>
                  <td>{c.key_set ? "set" : "none"}</td>
                  <td>
                    <span className="t-row t-ran-rowbtns">
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why || undefined} onClick={() => test(c)}>
                        Test
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn--sm"
                        disabled={!admin}
                        title={why || undefined}
                        onClick={() => act(ranApi("/api/agents-llm-use", { method: "POST", json: { connection: c.name === llm.default ? "" : c.name } }))}
                      >
                        {c.name === llm.default ? "Remove default" : "Make default"}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn--sm"
                        disabled={!admin}
                        title={why || undefined}
                        onClick={() => {
                          setEditing(true);
                          setF({ name: c.name, provider: c.provider, base_url: c.base_url, model: c.model, api_key: "" });
                        }}
                      >
                        Edit
                      </button>
                      <ConfirmAction
                        label="Delete"
                        yes={`Yes, delete ${c.name}`}
                        question={`Delete the connection ${c.name} and its API key?`}
                        detail="Agents using it stop until they get another."
                        disabled={!admin}
                        title={why || undefined}
                        onConfirm={() => act(ranApi(`/api/agents-llm/${encodeURIComponent(c.name)}`, { method: "DELETE" }))}
                      />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="t-card__body t-ran-stack">
        {!llm.default && llm.connections.length > 0 && <div className="t-ran-warn">No default chosen: only agents with their own connection on their card can run.</div>}
        {Object.entries(tests).map(([n, t]) => (
          <div key={n} className={t.ok === false ? "t-ran-err" : t.ok ? "t-ran-ok" : "t-faint"} role="status">
            {n}: {t.text}
          </div>
        ))}
        <form
          className="t-ran-fields"
          onSubmit={(e) => {
            e.preventDefault();
            if (f.name && f.model && f.provider) save();
          }}
        >
          <Field label="Name">
            <input className="t-input" value={f.name} disabled={editing || !admin} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. local-ollama" />
          </Field>
          <Field label="Provider">
            <select className="t-input" value={f.provider} disabled={!admin} onChange={(e) => setF({ ...f, provider: e.target.value })}>
              <option value="" disabled>
                Choose…
              </option>
              <option value="openai">OpenAI-compatible (llama.cpp, Ollama, vLLM, OpenAI)</option>
            </select>
          </Field>
          <Field label={openai ? "Base URL" : "Base URL (optional)"}>
            <input
              className="t-input t-mono"
              value={f.base_url}
              disabled={!admin}
              onChange={(e) => setF({ ...f, base_url: e.target.value })}
              placeholder={openai ? "http://localhost:11434/v1" : ""}
            />
          </Field>
          <Field label="Model">
            <input className="t-input t-mono" value={f.model} disabled={!admin} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder="as named by the provider" />
          </Field>
          <Field label="API key">
            <input
              className="t-input"
              type="password"
              autoComplete="new-password"
              value={f.api_key}
              disabled={!admin}
              onChange={(e) => setF({ ...f, api_key: e.target.value })}
              placeholder={editing ? "empty keeps the current key" : openai ? "empty for a local server" : ""}
            />
          </Field>
          <div className="t-ran-fields__go">
            <button type="submit" className="t-btn t-btn--primary" disabled={!admin || !f.name || !f.model || !f.provider} title={why || undefined}>
              {editing ? "Save" : "Add"}
            </button>
            {editing && (
              <button
                type="button"
                className="t-btn"
                onClick={() => {
                  setEditing(false);
                  setF(NO_FORM);
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
        <ErrLine text={err} />
        <div className="t-faint">
          None is used until one is selected. Changing a provider or URL clears its key.
        </div>
      </div>
    </Card>
  );
}

function Ledger() {
  const q = useRanPoll<{ records: LedgerRec[]; chain_ok: boolean }>("/api/agents-ledger?limit=60", 3000);
  const data = q.data;
  const rows = [...(data?.records ?? [])].reverse().filter((r) => r.outcome !== undefined && !(r.kind === "action" && r.outcome === "ok"));
  return (
    <Card>
      <CardHead
        title="Audit ledger"
        meta={q.isError && data ? `could not be refreshed · as read at ${clockS(q.dataUpdatedAt / 1000)}` : "the latest 60 records, newest first, without the agents' plain reads"}
        actions={data && <Pill tone={data.chain_ok ? "ok" : "danger"}>{data.chain_ok ? "hash chain intact" : "hash chain broken"}</Pill>}
      />
      {!data ? (
        <Empty icon="audit" title={q.isError ? "The ledger could not be read" : "Reading the ledger"} />
      ) : rows.length === 0 ? (
        <Empty icon="audit" title="No decisions yet" />
      ) : (
        <div className="t-ran-scroll is-tall">
          <table className="t-table">
            <thead>
              <tr>
                {[`Time (${zoneOf()})`, "Kind", "Principal", "Tool", "Object", "Outcome", "Detail"].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td title={fullTime(r.t)}>{stampS(r.t)}</td>
                  <td>{r.kind}</td>
                  <td className="t-mono">{r.principal}</td>
                  <td className="t-mono">{r.tool ?? ""}</td>
                  <td className="t-mono">{r.object ?? ""}</td>
                  <td>
                    <Pill tone={toneOf(String(r.outcome))}>{String(r.outcome).replace(/_/g, " ")}</Pill>
                  </td>
                  <td className="t-ran-detail">{r.reason ?? r.rationale ?? (r.kind === "assurance" ? `${kpiWord(r.kpi)}: ${kpiValue(r.kpi, r.pre)} → ${kpiValue(r.kpi, r.post)}` : "")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const CELL_TONE: Record<string, ConPartTone> = { idle: "ok", running: "info", error: "danger" };

function RanAgentsConsole({ s, stale }: { s: AgentsState; stale: boolean }) {
  const sup = s.agents.find((a) => a.name === "supervisor");
  const team = s.agents.filter((a) => a.name !== "supervisor");
  const verified = s.agents.reduce((n, a) => n + (a.trust.verified ?? 0), 0);
  const noEffect = s.agents.reduce((n, a) => n + (a.trust.no_effect ?? 0), 0);
  const rolled = s.agents.reduce((n, a) => n + (a.trust.rolled_back ?? 0), 0);
  const judged = verified + noEffect + rolled;
  const counters: ConCounter[] = [
    {
      key: "auth",
      label: "team authority",
      value: null,
      text: s.killed ? "Stopped" : sup ? grantWord(sup.grant) : "—",
      tone: s.killed ? "danger" : "none",
      stale,
      title: s.killed ? "The kill switch is engaged: every agent is stopped and every grant is Observe" : "What the specialists may do: observe, recommend, or act within policy",
    },
    { key: "pending", label: "decisions waiting", value: s.pending.length, tone: s.pending.length ? "attn" : "none", stale },
    { key: "working", label: "working now", value: s.live.length, stale, title: "Supervisor cycles, questions and specialist tasks running now" },
    { key: "watch", label: "changes under watch", value: s.assurance.length, stale, title: "Changes the Assurance agent is still verifying" },
    {
      key: "verified",
      label: "changes verified",
      value: judged ? verified : null,
      of: judged || null,
      tone: rolled ? "warn" : "none",
      stale,
      title: judged ? `${verified} verified, ${noEffect} no effect, ${rolled} rolled back` : "No change judged yet",
    },
    { key: "agents", label: "specialists", value: team.length, stale, title: team.map((a) => a.title || a.name).join(", ") || undefined },
  ];
  const title = s.killed
    ? "Kill switch engaged: every agent is stopped"
    : s.pending.length
      ? `${s.pending.length === 1 ? "1 decision awaits approval" : `${s.pending.length} decisions await approval`}`
      : s.live.length
        ? `${s.live.length} at work`
        : s.intents.length
          ? "Agents monitoring intents"
          : "Agents waiting for an intent";
  const tokens = s.agents.filter((a) => a.tokens_today > 0).sort((a, b) => b.tokens_today - a.tokens_today);
  const top = Math.max(1, ...tokens.map((a) => a.tokens_today));
  return (
    <Console
      label="RAN agents at a glance"
      title={lastKnown(title, stale)}
      sub={s.live.length ? undefined : s.next.why}
      side={stale ? "TOSSI RAN not answering" : s.llm.name ? `LLM ${s.llm.name} · ${s.llm.model}` : "No default LLM chosen"}
      counters={counters}
    >
      <ConCells
        title="Agents"
        meta={`${s.agents.length} · ${s.agents.filter((a) => a.status === "running").length} working`}
        cells={s.agents.map((a) => ({
          key: a.name,
          label: a.title || a.name,
          value: 1,
          tone: s.killed || (stale && a.status === "idle") ? "idle" : CELL_TONE[a.status] ?? "idle",
          title: `${a.title || a.name}: ${s.killed ? "stopped" : a.status}${a.error ? `, ${a.error}` : ""} · ${grantWord(a.grant)}`,
        }))}
      />
      <ConShare
        title="Trust record"
        unit="changes"
        note={judged ? undefined : "No change judged yet"}
        parts={[
          { key: "v", label: "verified", value: verified, tone: "ok" },
          { key: "n", label: "no effect", value: noEffect, tone: "idle" },
          { key: "r", label: "rolled back", value: rolled, tone: "danger" },
        ]}
      />
      <ConMeters
        title="Tokens today"
        empty="No tokens used today"
        rows={tokens.map((a) => ({
          key: a.name,
          label: a.title || a.name,
          value: Math.round(a.tokens_today / 100) / 10,
          decimals: 1,
          unit: "k",
          max: top / 1000,
          title: `${new Intl.NumberFormat("en-GB").format(a.tokens_today)} tokens today`,
        }))}
      />
    </Console>
  );
}

/** The RAN tab of the Agents page. */
// ---- the RAN agent network: the supervisor and its specialists, by the part of the RAN each one watches --------------
// (under TOSSI's master agent when it reaches them); the same shape as the TOSSI agent network
const SIDES = [
  { key: "cu", title: "CU side", sub: "PDCP / SDAP, RRC", layers: ["pdcp", "sdap", "rrc"] },
  { key: "du", title: "DU side", sub: "PHY, MAC, RLC, slices", layers: ["phy", "mac", "rlc"] },
  { key: "other", title: "RU and operations", sub: "fronthaul, process healing", layers: [] as string[] },
];
const LAYER_NAME: Record<string, string> = { phy: "PHY", mac: "MAC", rlc: "RLC", pdcp: "PDCP", sdap: "SDAP", rrc: "RRC", ru: "RU", ops: "Operations", all: "Every layer" };
// "You watch the upper PHY: ..." (the specialist's own prompt) -> "Watches the upper PHY"
const role = (d: string) => {
  const first = (d.split(/(?<=[.:])\s/)[0] ?? "").replace(/\s*\([^)]*\)/g, "").replace(/[.:]$/, "");
  return first.replace(/^You (\w+)/, (_, v: string) => v.charAt(0).toUpperCase() + v.slice(1) + (/(ch|sh|s|x)$/.test(v) ? "es" : "s"));
};

function RanCard({ a, title }: { a: RanAgent; title?: string }) {
  const state = a.status === "running" ? "Working" : a.status === "error" ? "Error" : "Idle";
  return (
    <div className="t-agent t-dom--ran t-ranag">
      <div className="t-agent__band">
        <AgentGlyph domain="ran" size={36} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-agent__name">{title ?? a.title}</div>
          <div className="t-agent__where">{title ? a.title : LAYER_NAME[a.layer] ?? a.layer}</div>
        </div>
      </div>
      <div className="t-agent__body">
        <div className={`t-ranag__state is-${a.status}`}>
          {state} · {GRANT_LABEL[a.grant] ?? "Observe"}
        </div>
        <div className="t-agent__role">{role(a.description || "")}</div>
        {a.status === "error" && a.error && <div className="t-ranag__err">{a.error}</div>}
      </div>
      <div className="t-agent__foot">
        <Icon.clock size={14} stroke="var(--text-faint)" />
        <span>{a.last_run ? `Last ran ${agoS(a.last_run)}` : "Not run yet"}</span>
      </div>
    </div>
  );
}

function RanNetwork({ s }: { s: AgentsState }) {
  const agentsData = useAgents().data;
  const bridge = agentsData?.ranBridge;
  const master = agentsData?.agents.find((a) => a.domain === "master");
  const stateQ = useRanPoll<{ cells: unknown[]; links: { up: boolean | null }[] }>("/api/state", 15000);
  const sup = s.agents.find((a) => a.layer === "all");
  const rest = s.agents.filter((a) => a !== sup);
  const side = (a: RanAgent) => SIDES.find((x) => x.layers.includes(a.layer))?.key ?? "other";
  const fed = stateQ.data ? (stateQ.data.cells ?? []).length > 0 || (stateQ.data.links ?? []).some((l) => l.up) : null;
  return (
    <Card>
      <CardHead title="RAN agent network" meta={`${s.agents.length} agents${bridge?.answering ? " · connected to the MDO" : ""}`} />
      <div className="t-agentnet t-ranet">
        {bridge?.answering && (
          <>
            <div className="t-agentnet__top">
              <div className="t-ranet__sup">
                <div className="t-agent t-dom--master t-ranag">
                  <div className="t-agent__band">
                    <AgentGlyph domain="master" size={36} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="t-agent__name">MDO</div>
                      <div className="t-agent__where">{master?.target || "TOSSI host"}</div>
                    </div>
                  </div>
                  <div className="t-agent__body">
                    <div className="t-ranag__state">{master && master.state === "unreachable" ? "Not reporting" : "Reporting"}</div>
                    <div className="t-agent__role">Covers every domain; through its shared lock only one agent, TOSSI&apos;s or the RAN team&apos;s, changes a thing at a time</div>
                  </div>
                  <div className="t-agent__foot">
                    <Icon.clock size={14} stroke="var(--text-faint)" />
                    <span>{bridge.at ? `Read them ${agoS(bridge.at)}` : "Not read yet"}</span>
                  </div>
                </div>
              </div>
            </div>
            <div className="t-agentnet__trunk" />
          </>
        )}
        {sup && (
          <div className="t-agentnet__top">
            <div className="t-ranet__sup">
              <RanCard a={sup} title="RAN MAO" />
            </div>
          </div>
        )}
        <div className="t-agentnet__trunk" />
        <div className="t-agentnet__bus" />
        <div className="t-agentnet__cols">
          {SIDES.map((c) => {
            const list = rest.filter((a) => side(a) === c.key);
            return (
              <div key={c.key} className="t-agentcol t-dom--ran">
                <div className="t-agentcol__drop" />
                <div className="t-agentcol__head">
                  <div style={{ minWidth: 0 }}>
                    <div className="t-agentcol__title">{c.title}</div>
                    <div className="t-agentcol__sub">{c.sub}</div>
                  </div>
                  <span className="t-agentcol__count">{list.length}</span>
                </div>
                <div className="t-agentcol__list">
                  {list.map((a) => (
                    <RanCard key={a.name} a={a} />
                  ))}
                  {list.length === 0 && <div className="t-agentcol__empty">No agent here.</div>}
                </div>
              </div>
            );
          })}
        </div>
        {fed === false && (
          <div className="t-faint" style={{ marginTop: 14 }}>
            No RAN feeds these agents now (no cell, no gNB control link): they wait for a running TOSSI RAN gNB.
          </div>
        )}
      </div>
    </Card>
  );
}

function RanAgentsView({ tabs }: { tabs: ReactNode }) {
  useNow(1000);
  const { admin, why } = useRanAdmin();
  const q = useRanPoll<AgentsState>("/api/agents", 2000);
  const llmQ = useRanPoll<LlmView>("/api/agents-llm", 10000);
  const refresh = useRanRefresh();
  const s = q.data;
  const llm = llmQ.data ?? null;
  const [err, setErr] = useState("");
  // what the last decision did: its card is gone once it is sent
  const [said, setSaid] = useState<Said | null>(null);
  const kill = (on: boolean) =>
    ranApi("/api/agents-kill", { method: "POST", json: { on } })
      .then(() => {
        setErr("");
        refresh();
      })
      .catch((e: Error) => setErr(e.message));
  const head = (actions?: ReactNode) => <PageHead title="Agents" sub={SUB} actions={actions} />;
  if (!s)
    return (
      <>
        {head()}
        {tabs}
        {q.isError ? (
          <RanProblem error={q.error} what="RAN agents" />
        ) : (
          <Card>
            <Empty icon="spinner" title="Reading the RAN agents" />
          </Card>
        )}
      </>
    );
  const killer = s.killed ? (
    <ConfirmAction
      label="Release kill switch"
      className="t-btn"
      icon={<Icon.undo size={16} />}
      danger={false}
      yes="Yes, release it"
      question="Release the kill switch?"
      detail="The supervisor resumes at Observe until its authority is raised."
      disabled={!admin}
      title={why || undefined}
      onConfirm={() => kill(false)}
    />
  ) : (
    <ConfirmAction
      label="Kill switch"
      className="t-btn t-btn--danger t-btn--solid"
      icon={<Icon.x size={16} />}
      yes="Yes, stop every agent"
      question="Engage the kill switch?"
      detail="All agents stop, grants drop to Observe and pending actions are cancelled."
      disabled={!admin}
      title={why || undefined}
      onConfirm={() => kill(true)}
    />
  );
  return (
    <>
      {head(
        <span className="t-row" style={{ flexWrap: "wrap" }}>
          <Pill tone={s.llm.name ? "ok" : "warn"}>{s.llm.name ? `${s.llm.name} · ${s.llm.model}` : "no default LLM chosen"}</Pill>
          {killer}
        </span>,
      )}
      {tabs}
      <RanAgentsConsole s={s} stale={q.isError} />
      <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
      {!admin && (
        <div className="t-faint">{`${why} Read only: controls are for admins.`}</div>
      )}
      <ErrLine text={err} />
      {s.killed && (
        <div role="alert" className="t-ran-banner is-danger">
          <Icon.x size={16} /> Kill switch on: all RAN agents stopped. After release they resume at Observe.
        </div>
      )}
      <div className="t-ran-col">
        <RanNetwork s={s} />
        <RightNow s={s} />
        <Supervisor s={s} llm={llm} onChange={refresh} admin={admin} why={why} />
        <Card>
          <CardHead title="Pending decisions" actions={<Pill tone={s.pending.length ? "rose" : "ok"}>{`${s.pending.length} waiting`}</Pill>} />
          {said && (
            <div className="t-card__body">
              <div className={`t-banner t-banner--${said.tone}`} role="status">
                <span>{said.text}</span>
                <button type="button" className="t-btn t-btn--ghost t-btn--sm" style={{ marginLeft: "auto" }} onClick={() => setSaid(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {s.pending.length === 0 ? (
            <Empty icon="check" title="Nothing to approve" />
          ) : (
            <div className="t-card__body t-ran-stack">
              {s.pending.map((p) => (
                <PendingCard
                  key={p.id}
                  p={p}
                  onDone={(x) => {
                    setSaid(x);
                    refresh();
                  }}
                  admin={admin}
                  why={why}
                />
              ))}
            </div>
          )}
        </Card>
        <Cycles s={s} />
        <div className="t-ran-pair">
          <Assurance s={s} />
          <Intents s={s} refresh={refresh} admin={admin} why={why} />
        </div>
        <McpClients s={s} refresh={refresh} admin={admin} why={why} />
        {llm && <LlmCard llm={llm} onChange={refresh} admin={admin} why={why} />}
        <Ledger />
      </div>
    </>
  );
}

export function RanAgents({ tabs }: { tabs: ReactNode }) {
  return (
    <div className="t-ran-tabs">
      <RanAgentsView tabs={tabs} />
    </div>
  );
}
