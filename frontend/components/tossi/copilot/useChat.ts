// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// One copilot conversation as the panel and the Copilot page both hold it: open a kept one (an answer still running is
// followed again), start a new one, ask, follow the answer while it runs, confirm or dismiss a fix, say whether an
// answer helped. The NMS keeps all of it (backend copilot_history.go); this only follows it on screen.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyProposal, dismissProposal, fromServer, getConversation, history, newSession, readTurn, sendFeedback, startTurn, stopTurn,
  type Conversation, type Message, type PageContext, type Proposal,
} from "@/utils/copilot";

const POLL_MS = 1000;
const TURN_LIMIT_MS = 6 * 60_000;
const uid = () => Math.random().toString(36).slice(2, 10);

export type Chat = ReturnType<typeof useCopilotChat>;

export function useCopilotChat({ who, page, onChange }: { who: string; page: () => PageContext; onChange?: () => void }) {
  const [session, setSession] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [conv, setConv] = useState<Conversation | null>(null);
  // the conversation is the caller's (they may add to it), or another user's (an admin reads it)
  const [mine, setMine] = useState(true);
  // kept by the NMS (true), not (false: no database there), or not known yet (null)
  const [kept, setKept] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [auto, setAuto] = useState(true);
  const [turn, setTurn] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const live = useRef({ session, messages, auto });
  live.current = { session, messages, auto };
  const following = useRef<string | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  const patch = useCallback((id: string, f: (m: Message) => Message) => setMessages((ms) => ms.map((m) => (m.id === id ? f(m) : m))), []);

  useEffect(() => {
    if (!turn) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [turn]);

  // an answer read from TOSSI Agents while it runs (the NMS keeps it whether or not this follows it)
  const follow = useCallback(async (aid: string, tid: string) => {
    following.current = tid;
    setTurn(tid);
    setNow(Date.now());
    const started = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (following.current !== tid) return; // another conversation was opened
      try {
        const v = await readTurn(tid);
        if (!v.ok) {
          patch(aid, (m) => ({ ...m, state: "failed", failed: { code: v.code, error: v.error || "TOSSI Agents did not answer" } }));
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
      changed.current?.();
    }
  }, [patch]);

  /** a kept conversation opened (its running answer followed again); `quiet`: read again in place, nothing reset */
  const open = useCallback(async (id: string, quiet = false) => {
    if (!quiet) {
      following.current = null;
      setTurn(null);
      setSession(id);
      setLoading(true);
    }
    try {
      const r = await getConversation(id);
      if (r.ok && r.conversation) {
        setConv(r.conversation);
        setMine(!!r.mine);
        setKept(true);
        if (quiet && following.current) return; // its answer is being followed: what is on screen is newer
        const ms = (r.messages ?? []).map(fromServer);
        setMessages(ms);
        const last = ms.at(-1);
        if (!quiet && r.mine && last?.role === "assistant" && last.state === "running" && last.turn) follow(last.id, last.turn);
        return;
      }
      if (quiet) return;
      setConv(null);
      setMine(true);
      setMessages([]);
      setKept(r.code === "not-kept" ? false : r.code === "none" ? true : null);
    } catch {
      if (!quiet) {
        setConv(null);
        setMessages([]);
        setKept(null);
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [follow]);

  /** a new conversation: nothing asked yet */
  const startNew = useCallback((id = newSession()) => {
    following.current = null;
    setTurn(null);
    setSession(id);
    setConv(null);
    setMine(true);
    setMessages([]);
  }, []);

  /** what was there before (an earlier NMS kept it in the browser and this NMS does not keep it) */
  const show = useCallback((id: string, ms: Message[], isKept: boolean | null) => {
    setSession(id);
    setMessages(ms);
    setKept(isKept);
  }, []);

  const ask = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message || following.current || !live.current.session) return;
    const s = live.current;
    const pg = page();
    const uMsg: Message = { id: uid(), role: "user", text: message, at: Date.now(), page: pg.title || pg.path, path: pg.path };
    const aMsg: Message = { id: uid(), role: "assistant", text: "", at: Date.now(), state: "running" };
    setMessages((ms) => [...ms, uMsg, aMsg]);
    setTurn("starting");
    following.current = "starting";
    setNow(Date.now());
    let aid = aMsg.id;
    const end = () => {
      following.current = null;
      setTurn(null);
      changed.current?.();
    };
    try {
      const r = await startTurn({ message, history: history(s.messages), page: pg, session: s.session, auto: s.auto });
      if (typeof r.kept === "boolean") setKept(r.kept);
      // the ids the NMS keeps them under: what is done with the answer later is kept on it
      if (r.messages) {
        const ids = r.messages;
        aid = ids.answer;
        setMessages((ms) => ms.map((m) => (m.id === uMsg.id ? { ...m, id: ids.question } : m.id === aMsg.id ? { ...m, id: ids.answer } : m)));
      }
      if (r.session && r.session !== s.session) setSession(r.session);
      changed.current?.();
      if (!r.ok) {
        patch(aid, (m) => ({ ...m, state: "failed", failed: { code: r.code, error: r.error || "the copilot could not start" } }));
        return end();
      }
      if (r.view) {
        patch(aid, (m) => ({ ...m, view: r.view, state: "done", text: r.view!.answer }));
        return end();
      }
      patch(aid, (m) => ({ ...m, turn: r.turn }));
      await follow(aid, r.turn!);
    } catch (e) {
      patch(aid, (m) => ({ ...m, state: "failed", failed: { error: e instanceof Error ? e.message : String(e) } }));
      end();
    }
  }, [follow, page, patch]);

  const confirm = useCallback(async (msg: Message, p: Proposal) => {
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
    changed.current?.();
    // the copilot looks again: did it work, and is there more to do
    if (res.ok) await ask(`I confirmed: ${p.label}. Check that it worked, and fix what is left.`);
  }, [ask, patch, who]);

  const dismiss = useCallback((msg: Message, p: Proposal) => {
    patch(msg.id, (m) => ({ ...m, decided: { ...(m.decided || {}), [p.id]: { dismissed: true, by: who, at: Date.now() } } }));
    dismissProposal(live.current.session, msg.id, p.id).catch(() => {});
  }, [patch, who]);

  const rate = useCallback((msg: Message, up: boolean | null) => {
    patch(msg.id, (m) => ({ ...m, feedback: up === null ? null : { up, by: who, at: Date.now() } }));
    sendFeedback(live.current.session, msg.id, up).catch(() => {});
  }, [patch, who]);

  const stop = useCallback(() => {
    if (turn && turn !== "starting") stopTurn(turn).catch(() => {});
  }, [turn]);

  const elapsed = turn && turn !== "starting" ? Math.max(0, Math.round((now - (messages.at(-1)?.at ?? now)) / 1000)) : 0;
  return { session, messages, conv, mine, kept, loading, auto, setAuto, turn, applying, elapsed, open, startNew, show, ask, confirm, dismiss, rate, stop };
}
