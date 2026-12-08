// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// What an operator does when TOSSI Agents do not answer (operator 2026-12-07: "if the agents are down the NMS
// redeploys them"): an admin installs them when they are not in place, or redeploys them as the release has them;
// anyone else is sent to Agents, Control. Shown in the "not connected / not answering" card of every agent page.
// No import of the shared ui module: that card lives there.
import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { platformStep, usePlatform } from "@/utils/platform";

/** inline: in a banner line (the last-known note on every page), its buttons small and on the right */
export function AgentsRepair({ inline = false }: { inline?: boolean }) {
  const { user } = useAuth();
  const admin = user?.role === 1;
  const q = usePlatform(admin);
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState("");
  const step = q.data?.steps.find((s) => s.step === "agents");
  const job = q.data?.jobs?.agents;
  const action = step?.status === "done" ? "redeploy" : "install";
  const verb = action === "redeploy" ? "Reinstall" : "Install";
  const go = async () => {
    setAsking(false);
    setErr("");
    try {
      await platformStep("agents", action);
    } catch (e) {
      setErr((e as Error).message);
    }
    qc.invalidateQueries({ queryKey: ["deploy", "platform"] });
  };
  const sm = inline ? " t-btn--sm" : "";
  const control = (
    <Link className={`t-btn${sm}`} href="/agents?view=control">
      Open Agents, Control
    </Link>
  );
  if (!admin) return control;
  // the deploy agent cannot do it: the platform was not installed with ./tossi install, or it does not answer
  const cannot = q.isError ? (q.error as Error).message : q.data && !q.data.installed ? q.data.why : "";
  return (
    <div className={`t-agents-repair${inline ? " is-inline" : ""}`}>
      {job?.state === "running" ? (
        <span className="t-agents-repair__note">{job.action === "redeploy" ? "Reinstalling TOSSI Agents…" : "Installing TOSSI Agents…"} This takes a few minutes.</span>
      ) : asking ? (
        <span className="t-agents-repair__ask">
          <span>
            {action === "redeploy"
              ? "Reinstall TOSSI Agents? They are put back as the release has them: agents that were turned off, deleted or changed come back. Incidents and settings are kept."
              : "Install TOSSI Agents on this server? This takes a few minutes."}
          </span>
          <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={go}>{`Yes, ${verb.toLowerCase()}`}</button>
          <button type="button" className="t-btn t-btn--sm" onClick={() => setAsking(false)}>Cancel</button>
        </span>
      ) : (
        <span className="t-agents-repair__acts">
          <button type="button" className={`t-btn t-btn--primary${sm}`} disabled={!!cannot || !q.data} title={cannot || undefined} onClick={() => setAsking(true)}>
            {`${verb} TOSSI Agents`}
          </button>
          {control}
        </span>
      )}
      {job?.state === "failed" && <span className="t-agents-repair__bad">{`The last ${job.action} failed: ${job.why || "see the deploy agent's log"}`}</span>}
      {(err || cannot) && <span className="t-agents-repair__bad">{err || cannot}</span>}
    </div>
  );
}
