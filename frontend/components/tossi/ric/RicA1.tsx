"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { ricApi, useRicAdmin } from "@/utils/ric/api";

// Manual changes on the Near-RT RIC without TOSSI Agents (operator 2026-11-28): the A1 policies of every policy type the RIC
// has (see, set, delete) and an installed xApp's settings. The RIC agent checks a value against its type's schema before
// it sends it; set and delete are for admins.

type Schema = { properties?: Record<string, { type?: string | string[] }>; required?: string[] };
type Policy = { id: string; value: unknown; status: { instance_status?: string; enforce_status?: string } | null };
type A1Type = { id: number; name: string; description: string; schema: Schema; policies: Policy[] };

/** a value to start from: every field of the schema, required ones first, with an empty value of its type */
export function a1Template(s: Schema): string {
  const keys = [...(s.required ?? []), ...Object.keys(s.properties ?? {}).filter((k) => !(s.required ?? []).includes(k))];
  const empty = (t?: string | string[]) => {
    const k = Array.isArray(t) ? t[0] : t;
    return k === "integer" || k === "number" ? 0 : k === "boolean" ? false : k === "object" ? {} : k === "array" ? [] : "";
  };
  return JSON.stringify(Object.fromEntries(keys.map((k) => [k, empty(s.properties?.[k]?.type)])), null, 2);
}

