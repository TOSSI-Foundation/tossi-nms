// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { quickIntent, type Quick } from "@/utils/coreStatus";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentName, agentsGet, agentsPost } from "@/utils/agents/live";
import { standing, useAgents } from "@/utils/agents/hooks";
import { Empty, PageHead, Term, Toast, ago, stampZ, useNow } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";

/** a section of the page: its heading and a short note, then its body */
function Sec({ id, title, note, children, className = "" }: { id: string; title: string; note?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`t-core-sec t-intent-sec ${className}`} aria-labelledby={id}>
      <div className="t-core-sec__head">
        <h2 id={id}>{title}</h2>
        {note && <p>{note}</p>}
      </div>
      {children}
    </section>
  );
}
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { queryKeys } from "@/utils/queryKeys";
import { Icon } from "@/components/tossi/Icon";
import { agentByName } from "@/components/tossi/agentsUi";

// examples that fit this network: the change names one of its own slices ("internet" is a DNN, not a slice)
const suggest = (slice?: string) => [
  "Is my network healthy?",
  "Why is the internet slow?",
  "Add a subscriber",
  slice ? `Raise the downlink bitrate of slice ${slice}` : "Raise the downlink bitrate of a slice",
];

// how TOSSI Agents read an intent (master_agent/understand.py), and the run it became
type Reading = {
  id: string;
  intent: string;
  status: string;
  phase?: string;
  error?: string;
  execution_id?: string;
  plan_id?: string;
  plan_state?: string;
  plan_answer?: string;
  phase_at?: number;
  change_state?: string;
  change_detail?: string;
  reading?: { reading?: string; kind?: string; changes?: { target?: string; to?: string }[]; unknowns?: { question?: string; options?: string[] }[] };
};
type Step = { skill?: string; description?: string; agent?: string; status: string; outcome?: string; answer?: string; error?: string };
type Run = { ok?: boolean; execution_id: string; intent?: string; status: string; outcome?: string; answer?: string; error?: string; steps?: Step[]; understood?: string };
type Recent = { execution_id: string; intent: string; status?: string; started?: number };

const DONE = new Set(["success", "completed", "failed", "error", "cancelled"]);

