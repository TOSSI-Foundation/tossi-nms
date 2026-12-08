// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// One line on every page while TOSSI Agents do not answer and the NMS shows their last known answers (operator
// 2026-12-05: the pages work without the agents; what they show is said to be the last known, never as now).
import { useSyncExternalStore } from "react";
import { agentsLastKnown, onAgentsLastKnown } from "@/utils/agents/live";
import { AgentsRepair } from "@/components/tossi/agents/AgentsRepair";

export function AgentsLastKnown() {
  const at = useSyncExternalStore(onAgentsLastKnown, agentsLastKnown, () => null);
  if (!at) return null;
  const when = new Date(at);
  const t = isNaN(when.getTime()) ? at : when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="t-banner t-banner--warn t-lastknown" role="status" style={{ marginBottom: 16 }}>
      <span>
        <b>TOSSI Agents are not answering.</b> This page shows what they last reported at {t}. Changes that need them
        (adding a server, saving a model) work again when they answer.
      </span>
      {/* an admin brings them back from here (operator 2026-12-07: "if the agents are down, can I bring them up from the NMS") */}
      <AgentsRepair inline />
    </div>
  );
}
