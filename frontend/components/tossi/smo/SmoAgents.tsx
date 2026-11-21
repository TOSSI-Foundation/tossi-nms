"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Card, CardHead, PageHead, Pill, type Tone } from "@/components/tossi/ui";
import { useOpsStatus } from "@/utils/smo/ops-api";
import { useSmoStatus, useTargets as useSmoTargets } from "@/utils/smo/api";
import { useRegistration, useRicStatus, useTargets as useRicTargets } from "@/utils/ric/api";
import { useRans } from "@/utils/o1/api";

// The SMO tab of Agents: the agents of TOSSI SMO (the SMO team's), each with its state and its own pages. Like the RAN
// tab, they are their own network: they report to the TossiAN master (an SMO or a RIC they deploy is watched there) and
// every change they make holds the platform's change lock.

const SUB = "The SMO side's agents: who deploys the SMO and the Near-RT RIC, who watches and fixes the SMO, who connects each RAN over O1.";

type Phase = "idle" | "deploying" | "healthy" | "partial" | "degraded" | "failing";
const PHASE_TONE: Record<Phase, Tone> = { idle: "idle", deploying: "info", healthy: "ok", partial: "warn", degraded: "warn", failing: "danger" };
const PHASE_TEXT: Record<Phase, string> = { idle: "nothing deployed", deploying: "deploying", healthy: "healthy", partial: "partly up", degraded: "degraded", failing: "failing" };
const phaseTone = (p?: string | null): Tone => PHASE_TONE[(p ?? "idle") as Phase] ?? "idle";
const phaseText = (p?: string | null) => PHASE_TEXT[(p ?? "idle") as Phase] ?? String(p);

