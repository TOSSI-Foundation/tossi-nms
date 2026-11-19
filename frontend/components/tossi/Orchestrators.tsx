"use client";

// The top of the agent network (operator 2026-11-19): the Multi-Domain Orchestrator, which handles every domain end to
// end, and the Multi-Agent Orchestrator, which handles every agent. They replace the "Master agent" card: the master
// IS these two. Each part is a button that opens its panel (what it does, the standard its name comes from, what it
// holds now, and where to act on it), read from the agents' /mdo and /mao views. Agents older than these views answer
// 404: the page then shows the master card as before.
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { agentsGet } from "@/utils/agents/live";
import { Drawer, Kv, ago } from "@/components/tossi/ui";

type Json = Record<string, any>;

// an agent's tier under the orchestrators (the agents' architecture.tier_of): each domain's Domain Agent, and the
// specialist agents under it; null for the orchestrators themselves and for anything else
export function tierOf(id: string): string | null {
  const a = id.toLowerCase();
  if (a.startsWith("infra-agent")) return "Cloud Domain Agent";
  if (a === "ran-supervisor-agent" || a === "ran-all-agent") return "RAN Domain Agent";
  if (/^(tossicore-(cp|upf)-agent|cu-agent|du-agent|ru-agent)/.test(a) || /^ran-.+-agent$/.test(a)) return "Specialist Agent";
  return null;
}

