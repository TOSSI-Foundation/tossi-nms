// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A small "ask about this domain" box (core, SMO, Near-RT RIC, O1 pages): a question, a short answer from the domain's own
// status and the NMS guide (POST /api/assist). It can also PROPOSE a change from a fixed list (bitrate, TAC, image, MCX,
// agents, a sensing test): shown with what it will do, run only when an admin confirms (POST /api/assist/apply).
import { useState } from "react";
import { useAuth } from "@/utils/auth";

type Proposal = { name: string; args: Record<string, unknown>; summary: string };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export function AssistBox({ domain, label }: { domain: "core" | "ran" | "smo" | "ric" | "o1"; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<{ ok: boolean; text: string } | null>(null);
  const [prop, setProp] = useState<Proposal | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const admin = useAuth().user?.role === 1;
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
    setBusy(true);
    setAns(null);
    setProp(null);
    setResult(null);
    try {
      const r = await fetch("/api/assist", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ domain, question: q.trim() }), signal: AbortSignal.timeout(120000) });
      const j = await r.json();
      setAns(j.ok ? { ok: true, text: j.answer } : { ok: false, text: j.error || `answered ${r.status}` });
      setProp(j.ok && j.proposal ? j.proposal : null);
    } catch (e) {
      setAns({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  return (
    <div className="t-assist">
      <button type="button" className="t-assist__toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? "▾" : "▸"} Ask about {label}
      </button>
      {open && (
        <div className="t-assist__body">
          <div className="t-row" style={{ gap: 8 }}>
            <input className="t-input" style={{ flex: 1 }} placeholder={`e.g. is my ${label} healthy? set the TAC of slice tossi-slice to 2`} value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && !busy && ask()} />
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={busy || !q.trim()} onClick={ask}>{busy ? "Asking…" : "Ask"}</button>
          </div>
          {ans && ans.text && <div className={ans.ok ? "t-assist__ans" : "t-banner t-banner--warn"} style={{ marginTop: 8 }}>{ans.text}</div>}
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
