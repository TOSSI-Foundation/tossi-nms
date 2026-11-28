"use client";

// A small "ask about this domain" box (core, SMO, Near-RT RIC, O1 pages): a question, a short answer from the domain's own
// status by the model the MDO's AI gateway serves (POST /api/assist). It only reads; changes stay on the page's buttons.
import { useState } from "react";

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export function AssistBox({ domain, label }: { domain: "core" | "ran" | "smo" | "ric" | "o1"; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<{ ok: boolean; text: string } | null>(null);
  const ask = async () => {
    setBusy(true);
    setAns(null);
    try {
      const r = await fetch("/api/assist", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ domain, question: q.trim() }), signal: AbortSignal.timeout(120000) });
      const j = await r.json();
      setAns(j.ok ? { ok: true, text: j.answer } : { ok: false, text: j.error || `answered ${r.status}` });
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
            <input className="t-input" style={{ flex: 1 }} placeholder={`e.g. is my ${label} healthy? why is it degraded?`} value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && !busy && ask()} />
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={busy || !q.trim()} onClick={ask}>{busy ? "Asking…" : "Ask"}</button>
          </div>
          {ans && <div className={ans.ok ? "t-assist__ans" : "t-banner t-banner--warn"} style={{ marginTop: 8 }}>{ans.text}</div>}
        </div>
      )}
    </div>
  );
}
