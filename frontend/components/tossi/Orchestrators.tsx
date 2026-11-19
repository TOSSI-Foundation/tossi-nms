"use client";

// The master seen as what it is (operator decision 2026-11-19): the Multi-Domain Orchestrator (MDO, the network job)
// and the Multi-Agent Orchestrator (MAO, the agent-team job), each part in its own box with one live value, read from
// the agents' /mdo and /mao views. Agents older than these views answer 404: the card is then left out, and the page
// is as it was.
import { useQuery } from "@tanstack/react-query";
import { agentsGet } from "@/utils/agents/live";
import { Card, CardHead } from "@/components/tossi/ui";

type Json = Record<string, any>;

// an agent's tier under the orchestrators (the agents' architecture.tier_of): each domain's Domain Agent, and the
// specialist agents under it; null for the master itself and for anything else
export function tierOf(id: string): string | null {
  const a = id.toLowerCase();
  if (a.startsWith("infra-agent")) return "Cloud Domain Agent";
  if (a === "ran-supervisor-agent" || a === "ran-all-agent") return "RAN Domain Agent";
  if (/^(tossicore-(cp|upf)-agent|cu-agent|du-agent|ru-agent)/.test(a) || /^ran-.+-agent$/.test(a)) return "Specialist Agent";
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Part({ name, value, bad }: { name: string; value: string; bad?: boolean }) {
  return (
    <div className={`t-orch__part${bad ? " is-bad" : ""}`}>
      <b>{name}</b>
      <span>{value}</span>
    </div>
  );
}

export function Orchestrators() {
  const mdo = useQuery({ queryKey: ["agents", "mdo"], queryFn: () => agentsGet("mdo"), refetchInterval: 15000, retry: false });
  const mao = useQuery({ queryKey: ["agents", "mao"], queryFn: () => agentsGet("mao"), refetchInterval: 15000, retry: false });
  const d = mdo.data as Json | undefined;
  const m = mao.data as Json | undefined;
  if (!d || !m) return null;
  const imf = d.intent_management_function ?? {};
  const cda = d.cross_domain_agent ?? {};
  const inv = d.network_inventory ?? {};
  const open = Number(cda.open_incidents ?? 0);
  const waiting = Number(imf.readings_pending ?? 0);
  const leases = Number(m.arbitration_function?.leases ?? 0);
  const ai = m.ai_gateway ?? {};
  const model = (ai.models ?? {}).primary as string | undefined;
  return (
    <Card style={{ marginBottom: 16 }}>
      <CardHead title="Orchestrators" meta="what must hold end to end, and which agent does each piece" />
      <div className="t-orch">
        <section className="t-orch__box t-orch--mdo">
          <header>
            <b>Multi-Domain Orchestrator</b>
            <span>MDO · the network</span>
          </header>
          <div className="t-orch__parts">
            <Part name="Intent Management Function" value={`${plural((imf.recent ?? []).length, "recent intent")}${waiting ? ` · ${waiting} waiting for you` : ""}`} />
            <Part name="Cross-Domain Agent" value={open ? `${plural(open, "open incident")}` : "No open incident"} bad={open > 0} />
            <Part name="Service Orchestrator" value="Core and RAN links, in the Core Deployment Agent" />
            <Part name="Network Inventory" value={`${plural(Number(inv.nf_instances ?? 0), "NF instance")} · ${plural(Number(inv.known_good_stacks ?? 0), "known-good stack")}`} />
          </div>
        </section>
        <section className="t-orch__box t-orch--mao">
          <header>
            <b>Multi-Agent Orchestrator</b>
            <span>MAO · the agents</span>
          </header>
          <div className="t-orch__parts">
            <Part name="Agent Registry" value={plural((m.agent_registry?.agents ?? []).length, "agent")} />
            <Part name="Arbitration Function" value={leases ? `${plural(leases, "repair lease")} held` : "No repair under way"} />
            <Part name="AI Gateway" value={model ? `${model}${ai.waiting ? ` · ${ai.waiting} waiting` : ""}` : "No model set"} bad={!model} />
            <Part name="Agent Lifecycle Manager" value={`${plural((m.agent_lifecycle_manager?.instances ?? []).length, "agent instance")} bound`} />
            <Part name="Action Gateway" value={m.action_gateway?.enabled ? "On: every change checked and audited" : "Off"} bad={!m.action_gateway?.enabled} />
            <Part name="Audit Trail" value={`${plural(Number(m.audit_trail?.recent_changes ?? 0), "recent change")}`} />
          </div>
        </section>
      </div>
    </Card>
  );
}
