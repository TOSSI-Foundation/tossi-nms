"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Card, CardHead, PageHead, Pill, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { AgentGlyph } from "@/components/tossi/agentsUi";
import { useAgents } from "@/utils/agents/hooks";
import { useOpsStatus } from "@/utils/smo/ops-api";
import { useSmoStatus, useTargets as useSmoTargets } from "@/utils/smo/api";
import { useRegistration, useRicStatus, useTargets as useRicTargets } from "@/utils/ric/api";
import { useRans } from "@/utils/o1/api";

// The SMO tab of Agents: TOSSI SMO's agents (the SMO team's) in the same shape as the TOSSI and RAN agent networks. The MDO
// on top coordinates them (its shared change lock, its AI gateway); the SMO MAO, inside the MDO, heads the SMO domain; under
// it the agent that operates the SMO, and the three that deploy and connect (they tell the MDO what they deployed, and hold
// its lock while they change an SMO or a RIC).

const SUB = "TOSSI SMO's agents: one operates the SMO, three deploy and connect it.";

type Phase = "idle" | "deploying" | "healthy" | "partial" | "degraded" | "failing";
const PHASE_TONE: Record<Phase, Tone> = { idle: "idle", deploying: "info", healthy: "ok", partial: "warn", degraded: "warn", failing: "danger" };
const PHASE_TEXT: Record<Phase, string> = { idle: "nothing deployed", deploying: "deploying", healthy: "healthy", partial: "partly up", degraded: "degraded", failing: "failing" };
const phaseTone = (p?: string | null): Tone => PHASE_TONE[(p ?? "idle") as Phase] ?? "idle";
const phaseText = (p?: string | null) => PHASE_TEXT[(p ?? "idle") as Phase] ?? String(p);
const down = (e: unknown) => (e instanceof Error ? e.message : "not answering");
const where = (t?: string | null) => (!t || t === "host" ? "this server" : t);

