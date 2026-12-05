// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A small "ask about this domain" chat (core, SMO, Near-RT RIC, O1 pages): questions and answers from the domain's own
// status, the core deploy agent's record and the NMS guide (POST /api/assist). The conversation is kept in this browser
// (a refresh keeps it) and its last turns go with each question, so "it" and "that" mean what was said before. It can
// also PROPOSE a change from a fixed list (bitrate, TAC, image, MCX, agents, a sensing test): shown with what it will
// do, run only when an admin confirms (POST /api/assist/apply).
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/utils/auth";

type Proposal = { name: string; args: Record<string, unknown>; summary: string };
type Turn = { role: "user" | "assistant"; content: string; failed?: boolean };

const KEEP = 40; // turns kept in this browser
const SEND = 8; // turns sent with a question

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

function load(key: string): Turn[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(key) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function save(key: string, turns: Turn[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(turns.slice(-KEEP)));
  } catch {
    /* storage off (a private window): the chat still works, it is only not kept */
  }
}

export function AssistBox({ domain, label }: { domain: "core" | "ran" | "smo" | "ric" | "o1"; label: string }) {
  const key = `tossi-assist-${domain}`;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(0);
  const [chat, setChat] = useState<Turn[]>([]);
  const [prop, setProp] = useState<Proposal | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const stop = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const admin = useAuth().user?.role === 1;

  useEffect(() => {
    setChat(load(key));
  }, [key]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);
  // braces: an effect returns only a cleanup function or nothing; newer Chrome returns a Promise from scrollIntoView,
  // which React then called as the cleanup ("u is not a function", the page stopped: operator 2026-12-05)
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat, busy]);

  const put = (turns: Turn[]) => {
    setChat(turns);
    save(key, turns);
  };

  const apply = async () => {
    if (!prop) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await fetch("/api/assist/apply", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ name: prop.name, args: prop.args }), signal: AbortSignal.timeout(90000) });
      const j = await r.json();
      setResult(j.ok ? { ok: true, text: j.done || "Done." } : { ok: false, text: j.error || `answered ${r.status}` });
      if (j.ok) setProp(null);
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };

  const ask = async () => {
    const question = q.trim();
    if (!question) return;
    const before = chat;
    const history = before.filter((t) => !t.failed).slice(-SEND).map(({ role, content }) => ({ role, content }));
    const asked = [...before, { role: "user" as const, content: question }];
    put(asked);
    setQ("");
    setBusy(true);
    setSince(Date.now());
    setNow(Date.now());
    setProp(null);
    setResult(null);
    const ctl = new AbortController();
    stop.current = ctl;
    const timer = setTimeout(() => ctl.abort(), 120000);
    try {
      const r = await fetch("/api/assist", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ domain, question, history }), signal: ctl.signal });
      const j = await r.json();
      if (j.ok) {
        put([...asked, { role: "assistant", content: j.answer || "(no answer text)" }]);
        setProp(j.proposal || null);
      } else {
        put([...asked, { role: "assistant", content: j.error || `answered ${r.status}`, failed: true }]);
      }
    } catch (e) {
      const stopped = ctl.signal.aborted;
      put([...asked, { role: "assistant", failed: true,
        content: stopped ? "Stopped (no answer within the time, or you pressed Stop)." : e instanceof Error ? e.message : String(e) }]);
    }
    clearTimeout(timer);
    stop.current = null;
    setBusy(false);
  };

  const waited = busy ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  return (
    <div className="t-assist">
      <button type="button" className="t-assist__toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? "▾" : "▸"} Ask about {label}
      </button>
      {open && (
        <div className="t-assist__body">
          {chat.length > 0 && (
            <div className="t-assist__chat">
              {chat.map((t, i) => (
                <div key={i} className={t.role === "user" ? "t-assist__q" : t.failed ? "t-banner t-banner--warn" : "t-assist__ans"}>
                  {t.content}
                </div>
              ))}
              {busy && <div className="t-assist__wait">Thinking… {waited} s</div>}
              <div ref={end} />
            </div>
          )}
          <div className="t-row" style={{ gap: 8, marginTop: chat.length ? 8 : 0 }}>
            <input className="t-input" style={{ flex: 1 }} placeholder={`e.g. which server is my ${label} on? is it healthy?`} value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && !busy && ask()} />
            {busy ? (
              <button type="button" className="t-btn t-btn--sm" onClick={() => stop.current?.abort()}>Stop</button>
            ) : (
              <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!q.trim()} onClick={ask}>Ask</button>
            )}
            {chat.length > 0 && !busy && (
              <button type="button" className="t-btn t-btn--sm" title="Start a new conversation" onClick={() => { put([]); setProp(null); setResult(null); }}>Clear</button>
            )}
          </div>
          {prop && (
            <div className="t-assist__plan">
              <div><b>Proposed change:</b> {prop.summary}</div>
              <div className="t-row" style={{ gap: 6, marginTop: 6 }}>
                <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy} title={admin ? "Run this change now" : "Only an admin confirms a change"} onClick={apply}>
                  {busy ? "Working…" : "Confirm"}
                </button>
                <button type="button" className="t-btn t-btn--sm" onClick={() => setProp(null)}>Cancel</button>
              </div>
            </div>
          )}
          {result && <div className={result.ok ? "t-assist__ans" : "t-banner t-banner--warn"} style={{ marginTop: 8 }}>{result.text}</div>}
        </div>
      )}
    </div>
  );
}
