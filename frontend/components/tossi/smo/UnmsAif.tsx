// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Pill, stamp, stampZ } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { useSmoAdmin } from "@/utils/smo/api";
import { useAttempt } from "./unmsApi";
import { TypedConfirm, type Act } from "./UnmsParts";
import { GROUPS, aifRunning, daysLeft, leftText, lifeDays, memoryText, renewWhy, type AifBox, type UStatus } from "./unmsLogic";

export function BoxTable({ rows, about }: { rows: AifBox[]; about?: Record<string, string> }) {
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead><tr>{["Pod", "State", "Status", ...(about ? ["Memory", "What it is for"] : [])].map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {GROUPS.map((g) => {
            const part = rows.filter((r) => r.group === g.key);
            return part.length ? [
              <tr key={g.key}><td colSpan={about ? 5 : 3} className="t-section-title">{g.title}</td></tr>,
              ...part.map((r) => (
                <tr key={r.name}>
                  <td className="t-mono">{r.name}</td>
                  <td><Pill tone={r.state === "running" ? "ok" : r.state === "exited" ? "danger" : "warn"}>{r.state}</Pill></td>
                  <td className="t-faint">{r.status}</td>
                  {about && <><td>{memoryText(r.memory)}</td><td style={{ minWidth: 260 }}>{about[r.name] ?? ""}</td></>}
                </tr>
              )),
            ] : null;
          })}
        </tbody>
      </table>
    </div>
  );
}

const passwordsText = (p: NonNullable<UStatus["aif_info"]["passwords"]>, admin: boolean) =>
  (p.default ? `Default, never changed${admin ? " (adminpw and provisionerpw)" : ""}` : `Changed${p.changed ? ` on ${stampZ(p.changed * 1000).split(",")[0]}` : ""}`)
  + (admin ? ". Redeploy UNMS can change them." : "");

const RENEW_DETAIL = "Every UNMS agent gets new credentials and delegations. Running agent tasks may fail once, and UNMS restarts.";

function Delegations({ info, act }: { info: UStatus["aif_info"]; act: Act }) {
  const { gate } = act;
  const { admin } = useSmoAdmin();
  const at = useAttempt();
  const life = lifeDays(info.hours);
  const [days, setDays] = useState(String(life ?? 30));
  const bad = renewWhy(Number(days));
  const renew = (body: object) => at.go(() => act.run("/aif/delegations", body));
  const left = info.expires === null ? null : daysLeft(info.expires);
  return (
    <div className="t-unms-deleg">
      <div className="t-unms-deleg__head">
        <b>Delegations</b>
        <span className="t-faint">what each UNMS agent may do, signed on the ledger</span>
      </div>
      <div className="t-unms-deleg__facts">
        <span className="t-faint">Expires</span>
        <span className="t-row" style={{ gap: 8 }}>
          {info.expires === null ? "not known" : stamp(info.expires * 1000)}
          {left !== null && <Pill tone={left <= 0 ? "danger" : left < 7 ? "warn" : "ok"} dot={false}>{leftText(left)}</Pill>}
        </span>
        <span className="t-faint">Lifetime</span>
        <span>{life === null ? "not known" : `${life} ${life === 1 ? "day" : "days"}`}</span>
        {info.passwords && <><span className="t-faint">Passwords</span><span>{passwordsText(info.passwords, admin)}</span></>}
      </div>
      <ErrLine text={at.err} />
      <div className="t-unms-deleg__actions">
        <label className="t-unms-deleg__life">
          <span>Change lifetime</span>
          <input type="number" className="t-input" min={1} max={365} value={days} disabled={gate.off} aria-label="Lifetime in days" onChange={(e) => setDays(e.target.value)} />
          <span className="t-faint">days</span>
        </label>
        <ConfirmAction label="Set and renew" className="t-btn" danger={false} disabled={gate.off || !!bad} title={gate.why || bad || undefined}
          question={`Renew the delegations for ${days} days?`} detail={RENEW_DETAIL} yes="Yes, set and renew" onConfirm={() => renew({ days: Number(days) })} />
        <div className="t-unms-deleg__renew">
          <ConfirmAction label="Renew now" className="t-btn" danger={false} disabled={gate.off} title={gate.why || undefined}
            question="Renew the delegations?" detail={RENEW_DETAIL} yes="Yes, renew" onConfirm={() => renew({})} />
        </div>
      </div>
    </div>
  );
}

function OutsideAif({ o }: { o: NonNullable<UStatus["outside"]["aif"]> }) {
  return (
    <div className="t-unms-warn" role="note">
      <b>Another AIF is installed outside the NMS, in {o.home}</b> ({o.running} of {o.total} containers running). The NMS does not manage it. Deploying AIF with UNMS replaces it, after a backup.
    </div>
  );
}

function AifActions({ act }: { act: Act }) {
  const { gate } = act;
  const at = useAttempt();
  return (
    <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
      <ErrLine text={at.err} />
      <ConfirmAction label="Restart AIF" className="t-btn" danger={false} disabled={gate.off} title={gate.why || undefined} question="Restart AIF?"
        detail="The Fabric network, Keycloak, the identity service and the gateway restart one after the other." yes="Yes, restart"
        onConfirm={() => at.go(() => act.run("/aif/restart", {}))} />
      <TypedConfirm label="Remove AIF" word="destroy" question="Remove AIF?" yes="Remove AIF" gate={gate}
        detail="Every UNMS agent loses tool access, and the delegations are gone. AIF's pods, its Kubernetes namespace and its data folder (identities, ledger) are removed."
        onConfirm={() => act.run("/aif/destroy", { confirm: "destroy" })} />
    </div>
  );
}

export function AifCard({ st, act }: { st: UStatus; act: Act }) {
  const a = st.aif_info;
  const boxes = a.containers;
  return (
    <Card>
      <CardHead title="AIF" meta="agent identity gateway, only for UNMS" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <Pill tone={a.installed ? "ok" : "idle"} dot={false}>{a.installed ? "installed" : "not installed"}</Pill>
          {a.installed && <span className="t-faint">{`${aifRunning(boxes)} of ${boxes.length} pods running, on Kubernetes (namespace tossi-aif)`}</span>}
        </div>
        {a.installed && <Delegations info={a} act={act} />}
        {a.installed && <BoxTable rows={boxes} />}
        {st.outside.aif && <OutsideAif o={st.outside.aif} />}
        {a.installed && <AifActions act={act} />}
      </div>
    </Card>
  );
}
