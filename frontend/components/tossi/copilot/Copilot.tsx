"use client";

// TOSSI Copilot: the "TOSSI Copilot" pill on every page and its panel (operator 2026-12-06). Each question goes with what the
// page shows (utils/copilot.ts) to the NMS, which relays it to TOSSI Agents: the copilot there reads the deploy agents and
// its own incidents, retries a deploy that failed by itself for an admin who leaves that on, and proposes every other
// fix for an admin to confirm here. Its steps show as they happen. A failed deploy on the page turns the pill into an
// offer to take over.
// The conversations are kept by the NMS (operator 2026-12-08): History lists the user's own, opens one and continues
// it; TOSSI Agents > Copilot has every conversation in full. The browser keeps only which one is open.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/utils/auth";
import { Icon } from "@/components/tossi/Icon";
import { ago } from "@/components/tossi/ui";
import {
  applyProposal,
  byDay,
  dismissProposal,
  dropLegacy,
  failedDeploy,
  fromServer,
  getConversation,
  history,
  importConversation,
  legacy,
  listConversations,
  loadCurrent,
  newSession,
  pageContext,
  readTurn,
  saveCurrent,
  sendFeedback,
  startTurn,
  stopTurn,
  suggestions,
  type Conversation,
  type Message,
  type Proposal,
} from "@/utils/copilot";
import { CopilotBot, CopyButton, FeedbackButtons, ProposalCard, StepRow, Words } from "./parts";

const POLL_MS = 1000;
const TURN_LIMIT_MS = 6 * 60_000;
const uid = () => Math.random().toString(36).slice(2, 10);

/** another page asks the panel to open a conversation (the Copilot page's Continue) */
export const OPEN_EVENT = "tossi-copilot-open";
export const openInCopilot = (session: string) => window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { session } }));

/** the user's own conversations in the panel: search, by day, the pinned first; one opens in the panel */
function PanelHistory({ owner, current, onOpen }: { owner: string; current: string; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ pinned: Conversation[]; items: Conversation[]; next: { before: number; before_id: string } | null } | null>(null);
  const [err, setErr] = useState("");
  const [more, setMore] = useState(false);
  useEffect(() => {
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const r = await listConversations({ owner, q: q.trim() || undefined, limit: 25 });
        if (gone) return;
        if (!r.ok) return setErr(r.error || "The conversations could not be read");
        setErr("");
        setRows({ pinned: r.pinned ?? [], items: r.items ?? [], next: r.next ?? null });
      } catch (e) {
        if (!gone) setErr(e instanceof Error ? e.message : String(e));
      }
    }, q ? 250 : 0);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [owner, q]);
  const loadMore = async () => {
    if (!rows?.next) return;
    setMore(true);
    try {
      const r = await listConversations({ owner, q: q.trim() || undefined, limit: 25, ...rows.next });
      if (r.ok) setRows({ ...rows, items: [...rows.items, ...(r.items ?? [])], next: r.next ?? null });
    } finally {
      setMore(false);
    }
  };
  const row = (c: Conversation) => (
    <li key={c.id}>
      <button type="button" className={`t-cop-hist__row${c.id === current ? " is-on" : ""}`} onClick={() => onOpen(c.id)}>
        <span className="t-cop-hist__title">{c.title}</span>
        <span className="t-cop-hist__meta">
          {c.running ? "Working now" : ago(new Date(c.updated).toISOString())}
          {`, ${c.questions} ${c.questions === 1 ? "question" : "questions"}`}
          {c.changes ? `, ${c.changes} ${c.changes === 1 ? "change" : "changes"}` : ""}
        </span>
      </button>
    </li>
  );
  const groups = rows ? byDay(rows.items) : [];
  return (
    <div className="t-cop-hist">
      <div className="t-cop-hist__bar">
        <input type="search" className="t-cop-hist__search" placeholder="Search your conversations" value={q} onChange={(e) => setQ(e.target.value)}
          aria-label="Search your conversations" />
      </div>
      {err && <div className="t-cop-fail">{err}</div>}
      {!rows && !err && (
        <div className="t-cop-wait">
          <Icon.spinner size={14} /> Reading your conversations
        </div>
      )}
      {rows && !rows.pinned.length && !rows.items.length && (
        <div className="t-cop-hist__none">{q ? "No conversation of yours has these words." : "No conversations yet. Ask anything to start one."}</div>
      )}
      {rows && rows.pinned.length > 0 && (
        <section>
          <h3 className="t-cop-hist__day">Pinned</h3>
          <ul className="t-cop-hist__list">{rows.pinned.map(row)}</ul>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.label}>
          <h3 className="t-cop-hist__day">{g.label}</h3>
          <ul className="t-cop-hist__list">{g.items.map(row)}</ul>
        </section>
      ))}
      {rows?.next && (
        <button type="button" className="t-btn t-btn--ghost t-btn--sm t-cop-hist__more" disabled={more} onClick={loadMore}>
          {more ? "Reading" : "Show earlier conversations"}
        </button>
      )}
      <Link href="/agents/copilot" className="t-cop-hist__all">
        Every conversation, in full, on TOSSI Agents, Copilot
      </Link>
    </div>
  );
}

