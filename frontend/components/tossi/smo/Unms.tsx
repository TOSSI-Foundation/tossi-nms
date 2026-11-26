"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { smoApi } from "@/utils/smo/api";

// UNMS, the SMO operations portal with its agents, in the SMO's Deploy section (operator 2026-11-25: deployed with the SMO,
// the same server recommended, or on its own; AIF in a box of its own, on by default; a Destroy like the other stacks).
// The admin password is sent once to the SMO deploy agent, which keeps only its hash in UNMS's Secret.

export type UnmsChoice = { on: boolean; aif: boolean; password: string; owner: string };
export const UNMS_DEFAULT: UnmsChoice = { on: false, aif: true, password: "", owner: "" };
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
// empty owner: the deploy agent uses its default identity (AIF still records an owner for every agent)
export const DEFAULT_OWNER = "unms-operator@tossi.local";
export const unmsWhy = (c: UnmsChoice) =>
  !c.on ? "" : c.password.length < 8 ? "UNMS needs an admin password of 8 characters or more"
    : c.aif && c.owner && !EMAIL.test(c.owner) ? "The agents' owner must be an email address (or leave it empty)" : "";

type UnmsStatus = { target: string; installed: boolean; ready?: boolean; url?: string; aif?: boolean; aif_containers?: number; image?: string; why?: string };

/** UNMS's own choices: AIF on or off, the agents' owner (optional) and its admin password. */
function UnmsFields({ c, set, disabled }: { c: UnmsChoice; set: (c: UnmsChoice) => void; disabled: boolean }) {
  return (
    <div className="t-optbox__fields">
      <label className="t-optbox__check">
        <input type="checkbox" checked={c.aif} disabled={disabled} onChange={(e) => set({ ...c, aif: e.target.checked })} />
        <span>
          <b>AIF</b> (agent identity gateway): every UNMS agent tool call is checked and signed. <span className="t-faint">On by default.</span>
        </span>
      </label>
      {c.aif && (
        <label className="t-optbox__field">
          <span>Owner of UNMS&apos;s agents <span className="t-faint">(optional; an email AIF records as the person they act for)</span></span>
          <input type="email" className="t-input" placeholder={DEFAULT_OWNER} value={c.owner} disabled={disabled} onChange={(e) => set({ ...c, owner: e.target.value })} />
        </label>
      )}
      <label className="t-optbox__field">
        <span>UNMS admin password <span className="t-faint">(8+ characters; only its hash is kept)</span></span>
        <input type="password" className="t-input" autoComplete="new-password" value={c.password} disabled={disabled} onChange={(e) => set({ ...c, password: e.target.value })} />
      </label>
    </div>
  );
}

/** In the SMO's Deploy step: UNMS with this SMO, in the same deploy (the recommended way: the same server). */
export function UnmsWithSmo({ c, set, disabled }: { c: UnmsChoice; set: (c: UnmsChoice) => void; disabled: boolean }) {
  return (
    <div className={`t-optbox${c.on ? " is-on" : ""}`}>
      <label className="t-optbox__check t-optbox__main">
        <input type="checkbox" checked={c.on} disabled={disabled} onChange={(e) => set({ ...c, on: e.target.checked })} />
        <span>
          <b>Also deploy UNMS</b> (the SMO operations portal with its agents) on this server <Pill tone="ok" dot={false}>recommended</Pill>
        </span>
      </label>
      {c.on && <UnmsFields c={c} set={set} disabled={disabled} />}
    </div>
  );
}

/** UNMS on the selected server: what runs, deploy it on its own, destroy it. */
export function UnmsCard({ admin, why, target, onJob }: { admin: boolean; why: string; target: string; onJob: (id: string) => void }) {
  const q = useQuery({ queryKey: ["smo", "unms", target], queryFn: () => smoApi<UnmsStatus>("/unms"), retry: false, refetchInterval: 10_000 });
  const [c, set] = useState<UnmsChoice>(UNMS_DEFAULT);
  const [sure, setSure] = useState(false);
  const [aifToo, setAifToo] = useState(true);
  const [err, setErr] = useState("");
  const go = (p: Promise<{ id: string }>) => p.then((j) => { onJob(j.id); setSure(false); q.refetch(); }).catch((e: Error) => setErr(e.message));
  const st = q.data;
  return (
    <Card className="t-boxcard">
      <CardHead title="UNMS" meta="the SMO operations portal with its agents" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <ErrLine text={q.isError ? (q.error as Error).message : err || st?.why || ""} />
        {st?.installed ? (
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <Pill tone={st.ready ? "ok" : "warn"} dot={false}>{st.ready ? "running" : "starting"}</Pill>
            {st.url && (
              <a className="t-link" href={st.url} target="_blank" rel="noreferrer">
                {st.url}
              </a>
            )}
            <span className="t-faint">{st.aif ? `AIF on (${st.aif_containers ?? 0} containers)` : "AIF off"}</span>
          </div>
        ) : (
          <span className="t-faint">UNMS does not run on {target || "this server"}. Deploy it together with the SMO (tick it in step 4), or below on its own, next to an SMO that already runs.</span>
        )}
        {!st?.installed && (
          <>
            <div className="t-optbox is-on">
              <b style={{ fontSize: 15.5 }}>Deploy UNMS on its own</b>
              <UnmsFields c={c} set={set} disabled={!admin} />
            </div>
            <div>
              <button type="button" className="t-btn t-btn--primary" disabled={!admin || !!unmsWhy({ ...c, on: true })} title={!admin ? why : unmsWhy({ ...c, on: true }) || undefined}
                onClick={() => go(smoApi<{ id: string }>("/unms/deploy", { aif: c.aif, password: c.password, owner: c.owner }))}>
                Deploy UNMS only
              </button>
            </div>
          </>
        )}
        {st?.installed && admin && (
          sure ? (
            <div className="t-stack" style={{ gap: 8 }}>
              <label className="t-row" style={{ gap: 8 }}>
                <input type="checkbox" checked={aifToo} onChange={(e) => setAifToo(e.target.checked)} /> Remove AIF too (its containers, volumes and Fabric network)
              </label>
              <span className="t-faint">UNMS&apos;s release and namespace go; its data folder on the server is kept.</span>
              <div className="t-row" style={{ gap: 8 }}>
                <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => go(smoApi<{ id: string }>("/unms/destroy", { confirm: "destroy", aif: aifToo }))}>
                  Destroy UNMS
                </button>
                <button type="button" className="t-btn t-btn--sm" onClick={() => setSure(false)}>Keep it</button>
              </div>
            </div>
          ) : (
            <div>
              <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => setSure(true)}>Destroy</button>
            </div>
          )
        )}
      </div>
    </Card>
  );
}
