// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Agents (operator 2026-12-08: "one main tab as the overview with the topology diagram, then dedicated tabs for each
// category"): Overview (how every agent stands, the topology, what they may do), then one tab per family (Core, RAN,
// Infrastructure, SMO), then Control (install, reinstall, turn on and off) and AIF (optional). The tab is ?view= in the address, so a link
// or a reload keeps it; an old link (?view=main, ran, ran-layers) opens the tab that has its content now.
import { Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import type { Agent } from "@/utils/agents/types";
import { PageHead, Term, Toast, useNow, AgentsOffline } from "@/components/tossi/ui";
import { AgentsReading } from "@/components/tossi/agentsUi";
import { MlStale } from "@/components/tossi/ml/MlUi";
import { ViewSwitch, useView } from "@/components/tossi/ran/tabs/RanTab";
import { SmoAgents } from "@/components/tossi/smo/SmoAgents";
import { AgentControl } from "@/components/tossi/agents/AgentControl";
import { AgentsAif } from "@/components/tossi/agents/AgentsAif";
import { RanLayersSections, ranLayersSummary, useRanLayersView } from "@/components/tossi/agents/RanLayersAgent";
import { AgentsOverview } from "@/components/tossi/agents/AgentsOverview";
import { FAMILY, FamilyAgents, type Family } from "@/components/tossi/agents/FamilyAgents";
import { AgentDrawer } from "@/components/tossi/agents/agentParts";
import { useAuth } from "@/utils/auth";
import { DOMAIN_KEY, OrchDrawer, useOrchPanel, useOrchestrators } from "@/components/tossi/Orchestrators";

const SUB = (
  <>
    Status and activity of every <Term t="TOSSI Agents">agent</Term>.
  </>
);

type View = "overview" | Family | "smo" | "control" | "aif";
const VIEWS: { value: View; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "core", label: FAMILY.core.tab },
  { value: "ran", label: FAMILY.ran.tab },
  { value: "infra", label: FAMILY.infra.tab },
  { value: "smo", label: "SMO agents" },
  { value: "control", label: "Control" },
  { value: "aif", label: "AIF" },
];
const OLD: Record<string, View> = { main: "overview", "ran-layers": "ran" };

function AgentsView() {
  const now = useNow(1000);
  const [raw, setView] = useView();
  const view: View = OLD[raw] ?? (VIEWS.some((v) => v.value === raw) ? (raw as View) : "overview");
  const tabs = <ViewSwitch value={view} onChange={(v) => setView(v === "overview" ? "main" : v)} options={VIEWS} />;
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  const [open, setOpen] = useState<Agent | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const qc = useQueryClient();
  const isAdmin = useAuth().user?.role === 1;
  const orch = useOrchestrators();
  const [panel, setPanel] = useOrchPanel();
  // read on every tab (hooks run in the same order whatever the tab): the RAN tab shows it
  const rl = useRanLayersView();
  const head = (
    <>
      <PageHead title="Agents" sub={SUB} />
      {tabs}
    </>
  );

  if (view === "smo")
    return (
      <>
        {head}
        <SmoAgents />
      </>
    );
  if (view === "control")
    return (
      <>
        {head}
        <AgentControl admin={isAdmin} />
      </>
    );
  if (view === "aif")
    return (
      <>
        {head}
        <AgentsAif admin={isAdmin} />
      </>
    );
  if (!data)
    return (
      <>
        {head}
        {q.isPending ? <AgentsReading /> : <AgentsOffline what="agents" bar="navy" />}
      </>
    );

  const live = q.status === "success";
  // the agents of the site picked in the top bar (the MDO always)
  const here = data.agents.filter((a) => a.domain === "master" || onSite(a.target, site));
  // the drawer follows the latest snapshot, not the agent as it was when it opened
  const cur = open ? data.agents.find((a) => a.id === open.id) ?? open : null;
  const onDone = (text: string) => {
    setToast(text);
    void qc.invalidateQueries({ queryKey: ["agents"] });
  };

  let body;
  if (view === "overview") {
    body = (
      <AgentsOverview
        here={here}
        data={data}
        live={live}
        site={site === ALL_SITES ? undefined : site}
        mdo={orch.mdo}
        shared={orch.shared}
        onPanel={setPanel}
        onAgent={setOpen}
        onTab={(v) => setView(v)}
      />
    );
  } else {
    const fam = view as Family;
    const s = fam === "ran" ? ranLayersSummary(rl) : null;
    body = (
      <FamilyAgents
        family={fam}
        agents={here.filter((a) => a.domain === fam)}
        data={data}
        live={live}
        now={now}
        isAdmin={isAdmin}
        held={(orch.mdo?.domains?.[DOMAIN_KEY[fam]]?.held as Record<string, unknown>[] | undefined) ?? []}
        onOpen={setOpen}
        onDone={onDone}
        extra={s ? { lines: s.lines, tallies: s.tallies, failing: s.failing, top: <RanLayersSections q={rl} only="brakes" />, sections: <RanLayersSections q={rl} only="rest" /> } : undefined}
      />
    );
  }

  return (
    <>
      {head}
      <MlStale q={q} what="agents" />
      {body}
      <OrchDrawer
        panel={panel}
        mdo={orch.mdo}
        shared={orch.shared}
        onClose={() => setPanel(null)}
        onAgent={(id) => {
          const a = data.agents.find((x) => x.id === id) ?? (id === "master" ? here.find((x) => x.domain === "master") : undefined);
          if (a) setOpen(a);
        }}
      />
      <AgentDrawer
        cur={cur}
        data={data}
        live={live}
        answeredAt={q.dataUpdatedAt}
        isAdmin={isAdmin}
        now={now}
        onClose={() => setOpen(null)}
        onDone={onDone}
      />
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

// ?view= is read with useSearchParams, which needs a Suspense boundary
export default function AgentsPage() {
  return (
    <Suspense fallback={null}>
      <AgentsView />
    </Suspense>
  );
}