// a confirmed change, step by step, as the executor applies it (master: _run_confirmed)
const CHANGE_STEPS: [string, string][] = [
  ["planned", "Planned"],
  ["applying", "Applying the change"],
  ["verifying", "Checking it took effect"],
  ["committed", "Done"],
];
function ChangeProgress({ rd }: { rd: Reading }) {
  const [, tick] = useState(0);
  const ended = rd.status === "done" || rd.status === "failed";
  // the seconds on the current step count up while the change runs; nothing ticks once it has ended
  useEffect(() => {
    if (ended) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [ended]);
  const st = rd.status === "done" ? "committed" : rd.change_state || (rd.status === "applying" ? "applying" : "planned");
  // the step a state belongs to: a rollback comes after the change was applied, a refusal before
  const STEP_OF: Record<string, string> = { leased: "applying", received: "applying", "rolling-back": "verifying",
    "rolled-back": "verifying", refused: "applying", failed: "applying", cancelled: "applying", paused: "applying" };
  const at = Math.max(0, CHANGE_STEPS.findIndex(([k]) => k === (STEP_OF[st] || st)));
  const failed = rd.status === "failed";
  const secs = rd.phase_at ? Math.max(0, Math.round(Date.now() / 1000 - rd.phase_at)) : 0;
  return (
    <div className="t-progress">
      {CHANGE_STEPS.map(([k, label], i) => (
        <div key={k} className={`t-progress__step${i < at || rd.status === "done" ? " is-done" : i === at ? (failed ? " is-failed" : " is-now") : ""}`}>
          <span className="t-progress__dot">{i < at || rd.status === "done" ? <Icon.check size={13} /> : i + 1}</span>
          <span>{label}</span>
        </div>
      ))}
      <div className="t-progress__now">
        {failed ? (
          <span className="t-banner t-banner--down">{rd.phase ? `${rd.phase[0].toUpperCase()}${rd.phase.slice(1)}: ` : ""}{rd.error || "it stopped"}</span>
        ) : rd.status === "done" ? (
          <span className="t-banner t-banner--ok">Done: the change took effect and was checked.</span>
        ) : (
          <span className="t-muted">{`${rd.phase ? `${rd.phase[0].toUpperCase()}${rd.phase.slice(1)}` : "Starting"}, ${secs} s`}</span>
        )}
        {rd.change_detail && !failed && <span className="t-faint" style={{ fontSize: 14.5 }}>{rd.change_detail}</span>}
      </div>
    </div>
  );
}

// the model writes its answers with **bold** and "- " lists: shown as such (built as elements, never as HTML)
function inline(t: string) {
  return t.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((x, i) =>
    x.startsWith("**") && x.endsWith("**") && x.length > 4 ? (
      <strong key={i}>{x.slice(2, -2)}</strong>
    ) : x.startsWith("`") && x.endsWith("`") && x.length > 2 ? (
      <code key={i}>{x.slice(1, -1)}</code>
    ) : (
      x
    ),
  );
}
function Prose({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`l${out.length}`}>{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>);
    list = [];
  };
  for (const line of text.split("\n")) {
    const item = line.match(/^\s*(?:[-*\u2022]|\d+[.)])\s+(.*)$/);
    if (item) {
      list.push(item[1]);
      continue;
    }
    flush();
    if (line.trim()) out.push(<p key={`p${out.length}`}>{inline(line.trim())}</p>);
  }
  flush();
  return <div className="t-prose">{out}</div>;
}
// "... Sources: [kpi:x, nf-ready:amf]" at the end of an answer: the facts it cites, shown apart from the answer
function splitSources(answer: string): { body: string; sources: string[] } {
  const m = answer.match(/\n?\s*Sources?:\s*\[?([^\]\n]*)\]?\s*$/i);
  if (!m || m.index === undefined) return { body: answer.trim(), sources: [] };
  return { body: answer.slice(0, m.index).trim(), sources: m[1].split(",").map((x) => x.trim()).filter(Boolean) };
}
const ids = (t?: string) => (t ?? "").split(/,\s*/).map((x) => x.trim()).filter(Boolean);

function RunView({ eid, read }: { eid: string; read?: string }) {
  const run = standing(
    ["agents", "intent-run", eid],
    useQuery({
      queryKey: ["agents", "intent-run", eid],
      queryFn: () => agentsGet(`intent/${encodeURIComponent(eid)}`) as Promise<Run>,
      refetchInterval: (q) => (q.state.data && DONE.has(String(q.state.data.status)) ? false : 3000),
      retry: false,
    }),
  );
  const r = run.data;
  if (run.isError) return <div className="t-banner t-banner--down">This run could not be read from TOSSI Agents.</div>;
  if (!r) return <span className="t-muted">Following the run…</span>;
  const live = !DONE.has(r.status);
  const steps = r.steps ?? [];
  const { body, sources } = splitSources(r.answer || "");
  const understood = read || r.understood;
  const factsStep = (s: Step) => /live facts/i.test(s.skill || "");
  const list = (
    <ol className="t-runsteps">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="t-runsteps__what">
            {s.skill || s.description || `Step ${i + 1}`}
            <span className="t-faint">{[s.agent ? agentName(s.agent) : "", s.status].filter(Boolean).map((x) => `, ${x}`).join("")}</span>
          </span>
          {factsStep(s) ? (
            <span className="t-factchips">
              {ids(s.answer).map((f) => (
                <code key={f} className="t-factchip">
                  {f}
                </code>
              ))}
            </span>
          ) : (
            (s.answer || s.outcome || s.error) && <span className={s.error ? "t-runsteps__err" : "t-muted"}>{s.error || s.answer || s.outcome}</span>
          )}
        </li>
      ))}
    </ol>
  );
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {body && <Prose text={body} />}
      <div className="t-row t-faint" style={{ gap: 10, flexWrap: "wrap", fontSize: 13.5 }}>
        <State tone={live ? "idle" : r.status === "success" || r.status === "completed" ? "ok" : "danger"}>{live ? "Running" : r.outcome || cap(statusWord(r.status))}</State>
        {body && eid.startsWith("local-") && <span>from the live network, by the MDO</span>}
        <span className="t-mono">{r.execution_id}</span>
      </div>
      {!body && steps.length > 0 && list}
      {body && (steps.length > 0 || sources.length > 0 || understood) && (
        <details className="t-how">
          <summary>How it was answered</summary>
          <div className="t-how__body">
            {understood && (
              <div>
                <span className="t-faint">Understood as: </span>
                {understood}
              </div>
            )}
            {steps.length > 0 && list}
            {sources.length > 0 && (
              <div>
                <span className="t-faint">The facts the answer cites: </span>
                <span className="t-factchips">
                  {sources.map((f) => (
                    <code key={f} className="t-factchip">
                      {f}
                    </code>
                  ))}
                </span>
              </div>
            )}
          </div>
        </details>
      )}
      {r.error && <div className="t-banner t-banner--down">{r.error}</div>}
    </div>
  );
}