export function RicA1Policies() {
  const { admin, why } = useRicAdmin();
  const q = useQuery({
    queryKey: ["ric", "a1", "policies"],
    queryFn: () => ricApi<{ ok: boolean; why?: string; types: A1Type[] }>("/a1/policies"),
    retry: false,
    refetchInterval: 15_000,
  });
  const [edit, setEdit] = useState<{ type: number; id: string; text: string } | null>(null);
  const [sure, setSure] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const types = q.data?.types ?? [];
  const n = types.reduce((a, t) => a + t.policies.length, 0);

  const save = async () => {
    if (!edit) return;
    setErr("");
    setMsg("");
    let value: unknown;
    try {
      value = JSON.parse(edit.text);
    } catch {
      setErr("The value is not JSON.");
      return;
    }
    setBusy(true);
    try {
      const r = await ricApi<{ ok: boolean; why?: string; code?: string }>(`/a1/policies/${edit.type}/${encodeURIComponent(edit.id)}`, { value });
      if (r.ok) {
        setMsg(`Policy ${edit.id} set (the A1 mediator answered ${r.code}).`);
        setEdit(null);
        q.refetch();
      } else setErr(r.why || "The policy was not set.");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (t: number, id: string) => {
    setErr("");
    setMsg("");
    setBusy(true);
    try {
      const r = await ricApi<{ ok: boolean; why?: string }>(`/a1/policies/${t}/${encodeURIComponent(id)}/delete`, { confirm: "delete" });
      if (r.ok) {
        setMsg(`Policy ${id} deleted.`);
        q.refetch();
      } else setErr(r.why || "The policy was not deleted.");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setSure("");
    }
  };

  return (
    <Card className="t-boxcard">
      <CardHead title="A1 policies" meta={q.data?.ok ? `${n} polic${n === 1 ? "y" : "ies"} · ${types.length} type${types.length === 1 ? "" : "s"}` : undefined} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <ErrLine text={q.isError ? (q.error as Error).message : err || (q.data && !q.data.ok ? q.data.why ?? "" : "")} />
        {msg && <div className="t-faint">{msg}</div>}
        {q.data?.ok && !types.length && <div className="t-faint">The RIC has no A1 policy type yet: an xApp that serves one creates it when it is installed.</div>}
        {types.map((t) => (
          <div key={t.id} className="t-stack" style={{ gap: 6 }}>
            <div className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>
                <b>{t.id}</b> {t.name}
                {t.description && <span className="t-faint"> · {t.description}</span>}
              </span>
              <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} title={!admin ? why : "A new policy of this type"}
                onClick={() => setEdit({ type: t.id, id: "", text: a1Template(t.schema) })}>
                New policy
              </button>
            </div>
            {!t.policies.length && <div className="t-faint">No policy of this type.</div>}
            {t.policies.map((p) => (
              <div key={p.id} className="t-a1-row">
                <div className="t-row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <span className="t-mono">{p.id}</span>
                  <span className="t-row" style={{ gap: 6 }}>
                    {p.status?.instance_status && <Pill tone={p.status.instance_status === "IN EFFECT" ? "ok" : "warn"} dot={false}>{p.status.instance_status.toLowerCase()}</Pill>}
                    <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} title={!admin ? why : "Change this policy"}
                      onClick={() => setEdit({ type: t.id, id: p.id, text: JSON.stringify(p.value ?? {}, null, 2) })}>
                      Edit
                    </button>
                    {sure === `${t.id}/${p.id}` ? (
                      <>
                        <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={busy} onClick={() => remove(t.id, p.id)}>Delete it</button>
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setSure("")}>Keep</button>
                      </>
                    ) : (
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} title={!admin ? why : "Delete this policy"} onClick={() => setSure(`${t.id}/${p.id}`)}>
                        Delete
                      </button>
                    )}
                  </span>
                </div>
                <pre className="t-mono t-a1-value">{JSON.stringify(p.value)}</pre>
              </div>
            ))}
          </div>
        ))}
        {edit && (
          <div className="t-a1-edit t-stack" style={{ gap: 8 }}>
            <b>{edit.id ? `Policy ${edit.id}` : "New policy"} of type {edit.type}</b>
            <input className="t-input" placeholder="policy id, for example ho-1" value={edit.id} onChange={(e) => setEdit({ ...edit, id: e.target.value })} aria-label="Policy id" />
            <textarea className="t-input t-mono" rows={8} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} aria-label="Policy value (JSON)" />
            <div className="t-row" style={{ gap: 6 }}>
              <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={busy || !edit.id.trim()} onClick={save}>{busy ? "Setting…" : "Set policy"}</button>
              <button type="button" className="t-btn t-btn--sm" onClick={() => setEdit(null)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

/** an installed xApp's settings (its chart's `controls`): changed by a Helm upgrade the RIC agent runs as a job */
export function XappSettings({ name, onJob }: { name: string; onJob?: () => void }) {
  const { admin, why } = useRicAdmin();
  const q = useQuery({
    queryKey: ["ric", "xapp-config", name],
    queryFn: () => ricApi<{ ok: boolean; controls: Record<string, unknown> }>(`/xapps/${name}/config`),
    retry: false,
  });
  const [vals, setVals] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const have = q.data?.controls ?? {};
  const changed = Object.entries(vals).filter(([k, v]) => v !== "" && v !== String(have[k]));

  const save = async () => {
    setErr("");
    const controls: Record<string, unknown> = {};
    for (const [k, v] of changed) {
      const was = have[k];
      controls[k] = typeof was === "number" ? Number(v) : typeof was === "boolean" ? v === "true" : typeof was === "string" ? v : (() => { try { return JSON.parse(v); } catch { return v; } })();
      if (typeof was === "number" && Number.isNaN(controls[k])) return setErr(`${k} must be a number.`);
    }
    try {
      await ricApi(`/xapps/${name}/config`, { controls });
      setMsg("Applying: the xApp restarts with the new settings (see the Job card).");
      setVals({});
      onJob?.();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="t-a1-edit t-stack" style={{ gap: 8 }}>
      <ErrLine text={q.isError ? (q.error as Error).message : err} />
      {msg && <div className="t-faint">{msg}</div>}
      {q.data && !Object.keys(have).length && <div className="t-faint">This xApp has no settings.</div>}
      {Object.entries(have).map(([k, v]) => (
        <label key={k} className="t-row" style={{ gap: 8 }}>
          <span className="t-mono" style={{ minWidth: 140 }}>{k}</span>
          {typeof v === "boolean" ? (
            <select className="t-input" style={{ width: "auto" }} value={vals[k] ?? String(v)} onChange={(e) => setVals({ ...vals, [k]: e.target.value })}>
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          ) : (
            <input className="t-input" style={{ maxWidth: 260 }} value={vals[k] ?? (typeof v === "object" ? JSON.stringify(v) : String(v))} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />
          )}
        </label>
      ))}
      {Object.keys(have).length > 0 && (
        <div>
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || !changed.length} title={!admin ? why : "Apply the changed settings"} onClick={save}>
            Apply {changed.length ? `${changed.length} change${changed.length === 1 ? "" : "s"}` : ""}
          </button>
        </div>
      )}
    </div>
  );
}