function AgentCard({ name, role, state, tone, rows, links }: {
  name: string;
  role: string;
  state: string;
  tone: Tone;
  rows: { label: string; value: ReactNode }[];
  links: { href: string; label: string }[];
}) {
  return (
    <Card bar="sea">
      <CardHead title={name} meta={<Pill tone={tone}>{state}</Pill>} />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <span className="t-faint">{role}</span>
        <dl className="t-smo-agent__rows">
          {rows.map((r) => (
            <div key={r.label} className="t-smo-agent__row">
              <dt className="t-faint">{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
        <div className="t-smo-agent__links">
          {links.map((l) => (
            <Link key={l.href} className="t-btn t-btn--sm" href={l.href}>
              {l.label}
            </Link>
          ))}
        </div>
      </div>
    </Card>
  );
}

const down = (e: unknown) => (e instanceof Error ? e.message : "not answering");

function OpsAgent() {
  const q = useOpsStatus(10_000);
  const s = q.data;
  if (!s)
    return (
      <AgentCard name="SMO ops agent" role="Watches the SMO's pods, lets the model find the cause, and fixes it as its autonomy level allows."
        state={q.isPending ? "reading" : "not answering"} tone={q.isPending ? "idle" : "warn"}
        rows={[{ label: "Agent", value: q.isPending ? "…" : down(q.error) }]} links={[{ href: "/smo/ops", label: "Ops agent" }]} />
    );
  const i = s.incidents;
  return (
    <AgentCard name="SMO ops agent" role="Watches the SMO's pods, lets the model find the cause, and fixes it as its autonomy level allows."
      state={s.error ? "in error" : s.governance.frozen ? "kill switch on" : s.gate.may_act ? "watching" : "holding"}
      tone={s.error ? "danger" : s.governance.frozen ? "warn" : "ok"}
      rows={[
        { label: "Autonomy", value: `${s.governance.autonomy} · ${s.governance.label}` },
        { label: "Watches", value: s.namespaces.length ? s.namespaces.join(", ") : "no SMO yet" },
        { label: "Incidents", value: `${i.open} open${i.waiting_for_operator ? `, ${i.waiting_for_operator} waiting for you` : ""}` },
        { label: "Model", value: s.model.configured ? s.model.source : "none set" },
        { label: "Learned fixes", value: String(s.learned) },
      ]}
      links={[{ href: "/smo/ops", label: "Ops agent" }]} />
  );
}

function SmoDeployAgent() {
  const t = useSmoTargets();
  const target = t.data?.selected;
  const st = useSmoStatus(target, 10_000);
  const s = st.data;
  const answering = !!t.data;
  return (
    <AgentCard name="SMO deploy agent" role="Installs the O-RAN SC SMO on the server you pick (never a RAN server), every image from our Docker Hub."
      state={!answering ? (t.isPending ? "reading" : "not answering") : s?.deploying ? "deploying" : phaseText(s?.phase)}
      tone={!answering ? (t.isPending ? "idle" : "warn") : s?.deploying ? "info" : phaseTone(s?.phase)}
      rows={answering ? [
        { label: "Server", value: target ?? "—" },
        { label: "SMO", value: s?.deployed ? `${s.flavour ?? "SMO"} · ${phaseText(s.phase)}` : "not deployed" },
        { label: "Servers it reaches", value: String(t.data?.targets.length ?? 0) },
      ] : [{ label: "Agent", value: t.isPending ? "…" : down(t.error) }]}
      links={[{ href: "/smo/deploy", label: "Deploy" }, { href: "/smo/components", label: "Components" }]} />
  );
}

function RicDeployAgent() {
  const t = useRicTargets();
  const target = t.data?.selected;
  const st = useRicStatus(target, 10_000);
  const reg = useRegistration(20_000);
  const s = st.data;
  const answering = !!t.data;
  const rics = reg.data?.rics ?? [];
  return (
    <AgentCard name="Near-RT RIC deploy agent" role="Installs the Near-RT RIC (M release) on any server but a RAN server, and registers each one in the SMO."
      state={!answering ? (t.isPending ? "reading" : "not answering") : s?.deploying ? "deploying" : phaseText(s?.phase)}
      tone={!answering ? (t.isPending ? "idle" : "warn") : s?.deploying ? "info" : phaseTone(s?.phase)}
      rows={answering ? [
        { label: "Server", value: target ?? "—" },
        { label: "RIC", value: s?.deployed ? phaseText(s.phase) : "not deployed" },
        { label: "Registered in the SMO", value: rics.length ? `${rics.filter((r) => r.available).length} of ${rics.length} available` : "none" },
      ] : [{ label: "Agent", value: t.isPending ? "…" : down(t.error) }]}
      links={[{ href: "/ric/deploy", label: "Deploy" }, { href: "/ric/components", label: "Components" }]} />
  );
}

function O1Agent() {
  const q = useRans(10_000);
  const rans = q.data;
  const bad = (rans ?? []).filter((r) => r.phase === "failing" || r.phase === "degraded").length;
  return (
    <AgentCard name="O1 integration agent" role="Connects each RAN to the SMO over O1 (a NETCONF and adapter pod per RAN) and checks the CM, FM and PM path."
      state={!rans ? (q.isPending ? "reading" : "not answering") : bad ? `${bad} RAN${bad > 1 ? "s" : ""} with problems` : rans.length ? "connected" : "no RAN yet"}
      tone={!rans ? (q.isPending ? "idle" : "warn") : bad ? "warn" : rans.length ? "ok" : "idle"}
      rows={rans ? [
        { label: "RANs connected", value: String(rans.length) },
        ...rans.slice(0, 4).map((r) => ({ label: r.name, value: !r.phase || r.phase === "idle" ? "not connected yet" : phaseText(r.phase) })),
      ] : [{ label: "Agent", value: q.isPending ? "…" : down(q.error) }]}
      links={[{ href: "/o1/overview", label: "O1 overview" }, { href: "/o1/setup", label: "Setup" }]} />
  );
}

export function SmoAgents({ tabs }: { tabs?: ReactNode }) {
  return (
    <>
      <PageHead title="Agents" sub={SUB} />
      {tabs}
      <div className="t-smo-agents">
        <OpsAgent />
        <SmoDeployAgent />
        <RicDeployAgent />
        <O1Agent />
      </div>
      <p className="t-faint" style={{ marginTop: 12 }}>
        Each one tells the TossiAN master what it deployed and where, and holds the platform&apos;s change lock while it changes
        an SMO or a RIC, so no two agents ever change the same thing.
      </p>
    </>
  );
}
