// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState, type ReactNode } from "react";
import { Card, CardHead, Pill, stamp } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { DEFAULT_OWNER, UNMS_DEFAULT, UnmsFields, unmsWhy, type UnmsChoice } from "./Unms";
import { useAttempt } from "./unmsApi";
import { instState, newPasswordWhy, type InstState, type Outside, type UStatus, operatorsText } from "./unmsLogic";
import { hereLink } from "@/utils/smo/model";

export type Gate = { off: boolean; why: string };
export type Act = { gate: Gate; run: (path: string, body: unknown) => Promise<void> };

const STATE_PILL: Record<InstState, { tone: "ok" | "info" | "danger" | "idle"; text: string }> = {
  running: { tone: "ok", text: "running" }, starting: { tone: "info", text: "starting" },
  failing: { tone: "danger", text: "failing" }, none: { tone: "idle", text: "not installed" },
};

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

type PanelProps = {
  word: string; question: string; detail: ReactNode; yes: string; gate: Gate; valid?: boolean; onConfirm: () => Promise<void>; onClose: () => void; children?: ReactNode;
};

export function TypedPanel({ word, question, detail, yes, gate, valid = true, onConfirm, onClose, children }: PanelProps) {
  const [typed, setTyped] = useState("");
  const at = useAttempt();
  const go = async () => { if (await at.go(onConfirm)) onClose(); };
  return (
    <div className="t-box t-unms-panel" role="alertdialog" aria-label={question}>
      <b>{question}</b>
      <div className="t-faint">{detail}</div>
      {children}
      <label className="t-optbox__field">
        <span>{`Type "${word}" to go on`}</span>
        <input className="t-input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
      </label>
      <ErrLine text={at.err} />
      <div className="t-unms-actions">
        <button type="button" className="t-btn" onClick={onClose}>Keep it</button>
        <button type="button" className="t-btn t-btn--danger" disabled={gate.off || at.busy || !valid || typed !== word} onClick={go}>{yes}</button>
      </div>
    </div>
  );
}

export function TypedConfirm({ label, gate, ...rest }: Omit<PanelProps, "onClose"> & { label: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="t-btn" disabled={gate.off} title={gate.why || undefined} onClick={() => setOpen(true)}>{label}</button>;
  return <TypedPanel gate={gate} {...rest} onClose={() => setOpen(false)} />;
}

export function OutsideUnms({ outside }: { outside: Outside }) {
  const units = outside.unms_units.filter((u) => u.active || u.enabled);
  if (!units.length) return null;
  const text = units.map((u) => `${u.name} (${u.active ? "running" : "stopped"}${u.enabled ? ", starts at boot" : ""})`).join(", ");
  return (
    <div className="t-unms-note" role="note">
      UNMS is also installed outside the NMS: {text}. It holds ports 3000 and 8181, so UNMS from the NMS cannot run while it is running. It is left unchanged until an operator chooses to fix it.
    </div>
  );
}

export function Fact({ k, v, mono = false }: { k: string; v: ReactNode; mono?: boolean }) {
  return <div className="t-unms-fact"><dt className="t-faint">{k}</dt><dd className={mono ? "t-mono" : undefined}>{v}</dd></div>;
}

export function StatusCard({ st, fresh = false }: { st: UStatus; fresh?: boolean }) {
  const s = STATE_PILL[instState(st)];
  const p = st.pod;
  return (
    <Card>
      <CardHead title="UNMS" meta="the SMO operations portal with its agents" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <ErrLine text={st.why ?? ""} />
        <OutsideUnms outside={st.outside} />
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <Pill tone={s.tone} dot={false}>{s.text}</Pill>
          {st.installed && st.url && <a className="t-link" href={hereLink(st.url, st.host_ips)} target="_blank" rel="noreferrer">{hereLink(st.url, st.host_ips)}</a>}
        </div>
        {st.installed && (
          <dl className="t-unms-facts">
            <Fact k="Image" v={st.image || "—"} mono />
            <Fact k="Pod" v={p ? `${p.name} (${p.phase}${p.reason ? `, ${p.reason}` : ""})` : "—"} mono />
            <Fact k="Restarts" v={p ? p.restarts : "—"} />
            <Fact k="Up since" v={p?.since ? stamp(p.since * 1000) : "—"} />
            <Fact k="AIF" v={st.aif ? `on (${st.aif_containers} containers)` : "off"} />
            {fresh && !!st.operators?.length && <Fact k="Sign in as" v={`${operatorsText(st.operators)}, with the password set at deploy`} mono />}
          </dl>
        )}
      </div>
    </Card>
  );
}

export function ReplaceAif({ home, on, set, disabled }: { home: string; on: boolean; set: (v: boolean) => void; disabled: boolean }) {
  return (
    <div className="t-unms-warn" role="alert">
      <b>An AIF is already installed outside the NMS, in {home}.</b> Deploying AIF here replaces it: its ledger, its Keycloak users and its agent delegations are removed. Its folder is kept.
      <label className="t-optbox__check">
        <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} />
        <span>Replace it (its data is backed up first)</span>
      </label>
    </div>
  );
}