export default function Copilot({ title }: { title: string }) {
  const path = usePathname() || "/";
  const { user } = useAuth();
  const who = user?.username || "operator";
  const admin = user?.role === 1;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"chat" | "history">("chat");
  const [session, setSession] = useState("");
  const [auto, setAuto] = useState(true);
  const [messages, setMessages] = useState<Message[]>([]);
  // the conversation is kept by the NMS (true), not (false: its database is not there), or not known yet (null)
  const [kept, setKept] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const [draft, setDraft] = useState("");
  const [turn, setTurn] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // the failure already handed to the copilot: not offered again (the page may still say it while the retry starts)
  const [handled, setHandled] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const live = useRef({ session, messages, auto });
  live.current = { session, messages, auto };
  const following = useRef<string | null>(null);

  const patch = useCallback((id: string, f: (m: Message) => Message) => setMessages((ms) => ms.map((m) => (m.id === id ? f(m) : m))), []);

  // an answer read from TOSSI Agents while it runs (the NMS keeps it whether or not this follows it)
  const follow = useCallback(async (aid: string, tid: string) => {
    following.current = tid;
    setTurn(tid);
    const started = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (following.current !== tid) return; // another conversation was opened
      try {
        const v = await readTurn(tid);
        if (!v.ok) {
          patch(aid, (m) => ({ ...m, failed: { code: v.code, error: v.error || "TOSSI Agents did not answer" } }));
          break;
        }
        patch(aid, (m) => ({ ...m, view: v, state: v.state, text: v.state === "running" ? "" : v.answer || v.error || "" }));
        if (v.state !== "running") {
          if (v.state === "failed") patch(aid, (m) => ({ ...m, failed: { error: v.error || "the copilot stopped" } }));
          break;
        }
      } catch {
        /* one read lost: the next one tries again */
      }
      if (Date.now() - started > TURN_LIMIT_MS) {
        patch(aid, (m) => ({ ...m, failed: { error: "No answer within 6 minutes. The work may still finish: open this conversation again later, or ask again." } }));
        break;
      }
    }
    if (following.current === tid) {
      following.current = null;
      setTurn(null);
    }
  }, [patch]);

  // a conversation opened: read from the NMS (an answer still running there is followed again)
  const openConv = useCallback(async (id: string) => {
    following.current = null;
    setTurn(null);
    setSession(id);
    setTab("chat");
    try {
      const r = await getConversation(id);
      if (r.ok && r.conversation) {
        const ms = (r.messages ?? []).map(fromServer);
        setMessages(ms);
        setKept(true);
        const last = ms.at(-1);
        if (r.mine && last?.role === "assistant" && last.state === "running" && last.turn) follow(last.id, last.turn);
        return;
      }
      setMessages([]);
      setKept(r.code === "not-kept" ? false : r.code === "none" ? true : null);
    } catch {
      setMessages([]);
      setKept(null);
    }
  }, [follow]);

  // on sign-in: the conversation an earlier NMS kept in this browser is brought in once, then the open one is read
  useEffect(() => {
    let gone = false;
    (async () => {
      const cur = loadCurrent(who);
      setAuto(cur.auto);
      let id = cur.session;
      const old = legacy(who);
      if (old) {
        const r = await importConversation(old.session, old.messages).catch(() => null);
        if (r?.ok) {
          dropLegacy(who);
          id = old.session;
        } else if (r && !gone) {
          // not kept on this NMS: the earlier conversation stays in view, as before
          setSession(old.session);
          setMessages(old.messages);
          setKept(false);
          setReady(true);
          return;
        }
      }
      if (!gone) await openConv(id);
      if (!gone) setReady(true);
    })();
    return () => {
      gone = true;
    };
  }, [who, openConv]);
  useEffect(() => {
    if (session) saveCurrent(who, { session, auto });
  }, [who, session, auto]);

  // a deploy that failed on the page in front of the operator: the pill offers to take over (looked at every few seconds)
  useEffect(() => {
    const look = () => setFailed(failedDeploy(path));
    look();
    const t = setInterval(look, 4000);
    return () => clearInterval(t);
  }, [path]);
  useEffect(() => {
    if (!turn) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [turn]);
  // new content scrolls into view when the reader is at the end already (not while they read back)
  useEffect(() => {
    const b = bodyRef.current;
    if (!open || !b) return;
    if (b.scrollHeight - b.scrollTop - b.clientHeight < 160) endRef.current?.scrollIntoView({ block: "end" });
  }, [open, messages, turn]);
  useEffect(() => {
    if (open && tab === "chat") setTimeout(() => endRef.current?.scrollIntoView({ block: "end" }), 30);
  }, [open, tab, session]);
  // Ctrl+/ opens and closes it from anywhere; Esc closes it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape" && open && !document.querySelector("[role=dialog]")) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    if (open && tab === "chat") setTimeout(() => inputRef.current?.focus(), 30);
  }, [open, tab]);
  // the Copilot page's Continue: this panel opens on that conversation
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ session: string }>).detail?.session;
      if (!id) return;
      setOpen(true);
      openConv(id);
    };
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [openConv]);

  const startNew = () => {
    following.current = null;
    setTurn(null);
    setSession(newSession());
    setMessages([]);
    setTab("chat");
  };

  const ask = async (text: string) => {
    const message = text.trim();
    if (!message || turn) return;
    const s = live.current;
    const page = pageContext(path, title);
    const uMsg: Message = { id: uid(), role: "user", text: message, at: Date.now(), page: title || path, path };
    const aMsg: Message = { id: uid(), role: "assistant", text: "", at: Date.now(), state: "running" };
    const before = s.messages;
    setMessages((ms) => [...ms, uMsg, aMsg]);
    setDraft("");
    setTurn("starting");
    setNow(Date.now());
    let aid = aMsg.id;
    try {
      const r = await startTurn({ message, history: history(before), page, session: s.session, auto: s.auto });
      if (typeof r.kept === "boolean") setKept(r.kept);
      // the ids the NMS keeps them under: what is done with the answer later is kept on it
      if (r.messages) {
        const ids = r.messages;
        aid = ids.answer;
        setMessages((ms) => ms.map((m) => (m.id === uMsg.id ? { ...m, id: ids.question } : m.id === aMsg.id ? { ...m, id: ids.answer } : m)));
      }
      if (r.session && r.session !== s.session) setSession(r.session);
      if (!r.ok) {
        patch(aid, (m) => ({ ...m, state: "failed", failed: { code: r.code, error: r.error || "the copilot could not start" } }));
        setTurn(null);
        return;
      }
      if (r.view) {
        patch(aid, (m) => ({ ...m, view: r.view, state: "done", text: r.view!.answer }));
        setTurn(null);
        return;
      }
      patch(aid, (m) => ({ ...m, turn: r.turn }));
      await follow(aid, r.turn!);
    } catch (e) {
      patch(aid, (m) => ({ ...m, state: "failed", failed: { error: e instanceof Error ? e.message : String(e) } }));
      setTurn(null);
    }
  };

  const confirm = async (msg: Message, p: Proposal) => {
    setApplying(p.id);
    let res: { ok: boolean; text: string };
    try {
      const r = await applyProposal(live.current.session, msg.id, p);
      res = r.ok ? { ok: true, text: r.done || "" } : { ok: false, text: r.error || "it did not go through" };
    } catch (e) {
      res = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    patch(msg.id, (m) => ({ ...m, decided: { ...(m.decided || {}), [p.id]: { ...res, by: who, at: Date.now() } } }));
    setApplying(null);
    // the copilot looks again: did it work, and is there more to do
    if (res.ok) await ask(`I confirmed: ${p.label}. Check that it worked, and fix what is left.`);
  };
  const dismiss = (msg: Message, p: Proposal) => {
    patch(msg.id, (m) => ({ ...m, decided: { ...(m.decided || {}), [p.id]: { dismissed: true, by: who, at: Date.now() } } }));
    if (kept) dismissProposal(live.current.session, msg.id, p.id).catch(() => {});
  };
  const rate = (msg: Message, up: boolean | null) => {
    patch(msg.id, (m) => ({ ...m, feedback: up === null ? null : { up, by: who, at: Date.now() } }));
    sendFeedback(live.current.session, msg.id, up).catch(() => {});
  };

  const takeOver = () => {
    setOpen(true);
    setTab("chat");
    if (failed && !turn && failed !== handled) fix(failed);
  };
  const fix = (line: string) => {
    setHandled(line);
    ask(`A deploy failed. The page says: "${line.replace(/[.\s]+$/, "")}". Find out why and fix it.`);
  };
  const alert = failed && failed !== handled ? failed : null;

  const elapsed = turn && turn !== "starting" ? Math.max(0, Math.round((now - (messages.at(-1)?.at ?? now)) / 1000)) : 0;
  const empty = ready && messages.length === 0;

  return (
    <div className="t-cop" data-copilot-skip>
      {!open && (
        <button type="button" className={`t-cop-pill${alert ? " is-alert" : ""}`} onClick={alert ? takeOver : () => setOpen(true)}
          aria-keyshortcuts="Control+/" title="TOSSI Copilot (Ctrl+/)">
          <CopilotBot size={28} />
          <span>{alert ? "Deploy failed: let TOSSI fix it" : "TOSSI Copilot"}</span>
          {turn && <span className="t-cop-pill__busy" aria-label="working" />}
        </button>
      )}
      {open && (
        <aside className="t-cop-panel" aria-label="TOSSI Copilot">
          <header className="t-cop-head">
            <CopilotBot size={32} />
            <div className="t-cop-head__text">
              <b>TOSSI Copilot</b>
              <span title="What the copilot reads with your question">{tab === "history" ? "Your conversations" : `Sees: ${title || path}`}</span>
            </div>
            {kept !== false && (
              <button type="button" className={`t-btn t-btn--ghost t-btn--sm${tab === "history" ? " is-on" : ""}`} aria-pressed={tab === "history"}
                onClick={() => setTab(tab === "history" ? "chat" : "history")} title="Your earlier conversations">
                <Icon.clock size={15} /> History
              </button>
            )}
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" disabled={!!turn} onClick={startNew} title="Start a new conversation">
              New
            </button>
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => setOpen(false)} aria-label="Close (Esc)">
              <Icon.x size={16} />
            </button>
          </header>

          {tab === "history" ? (
            <div className="t-cop-body">
              <PanelHistory owner={who} current={session} onOpen={openConv} />
            </div>
          ) : (
            <>
              <div className="t-cop-body" aria-live="polite" ref={bodyRef}>
                {alert && !turn && (
                  <div className="t-cop-alert">
                    <div>
                      <b>A deploy failed on this page.</b>
                      <span>{alert}</span>
                    </div>
                    <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={() => fix(alert)}>
                      Find out and fix
                    </button>
                  </div>
                )}
                {empty && (
                  <div className="t-cop-empty">
                    <b>Ask about anything on this page</b>
                    <p>The copilot reads this page, the deploy agents and TOSSI Agents. It can find out why a deploy failed and fix it.</p>
                    <div className="t-cop-sugg">
                      {suggestions(path, alert).map((q) => (
                        <button key={q} type="button" onClick={() => ask(q)}>
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="t-cop-q">
                      {m.page && <span className="t-cop-q__page">on {m.page}</span>}
                      {m.text}
                    </div>
                  ) : (
                    <div key={m.id} className="t-cop-a">
                      {(m.view?.steps.length ?? 0) > 0 && (
                        <ul className="t-cop-steps">
                          {m.view!.steps.map((s, i) => (
                            <StepRow key={i} s={s} />
                          ))}
                        </ul>
                      )}
                      {m.failed ? (
                        <div className="t-cop-fail">
                          {m.failed.error}
                          {m.failed.code === "agents-down" && <span> Check TOSSI Agents on Agents, Control.</span>}
                        </div>
                      ) : m.text ? (
                        <Words text={m.text} />
                      ) : (
                        <div className="t-cop-wait">
                          <Icon.spinner size={14} /> {m.view?.steps.length ? "Working" : "Reading the page"}
                          {elapsed && m.turn === turn ? `, ${elapsed} s` : ""}
                          {m.turn && turn === m.turn && (
                            <button type="button" className="t-cop-link" onClick={() => stopTurn(m.turn!).catch(() => {})}>
                              Stop
                            </button>
                          )}
                        </div>
                      )}
                      {(m.view?.proposals ?? []).map((p) => (
                        <ProposalCard key={p.id} p={p} admin={admin} busy={applying === p.id} decided={m.decided?.[p.id]}
                          onConfirm={() => confirm(m, p)} onDismiss={() => dismiss(m, p)} />
                      ))}
                      {m.text && !m.failed && m.state !== "running" && (
                        <div className="t-cop-a__acts">
                          <CopyButton text={m.text} />
                          {kept && <FeedbackButtons value={m.feedback} onSet={(up) => rate(m, up)} />}
                        </div>
                      )}
                    </div>
                  ),
                )}
                <div ref={endRef} />
              </div>

              <footer className="t-cop-foot">
                <div className="t-cop-input">
                  <textarea ref={inputRef} rows={2} value={draft} placeholder={turn ? "Working on it" : "Ask, or say what to fix"}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        ask(draft);
                      }
                    }} />
                  <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!draft.trim() || !!turn} onClick={() => ask(draft)} aria-label="Send">
                    <Icon.send size={16} />
                  </button>
                </div>
                {kept === false && <div className="t-cop-unkept">Not saved: this NMS has no database for conversations. This one is lost when you leave or reload the page.</div>}
                {admin && (
                  <label className="t-cop-auto" title="Only a retry of a deploy that has failed, once per conversation. Every other change waits for you.">
                    <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                    Retry a failed deploy without asking
                  </label>
                )}
              </footer>
            </>
          )}
        </aside>
      )}
    </div>
  );
}
