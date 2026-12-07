// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Field } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { opsApi, useOpsRefresh, type OpsStatus } from "@/utils/smo/ops-api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The ops agent's own model connection, as the RAN agents have theirs. Without one it uses the NMS AI model page's model;
 *  with neither it still watches and announces known fixes, and asks you about anything unknown. The key is never shown. */
export function ModelCard({ s, admin, why }: { s: OpsStatus | undefined; admin: boolean; why: string }) {
  const refresh = useOpsRefresh();
  const m = s?.model;
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const own = m?.configured && m.source.startsWith("this agent");
  useEffect(() => {
    if (own && m) {
      setBaseUrl(m.base_url ?? "");
      setModel(m.model ?? "");
    }
  }, [own, m?.base_url, m?.model]); // eslint-disable-line react-hooks/exhaustive-deps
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
    <section className="t-core-sec" aria-labelledby="ops-model-h">
      <div className="t-core-sec__head">
        <h2 id="ops-model-h">The model</h2>
        <p>It looks into what the rules do not know, and proposes or makes the fix the autonomy level allows. An OpenAI-compatible server.</p>
      </div>
      <dl className="t-o1-facts">
        {(
          [
            ["In use", m.configured ? <State tone={m.breaker_open ? "warn" : "ok"}>{m.breaker_open ? "Not responding" : "Ready"}</State> : <State tone="idle">None set</State>],
            ["Where it comes from", m.configured ? m.source.replace(/^./, (x) => x.toUpperCase()) : "—"],
            ...(m.configured ? ([["Model", <span key="m" className="t-mono">{`${m.model}${m.base_url ? ` at ${m.base_url}` : ""}`}</span>], ["Key", m.key_set ? `Set ${m.key_hint ?? ""}` : "None"]] as [string, ReactNode][]) : []),
          ] as [string, ReactNode][]
        ).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="t-core-sec__body t-ops-model">
        {!m.configured && <p className="t-ops-quiet">Without a model the agent still monitors and announces known fixes; for unknown faults it asks the operator and reports its findings.</p>}
        <div className="t-ops-model__grid">
          <Field label="Address" hint="An OpenAI-compatible server (vLLM, Ollama, llama.cpp), for example http://host:8084/v1">
            <input className="t-input t-mono" value={baseUrl} disabled={!admin} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
          <Field label="Model">
            <input className="t-input t-mono" value={model} disabled={!admin} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label="API key" hint={own && m.key_set ? "Empty keeps the key it has" : undefined}>
            <input className="t-input t-mono" type="password" autoComplete="off" value={key} disabled={!admin} onChange={(e) => setKey(e.target.value)} />
          </Field>
        </div>
        {!admin && <p className="t-ops-quiet">{why}</p>}
        <div className="t-ops-ask__act">
          <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin || busy} onClick={() => call("/llm", { base_url: baseUrl, model, ...(key ? { api_key: key } : {}) }, "Saved")}>
            Save
          </button>
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy || !m.configured} title="Ask the model to say one word" onClick={() => call("/llm/test", {}, "Works")}>
            Test
          </button>
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy || !own} title={own ? "Forget this connection (then the one in the agent's environment, else the NMS AI model page's, is used)" : "This agent has no connection of its own"} onClick={() => call("/llm/clear", {}, "Cleared")}>
            Clear
          </button>
        </div>
        {note && <p className="t-ops-quiet">{note}</p>}
        <ErrLine text={err} />
      </div>
    </section>
  );
}