export function useOrchestrators() {
  const mdo = useQuery({ queryKey: ["agents", "mdo"], queryFn: () => agentsGet("mdo"), refetchInterval: 15000, retry: false });
  const mao = useQuery({ queryKey: ["agents", "mao"], queryFn: () => agentsGet("mao"), refetchInterval: 15000, retry: false });
  return { mdo: mdo.data as Json | undefined, mao: mao.data as Json | undefined };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const since = (s: unknown) => (typeof s === "number" && s > 0 ? ago(new Date(s * 1000).toISOString()) : "");
const DOMAIN: Record<string, string> = { core: "Core", ran: "RAN", cloud: "Cloud", e2e: "End to end" };

type PartId = "imf" | "cda" | "so" | "inv" | "reg" | "coord" | "ai" | "mgr" | "gate" | "audit";

function Tile({ name, value, bad, onOpen }: { name: string; value: string; bad?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className={`t-orch__part${bad ? " is-bad" : ""}`} onClick={onOpen}>
      <b>{name}</b>
      <span>{value}</span>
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

function Body({ id, mdo, mao, onAgent }: { id: PartId; mdo: Json; mao: Json; onAgent: (agent: string) => void }) {
  const imf = mdo.intent_management_function ?? {};
  const cda = mdo.cross_domain_agent ?? {};
  const inv = mdo.network_inventory ?? {};
  const reg = mao.agent_registry ?? {};
  const co = mao.action_coordinator ?? {};
  const ai = mao.ai_gateway ?? {};
  const mgr = mao.agent_manager ?? {};
  const aud = mao.audit_trail ?? {};
  const go = (href: string, text: string) => (
    <Link className="t-btn" href={href}>
      {text}
    </Link>
  );
  switch (id) {
    case "imf":
      return (
        <Section title="Recent intents">
          <Rows empty="No intent since the agents started.">
            {(imf.recent ?? []).map((r: Json) => (
              <div key={r.execution_id} className="t-orch__row">
                <b>{r.intent}</b>
                <span>{[r.status, since(r.started)].filter(Boolean).join(" · ")}</span>
              </div>
            ))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/intent", "Open the Intent page")}</div>
        </Section>
      );
    case "cda":
      return (
        <Section title={`Open incidents · network ${cda.overall ?? "unknown"}`}>
          <Rows empty="No open incident: every domain is well.">
            {(cda.incidents ?? []).map((i: Json) => (
              <Link key={i.id} href={`/incidents?id=${encodeURIComponent(i.id)}`} className="t-orch__row">
                <b>{i.title || i.root}</b>
                <span>{[DOMAIN[i.domain] ?? i.domain, i.agent, since(i.opened)].filter(Boolean).join(" · ")}</span>
              </Link>
            ))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/incidents", "Open Incidents")}</div>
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
          <Section title={`Network functions the agents watch · ${(inv.network_functions ?? []).length}`}>
            <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
              {(inv.network_functions ?? []).map((n: string) => (
                <span key={n} className="t-tag t-mono">{n}</span>
              ))}
              {!(inv.network_functions ?? []).length && <span className="t-muted">None reported yet.</span>}
            </div>
          </Section>
          <Section title={`Servers · ${(inv.servers ?? []).length}`}>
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
                  <span>{[k.times ? `seen ${k.times} times` : "", since(k.last_seen)].filter(Boolean).join(" · ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/servers", "Open Servers")}</div>
        </>
      );
    case "reg":
      return (
        <Section title={`Agents · ${reg.reporting ?? 0} of ${(reg.agents ?? []).length} reporting`}>
          <Rows empty="No agent registered.">
            {(reg.agents ?? []).map((a: Json) => (
              <button key={a.agent} type="button" className="t-orch__row" onClick={() => onAgent(a.agent)}>
                <b>{a.agent === "master" ? "MDO and MAO" : a.agent}</b>
                <span>{[a.role, DOMAIN[a.domain] ?? a.domain, a.server, a.reporting ? "reporting" : "not reporting"].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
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
                ["One problem", "one owner; a RAN layer agent that owns it keeps it"],
                ["Cause and effect", "the cause is repaired first, its effects wait"],
                ["After a change", `the thing settles ${r.settle_s ?? "?"} s before the next change`],
                ["A stopped agent", `its hold ends after ${Math.round((r.lease_expires_s ?? 0) / 60)} min`],
              ]}
            />
          </Section>
          <Section title={`Held now · ${co.leases ?? 0}`}>
            <Rows empty="No repair under way.">
              {(co.held ?? []).map((l: Json) => (
                <div key={l.root} className="t-orch__row">
                  <b>{l.fault || l.root}</b>
                  <span>{[l.holder, (l.addresses ?? []).join(", "), since(l.since)].filter(Boolean).join(" · ")}</span>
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
          <Section title={`Using the model now · ${(ai.running ?? []).length}${ai.waiting ? ` · ${ai.waiting} waiting` : ""}`}>
            <Rows empty="Nobody is using the model now.">
              {(ai.running ?? []).map((x: Json, n: number) => (
                <div key={n} className="t-orch__row">
                  <b>{x.root}</b>
                  <span>{[x.holder, x.for_s ? `${x.for_s} s` : ""].filter(Boolean).join(" · ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/models", "Open AI model")}</div>
        </>
      );
    case "mgr":
      return (
        <Section title={`Agents running · ${(mgr.instances ?? []).length}`}>
          <Rows empty="No agent bound to a server yet.">
            {(mgr.instances ?? []).map((x: Json) => (
              <button key={x.agent} type="button" className="t-orch__row" onClick={() => onAgent(x.agent)}>
                <b>{x.agent}</b>
                <span>{[x.server && `on ${x.server}`, x.stack && `watches ${x.stack}`].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
          </Rows>
          <div style={{ marginTop: 12 }}>{go("/servers", "Choose what the agents watch (Servers)")}</div>
        </Section>
      );
    case "gate":
      return (
        <Section title={mao.action_gateway?.enabled ? "On" : "Off"}>
          <div className="t-muted" style={{ lineHeight: 1.5 }}>
            Every change any agent makes goes through it: typed tools only, never free commands; the agent&apos;s token and confidence are checked; the old value is backed up; every call is recorded.
          </div>
          <div style={{ marginTop: 12 }}>{go("/changes", "Open Changes")}</div>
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
                  <span>{[c.by, since(c.ts)].filter(Boolean).join(" · ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <Section title="Recent activity">
            <Rows empty="Nothing yet.">
              {(aud.activity ?? []).map((e: Json, n: number) => (
                <div key={n} className="t-orch__row">
                  <b>{e.detail}</b>
                  <span>{[e.kind, e.agent, since(e.ts)].filter(Boolean).join(" · ")}</span>
                </div>
              ))}
            </Rows>
          </Section>
          <div>{go("/changes?view=history", "Open the history")}</div>
        </>
      );
  }
}

export function OrchestratorsTop({ mdo, mao, onAgent }: { mdo: Json; mao: Json; onAgent: (agent: string) => void }) {
  const [part, setPart] = useState<PartId | null>(null);
  const imf = mdo.intent_management_function ?? {};
  const open = Number(mdo.cross_domain_agent?.open_incidents ?? 0);
  const inv = mdo.network_inventory ?? {};
  const reg = mao.agent_registry ?? {};
  const held = Number(mao.action_coordinator?.leases ?? 0);
  const ai = mao.ai_gateway ?? {};
  const model = (ai.models ?? {}).primary as string | undefined;
  const waiting = Number(imf.readings_pending ?? 0);
  const parts: Record<PartId, { name: string; of: Json }> = {
    imf: { name: "Intent Management Function", of: imf },
    cda: { name: "Cross-Domain Agent", of: mdo.cross_domain_agent ?? {} },
    so: { name: "Service Orchestrator", of: mdo.service_orchestrator ?? {} },
    inv: { name: "Network Inventory", of: inv },
    reg: { name: "Agent Registry", of: reg },
    coord: { name: "Action Coordinator", of: mao.action_coordinator ?? {} },
    ai: { name: "AI Gateway", of: ai },
    mgr: { name: "Agent Manager", of: mao.agent_manager ?? {} },
    gate: { name: "Action Gateway", of: mao.action_gateway ?? {} },
    audit: { name: "Audit Trail", of: mao.audit_trail ?? {} },
  };
  const cur = part ? parts[part] : null;
  return (
    <>
      <div className="t-orchtop">
        <section className="t-orch__box t-orch--mdo">
          <header>
            <b>Multi-Domain Orchestrator</b>
            <span>MDO · handles {mdo.handles ?? "every domain"}</span>
          </header>
          <div className="t-orch__parts">
            <Tile name="Intent Management Function" value={`${plural((imf.recent ?? []).length, "recent intent")}${waiting ? ` · ${waiting} waiting for you` : ""}`} onOpen={() => setPart("imf")} />
            <Tile name="Cross-Domain Agent" value={open ? plural(open, "open incident") : "No open incident"} bad={open > 0} onOpen={() => setPart("cda")} />
            <Tile name="Service Orchestrator" value="gNBs matched to their core" onOpen={() => setPart("so")} />
            <Tile name="Network Inventory" value={`${plural((inv.network_functions ?? []).length, "network function")} · ${plural((inv.servers ?? []).length + 1, "server")}`} onOpen={() => setPart("inv")} />
          </div>
        </section>
        <section className="t-orch__box t-orch--mao">
          <header>
            <b>Multi-Agent Orchestrator</b>
            <span>MAO · handles {mao.handles ?? "every agent"}</span>
          </header>
          <div className="t-orch__parts t-orch__parts--3">
            <Tile name="Agent Registry" value={`${reg.reporting ?? 0} of ${plural((reg.agents ?? []).length, "agent")} reporting`} onOpen={() => setPart("reg")} />
            <Tile name="Action Coordinator" value={held ? `${plural(held, "repair")} under way` : "No repair under way"} onOpen={() => setPart("coord")} />
            <Tile name="AI Gateway" value={model ?? "No model set"} bad={!model} onOpen={() => setPart("ai")} />
            <Tile name="Agent Manager" value={`${plural((mao.agent_manager?.instances ?? []).length, "agent")} running`} onOpen={() => setPart("mgr")} />
            <Tile name="Action Gateway" value={mao.action_gateway?.enabled ? "On: every change checked" : "Off"} bad={!mao.action_gateway?.enabled} onOpen={() => setPart("gate")} />
            <Tile name="Audit Trail" value={plural(Number(mao.audit_trail?.recent_changes ?? 0), "recent change")} onOpen={() => setPart("audit")} />
          </div>
        </section>
      </div>
      <Drawer
        open={!!cur}
        onClose={() => setPart(null)}
        title={cur?.name ?? ""}
        head={cur && <span className="t-tag">{part && ["imf", "cda", "so", "inv"].includes(part) ? "MDO" : "MAO"} · {cur.of.standard}</span>}
      >
        {cur && part && (
          <>
            <div style={{ fontSize: 15.5, lineHeight: 1.5 }}>{String(cur.of.job ?? "").replace(/^./, (c) => c.toUpperCase())}.</div>
            <Body id={part} mdo={mdo} mao={mao} onAgent={(a) => { setPart(null); onAgent(a); }} />
          </>
        )}
      </Drawer>
    </>
  );
}
