// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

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
  byDay, dropLegacy, failedDeploy, importConversation, legacy, listConversations, loadCurrent, pageContext, saveCurrent, suggestions,
  type Conversation,
} from "@/utils/copilot";
import { CopilotBot } from "./parts";
import { Composer, Thread, type ComposerHandle } from "./ChatThread";
import { useCopilotChat } from "./useChat";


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
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // the failure already handed to the copilot: not offered again (the page may still say it while the retry starts)
  const [handled, setHandled] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const input = useRef<ComposerHandle | null>(null);
  const where = useRef({ path, title });
  where.current = { path, title };
  const page = useCallback(() => pageContext(where.current.path, where.current.title), []);
  const chat = useCopilotChat({ who, page });
  const { session, auto, messages, turn, kept, open: openConv, startNew, show, setAuto } = chat;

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
          show(old.session, old.messages, false);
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
  }, [who, openConv, show, setAuto]);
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
    if (open && tab === "chat") setTimeout(() => input.current?.focus(), 30);
  }, [open, tab]);
  const takeOver = () => {
    setOpen(true);
    setTab("chat");
    if (failed && !turn && failed !== handled) fix(failed);
  };
  const fix = (line: string) => {
    setHandled(line);
    chat.ask(`A deploy failed. The page says: "${line.replace(/[.\s]+$/, "")}". Find out why and fix it.`);
  };
  const alert = failed && failed !== handled ? failed : null;
  const empty = ready && messages.length === 0;
  // TOSSI Agents > Copilot is the copilot itself, full size: no pill or panel over it
  if (path === "/agents/copilot") return null;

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
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" disabled={!!turn} onClick={() => { startNew(); setTab("chat"); }} title="Start a new conversation">
              New
            </button>
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => setOpen(false)} aria-label="Close (Esc)">
              <Icon.x size={16} />
            </button>
          </header>

          {tab === "history" ? (
            <div className="t-cop-body">
              <PanelHistory owner={who} current={session} onOpen={(id) => { setTab("chat"); openConv(id); }} />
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
                        <button key={q} type="button" onClick={() => chat.ask(q)}>
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <Thread chat={chat} admin={admin} />
                <div ref={endRef} />
              </div>
              <Composer ref={input} chat={chat} admin={admin} />
            </>
          )}
        </aside>
      )}
    </div>
  );
}
