"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Icon } from "@/components/tossi/Icon";
import { failed } from "@/utils/cluster/view";
import { serviceAction, useServices } from "@/utils/services";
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
  const on = svc?.active === "active" || svc?.active === "activating";
  const down = failed(q);
  const block = !admin ? adminWhy ?? "Only an admin turns agents on and off" : down ? q.error?.message ?? "The core deploy agent is not connected" :
    !svc ? (q.data ? `${unit} is not installed on this server` : "Reading…") : busyWhy && on ? busyWhy : busy ? "Working…" : "";
  const run = async (verb: "start" | "stop") => {
    setBusy(true);
    setErr("");
    try {
      await serviceAction(unit, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    setAsk(false);
    qc.invalidateQueries({ queryKey: ["services"] });
    for (const k of invalidate) qc.invalidateQueries({ queryKey: [k] });
  };
  const name = label ?? nameOf(what);
  const state = down ? "Unknown" : !svc ? (q.data ? "Not installed" : "—") : busy ? (on ? "Stopping…" : "Starting…") : STATE[svc.active] ?? svc.active;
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

/** The core deploy agent's card (Q73/Q126). It turns the other agents on and off, so it is always on: its toggle is
 * locked; when it does not answer, the server starts it again by itself (Restart=always) and the card says what to run
 * if it stays down. */
export function CoreAgentTile() {
  const q = useServices();
  const down = failed(q);
  const name = "Core deploy agent";
  return (
    <AgentCard name={name} look={down ? "bad" : q.data ? "on" : "off"} state={down ? "Not answering" : q.data ? "Running" : "—"}
      toggle={<Toggle on={!down && !!q.data} label={name} disabled title="Always on: it turns the other agents on and off" />}
      note={down ? (
        <span>The server starts it again by itself. If it stays down, run <span className="t-mono">sudo systemctl restart tossi-deploy</span> on the core server.</span>
      ) : "Always on: it turns the other agents on and off."} />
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
