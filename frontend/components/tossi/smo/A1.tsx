// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Empty } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { smoApi } from "@/utils/smo/api";

// A1 between an SMO and the Near-RT RICs (operator 2026-11-26): the operator points each SMO at the RICs it controls; nothing
// is chosen automatically. One RIC is controlled by one SMO only: two SMOs' policy services would delete each other's
// policies on that RIC. The same choice is shown from both sides: the SMO's Deploy page and the Near-RT RIC's Deploy page.

type A1Ric = { name: string; server: string; address?: string; available: boolean; chosen: boolean; held_by: string[]; gone?: boolean };
// where a RIC runs, as an address (never "host": the operator 2026-11-26), else its server's name
export const ricWhere = (r: A1Ric) => r.address || (r.server && r.server !== "host" ? r.server : "");
type A1View = { smo: string; installed: boolean; rics: A1Ric[]; smos: { name: string; address: string }[]; error?: string };

export function useA1(target: string) {
  return useQuery({ queryKey: ["smo", "a1", target], queryFn: () => smoApi<A1View>(`/a1${target ? `?target=${encodeURIComponent(target)}` : ""}`),
    retry: false, refetchInterval: 10_000 });
}

const smoLabel = (v: A1View | undefined, name: string) => v?.smos.find((s) => s.name === name)?.address || name;

/** On the SMO's Deploy page: the Near-RT RICs this SMO controls over A1, one tick each. */
export function SmoA1Card({ admin, why, target, onJob }: { admin: boolean; why: string; target: string; onJob: (id: string) => void }) {
  const q = useA1(target);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const v = q.data;
  if (!v?.installed) return null;
  const set = (ric: string, on: boolean) => {
    setErr("");
    setBusy(ric);
    smoApi<{ id: string }>("/a1", { ric, on, target })
      .then((j) => { onJob(j.id); q.refetch(); })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(""));
  };
  return (
    <section className="t-core-sec" aria-labelledby="a1-smo-h">
      <div className="t-core-sec__head">
        <h2 id="a1-smo-h">A1: the Near-RT RICs this SMO controls</h2>
        <p>Its policy service sends their policies. One RIC is controlled by one SMO.</p>
      </div>
      <div className="t-core-sec__body t-smo-stepbody">
        <ErrLine text={q.isError ? (q.error as Error).message : err || v.error || ""} />
        {v.rics.length === 0 ? (
          <Empty icon="servers" title="No Near-RT RIC yet">Deploy one on TOSSI NRT RIC, Deploy, then choose it here.</Empty>
        ) : (
          v.rics.map((r) => {
            const other = r.held_by[0];
            return (
              <label key={r.name} className="t-optbox__check t-a1-row" title={other ? `Controlled by the SMO on ${smoLabel(v, other)}: release it there first` : undefined}>
                <input type="checkbox" checked={r.chosen} disabled={!admin || !!busy || (!r.chosen && !!other)}
                  onChange={(e) => set(r.name, e.target.checked)} />
                <span>
                  <b>TOSSI NRT RIC</b> {ricWhere(r) && <span>on <span className="t-mono">{ricWhere(r)}</span></span>}{" "}
                  <span className="t-faint t-mono">({r.name})</span>{" "}
                  {r.gone ? <State tone="warn">No longer reported</State> : !r.available ? <State tone="warn">Not available</State> : null}
                  {other && <span className="t-faint">{` Controlled by the SMO on ${smoLabel(v, other)}.`}</span>}
                  {busy === r.name && <span className="t-faint"> Applying…</span>}
                </span>
              </label>
            );
          })
        )}
        {!admin && <p className="t-smo-quiet">{why}</p>}
        <p className="t-smo-quiet">A change reaches the SMO&apos;s policy service within a minute; its policy types then show on the RIC.</p>
      </div>
    </section>
  );
}

/** On the Near-RT RIC's Deploy page: the SMO that controls this RIC over A1, chosen here or released. */
export function RicA1Card({ admin, why, ricTarget }: { admin: boolean; why: string; ricTarget: string }) {
  const q = useA1("");
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const v = q.data;
  const ric = v?.rics.find((r) => r.server === ricTarget);
  const holder = ric ? (ric.chosen ? v!.smo : ric.held_by[0] || "") : "";
  const act = (body: Record<string, unknown>, done: string) => {
    setErr(""); setNote(""); setBusy(true);
    smoApi("/a1", body).then(() => { setNote(done); q.refetch(); }).catch((e: Error) => setErr(e.message)).finally(() => setBusy(false));
  };
  return (
    <section className="t-core-sec" aria-labelledby="a1-ric-h">
      <div className="t-core-sec__head">
        <h2 id="a1-ric-h">A1: the SMO controlling this RIC</h2>
        <p>One SMO controls a RIC.</p>
      </div>
      <div className="t-core-sec__body t-smo-stepbody">
        <ErrLine text={q.isError ? (q.error as Error).message : err || v?.error || ""} />
        {!v ? (
          <span className="t-faint">Asking the SMO deploy agent…</span>
        ) : v.smos.length === 0 ? (
          <span className="t-faint">No SMO is deployed yet. Deploy one on TOSSI SMO, Deploy, then choose it here.</span>
        ) : !ric ? (
          <span className="t-faint">This Near-RT RIC is not reported yet (it shows here once it runs).</span>
        ) : holder ? (
          <div className="t-row" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <span>This RIC <span className="t-faint t-mono">({ric.name})</span> is controlled by the SMO on <b>{smoLabel(v, holder)}</b></span>
            <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} title={!admin ? why : undefined}
              onClick={() => act({ ric: ric.name, on: false, target: holder }, "Released: its policies are no longer managed by that SMO.")}>
              {busy ? "Releasing…" : "Release"}
            </button>
          </div>
        ) : (
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span>This RIC <span className="t-faint t-mono">({ric.name})</span> has no SMO.</span>
            <select className="t-input t-unms-where__pick" value={pick || v.smos[0].name} disabled={!admin || busy} onChange={(e) => setPick(e.target.value)}>
              {v.smos.map((s) => <option key={s.name} value={s.name}>SMO on {s.address || s.name}</option>)}
            </select>
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy} title={!admin ? why : undefined}
              onClick={() => act({ ric: ric.name, on: true, target: pick || v.smos[0].name }, "Chosen: the SMO's policy service takes it within a minute.")}>
              {busy ? "Applying…" : "Control from this SMO"}
            </button>
          </div>
        )}
        {note && <p className="t-smo-quiet">{note}</p>}
      </div>
    </section>
  );
}
