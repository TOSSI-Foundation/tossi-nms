// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The agentic layer as it is built (operator decision 2026-11-19): ONE Multi-Domain Orchestrator (MDO) on top, which
// covers every domain and decides what must be done; ONE Multi-Agent Orchestrator (MAO) per domain, heading its column of
// the Overview's topology (each opens its family's tab); and ONE set of shared services under everyone (one lock, one
// model pool, one registry, one gate, one record), because a fault can cross domains. Read from the agents' /mdo and
// /shared views; every box opens its panel. Agents older than these views answer 404: the Overview then shows no MDO box.
// The master names the server domain "cloud": on screen it is Infrastructure (operator 2026-12-08).
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { agentName, agentsGet } from "@/utils/agents/live";
import { Drawer, Kv, ago } from "@/components/tossi/ui";

type Json = Record<string, any>;

export function useOrchestrators() {
  const mdo = useQuery({ queryKey: ["agents", "mdo"], queryFn: () => agentsGet("mdo"), refetchInterval: 15000, retry: false });
  const shared = useQuery({ queryKey: ["agents", "shared"], queryFn: () => agentsGet("shared"), refetchInterval: 15000, retry: false });
  return { mdo: mdo.data as Json | undefined, shared: shared.data as Json | undefined };
}

export type PanelId = "imf" | "cda" | "so" | "inv" | "reg" | "coord" | "ai" | "mgr" | "gate" | "audit";
// the Agents page's families -> the MDO's domain keys
export const DOMAIN_KEY: Record<string, "core" | "ran" | "cloud" | "smo"> = { core: "core", ran: "ran", infra: "cloud", smo: "smo" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const since = (s: unknown) => (typeof s === "number" && s > 0 ? ago(new Date(s * 1000).toISOString()) : "");
const DOMAIN: Record<string, string> = { core: "Core", ran: "RAN", cloud: "Infrastructure", smo: "SMO", e2e: "End to end", master: "Coordination" };

// what each box is called on screen and what it does, in plain words (the agents' views carry the same jobs)
const TITLE: Record<PanelId, string> = {
  imf: "Intents",
  cda: "Incidents",
  so: "Service orchestration",
  inv: "Inventory",
  reg: "Agent registry",
  coord: "Action coordinator",
  ai: "AI gateway",
  mgr: "Agent manager",
  gate: "Tool gateway",
  audit: "Audit trail",
};

/** one figure of the MDO or of the shared services: its name, its value; it opens its panel */
function Cell({ name, value, bad, onOpen }: { name: string; value: string; bad?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className={`t-topo2__cell${bad ? " is-bad" : ""}`} onClick={onOpen}>
      <span>{name}</span>
      <b>{value}</b>
    </button>
  );
}

function Rows({ children, empty }: { children: ReactNode[]; empty: string }) {
  return children.length ? <div className="t-orch__rows">{children}</div> : <div className="t-muted">{empty}</div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="t-section-title">{title}</div>
      {children}
    </div>
  );
}

const go = (href: string, text: string) => (
  <Link className="t-btn" href={href}>
    {text}
  </Link>
);

// the top of the topology: the MDO and what it holds
export function MdoTop({ mdo, onOpen }: { mdo: Json; onOpen: (p: PanelId) => void }) {
  const imf = mdo.intent_management_function ?? {};
  const open = Number(mdo.cross_domain_agent?.open_incidents ?? 0);
  const inv = mdo.network_inventory ?? {};
  const waiting = Number(imf.readings_pending ?? 0);
  return (
    <section className="t-topo2__mdo">
      <header>
        <h3>Multi-Domain Orchestrator</h3>
        <p>Finds the root cause across domains and coordinates every repair.</p>
      </header>
      <div className="t-topo2__cells">
        <Cell name={TITLE.cda} value={open ? plural(open, "open incident") : "None open"} bad={open > 0} onOpen={() => onOpen("cda")} />
        <Cell name={TITLE.imf} value={waiting ? `${waiting} waiting for an answer` : plural((imf.recent ?? []).length, "recent intent")} onOpen={() => onOpen("imf")} />
        <Cell name={TITLE.inv} value={`${plural((inv.network_functions ?? []).length, "function")}, ${plural((inv.servers ?? []).length + 1, "server")}`} onOpen={() => onOpen("inv")} />
        <Cell name={TITLE.so} value="Core deploy agent" onOpen={() => onOpen("so")} />
      </div>
    </section>
  );
}

