// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Pill } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { smoApi } from "@/utils/smo/api";
import { hereLink } from "@/utils/smo/model";
import { aifPasswordsWhy, type AifPasswords } from "./unmsLogic";

// UNMS, the SMO operations portal with its agents, in the SMO's Deploy section (operator 2026-11-25: deployed with the SMO,
// the same server recommended, or on its own; AIF in a box of its own, optional and off by default; a Destroy like the other stacks).
// The admin password is sent once to the SMO deploy agent, which keeps only its hash in UNMS's Secret.

// smo: the server whose SMO UNMS manages when it is not this one ("" = the SMO here, or the one deployed with it)
export type UnmsChoice = { on: boolean; aif: boolean; password: string; owner: string; smo: string; aifPw: AifPasswords };
export const UNMS_DEFAULT: UnmsChoice = { on: false, aif: false, password: "", owner: "", smo: "", aifPw: { admin: "", provisioner: "" } };
// any name (admin, ops.team@example.org): the deploy agent writes it into a sed command and a YAML line
const OWNER_OK = /^[A-Za-z0-9][A-Za-z0-9._%+@-]{0,253}$/;
// empty owner: the deploy agent uses its default identity (AIF still records an owner for every agent)
export const DEFAULT_OWNER = "unms-operator@tossi.local";
export const unmsWhy = (c: UnmsChoice) =>
  !c.on ? "" : c.password.length < 8 ? "UNMS needs an admin password of 8 characters or more"
    : c.aif && c.owner && !OWNER_OK.test(c.owner) ? "The agents' owner may only use letters, digits and . _ % + @ - (or leave it empty)"
      : c.aif ? aifPasswordsWhy(c.aifPw) : "";
export const aifPasswords = (c: UnmsChoice) => (c.aif && (c.aifPw.admin || c.aifPw.provisioner) ? { aif_passwords: c.aifPw } : {});

type UnmsStatus = { target: string; installed: boolean; ready?: boolean; url?: string; aif?: boolean; aif_containers?: number; aif_total?: number; host_ips?: string[]; image?: string; why?: string; aif_info?: { installed: boolean } };

export function PwdInput({ label, value, onChange, disabled, current = false }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; current?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <label className="t-optbox__field">
      <span>{label}</span>
      <span className="t-pwd">
        <input type={show ? "text" : "password"} className="t-input" autoComplete={current ? "current-password" : "new-password"} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="t-pwd__eye" onClick={() => setShow(!show)} aria-pressed={show} aria-label={show ? "Hide the password" : "Show the password"}>
          {show ? "Hide" : "Show"}
        </button>
      </span>
    </label>
  );
}

function AifPasswordFields({ p, set, disabled, empty }: { p: AifPasswords; set: (p: AifPasswords) => void; disabled: boolean; empty: string }) {
  return (
    <div>
      <details style={{ margin: 0, overflow: "visible" }}>
        <summary>AIF passwords (optional)</summary>
        <div className="t-stack" style={{ gap: 14, marginTop: 8, boxSizing: "border-box" }}>
          <span className="t-faint">{empty}</span>
          <PwdInput label="AIF admin password" value={p.admin} onChange={(admin) => set({ ...p, admin })} disabled={disabled} />
          <PwdInput label="AIF provisioner password" value={p.provisioner} onChange={(provisioner) => set({ ...p, provisioner })} disabled={disabled} />
        </div>
      </details>
      <ErrLine text={aifPasswordsWhy(p)} />
    </div>
  );
}

