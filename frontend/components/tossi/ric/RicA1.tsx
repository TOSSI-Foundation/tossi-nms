// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { ricApi, useRicAdmin } from "@/utils/ric/api";

// Manual changes on the Near-RT RIC without TOSSI Agents (operator 2026-11-28): the A1 policies of every policy type the RIC
// has (see, set, delete) and an installed xApp's settings. The RIC agent checks a value against its type's schema before
// it sends it; set and delete are for admins.


/** a value to start from: every field of the schema, required ones first, with an empty value of its type */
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