const ANSWERED = new Set(["success", "completed"]);
const FAILED = new Set(["failed", "error"]);
const statusWord = (s: string) => (ANSWERED.has(s) ? "done" : FAILED.has(s) ? "failed" : s === "cancelled" ? "cancelled" : "in progress");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

// the page stays clean: the list of intents is below; only what stops an intent is said up here
function IntentStatus() {
  const q = useAgents();
  const master = q.data?.agents.find((a) => a.domain === "master");
  if (master?.state !== "unreachable") return null;
  return (
    <div className="t-banner t-banner--warn" style={{ marginBottom: 16 }}>
      <Icon.alert size={17} />
      <span>The coordinating agent is not reporting: a new intent waits until it is back.</span>
    </div>
  );
}

// the intent in progress survives leaving the page: its text, reading and run are kept for this browser tab (live
// 2026-10-28: going to another page and back showed an empty intent page while the agents were still reading it)
function useStored(key: string): [string, (v: string) => void] {
  const [v, setV] = useState("");
  useEffect(() => {
    try {
      setV(sessionStorage.getItem(key) || "");
    } catch {
      /* storage off: the page still works, it only forgets on leaving */
    }
  }, [key]);
  const set = (x: string) => {
    setV(x);
    try {
      if (x) sessionStorage.setItem(key, x);
      else sessionStorage.removeItem(key);
    } catch {
      /* as above */
    }
  };
  return [v, set];
}

