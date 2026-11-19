"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Card, CardHead, Field, Kv, Pill } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { opsApi, useOpsRefresh, type OpsStatus } from "@/utils/smo/ops-api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The ops agent's own model connection, as the RAN agents have theirs. Without one it uses the NMS AI model page's model;
 *  with neither it still watches and announces known fixes, and asks you about anything unknown. The key is never shown. */
export function ModelCard({ s, admin, why }: { s: OpsStatus | undefined; admin: boolean; why: string }) {
  const refresh = useOpsRefresh();
  const m = s?.model;
  const [provider, setProvider] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const own = m?.configured && m.source.startsWith("this agent");
  useEffect(() => {
    if (own && m) {
      setProvider(m.provider ?? "openai");
      setBaseUrl(m.base_url ?? "");
      setModel(m.model ?? "");
    }
  }, [own, m?.provider, m?.base_url, m?.model]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s || !m) return null;
  const call = async (path: string, body: object, ok: string) => {
    setErr("");
    setNote("");
    setBusy(true);
    try {
      const r = await opsApi<{ reply?: string }>(path, body);
      setNote(r.reply ? `${ok}: the model answered "${r.reply}"` : ok);
      setKey("");
      refresh();
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHead title="The model" meta="reads an unknown problem for you; it can only read" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <Kv
          rows={[
            ["In use", m.configured ? <Pill tone={m.breaker_open ? "warn" : "ok"}>{m.breaker_open ? "Not answering just now" : "Ready"}</Pill> : <Pill tone="idle">None set</Pill>],
            ["Where it comes from", m.configured ? m.source : "—"],
            ...(m.configured ? ([["Model", <span key="m" className="t-mono">{`${m.model} (${m.provider})${m.base_url ? ` at ${m.base_url}` : ""}`}</span>], ["Key", m.key_set ? `set ${m.key_hint ?? ""}` : "none"]] as [string, ReactNode][]) : []),
          ]}
        />
        {!m.configured && <div className="t-faint">With no model the agent still watches and announces known fixes; for anything it does not know it asks you with what it found.</div>}
        <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
          <Field label="Provider">
            <select className="t-input" value={provider} disabled={!admin} onChange={(e) => setProvider(e.target.value)}>
              <option value="openai">OpenAI-compatible server (vLLM, Ollama…)</option>
              <option value="anthropic">Anthropic</option>
            </select>
          </Field>
          <Field label="Address" hint={provider === "anthropic" ? "empty: the public API" : "for example http://host:8084/v1"}>
            <input className="t-input t-mono" value={baseUrl} disabled={!admin} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
          <Field label="Model">
            <input className="t-input t-mono" value={model} disabled={!admin} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label="API key" hint={own && m.key_set ? "empty keeps the key it has" : undefined}>
            <input className="t-input t-mono" type="password" autoComplete="off" value={key} disabled={!admin} onChange={(e) => setKey(e.target.value)} />
          </Field>
        </div>
        {!admin && <div className="t-faint">{why}</div>}
        <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin || busy} onClick={() => call("/llm", { provider, base_url: baseUrl, model, ...(key ? { api_key: key } : {}) }, "Saved")}>
            Save
          </button>
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy || !m.configured} title="Ask the model to say one word" onClick={() => call("/llm/test", {}, "Works")}>
            Test
          </button>
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy || !own} title={own ? "Forget this connection (the NMS AI model page's model is used, if there is one)" : "This agent has no connection of its own"} onClick={() => call("/llm/clear", {}, "Cleared")}>
            Clear
          </button>
        </div>
        {note && <div className="t-faint">{note}</div>}
        <ErrLine text={err} />
      </div>
    </Card>
  );
}