// the foot of the topology: what every agent shares
export function SharedStrip({ shared, onOpen }: { shared: Json; onOpen: (p: PanelId) => void }) {
  const reg = shared.agent_registry ?? {};
  const held = Number(shared.action_coordinator?.leases ?? 0);
  const model = (shared.ai_gateway?.models ?? {}).primary as string | undefined;
  return (
    <section className="t-topo2__shared">
      <h3>Shared services</h3>
      <div className="t-topo2__cells">
        <Cell name={TITLE.coord} value={held ? `${plural(held, "repair")} running` : "No repair running"} onOpen={() => onOpen("coord")} />
        <Cell name={TITLE.ai} value={model ?? "No model set"} bad={!model} onOpen={() => onOpen("ai")} />
        <Cell name={TITLE.reg} value={`${reg.reporting ?? 0} of ${(reg.agents ?? []).length} reporting`} onOpen={() => onOpen("reg")} />
        <Cell name={TITLE.mgr} value={`${plural((shared.agent_manager?.instances ?? []).length, "agent")} running`} onOpen={() => onOpen("mgr")} />
        <Cell name={TITLE.gate} value={shared.action_gateway?.enabled ? "On" : "Off"} bad={!shared.action_gateway?.enabled} onOpen={() => onOpen("gate")} />
        <Cell name={TITLE.audit} value={plural(Number(shared.audit_trail?.recent_changes ?? 0), "recent change")} onOpen={() => onOpen("audit")} />
      </div>
    </section>
  );
}