export default function IntentPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const qc = useQueryClient();
  const token = user?.authToken ?? "";
  // the Overview's query, so the cache is shared
  const slicesQ = useQuery({ queryKey: [queryKeys.networkSlices, token], queryFn: () => getNetworkSlices(token), enabled: !!token, retry: false });
  const slice = slicesQ.data?.[0]?.["slice-name"];
  const [text, setText] = useStored("tossi-intent-text");
  const [rid, setRid] = useStored("tossi-intent-reading");
  const [eid, setEid] = useStored("tossi-intent-run");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"" | "send" | "decide">("");
  const [toast, setToast] = useState<string | null>(null);
  // "… ago" times stay true while the data does not change (an unchanged poll does not re-render)
  useNow(5000);

  // the reading of the intent just sent, followed until it is a question being answered, a change waiting for you,
  // a planned change, or a failure. A read that has not answered yet keeps its failure while it is asked again, so a
  // hung TOSSI Agents never reads "Sent. TOSSI Agents are reading it" in between (hooks.ts, standing).
  const reading = standing(
    ["agents", "intent-reading", rid],
    useQuery({
      queryKey: ["agents", "intent-reading", rid],
      queryFn: () => agentsGet(`intent-reading/${encodeURIComponent(rid)}`) as Promise<Reading>,
      enabled: !!rid,
      // a planned change goes on by itself (the confirmation is the approval): followed until it is done or stops
      refetchInterval: (q) => (["confirm", "failed", "cancelled", "done"].includes(String(q.state.data?.status)) || q.state.data?.execution_id ? false : 2000),
      retry: false,
    }),
  );
  const recent = standing(
    ["agents", "intents"],
    useQuery({
      queryKey: ["agents", "intents"],
      queryFn: async () => ((await agentsGet("intents")).intents ?? []) as Recent[],
      refetchInterval: 10000,
      retry: false,
    }),
  );
  const rd = reading.data;
  const runId = eid || rd?.execution_id || "";
  // the change this intent became, as the Changes page reads it: once its window closed before anyone approved it or its
  // executor took it, it does not run, though the reading may still say it is planned
  const agents = useAgents().data;
  const chg = rd?.plan_id ? agents?.changes.find((c) => c.id === rd.plan_id) : undefined;
  const lapsed = rd?.status === "planned" && chg?.status === "expired";
  // the agent that applies it: while it does not report, a run it holds does not move
  const execQuiet = !!agents && !!chg?.executor && agentByName(agents.agents, chg.executor)?.state === "unreachable";

  const send = async () => {
    setBusy("send");
    setEid("");
    setAnswers({});
    setQuick(null);
    // the NMS's own rules first (no model, no agents): a common intent is read and done at once (operator 2026-11-28)
    const q = await quickIntent(text.trim(), false);
    if (q?.matched) {
      setBusy("");
      setRid("");
      setQuick({ ...q, text: text.trim() });
      return;
    }
    const r = await agentsPost("intent", { intent: text.trim() });
    setBusy("");
    if (r.ok === false || !r.reading_id) {
      setToast(r.error || (r.note ? String(r.note) : "TOSSI Agents did not take the intent."));
      return;
    }
    setRid(String(r.reading_id));
  };
  const decide = async (cancel: boolean) => {
    setBusy("decide");
    const r = await agentsPost("intent", cancel ? { reading_id: rid, cancel: true } : { reading_id: rid, answers });
    setBusy("");
    if (r.ok === false) setToast(r.error || "Not taken.");
    qc.invalidateQueries({ queryKey: ["agents", "intent-reading", rid] });
    qc.invalidateQueries({ queryKey: ["agents", "intents"] });
  };
  const unknowns = rd?.reading?.unknowns ?? [];
  const [quick, setQuick] = useState<(Quick & { text: string }) | null>(null);
  const [value, setValue] = useState("");
  const applyQuick = async () => {
    if (!quick) return;
    setBusy("send");
    const q = await quickIntent(quick.text, true);
    setBusy("");
    if (q) setQuick({ ...q, text: quick.text });
  };
  const answerQuick = async () => {
    if (!quick || !value.trim()) return;
    const t = `${quick.text.replace(/\s+to\s+\S+.*$/i, "")} to ${value.trim()}`;
    setText(t);
    setValue("");
    setBusy("send");
    const q = await quickIntent(t, false);
    setBusy("");
    if (q) setQuick({ ...q, text: t });
  };

  return (
    <>
      <PageHead
        title="Intent"
        sub={
          <>
            Ask, or request a change, in plain words.
          </>
        }
      />
      <IntentStatus />

      <div className="t-mainside">
        <div className="t-stack">
          <Sec id="intent-new" title="New intent" note="A question, or a change, in plain words.">
            <div className="t-core-sec__body" style={{ display: "grid", gap: 12 }}>
              <textarea
                className="t-input"
                aria-label="Intent"
                rows={3}
                placeholder="e.g. Add a new subscriber"
                value={text}
                onChange={(e) => setText(e.target.value)}
                style={{ resize: "vertical", minHeight: 96 }}
              />
              {!isAdmin && <div className="t-faint" style={{ fontSize: 14.5 }}>Only an admin can send an intent. All intents and their results are listed here.</div>}
              <div className="t-row" style={{ flexWrap: "wrap", gap: 8 }}>
                {suggest(slice).map((s) => (
                  <button key={s} className="t-chip" onClick={() => setText(s)}>
                    {s}
                  </button>
                ))}
                <span style={{ flex: 1 }} />
                <button className="t-btn t-btn--primary" disabled={!isAdmin || !text.trim() || !!busy} title={isAdmin ? undefined : "Only admins send intents"} onClick={send}>
                  <Icon.send size={16} /> {busy === "send" ? "Sending…" : "Send"}
                </button>
              </div>
            </div>
          </Sec>

          {quick && (
            <Sec id="intent-quick" title="This intent" note={`Read by the NMS, ${quick.rule}.`}>
              <div className="t-core-sec__body" style={{ display: "grid", gap: 10 }}>
                <b>{quick.reading}</b>
                {quick.plan && quick.plan.length > 0 && (
                  <table className="t-alm-table">
                    <thead><tr><th scope="col">Device group</th><th scope="col">DNN</th><th scope="col">Now</th><th scope="col">New</th></tr></thead>
                    <tbody>
                      {quick.plan.map((p) => (
                        <tr key={p.group}><td className="t-mono">{p.group}</td><td>{p.dnn}</td><td>{p.from}</td><td>{p.to || "—"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {quick.plan_image && (
                  <div className="t-mono" style={{ fontSize: 13.5 }}>
                    {quick.plan_image.nf.toUpperCase()}: {quick.plan_image.from} → {quick.plan_image.to}
                    {quick.plan_image.checked ? " (on Docker Hub)" : quick.plan_image.note ? ` (${quick.plan_image.note})` : ""}
                  </div>
                )}
                {quick.error && <div className="t-banner t-banner--warn">{quick.error}</div>}
                {quick.answer && <div>{quick.answer}</div>}
                {quick.done && <div className="t-banner t-banner--ok">{quick.done}</div>}
                {quick.question && (
                  <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span>{quick.question}</span>
                    <input className="t-input" style={{ width: 160 }} placeholder="e.g. 500 Mbps" value={value} onChange={(e) => setValue(e.target.value)} />
                    <button type="button" className="t-btn t-btn--primary" disabled={busy !== "" || !value.trim()} onClick={answerQuick}>Continue</button>
                  </div>
                )}
                {quick.confirm && !quick.done && (
                  <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span>{quick.confirm}</span>
                    <button type="button" className="t-btn t-btn--primary" disabled={busy !== ""} onClick={applyQuick}>{busy === "send" ? "Applying…" : "Yes, apply"}</button>
                    <button type="button" className="t-btn" onClick={() => setQuick(null)}>Cancel</button>
                  </div>
                )}
              </div>
            </Sec>
          )}

          {(rid || eid) && (
            <Sec id="intent-this" title="This intent" note={rd?.intent || recent.data?.find((x) => x.execution_id === eid)?.intent || undefined}>
              <div className="t-core-sec__body" style={{ display: "grid", gap: 12 }}>
                {rid && !rd && !reading.isError && <span className="t-muted">Sent. TOSSI Agents are reading it against the live network…</span>}
                {reading.isError && <div className="t-banner t-banner--down">The reading could not be followed from TOSSI Agents.</div>}
                {rd && ["understanding", "confirmed", "planning", "running"].includes(rd.status) && !runId && (
                  <span className="t-muted">{rd.phase ? `${rd.phase[0].toUpperCase()}${rd.phase.slice(1)}…` : "Reading it…"}</span>
                )}
                {rd?.reading?.reading && !(runId && rd.reading.kind === "question") && (
                  <div style={{ display: "grid", gap: 4 }}>
                    <span className="t-faint" style={{ fontSize: 13 }}>{`How TOSSI Agents read it${rd.reading.kind ? `, as a ${rd.reading.kind}` : ""}`}</span>
                    <span style={{ fontSize: 16 }}>{rd.reading.reading}</span>
                    {(rd.reading.changes ?? []).map((c, i) => (
                      <span key={i} className="t-mono" style={{ fontSize: 14.5 }}>
                        {c.target} → {c.to}
                      </span>
                    ))}
                  </div>
                )}
                {rd?.status === "confirm" && (
                  <div style={{ display: "grid", gap: 10 }}>
                    {unknowns.map((q, i) => (
                      <div key={i} style={{ display: "grid", gap: 6 }}>
                        <span style={{ fontSize: 15.5 }}>{q.question}</span>
                        {q.options && q.options.length > 0 ? (
                          <span className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
                            {q.options.map((o) => (
                              <button key={o} type="button" className={`t-btn t-btn--sm${answers[String(i)] === o ? " t-btn--primary" : ""}`} aria-pressed={answers[String(i)] === o} onClick={() => setAnswers({ ...answers, [String(i)]: o })}>
                                {o}
                              </button>
                            ))}
                          </span>
                        ) : (
                          <input className="t-input" aria-label={q.question || `Answer ${i + 1}`} value={answers[String(i)] ?? ""} onChange={(e) => setAnswers({ ...answers, [String(i)]: e.target.value })} />
                        )}
                      </div>
                    ))}
                    <div className="t-faint" style={{ fontSize: 14.5, lineHeight: 1.5 }}>
                      The agents plan and run it. A change that may interrupt service requires approval on Changes.
                    </div>
                    <div className="t-row" style={{ gap: 8 }}>
                      <button className="t-btn" disabled={!isAdmin || !!busy} title={isAdmin ? undefined : "Only admins can answer an intent"} onClick={() => decide(true)}>
                        Cancel
                      </button>
                      <button
                        className="t-btn t-btn--primary"
                        disabled={!isAdmin || !!busy || unknowns.some((_, i) => !answers[String(i)])}
                        title={isAdmin ? undefined : "Only admins can answer an intent"}
                        onClick={() => decide(false)}
                      >
                        <Icon.check size={15} /> {busy === "decide" ? "Sending…" : "That is what I mean"}
                      </button>
                    </div>
                  </div>
                )}
                {rd?.status === "planned" && rd.plan_id && rd.plan_state === "refused" && (
                  <div className="t-banner t-banner--down" style={{ display: "grid", gap: 6 }}>
                    <span>The change was refused. Nothing was changed.</span>
                    {rd.plan_answer && <span style={{ fontSize: 14.5 }}>{rd.plan_answer}</span>}
                  </div>
                )}
                {rd?.status === "planned" && rd.plan_id && rd.plan_state !== "refused" && rd.phase === "a choice is left" && !lapsed && (
                  <div className="t-banner" style={{ display: "grid", gap: 6 }}>
                    <span>{rd.plan_answer}</span>
                    <Link href={`/agents/changes?id=${encodeURIComponent(rd.plan_id)}`}>Answer it on Changes</Link>
                  </div>
                )}
                {rd && rd.plan_id && (["applying", "done"].includes(rd.status) || (rd.status === "planned" && rd.phase !== "a choice is left" && rd.plan_state !== "refused" && !lapsed) || (rd.status === "failed" && rd.change_state)) && (
                  <ChangeProgress rd={rd} />
                )}
                {lapsed && chg && (
                  <div className="t-banner t-banner--warn">
                    <Icon.clock size={17} />
                    <span>
                      {chg.lapsed === "run" ? "Its executor never took it" : "Nobody approved it"} before its window closed{chg.expiresAt ? `, on ${stampZ(chg.expiresAt)}` : ""}, so
                      it does not run: nothing was changed. <Link href={`/agents/changes?id=${encodeURIComponent(chg.id)}`}>See it on Changes</Link>. To make the change now, send
                      it again.
                    </span>
                  </div>
                )}
                {chg?.status === "paused" && (
                  <div className="t-banner t-banner--warn">
                    <Icon.alert size={17} />
                    <span>
                      Paused part-way.{" "}
                      <Link href={`/agents/changes?id=${encodeURIComponent(chg.id)}`}>Decide on Changes</Link>.
                    </span>
                  </div>
                )}
                {chg && (chg.status === "running" || chg.status === "paused") && execQuiet && (
                  <div className="t-banner t-banner--warn">
                    <Icon.alert size={17} />
                    <span>
                      The {chg.executor}, which applies it, is not reporting: the change does not move until that agent is back.{" "}
                      <Link href={`/agents/changes?id=${encodeURIComponent(chg.id)}`}>See it on Changes</Link>.
                    </span>
                  </div>
                )}
                {rd?.status === "failed" && !rd.change_state && <div className="t-banner t-banner--down">{rd.error || "TOSSI Agents could not read it."}</div>}
                {rd?.status === "cancelled" && <span className="t-muted">Cancelled. Nothing was changed.</span>}
                {runId && <RunView eid={runId} read={rd?.reading?.reading} />}
              </div>
            </Sec>
          )}

          <Sec id="intent-list" title="Intents" note={recent.data?.length ? `${recent.data.length} sent, the newest first. Select one for its reading and result.` : undefined}>
            {recent.isError ? (
              <div className="t-core-sec__body">
                <div className="t-banner t-banner--down">TOSSI Agents not responding: intents cannot be read.</div>
              </div>
            ) : recent.isPending ? (
              <div className="t-core-sec__body t-muted" role="status">
                Reading intents from TOSSI Agents…
              </div>
            ) : !recent.data || recent.data.length === 0 ? (
              <Empty icon="ask" title="No intents">Submitted questions and changes, and their results, are listed here.</Empty>
            ) : (
              <div className="t-core-sec__body" style={{ display: "grid", gap: 6 }}>
                {recent.data.slice(0, 15).map((x) => (
                  <button
                    key={x.execution_id}
                    type="button"
                    className="t-runrow"
                    onClick={() => {
                      setRid("");
                      setEid(x.execution_id);
                    }}
                  >
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.intent}</span>
                    <span className="t-faint" style={{ fontSize: 13, whiteSpace: "nowrap" }} title={x.started ? stampZ(x.started * 1000) : undefined}>
                      {[x.status ? cap(statusWord(x.status)) : "", x.started ? ago(new Date(x.started * 1000).toISOString()) : ""].filter(Boolean).join(", ")}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </Sec>
        </div>

        <Sec id="intent-how" title="What you can ask" className="t-intent-how">
          <div className="t-core-sec__body" style={{ display: "grid", gap: 14 }}>
            <div>
              <div className="t-item__title">Ask</div>
              <div className="t-item__text" style={{ marginTop: 2 }}>
                A question, for example &ldquo;Why does a UE have no data session?&rdquo; Nothing changes.
              </div>
            </div>
            <div>
              <div className="t-item__title">Change</div>
              <div className="t-item__text" style={{ marginTop: 2 }}>
                A change, for example &ldquo;Point the CU at the AMF&rdquo;. The agents show exactly what will change.
              </div>
            </div>
            <div>
              <div className="t-item__title">What happens next</div>
              <ol className="t-intent-steps">
                <li>The agents check it against the live network.</li>
                <li>
                  The operator confirms. A high-risk change requires a second confirmation on <Link href="/agents/changes">Changes</Link>.
                </li>
                <li>It is checked after it runs, and rolled back if checks fail.</li>
              </ol>
            </div>
          </div>
        </Sec>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