export function DeployForm({ st, act }: { st: UStatus; act: Act }) {
  const [c, setC] = useState<UnmsChoice>({ ...UNMS_DEFAULT, on: true });
  const [again, setAgain] = useState("");
  const [replace, setReplace] = useState(false);
  const at = useAttempt();
  const old = st.outside.aif;
  const need = !!old && c.aif;
  const why = unmsWhy(c) || (c.password !== again ? "The two passwords are not the same" : need && !replace ? "Tick the box to replace the AIF that is already installed" : "");
  const body = { password: c.password, aif: c.aif, owner: c.aif && c.owner ? c.owner : DEFAULT_OWNER, smo: "", replace_aif: need && replace };
  return (
    <Card>
      <CardHead title="Deploy UNMS" meta="installs UNMS on this server" />
      <div className="t-card__body t-stack" style={{ gap: 14 }}>
        <ErrLine text={at.err} />
        <div className="t-optbox is-on">
          <UnmsFields c={c} set={setC} disabled={act.gate.off} />
          <div className="t-optbox__fields"><PwdInput label="Confirm the admin password" value={again} onChange={setAgain} disabled={act.gate.off} /></div>
        </div>
        {need && old && <ReplaceAif home={old.home} on={replace} set={setReplace} disabled={act.gate.off} />}
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="t-btn t-btn--primary" disabled={act.gate.off || at.busy || !!why} title={act.gate.why || why || undefined}
            onClick={() => at.go(() => act.run("/unms/deploy", body))}>
            {c.aif ? "Deploy UNMS + AIF" : "Deploy UNMS"}
          </button>
          {why && !act.gate.off && <span className="t-faint">{why}</span>}
        </div>
      </div>
    </Card>
  );
}

export function PasswordForm({ act, onClose }: { act: Act; onClose: () => void }) {
  const [old, setOld] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const at = useAttempt();
  const why = !old ? "Type the current password" : newPasswordWhy(pw, again);
  const off = act.gate.off;
  const save = async () => { if (await at.go(() => act.run("/unms/password", { old, new: pw }))) onClose(); };
  return (
    <div className="t-optbox t-unms-panel">
      <b>Change the admin password</b>
      <ErrLine text={at.err} />
      <div className="t-unms-grid">
        <PwdInput label="Current password" value={old} onChange={setOld} disabled={off} current />
        <PwdInput label="New password (8+ characters)" value={pw} onChange={setPw} disabled={off} />
        <PwdInput label="Confirm the new password" value={again} onChange={setAgain} disabled={off} />
      </div>
      {why && pw && <span className="t-faint">{why}</span>}
      <div className="t-unms-actions">
        <button type="button" className="t-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="t-btn t-btn--primary" disabled={off || at.busy || !!why} title={act.gate.why || why || undefined} onClick={save}>
          Change password
        </button>
      </div>
    </div>
  );
}

export function RedeployBox({ st, act, onClose }: { st: UStatus; act: Act; onClose: () => void }) {
  const [c, setC] = useState<UnmsChoice>({ ...UNMS_DEFAULT, on: true, aif: st.aif });
  return (
    <TypedPanel word="redeploy" question="Redeploy UNMS?" yes="Redeploy UNMS" gate={act.gate} valid={!unmsWhy(c)} onClose={onClose}
      detail="UNMS is removed and installed again. Enter the current admin password, which stays the same. Turning AIF off or on changes whether its agents' tool calls are signed."
      onConfirm={() => act.run("/unms/redeploy", { password: c.password, aif: c.aif, owner: c.aif && c.owner ? c.owner : DEFAULT_OWNER })}>
      <UnmsFields c={c} set={setC} disabled={act.gate.off} current />
    </TypedPanel>
  );
}

export function DestroyBox({ st, act, onClose }: { st: UStatus; act: Act; onClose: () => void }) {
  const [aifToo, setAifToo] = useState(false);
  return (
    <TypedPanel word="destroy" question="Destroy UNMS?" yes="Destroy UNMS" gate={act.gate} onClose={onClose}
      detail="UNMS's release and namespace go; its data folder on the server is kept. Its agents lose tool access."
      onConfirm={() => act.run("/unms/destroy", { confirm: "destroy", aif: aifToo })}>
      {st.aif_info.installed && (
        <label className="t-optbox__check">
          <input type="checkbox" checked={aifToo} onChange={(e) => setAifToo(e.target.checked)} />
          <span>Remove AIF too (its containers, volumes and Fabric network)</span>
        </label>
      )}
    </TypedPanel>
  );
}

type Panel = "redeploy" | "password" | "destroy";

export function ManageCard({ st, act }: { st: UStatus; act: Act }) {
  const { gate } = act;
  const at = useAttempt();
  const [open, setOpen] = useState<Panel | null>(null);
  const close = () => setOpen(null);
  const toggle = (p: Panel) => setOpen(open === p ? null : p);
  const btn = (p: Panel, label: string, cls = "t-btn") => (
    <button type="button" className={cls} aria-expanded={open === p} disabled={gate.off} title={gate.why || undefined} onClick={() => toggle(p)}>{label}</button>
  );
  return (
    <Card>
      <CardHead title="Manage UNMS" />
      <div className="t-card__body t-stack" style={{ gap: 14 }}>
        <ErrLine text={at.err} />
        <div className="t-unms-buttons">
          <ConfirmAction label="Restart" className="t-btn" danger={false} disabled={gate.off} title={gate.why || undefined} question="Restart UNMS?"
            detail="UNMS is down for a short while and comes back by itself." yes="Yes, restart"
            onConfirm={() => at.go(() => act.run("/unms/restart", {}))} />
          {btn("redeploy", "Redeploy")}
          {btn("password", "Change password")}
          {btn("destroy", "Destroy", "t-btn t-btn--danger")}
        </div>
        {open === "redeploy" && <RedeployBox st={st} act={act} onClose={close} />}
        {open === "password" && <PasswordForm act={act} onClose={close} />}
        {open === "destroy" && <DestroyBox st={st} act={act} onClose={close} />}
      </div>
    </Card>
  );
}