function SmoCard({ name, role, state, tone, rows, links }: {
  name: string;
  role: string;
  state: string;
  tone: Tone;
  rows: { label: string; value: ReactNode }[];
  links: { href: string; label: string }[];
}) {
  return (
    <div className="t-agent t-dom--smo">
      <div className="t-agent__band">
        <AgentGlyph domain="smo" size={36} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-agent__name">{name}</div>
          <div className="t-agent__where">{role}</div>
        </div>
        <Pill tone={tone}>{state}</Pill>
      </div>
      <div className="t-agent__body">
        <dl className="t-smonet__rows">
          {rows.map((r) => (
            <div key={r.label} style={{ display: "contents" }}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="t-agent__foot t-smonet__links">
        {links.map((l) => (
          <Link key={l.href} className="t-btn t-btn--sm" href={l.href}>
            {l.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

function OpsAgent() {
  const q = useOpsStatus(10_000);
  const s = q.data;
  const links = [{ href: "/smo/ops", label: "Ops agent" }];
  if (!s)
    return <SmoCard name="SMO ops agent" role="Watches and fixes the SMO" state={q.isPending ? "reading" : "not answering"}
      tone={q.isPending ? "idle" : "warn"} rows={[{ label: "Agent", value: q.isPending ? "…" : down(q.error) }]} links={links} />;
  const i = s.incidents;
  return (
    <SmoCard name="SMO ops agent" role="Watches and fixes the SMO"
      state={s.error ? "in error" : s.governance.frozen ? "kill switch on" : s.gate.may_act ? "watching" : "holding"}
      tone={s.error ? "danger" : s.governance.frozen ? "warn" : "ok"}
      rows={[
        { label: "Autonomy", value: `${s.governance.autonomy} · ${String(s.governance.label).split(":")[0]}` },
        { label: "Watches", value: s.namespaces.length ? s.namespaces.join(", ") : "no SMO yet" },
        { label: "Incidents", value: `${i.open} open${i.waiting_for_operator ? `, ${i.waiting_for_operator} waiting for you` : ""}` },
        { label: "Learned fixes", value: String(s.learned) },
      ]}
      links={links} />
  );
}

function SmoDeployAgent() {
  const t = useSmoTargets();
  const target = t.data?.selected;
  const s = useSmoStatus(target, 10_000).data;
  const answering = !!t.data;
  return (
    <SmoCard name="SMO deploy agent" role="Installs the SMO"
      state={!answering ? (t.isPending ? "reading" : "not answering") : s?.deploying ? "deploying" : phaseText(s?.phase)}
      tone={!answering ? (t.isPending ? "idle" : "warn") : s?.deploying ? "info" : phaseTone(s?.phase)}
      rows={answering ? [
        { label: "Server", value: where(target) },
        { label: "SMO", value: s?.deployed ? `${s.flavour ?? "SMO"}` : "not deployed" },
      ] : [{ label: "Agent", value: t.isPending ? "…" : down(t.error) }]}
      links={[{ href: "/smo/deploy", label: "Deploy" }, { href: "/smo/components", label: "Components" }]} />
  );
}

function RicDeployAgent() {
  const t = useRicTargets();
  const target = t.data?.selected;
  const s = useRicStatus(target, 10_000).data;
  const rics = useRegistration(20_000).data?.rics ?? [];
  const answering = !!t.data;
  return (
    <SmoCard name="Near-RT RIC deploy agent" role="Installs the Near-RT RIC"
      state={!answering ? (t.isPending ? "reading" : "not answering") : s?.deploying ? "deploying" : phaseText(s?.phase)}
      tone={!answering ? (t.isPending ? "idle" : "warn") : s?.deploying ? "info" : phaseTone(s?.phase)}
      rows={answering ? [
        { label: "Server", value: where(target) },
        { label: "In the SMO", value: rics.length ? `${rics.filter((r) => r.available).length} of ${rics.length} available` : "none registered" },
      ] : [{ label: "Agent", value: t.isPending ? "…" : down(t.error) }]}
      links={[{ href: "/ric/deploy", label: "Deploy" }, { href: "/ric/components", label: "Components" }]} />
  );
}

function O1Agent() {
  const q = useRans(10_000);
  const rans = q.data;
  const bad = (rans ?? []).filter((r) => r.phase === "failing" || r.phase === "degraded").length;
  return (
    <SmoCard name="O1 integration agent" role="Connects each RAN over O1"
      state={!rans ? (q.isPending ? "reading" : "not answering") : bad ? `${bad} with problems` : rans.length ? "connected" : "no RAN yet"}
      tone={!rans ? (q.isPending ? "idle" : "warn") : bad ? "warn" : rans.length ? "ok" : "idle"}
      rows={rans ? [{ label: "RANs", value: rans.length ? rans.map((r) => r.name).slice(0, 3).join(", ") + (rans.length > 3 ? ` +${rans.length - 3}` : "") : "none" }]
        : [{ label: "Agent", value: q.isPending ? "…" : down(q.error) }]}
      links={[{ href: "/o1/overview", label: "O1 overview" }, { href: "/o1/setup", label: "Setup" }]} />
  );
}

const COLS = [
  { key: "ops", title: "Operations", sub: "watches and repairs the SMO", count: 1, cards: <OpsAgent /> },
  { key: "deploy", title: "Deploy and connect", sub: "SMO, Near-RT RIC, O1", count: 3, cards: <><SmoDeployAgent /><RicDeployAgent /><O1Agent /></> },
];

export function SmoAgents({ tabs }: { tabs?: ReactNode }) {
  const master = useAgents().data?.agents.find((a) => a.domain === "master");
  return (
    <>
      <PageHead title="Agents" sub={SUB} />
      {tabs}
      <Card>
        <CardHead title="SMO agent network" meta="4 agents · coordinated by the MDO" />
        <div className="t-agentnet t-smonet">
          <div className="t-agentnet__top">
            <div className="t-ranet__sup">
              <div className="t-agent t-dom--master">
                <div className="t-agent__band">
                  <AgentGlyph domain="master" size={36} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t-agent__name">MDO</div>
                    <div className="t-agent__where">{master?.target || "TOSSI host"}</div>
                  </div>
                </div>
                <div className="t-agent__body">
                  <div className="t-agent__role">One change lock and one AI gateway for every agent</div>
                </div>
              </div>
            </div>
          </div>
          <div className="t-agentnet__trunk" />
          <div className="t-agentnet__top">
            <div className="t-ranet__sup">
              <div className="t-agent t-dom--smo">
                <div className="t-agent__band">
                  <AgentGlyph domain="smo" size={36} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t-agent__name">SMO MAO</div>
                    <div className="t-agent__where">inside the MDO</div>
                  </div>
                </div>
                <div className="t-agent__body">
                  <div className="t-agent__role">Heads the SMO domain</div>
                </div>
              </div>
            </div>
          </div>
          <div className="t-agentnet__trunk" />
          <div className="t-agentnet__bus" />
          <div className="t-agentnet__cols">
            {COLS.map((c) => (
              <div key={c.key} className="t-agentcol t-dom--smo">
                <div className="t-agentcol__drop" />
                <div className="t-agentcol__head">
                  <div style={{ minWidth: 0 }}>
                    <div className="t-agentcol__title">{c.title}</div>
                    <div className="t-agentcol__sub">{c.sub}</div>
                  </div>
                  <span className="t-agentcol__count">{c.count}</span>
                </div>
                <div className="t-agentcol__list">{c.cards}</div>
              </div>
            ))}
          </div>
          <div className="t-faint" style={{ marginTop: 14, display: "flex", gap: 6, alignItems: "center" }}>
            <Icon.info size={14} stroke="var(--text-faint)" />
            Every change to an SMO or a RIC holds the MDO&apos;s change lock first.
          </div>
        </div>
      </Card>
    </>
  );
}