/** UNMS's own choices: AIF on or off, the agents' owner (optional) and its admin password. */
export function UnmsFields({ c, set, disabled, off = false, current = false, aifHere = false }: { c: UnmsChoice; set: (c: UnmsChoice) => void; disabled: boolean; off?: boolean; current?: boolean; aifHere?: boolean }) {
  const [show, setShow] = useState(false);                // the operator can check what was typed
  return (
    <div className={`t-optbox__fields${off ? " is-off" : ""}`}>
      <label className="t-optbox__check" title={off ? "Tick UNMS above first: AIF comes with UNMS" : undefined}>
        <input type="checkbox" checked={c.aif} disabled={disabled || off} onChange={(e) => set({ ...c, aif: e.target.checked })} />
        <span>
          <b>AIF</b> (agent identity gateway): every UNMS agent tool call is checked and signed. <span className="t-faint">Optional, off by default{off ? "; needs UNMS" : ""}. Only for UNMS.</span>
        </span>
      </label>
      {!off && c.aif && (
        <label className="t-optbox__field">
          <span>Owner of UNMS&apos;s agents <span className="t-faint">(optional; the name or email AIF records as the person they act for)</span></span>
          <input type="text" name="unms-agents-owner" autoComplete="one-time-code" data-lpignore="true" data-1p-ignore className="t-input"
            placeholder={DEFAULT_OWNER} value={c.owner} disabled={disabled} onChange={(e) => set({ ...c, owner: e.target.value })} />
          <ErrLine text={c.owner && !OWNER_OK.test(c.owner) ? `"${c.owner}" has a character the owner cannot use: only letters, digits and . _ % + @ -` : ""} />
        </label>
      )}
      {!off && c.aif && (
        <AifPasswordFields p={c.aifPw} set={(aifPw) => set({ ...c, aifPw })} disabled={disabled}
          empty={!aifHere ? "Leave both empty to use the ones AIF comes with."
            : current ? "Leave both empty to keep the ones in use. AIF is built again, and UNMS's agents get new identities."
              : "An AIF is already on this server and keeps its passwords: leave both empty. Redeploy UNMS can change them."} />
      )}
      {!off && <label className="t-optbox__field">
        <span>UNMS admin password <span className="t-faint">(8+ characters; only its hash is kept)</span></span>
        <span className="t-pwd">
          <input type={show ? "text" : "password"} className="t-input" autoComplete={current ? "current-password" : "new-password"} value={c.password} disabled={disabled}
            onChange={(e) => set({ ...c, password: e.target.value })} />
          <button type="button" className="t-pwd__eye" onClick={() => setShow(!show)} aria-pressed={show}
            aria-label={show ? "Hide the password" : "Show the password"} title={show ? "Hide the password" : "Show the password"}>
            {show ? "Hide" : "Show"}
          </button>
        </span>
      </label>}
    </div>
  );
}

/** UNMS on the selected server, as its agent reports it (step 4 and the UNMS card read the same answer). */
export function useUnms(target: string) {
  return useQuery({ queryKey: ["smo", "unms", target], queryFn: () => smoApi<UnmsStatus>("/unms"), retry: false, refetchInterval: 10_000 });
}

/** In the SMO's Deploy step, the one place UNMS (and AIF) is chosen (operator 2026-11-26): with a new SMO in the same
 *  deploy, or next to the SMO that already runs on this server. */