function Body({ id, mdo, shared, onAgent }: { id: PanelId; mdo: Json; shared: Json; onAgent: (agent: string) => void }) {
  const imf = mdo.intent_management_function ?? {};
  const cda = mdo.cross_domain_agent ?? {};
  const inv = mdo.network_inventory ?? {};
  const reg = shared.agent_registry ?? {};
  const co = shared.action_coordinator ?? {};
  const ai = shared.ai_gateway ?? {};
  const mgr = shared.agent_manager ?? {};
  const aud = shared.audit_trail ?? {};
  const agentRow = (a: string, text: string) => (
    <button key={a} type="button" className="t-orch__row" onClick={() => onAgent(a)}>
      <b>{agentName(a)}</b>
      <span>{text}</span>
    </button>
  );
  switch (id) {
    case "imf":
      return (
        <Section title="Recent intents">
          <Rows empty="No intent since the agents started.">
            {(imf.recent ?? []).map((r: Json) => (
              <div key={r.execution_id} className="t-orch__row">
                <b>{r.intent}</b>
                <span>{[r.status, since(r.started)].filter(Boolean).join(", ")}</span>
              </div>
            ))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/agents/intent", "Open the Intent page")}</div>
        </Section>
      );
    case "cda":
      return (
        <Section title={`Open incidents, network ${cda.overall ?? "unknown"}`}>
          <Rows empty="No open incident: every domain is well.">
            {(cda.incidents ?? []).map((i: Json) => (
              <Link key={i.id} href={`/agents/incidents?id=${encodeURIComponent(i.id)}`} className="t-orch__row">
                <b>{i.title || i.root}</b>
                <span>{[DOMAIN[i.domain] ?? i.domain, i.agent, since(i.opened)].filter(Boolean).join(", ")}</span>
              </Link>
            ))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/agents/incidents", "Open Incidents")}</div>
        </Section>
      );
    case "so":
      return (
        <Section title="Where it runs">
          <div className="t-muted" style={{ lineHeight: 1.5 }}>Today: {mdo.service_orchestrator?.runs_in}.</div>
          <div style={{ marginTop: 12 }}>{go("/deploy", "Open Deploy")}</div>
        </Section>
      );
    case "inv":
      return (
        <>
          <Section title={`Network functions monitored by TOSSI Agents, ${(inv.network_functions ?? []).length}`}>
            <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
              {(inv.network_functions ?? []).map((n: string) => (
                <span key={n} className="t-tag t-mono">{n}</span>
              ))}
              {!(inv.network_functions ?? []).length && <span className="t-muted">None reported yet.</span>}
            </div>
          </Section>
          <Section title={`Servers, ${(inv.servers ?? []).length}`}>
            <Rows empty="Only the TOSSI host.">
              {(inv.servers ?? []).map((s: Json) => (
                <div key={s.name} className="t-orch__row">
                  <b className="t-mono">{s.address || s.name}</b>
                  <span>{s.connected ? "connected" : "not connected"}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <Section title="Stacks that delivered service (known good)">
            <Rows empty="None yet.">
              {(inv.known_good ?? []).map((k: Json, n: number) => (
                <div key={n} className="t-orch__row">
                  <b>{(k.servers ?? []).join(", ") || "—"}</b>
                  <span>{[k.times ? `seen ${k.times} times` : "", since(k.last_seen)].filter(Boolean).join(", ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/system/servers", "Open Servers")}</div>
        </>
      );
    case "reg":
      return (
        <Section title={`Agents, ${reg.reporting ?? 0} of ${(reg.agents ?? []).length} reporting`}>
          <Rows empty="No agent registered.">
            {(reg.agents ?? []).map((a: Json) =>
              agentRow(a.agent, [DOMAIN[a.domain] ?? a.domain, a.server, a.reporting ? "reporting" : "not reporting"].filter(Boolean).join(", ")),
            )}
          </Rows>
        </Section>
      );
    case "coord": {
      const r = co.rules ?? {};
      return (
        <>
          <Section title="How it decides">
            <Kv
              rows={[
                ["Different things", `repaired at the same time, ${r.max_parallel ?? "?"} at most; the last slot is kept for faults on live phones and gNBs`],
                ["The same thing", "one repair at a time; the next waits"],
                ["One problem", "one owner; the domain's MAO decides which of its agents"],
                ["Cause and effect", "the cause is repaired first, its effects wait"],
                ["After a change", `the thing settles ${r.settle_s ?? "?"} s before the next change`],
                ["A stopped agent", `its hold ends after ${Math.round((r.lease_expires_s ?? 0) / 60)} min`],
              ]}
            />
          </Section>
          <Section title={`Holding it now, ${co.leases ?? 0}`}>
            <Rows empty="No repair under way.">
              {(co.held ?? []).map((l: Json) => (
                <div key={l.root} className="t-orch__row">
                  <b>{l.fault || l.root}</b>
                  <span>{[l.holder, (l.addresses ?? []).join(", "), since(l.since)].filter(Boolean).join(", ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
        </>
      );
    }
    case "ai":
      return (
        <>
          <Section title="Models">
            <Kv rows={Object.entries(ai.models ?? {}).map(([role, name]) => [role === "rca" ? "Root cause" : "Main", String(name)]) as [string, ReactNode][]} />
            {!Object.keys(ai.models ?? {}).length && <div className="t-muted">No model set: the agents repair only causes they measure and fixes they learned.</div>}
          </Section>
          <Section title={`Using a model now, ${(ai.running ?? []).length}${ai.waiting ? `, ${ai.waiting} waiting` : ""}`}>
            <Rows empty="Nobody is using a model now.">
              {(ai.running ?? []).map((x: Json, n: number) => (
                <div key={n} className="t-orch__row">
                  <b>{x.root}</b>
                  <span>{[x.holder, x.for_s ? `${x.for_s} s` : ""].filter(Boolean).join(", ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/system/models", "Open AI model")}</div>
        </>
      );
    case "mgr":
      return (
        <Section title={`Agents running, ${(mgr.instances ?? []).length}`}>
          <Rows empty="No agent bound to a server yet.">
            {(mgr.instances ?? []).map((x: Json) => agentRow(x.agent, [x.server && `on ${x.server}`, x.stack && `monitors ${x.stack}`].filter(Boolean).join(", ")))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/system/servers", "Select what TOSSI Agents monitor (Servers)")}</div>
        </Section>
      );
    case "gate":
      return (
        <Section title={shared.action_gateway?.enabled ? "On" : "Off"}>
          <div className="t-muted" style={{ lineHeight: 1.5 }}>
            Every change any agent makes goes through it: typed tools only, never free commands; the agent&apos;s token and confidence are checked; the old value is backed up; every call is recorded.
          </div>
          <div style={{ marginTop: 12 }}>{go("/agents/changes", "Open Changes")}</div>
        </Section>
      );
    case "audit":
      return (
        <>
          <Section title="Recent changes">
            <Rows empty="No change since the agents started.">
              {(aud.changes ?? []).map((c: Json) => (
                <div key={c.id} className="t-orch__row">
                  <b>{c.action} {c.target}</b>
                  <span>{[c.by, since(c.ts)].filter(Boolean).join(", ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <Section title="Recent activity">
            <Rows empty="Nothing yet.">
              {(aud.activity ?? []).map((e: Json, n: number) => (
                <div key={n} className="t-orch__row">
                  <b>{e.detail}</b>
                  <span>{[e.kind, e.agent, since(e.ts)].filter(Boolean).join(", ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/agents/changes?view=history", "Open the history")}</div>
        </>
      );
  }
}

// one panel for every box: what it does in plain words, what it holds now, where to act
export function OrchDrawer({ panel, mdo, shared, onClose, onAgent }: { panel: PanelId | null; mdo?: Json; shared?: Json; onClose: () => void; onAgent: (a: string) => void }) {
  const where: Record<PanelId, string> = { imf: "MDO", cda: "MDO", so: "MDO", inv: "MDO", reg: "Shared", coord: "Shared", ai: "Shared", mgr: "Shared", gate: "Shared", audit: "Shared" };
  const job = (p: PanelId): string => {
    const of: Record<string, Json | undefined> = { imf: mdo?.intent_management_function, cda: mdo?.cross_domain_agent, so: mdo?.service_orchestrator, inv: mdo?.network_inventory, reg: shared?.agent_registry, coord: shared?.action_coordinator, ai: shared?.ai_gateway, mgr: shared?.agent_manager, gate: shared?.action_gateway, audit: shared?.audit_trail };
    return String(of[p]?.job ?? "").replace(/^./, (c) => c.toUpperCase());
  };
  return (
    <Drawer open={!!panel && !!mdo && !!shared} onClose={onClose} title={panel ? TITLE[panel] : ""} head={panel && <span className="t-tag">{where[panel]}</span>}>
      {panel && mdo && shared && (
        <>
          {job(panel) && <div style={{ fontSize: 15.5, lineHeight: 1.5 }}>{`${job(panel).replace(/\.$/, "")}.`}</div>}
          <Body id={panel} mdo={mdo} shared={shared} onAgent={(a) => { onClose(); onAgent(a); }} />
        </>
      )}
    </Drawer>
  );
}

export function useOrchPanel() {
  return useState<PanelId | null>(null);
}
