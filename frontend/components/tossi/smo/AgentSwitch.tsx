// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Icon } from "@/components/tossi/Icon";
import { failed } from "@/utils/cluster/view";
import { installAgent, INSTALLABLE, serviceAction, useServices } from "@/utils/services";
import { since, useJobs, useSmoAdmin } from "@/utils/smo/api";
import { useAuth } from "@/utils/auth";

const STATE: Record<string, string> = { active: "Running", inactive: "Off", failed: "Failed", activating: "Starting…", deactivating: "Stopping…" };
type Look = "on" | "off" | "bad" | "busy";
const LOOK: Record<string, Look> = { active: "on", inactive: "off", failed: "bad", activating: "busy", deactivating: "busy" };

/** "the SMO deploy agent" -> "SMO deploy agent" */
const nameOf = (what: string) => {
  const s = what.replace(/^the\s+/i, "");
  return /^xApp/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1);
};

/** The agent card (Q126, operator 2026-11-29: "professional, an on/off toggle, clean and clear"): name and toggle on top,
 * the state, one short line. Turning it off asks once, in the card. */
function AgentCard({ name, look, state, toggle, note }: {
  name: string; look: Look; state: string; toggle: React.ReactNode; note: React.ReactNode;
}) {
  return (
    <div className={`t-agentcard is-${look}`}>
      <div className="t-agentcard__head">
        <span className="t-agentcard__icon"><Icon.coordinator size={16} /></span>
        <span className="t-agentcard__name">{name}</span>
        {toggle}
      </div>
      <div className="t-agentcard__state">{state}</div>
      <div className="t-agentcard__note">{note}</div>
    </div>
  );
}

function Toggle({ on, label, disabled, title, onClick }: { on: boolean; label: string; disabled?: boolean; title?: string; onClick?: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={title} disabled={disabled}
      className={`t-switch${on ? " is-on" : ""}`} onClick={onClick}>
      <span />
    </button>
  );
}

/** An agent's on/off toggle (made for every page that needs an agent, operator 2026-11-28): it asks the core deploy
 * agent's agent control, never the agent itself, so it also turns a stopped agent on. Turning on what runs changes
 * nothing; turning off asks first. */
export function ServiceSwitch({ unit, label, what, stopDetail, busyWhy, adminWhy, invalidate = [] }: {
  unit: string; label?: string; what: string; stopDetail?: string; busyWhy?: string; adminWhy?: string; invalidate?: string[];
}) {
  const q = useServices();
  const qc = useQueryClient();
  const admin = useAuth().user?.role === 1;
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const svc = q.data?.services.find((s) => s.name === unit);
  // not on this server yet: turning it on installs it first (the core deploy agent's install step), then starts it
  const canInstall = !svc && !!q.data && INSTALLABLE.has(unit);
  const [installing, setInstalling] = useState(false);
  const on = svc?.active === "active" || svc?.active === "activating";
  // one read that failed (a busy server, a dropped connection) keeps the last answer and the switch: "Unknown" only after
  // 15 s with no answer (operator 2026-12-06: the card stuck on "Unknown / NetworkError" and could not be switched)
  const down = failed(q) && (!q.data || Date.now() - q.dataUpdatedAt > 15_000);
  const retrying = failed(q) && !down;
  const block = !admin ? adminWhy ?? "Only an admin turns agents on and off" : down ? (/NetworkError|Failed to fetch|Load failed/i.test(q.error?.message ?? "") ? "TOSSI Agent Control is not answering: tried again every 5 s" : q.error?.message ?? "TOSSI Agent Control is not connected to this NMS") :
    !svc ? (q.data ? (canInstall ? "" : `${unit} is not installed on this server`) : "Reading…") : busyWhy && on ? busyWhy : busy ? "Working…" : "";
  const run = async (verb: "start" | "stop") => {
    setBusy(true);
    setErr("");
    try {
      if (verb === "start" && canInstall) {
        setInstalling(true);
        await installAgent(unit);
        setInstalling(false);
      }
      await serviceAction(unit, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setInstalling(false);
    setBusy(false);
    setAsk(false);
    qc.invalidateQueries({ queryKey: ["services"] });
    for (const k of invalidate) qc.invalidateQueries({ queryKey: [k] });
  };
  const name = label ?? nameOf(what);
  const state = down ? "Not answering" : installing ? "Installing…" : !svc ? (q.data ? "Not installed" : "—") : busy ? (on ? "Stopping…" : "Starting…") : STATE[svc.active] ?? svc.active;
  const look: Look = down || !svc ? "off" : busy ? "busy" : LOOK[svc.active] ?? "off";
  const note = ask ? (
    <span className="t-agentcard__ask">
      <span>{`Turn off ${what}? ${stopDetail ?? "What it does stops until it is turned on again."}`}</span>
      <span className="t-row" style={{ gap: 6 }}>
        <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={busy} onClick={() => run("stop")}>Turn off</button>
        <button type="button" className="t-btn t-btn--sm" disabled={busy} onClick={() => setAsk(false)}>Keep on</button>
      </span>
    </span>
  ) : err ? (
    <span className="t-agentcard__err">{err}</span>
  ) : block && block !== "Reading…" ? (
    block
  ) : retrying ? (
    "Not answering for a moment: trying again. The state shown is its last one."
  ) : canInstall ? (
    installing ? "Installing it on this server: about a minute, then it starts." : "Not on this server yet: turn it on to install and start it."
  ) : svc?.active === "failed" ? (
    "It stopped with an error: turn it on to start it again."
  ) : on ? (
    svc?.since ? `Up for ${since(svc.since)}. Turn it off with the switch.` : "Turn it off with the switch."
  ) : (
    "Turn it on to deploy from this page."
  );
  return (
    <AgentCard name={name} look={look} state={state} note={note}
      toggle={<Toggle on={on} label={name} disabled={!!block} title={block || (on ? "Turn off" : "Turn on")} onClick={() => (on ? setAsk(true) : run("start"))} />} />
  );
}

/** The TOSSI Core deploy agent's card (Q137): turned on and off through TOSSI Agent Control like every other agent. */
export function CoreAgentTile() {
  return (
    <ServiceSwitch unit="tossi-deploy" label="TOSSI Core deploy agent" what="the TOSSI Core deploy agent" invalidate={["deploy"]}
      stopDetail="Deploying TOSSI Core and the Deploy page's plans stop until it is on again; TOSSI Core keeps running." />
  );
}

/** The SMO deploy agent's toggle: not while an SMO deploy runs, the SMO pages' admin wording. */
export function AgentSwitch() {
  const { admin, why } = useSmoAdmin();
  const jobs = useJobs();
  const running = (jobs.data ?? []).some((j) => j.state === "running");
  return (
    <ServiceSwitch unit="tossi-smo-deploy" what="the SMO deploy agent" invalidate={["smo"]} adminWhy={admin ? undefined : why}
      busyWhy={running ? "A deploy is running." : undefined}
      stopDetail="Deploying, the server list and the install history stop until it is turned on again. The pages keep showing live data from the cluster." />
  );
}
