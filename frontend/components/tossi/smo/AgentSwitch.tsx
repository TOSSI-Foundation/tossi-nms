"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Stat } from "@/components/tossi/ui";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { failed } from "@/utils/cluster/view";
import { serviceAction, useServices } from "@/utils/services";
import { since, useJobs, useSmoAdmin } from "@/utils/smo/api";

const NAME = "tossi-smo-deploy";
const STATE = { active: "Running", inactive: "Stopped", failed: "Failed", activating: "Starting…", deactivating: "Stopping…" };

/** The SMO deploy agent's on/off switch: it asks the NMS's agent control, never the agent, so it also brings a stopped agent back. */
export function AgentSwitch() {
  const q = useServices();
  const qc = useQueryClient();
  const { admin, why } = useSmoAdmin();
  const jobs = useJobs();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const svc = q.data?.services.find((s) => s.name === NAME);
  const on = svc?.active === "active" || svc?.active === "activating";
  const running = (jobs.data ?? []).some((j) => j.state === "running");
  const block = !admin ? why : failed(q) ? q.error?.message ?? "Agent control is not connected" : !svc ? "Reading…" : running && on ? "A deploy is running." : busy ? "Working…" : "";
  const run = async (verb: "start" | "stop") => {
    setBusy(true);
    setErr("");
    try {
      await serviceAction(NAME, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    setAsk(false);
    qc.invalidateQueries({ queryKey: ["services"] });
    qc.invalidateQueries({ queryKey: ["smo"] });
  };
  const sub = block || (svc?.since && on ? `Up for ${since(svc.since)}` : svc?.enabled === "disabled" ? "Not started at boot" : on ? "" : "Deploying is off");
  const value = (
    <span className="t-agent-sw">
      <button type="button" role="switch" aria-checked={on} aria-label="Deploy agent" title={block} disabled={!!block} className={`t-switch${on ? " is-on" : ""}`} onClick={() => (on ? setAsk(true) : run("start"))}>
        <span />
      </button>
      {svc ? STATE[svc.active] ?? svc.active : "—"}
    </span>
  );
  const confirm = (
    <ConfirmBox
      question="Stop the SMO deploy agent?"
      detail="Deploying, the server list and the install history stop until it is started again. The pages keep showing live data from the cluster."
      yes="Yes, stop it"
      busy={busy}
      onYes={() => run("stop")}
      onCancel={() => setAsk(false)}
    />
  );
  return <Stat icon="coordinator" label="Deploy agent" value={value} sub={ask ? confirm : err ? <ErrLine text={err} /> : sub} bar={svc?.active === "failed" ? "rose" : on ? "leaf" : "navy"} />;
}
