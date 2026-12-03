// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { smoApi } from "@/utils/smo/api";
import { useUnmsQuery } from "./api";
import { AgentList, GiveTask, RunList } from "./AgentsParts";
import { RunDetail } from "./RunDetail";
import { pollMs } from "./agentsModel";
import type { Agent, AgentRun, Governance } from "./agentsModel";

const errText = (...qs: { error: Error | null }[]) => qs.find((q) => q.error)?.error?.message;

export function AgentsTab({ admin }: { admin: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [ms, setMs] = useState(6000);
  const runs = useUnmsQuery<AgentRun[]>("/agents/runs", ms);
  const agents = useUnmsQuery<Agent[]>("/agents", 60000);
  const gov = useUnmsQuery<Governance>("/governance", 15000);
  const site = useQuery({ queryKey: ["smo", "unms-site"], queryFn: () => smoApi<{ url?: string; aif?: boolean }>("/unms"), retry: false, staleTime: 60_000 });
  useEffect(() => setMs(pollMs(runs.data)), [runs.data]);
  const failed = errText(runs, gov);
  return (
    <div className="t-stack" style={{ gap: 16 }}>
      {admin && <GiveTask onStarted={setSelected} />}
      {failed && <div className="t-banner t-banner--down" role="alert">{failed}</div>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
        <div style={{ flex: "2 1 480px", minWidth: 0 }}>
          <RunList runs={Array.isArray(runs.data) ? runs.data : undefined} selected={selected} onSelect={setSelected} at={runs.dataUpdatedAt} />
        </div>
        <div style={{ flex: "1 1 280px", minWidth: 0 }}>
          <AgentList agents={Array.isArray(agents.data) ? agents.data : undefined} gov={gov.data} error={errText(agents)} />
        </div>
      </div>
      {selected && <RunDetail key={selected} id={selected} admin={admin} aif={site.data?.aif === true} />}
    </div>
  );
}
