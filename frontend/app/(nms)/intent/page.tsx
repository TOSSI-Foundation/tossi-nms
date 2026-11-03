"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentName, agentsGet, agentsPost } from "@/utils/agents/live";
import { ALL_SITES, onSite, standing, useAgents, useSite } from "@/utils/agents/hooks";
import { Card, CardHead, Empty, PageHead, Pill, Term, Toast, ago, stampZ, useNow } from "@/components/tossi/ui";
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { queryKeys } from "@/utils/queryKeys";
import { Icon } from "@/components/tossi/Icon";
import { agentByName } from "@/components/tossi/agentsUi";
import { ConBars, ConShare, Console, buckets, type ConCounter } from "@/components/tossi/console/Console";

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
type Run = { ok?: boolean; execution_id: string; intent?: string; status: string; outcome?: string; answer?: string; error?: string; steps?: Step[] };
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
          <span className="t-muted">{rd.phase ? `${rd.phase[0].toUpperCase()}${rd.phase.slice(1)}` : "Starting"} · {secs} s</span>
        )}
        {rd.change_detail && !failed && <span className="t-faint" style={{ fontSize: 14.5 }}>{rd.change_detail}</span>}
      </div>
    </div>
  );
}

function RunView({ eid }: { eid: string }) {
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
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="t-row" style={{ gap: 8 }}>
        <Pill tone={live ? "info" : r.status === "success" || r.status === "completed" ? "ok" : "danger"} dot={false}>
          {live ? "Running" : r.outcome || cap(statusWord(r.status))}
        </Pill>
        <span className="t-mono t-faint" style={{ fontSize: 13 }}>{r.execution_id}</span>
      </div>
      {(r.steps ?? []).length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          {(r.steps ?? []).map((s, i) => (
            <div key={i} className="t-box" style={{ padding: "8px 12px", display: "grid", gap: 2 }}>
              <span style={{ fontWeight: 600, fontSize: 15.5 }}>
                {s.skill || s.description || `Step ${i + 1}`}
                <span className="t-faint" style={{ fontWeight: 500 }}>
                  {[s.agent ? agentName(s.agent) : "", s.status].filter(Boolean).map((x) => ` · ${x}`).join("")}
                </span>
              </span>
              {s.description && s.skill && <span className="t-muted" style={{ fontSize: 14.5 }}>{s.description}</span>}
              {(s.answer || s.outcome || s.error) && <span style={{ fontSize: 14.5 }}>{s.error || s.answer || s.outcome}</span>}
            </div>
          ))}
        </div>
      )}
      {r.answer && (
        <div className="t-box" style={{ padding: "10px 14px", whiteSpace: "pre-wrap", fontSize: 15.5, lineHeight: 1.55 }}>
          {r.answer}
        </div>
      )}
      {r.error && <div className="t-banner t-banner--down">{r.error}</div>}
    </div>
  );
}

const DAY = 86400e3;
const ANSWERED = new Set(["success", "completed"]);
const FAILED = new Set(["failed", "error"]);
const statusWord = (s: string) => (ANSWERED.has(s) ? "done" : FAILED.has(s) ? "failed" : s === "cancelled" ? "cancelled" : "in progress");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