export function UnmsWithSmo({ c, set, disabled, smoHere, aifHere, others = [] }: {
  c: UnmsChoice; set: (c: UnmsChoice) => void; disabled: boolean; smoHere: boolean; aifHere?: boolean; others?: { name: string; label: string }[];
}) {
  // no SMO here: UNMS can also go here alone, for an SMO that runs on another server (operator 2026-11-26)
  const alone = !smoHere && others.length > 0;
  return (
    <div className={`t-optbox${c.on ? " is-on" : ""}`}>
      <label className="t-optbox__check t-optbox__main">
        <input type="checkbox" checked={c.on} disabled={disabled} onChange={(e) => set({ ...c, on: e.target.checked, smo: e.target.checked ? c.smo : "" })} />
        <span>
          <b>{smoHere ? "Deploy UNMS next to this SMO" : "Deploy UNMS"}</b> (the SMO operations portal with its agents) on this server
          {smoHere && <> <Pill tone="ok" dot={false}>recommended</Pill></>}
        </span>
      </label>
      {c.on && alone && (
        <div className="t-optbox__fields t-unms-where">
          <label className="t-optbox__check">
            <input type="radio" name="unms-smo" checked={!c.smo} disabled={disabled} onChange={() => set({ ...c, smo: "" })} />
            <span>with the new SMO deployed here in this step <Pill tone="ok" dot={false}>recommended</Pill></span>
          </label>
          <label className="t-optbox__check">
            <input type="radio" name="unms-smo" checked={!!c.smo} disabled={disabled} onChange={() => set({ ...c, smo: others[0].name })} />
            <span>
              only UNMS here, for the SMO on{" "}
              <select className="t-input t-unms-where__pick" value={c.smo || others[0].name} disabled={disabled || !c.smo}
                onChange={(e) => set({ ...c, smo: e.target.value })}>
                {others.map((o) => <option key={o.name} value={o.name}>{o.label}</option>)}
              </select>
            </span>
          </label>
        </div>
      )}
      <UnmsFields c={c} set={set} disabled={disabled} off={!c.on} aifHere={aifHere} />
    </div>
  );
}

/** UNMS on the selected server once it runs: its address, AIF, and Destroy. Not running: no card (step 4 deploys it). */
export function UnmsCard({ admin, target, onJob }: { admin: boolean; target: string; onJob: (id: string) => void }) {
  const q = useUnms(target);
  const [sure, setSure] = useState(false);
  const [aifToo, setAifToo] = useState(true);
  const [err, setErr] = useState("");
  const go = (p: Promise<{ id: string }>) => p.then((j) => { onJob(j.id); setSure(false); q.refetch(); }).catch((e: Error) => setErr(e.message));
  const st = q.data;
  if (!st?.installed) return null;
  return (
    <section className="t-core-sec" aria-labelledby="unms-h">
      <div className="t-core-sec__head">
        <h2 id="unms-h">UNMS</h2>
        <p>The SMO operations portal with its agents.</p>
        <span className="t-smo-step__act">
          <Link className="t-btn t-btn--sm" href="/apps/unms">
            Manage UNMS
          </Link>
          {admin && !sure && (
            <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => setSure(true)}>
              Remove UNMS
            </button>
          )}
        </span>
      </div>
      <dl className="t-o1-facts">
        <div>
          <dt>State</dt>
          <dd>
            <State tone={st.ready ? "ok" : "warn"}>{st.ready ? "Running" : "Starting"}</State>
          </dd>
        </div>
        {st.url && (
          <div>
            <dt>Address</dt>
            <dd>
              <a className="t-mono" href={hereLink(st.url, st.host_ips)} target="_blank" rel="noreferrer">
                {hereLink(st.url, st.host_ips)}
              </a>
            </dd>
          </div>
        )}
        <div>
          <dt>AIF</dt>
          <dd>{!st.aif ? "Off" : st.aif_total ? `On, ${st.aif_containers ?? 0} of ${st.aif_total} pods running` : "On"}</dd>
        </div>
      </dl>
      <div className="t-core-sec__body t-smo-stepbody">
        <ErrLine text={err || st.why || ""} />
        {admin && (
          sure ? (
            <div className="t-stack" style={{ gap: 8 }}>
              <label className="t-row" style={{ gap: 8 }}>
                <input type="checkbox" checked={aifToo} onChange={(e) => setAifToo(e.target.checked)} /> Remove AIF too (its pods and its data: identities and ledger)
              </label>
              <span className="t-faint">UNMS&apos;s release and namespace go; its data folder on the server is kept.</span>
              <div className="t-row" style={{ gap: 8 }}>
                <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => go(smoApi<{ id: string }>("/unms/destroy", { confirm: "destroy", aif: aifToo }))}>
                  Remove UNMS
                </button>
                <button type="button" className="t-btn t-btn--sm" onClick={() => setSure(false)}>Keep it</button>
              </div>
            </div>
          ) : null
        )}
      </div>
    </section>
  );
}
