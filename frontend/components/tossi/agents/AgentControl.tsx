// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Agents › Control (Q135, operator 2026-11-29: "clean, an on/off toggle instead of start / restart / stop, the Why column shows
// nothing"): every agent and TOSSI service on this server, grouped, each with its state and one on/off toggle, through the TOSSI
// Agent Control (/api/agent-control, not an agent: it works when every agent is down, which is when this page is needed). A reason shows under
// an agent only when there is one; an agent the MDO's fleet gives to a running stack says so (the MDO starts it again).
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead } from "@/components/tossi/ui";
import { failed } from "@/utils/cluster/view";
import { serviceAction, useAgentControl, type ControlledAgent } from "@/utils/services";

type Row = { id: string; name: string; tech: string; on: boolean; state: string; why: string; fleet: boolean };

const SERVICES: Record<string, string> = {
  "tossi-deploy": "TOSSI Core deploy agent", "tossi-ran-deploy": "TOSSI RAN deploy agent", "tossi-smo-deploy": "SMO deploy agent",
  "tossi-smo-ops": "SMO ops agent", "tossi-ric-deploy": "NRT RIC deploy agent", "tossi-ric-ops": "NRT RIC ops agent",
  "tossi-xapp-deploy": "xApp deploy agent", "tossi-o1-agent": "O1 agent",
};
const AGENTS: [RegExp, string][] = [
  [/^master-agent$/, "MDO (master agent)"], [/^cu-agent/, "CU agent"], [/^du-agent/, "DU agent"], [/^infra-agent/, "Infra agent"],
  [/^tossicore-cp-agent$/, "Core control-plane agent"], [/^tossicore-upf-agent$/, "UPF agent"], [/^tei-embed$/, "Embeddings"],
  [/^toolgateway$/, "Tool gateway"], [/^tossi-anaf-orchestration$/, "Orchestration center"], [/^tossi-anaf-registry$/, "Agent registry"],
  [/^tossi-anaf-sandbox$/, "Sandbox"], [/^ran-agents$/, "RAN layer agents"],
];
const WORD: Record<string, string> = { running: "Running", off: "Off", starting: "Starting…", failed: "Failed" };

/** "cu-agent-192-168-1-113" -> "CU agent on 192.168.1.113" */
function agentName(n: string): string {
  const base = AGENTS.find(([re]) => re.test(n))?.[1] ?? n;
  const m = n.match(/-(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})$/);
  return m ? `${base} on ${m[1].replace(/-/g, ".")}` : base;
}

function Group({ title, rows, admin, busy, onToggle }: { title: string; rows: Row[]; admin: boolean; busy: string; onToggle: (r: Row) => void }) {
  if (!rows.length) return null;
  return (
    <section className="t-ctl">
      <div className="t-ctl__title">{title}<span className="t-faint">{`${rows.filter((r) => r.on).length} of ${rows.length} on`}</span></div>
      <div className="t-agentlist">
        {rows.map((r) => (
          <div key={r.id} className={`t-agentlist__row is-${r.state === "failed" || (r.on && r.why) ? "bad" : r.on ? "on" : "off"}`}>
            <span className="t-ctl__name">
              <span className="t-agentlist__name">{r.name}</span>
              <span className="t-ctl__tech t-mono">{r.tech}</span>
              {r.why && <span className="t-ctl__why">{r.why}</span>}
              {r.fleet && <span className="t-ctl__note">The MDO runs it for a running stack: turned off, it comes back while that stack runs.</span>}
            </span>
            <span className="t-agentlist__state">{busy === r.id ? (r.on ? "Turning off…" : "Turning on…") : WORD[r.state] ?? r.state}</span>
            <button type="button" role="switch" aria-checked={r.on} aria-label={r.name} className={`t-switch${r.on ? " is-on" : ""}`}
              disabled={!admin || !!busy} title={admin ? (r.on ? "Turn off" : "Turn on") : "Only an admin turns agents on and off"}
              onClick={() => onToggle(r)}>
              <span />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AgentControl({ admin }: { admin: boolean }) {
  const q = useAgentControl();
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<Row | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (r: Row, verb: "start" | "stop") => {
    setAsk(null);
    setNote(null);
    setBusy(r.id);
    try {
      const res = await serviceAction(r.id, verb);
      setNote({ ok: true, text: `${r.name}: ${verb === "start" ? (res.changed === false ? "already on" : "turned on") : "turned off"}${res.note ? ` (${res.note})` : ""}` });
    } catch (e) {
      setNote({ ok: false, text: `${r.name}: ${(e as Error).message}` });
    }
    setBusy("");
    qc.invalidateQueries({ queryKey: ["services"] });
  };
  const toggle = (r: Row) => (r.on ? setAsk(r) : run(r, "start"));

  const services: Row[] = (q.data?.services ?? []).map((s) => {
    const unit = s.name.replace(/\.service$/, "");
    return { id: s.name, name: SERVICES[unit] ?? unit, tech: s.name, on: s.on, state: s.state, why: s.why ?? "", fleet: false };
  });
  const asRow = (a: ControlledAgent): Row => {
    const n = a.name.split("/")[1] ?? a.name;
    return { id: a.name, name: agentName(n), tech: a.name, on: a.on, state: a.state, why: a.why, fleet: a.fleet };
  };
  const agents = (q.data?.agents ?? []).filter((a) => !a.name.startsWith("tossi-nms/")).map(asRow);
  const ran = (q.data?.agents ?? []).filter((a) => a.name.startsWith("tossi-nms/")).map(asRow);

  return (
    <Card style={{ marginTop: 16 }}>
      <CardHead title="Control" meta={<span className="t-faint">every agent on this server, on or off; works when the agents themselves are down</span>} />
      <div className="t-card__body t-stack" style={{ gap: 18 }}>
        {failed(q) && <div className="t-banner t-banner--down"><span>{(q.error as Error)?.message}. On the server: <span className="t-mono">sudo systemctl restart tossi-agent-control.socket</span>.</span></div>}
        {(q.data?.errors ?? []).map((e) => <div key={e} className="t-banner t-banner--warn"><span>{e}</span></div>)}
        {note && <div className={`t-banner ${note.ok ? "t-banner--ok" : "t-banner--warn"}`}><span>{note.text}</span></div>}
        {ask && (
          <div className="t-banner t-banner--warn t-ctl__ask">
            <span>{`Turn off ${ask.name}? It stays off until it is turned on here${ask.fleet ? ", or the MDO starts it again for its stack" : ""}.`}</span>
            <span className="t-row" style={{ gap: 6 }}>
              <button type="button" className="t-btn t-btn--danger t-btn--sm" onClick={() => run(ask, "stop")}>Turn off</button>
              <button type="button" className="t-btn t-btn--sm" onClick={() => setAsk(null)}>Keep on</button>
            </span>
          </div>
        )}
        {!q.data && !failed(q) && <span className="t-faint">Reading…</span>}
        <Group title="Deploy agents and services" rows={services} admin={admin} busy={busy} onToggle={toggle} />
        <Group title="TOSSI Agents" rows={agents} admin={admin} busy={busy} onToggle={toggle} />
        <Group title="RAN layer agents" rows={ran} admin={admin} busy={busy} onToggle={toggle} />
      </div>
    </Card>
  );
}