// intents at a glance: what was asked in the last 24 hours and how it ended, and whether the agents are there to
// answer and act (the agents snapshot the sidebar already reads, so nothing more is fetched)
function IntentConsole({ list, failed }: { list: Recent[] | null; failed: boolean }) {
  const q = useAgents();
  const { site } = useSite();
  const now = Date.now();
  const known = list !== null;
  const stale = failed && known;
  const recent = list ?? [];
  const at = (x: Recent) => (x.started ? x.started * 1000 : null);
  const day = recent.filter((x) => {
    const t = at(x);
    return t !== null && now - t < DAY;
  });
  const answered = recent.filter((x) => ANSWERED.has(String(x.status))).length;
  const failedN = recent.filter((x) => FAILED.has(String(x.status))).length;
  const cancelled = recent.filter((x) => x.status === "cancelled").length;
  const running = recent.filter((x) => !DONE.has(String(x.status))).length;
  const latest = Math.max(0, ...recent.map((x) => at(x) ?? 0));
  const A = q.data;
  const agents = A ? A.agents.filter((a) => a.domain === "master" || onSite(a.target, site)) : [];
  const reporting = agents.filter((a) => a.state !== "unreachable").length;
  // the change list's last answer is last known; one that never came is not known (no count, never 0), as the sidebar
  // and the Changes page read it
  const unread = A?.changesUnread;
  const waiting = A && (!unread || unread.since) ? A.changes.filter((c) => c.status === "awaiting-approval" && onSite(c.target, site)).length : null;
  // the coordinating agent reads every intent
  const master = agents.find((a) => a.domain === "master");
  const title = !known
    ? failed
      ? "Intents cannot be read from TOSSI Agents"
      : "Reading intents…"
    : recent.length === 0
      ? "No intents yet"
      : running
        ? `${running} ${running === 1 ? "intent" : "intents"} in progress`
        : `${day.length} ${day.length === 1 ? "intent" : "intents"} in the last 24 hours`;
  const counters: ConCounter[] = [
    { key: "day", label: "intents in 24 h", value: known ? day.length : null, stale },
    { key: "run", label: "in progress", value: known ? running : null, stale },
    { key: "ok", label: "answered or done", value: known ? answered : null, stale },
    { key: "failed", label: "failed", value: known ? failedN : null, tone: failedN ? "danger" : "none", stale },
    {
      key: "agents",
      label: site === ALL_SITES ? "agents reporting" : `agents reporting on ${site}`,
      value: A ? reporting : null,
      of: A ? agents.length : null,
      tone: A && agents.length ? (reporting === 0 ? "danger" : reporting < agents.length ? "warn" : "none") : "none",
      stale: !!A && q.status !== "success",
      href: "/agents",
    },
    {
      key: "wait",
      label: site === ALL_SITES ? "changes waiting for approval" : `changes waiting for approval on ${site}`,
      value: waiting,
      tone: waiting ? "attn" : "none",
      stale: !!A && (q.status !== "success" || !!unread),
      href: "/changes",
      title: unread ? `TOSSI Agents' change list is not read now (${unread.why})${unread.since ? "" : ": what waits is not known"}` : undefined,
    },
  ];
  return (
    <Console
      label="Intents at a glance"
      title={title}
      sub={master?.state === "unreachable" ? "The coordinating agent is not reporting: a new intent waits until it is back." : undefined}
      side={failed ? "TOSSI Agents not answering" : latest ? `Last asked ${ago(new Date(latest).toISOString())}` : undefined}
      counters={counters}
    >
      <ConBars title="Intents, last 24 hours" a={buckets(recent.map(at))} aName="intents" />
      <ConShare
        title="Where they stand"
        unit="intents"
        parts={[
          { key: "ok", label: "answered or done", value: answered, tone: "ok" },
          { key: "run", label: "in progress", value: running, tone: "info" },
          { key: "failed", label: "failed", value: failedN, tone: "danger" },
          { key: "cancelled", label: "cancelled", value: cancelled, tone: "idle" },
        ]}
      />
    </Console>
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
      <IntentConsole list={recent.data ?? null} failed={recent.isError} />

      <div className="t-mainside">
        <div className="t-stack">
          <Card bar="sea">
            <CardHead title="New intent" />
            <div className="t-card__body" style={{ display: "grid", gap: 12 }}>
              <textarea
                className="t-input"
                aria-label="Your intent"
                rows={3}
                placeholder="e.g. Add a new subscriber"
                value={text}
                onChange={(e) => setText(e.target.value)}
                style={{ resize: "vertical", minHeight: 96 }}
              />
              {!isAdmin && <div className="t-faint" style={{ fontSize: 14.5 }}>Only an admin can send an intent. You can follow every intent and its result here.</div>}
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
          </Card>

          {(rid || eid) && (
            <Card bar="navy">
              <CardHead title="This intent" meta={rd?.intent || undefined} />
              <div className="t-card__body" style={{ display: "grid", gap: 12 }}>
                {rid && !rd && !reading.isError && <span className="t-muted">Sent. TOSSI Agents are reading it against the live network…</span>}
                {reading.isError && <div className="t-banner t-banner--down">The reading could not be followed from TOSSI Agents.</div>}
                {rd && ["understanding", "confirmed", "planning", "running"].includes(rd.status) && !runId && (
                  <span className="t-muted">{rd.phase ? `${rd.phase[0].toUpperCase()}${rd.phase.slice(1)}…` : "Reading it…"}</span>
                )}
                {rd?.reading?.reading && (
                  <div className="t-box" style={{ padding: "10px 14px", display: "grid", gap: 6 }}>
                    <span className="t-faint" style={{ fontSize: 13 }}>How TOSSI Agents read it{rd.reading.kind ? ` · ${rd.reading.kind}` : ""}</span>
                    <span style={{ fontSize: 15.5 }}>{rd.reading.reading}</span>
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
                      The agents plan and run it. Anything that may interrupt service asks you first on Changes.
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
                    <Link href={`/changes?id=${encodeURIComponent(rd.plan_id)}`}>Answer it on Changes</Link>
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
                      it does not run: nothing was changed. <Link href={`/changes?id=${encodeURIComponent(chg.id)}`}>See it on Changes</Link>. To make the change now, send
                      it again.
                    </span>
                  </div>
                )}
                {chg?.status === "paused" && (
                  <div className="t-banner t-banner--warn">
                    <Icon.alert size={17} />
                    <span>
                      Its executor paused it part-way: it waits for an admin to resume it, or to cancel it and roll back what it applied.{" "}
                      <Link href={`/changes?id=${encodeURIComponent(chg.id)}`}>Decide on Changes</Link>.
                    </span>
                  </div>
                )}
                {chg && (chg.status === "running" || chg.status === "paused") && execQuiet && (
                  <div className="t-banner t-banner--warn">
                    <Icon.alert size={17} />
                    <span>
                      The {chg.executor}, which applies it, is not reporting: the change does not move until that agent is back.{" "}
                      <Link href={`/changes?id=${encodeURIComponent(chg.id)}`}>See it on Changes</Link>.
                    </span>
                  </div>
                )}
                {rd?.status === "failed" && !rd.change_state && <div className="t-banner t-banner--down">{rd.error || "TOSSI Agents could not read it."}</div>}
                {rd?.status === "cancelled" && <span className="t-muted">Cancelled. Nothing was changed.</span>}
                {runId && <RunView eid={runId} />}
              </div>
            </Card>
          )}

          <Card bar="teal">
            <CardHead title="Your intents" meta={recent.data ? `${recent.data.length}` : undefined} />
            {recent.isError ? (
              <div className="t-card__body">
                <div className="t-banner t-banner--down">TOSSI Agents not answering: your intents cannot be read.</div>
              </div>
            ) : recent.isPending ? (
              <div className="t-card__body t-muted" role="status">
                Reading your intents from TOSSI Agents…
              </div>
            ) : !recent.data || recent.data.length === 0 ? (
              <Empty icon="ask" title="No intents yet">Your questions and changes, and their results, are listed here.</Empty>
            ) : (
              <div className="t-card__body" style={{ display: "grid", gap: 6 }}>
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
                      {[x.status ? statusWord(x.status) : "", x.started ? ago(new Date(x.started * 1000).toISOString()) : ""].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>

        <Card bar="rose">
          <CardHead title="What you can do" />
          <div className="t-card__body" style={{ display: "grid", gap: 14 }}>
            <div className="t-box">
              <div className="t-item__title">Ask</div>
              <div className="t-item__text" style={{ marginTop: 2 }}>
                Question the health, state or performance of the network, such as &ldquo;Why does a UE have no data session?&rdquo; Nothing is changed.
              </div>
            </div>
            <div className="t-box">
              <div className="t-item__title">Change</div>
              <div className="t-item__text" style={{ marginTop: 2 }}>
                Request a configuration change, such as &ldquo;Point the CU at the AMF&rdquo;. The agents read back exactly what they will change, and change nothing else.
              </div>
            </div>
            <div className="t-box">
              <div className="t-item__title">What happens next</div>
              <ol className="t-intent-steps">
                <li>TOSSI Agents read it against the live network and ask about anything unclear.</li>
                <li>
                  You confirm the read-back. A change with no interruption then runs; one that may interrupt service, or leaves a risk for you to accept, asks you again on{" "}
                  <Link href="/changes">Changes</Link>, with its impact.
                </li>
                <li>It is checked after it applies, and rolled back if the checks fail. Each step shows here and on Changes.</li>
              </ol>
            </div>
          </div>
        </Card>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
