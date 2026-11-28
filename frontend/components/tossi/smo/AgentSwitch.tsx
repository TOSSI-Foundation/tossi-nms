"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Stat } from "@/components/tossi/ui";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { failed } from "@/utils/cluster/view";
import { serviceAction, useServices } from "@/utils/services";
import { since, useJobs, useSmoAdmin } from "@/utils/smo/api";
import { useAuth } from "@/utils/auth";

const STATE = { active: "Running", inactive: "Stopped", failed: "Failed", activating: "Starting…", deactivating: "Stopping…" };

/** An agent's on/off switch (the UNMS team's, made for every page that needs an agent, operator 2026-11-28): it asks the
 * core deploy agent's agent control, never the agent itself, so it also brings a stopped agent back. Starting what runs
 * changes nothing; stopping asks first. */
export function ServiceSwitch({ unit, label = "Deploy agent", what, stopDetail, busyWhy, adminWhy, invalidate = [] }: {
  unit: string; label?: string; what: string; stopDetail?: string; busyWhy?: string; adminWhy?: string; invalidate?: string[];
}) {
  const q = useServices();
  const qc = useQueryClient();
  const admin = useAuth().user?.role === 1;
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const svc = q.data?.services.find((s) => s.name === unit);
  const on = svc?.active === "active" || svc?.active === "activating";
  const block = !admin ? adminWhy ?? "Only an admin starts or stops an agent" : failed(q) ? q.error?.message ?? "The core deploy agent is not connected" : !svc ? (q.data ? `${unit} is not installed on this server` : "Reading…") : busyWhy && on ? busyWhy : busy ? "Working…" : "";
  const run = async (verb: "start" | "stop") => {
    setBusy(true);
    setErr("");
    try {
      await serviceAction(unit, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    setAsk(false);
    qc.invalidateQueries({ queryKey: ["services"] });
    for (const k of invalidate) qc.invalidateQueries({ queryKey: [k] });
  };
  const sub = block || (svc?.since && on ? `Up for ${since(svc.since)}` : on ? "" : `${what} is stopped: start it here`);
  const value = (
    <span className="t-agent-sw">
      <button type="button" role="switch" aria-checked={on} aria-label={label} title={block} disabled={!!block} className={`t-switch${on ? " is-on" : ""}`} onClick={() => (on ? setAsk(true) : run("start"))}>
        <span />
      </button>
      {svc ? STATE[svc.active] ?? svc.active : "—"}
    </span>
  );
  const confirm = (
    <ConfirmBox
      question={`Stop ${what}?`}
      detail={stopDetail ?? "What it does stops until it is started again."}
      yes="Yes, stop it"
      busy={busy}
      onYes={() => run("stop")}
      onCancel={() => setAsk(false)}
    />
  );
  return <Stat icon="coordinator" label={label} value={value} sub={ask ? confirm : err ? <ErrLine text={err} /> : sub} bar={svc?.active === "failed" ? "rose" : on ? "leaf" : "navy"} />;
}

/** The SMO deploy agent's switch, as the UNMS team made it: not while an SMO deploy runs, their admin wording. */
export function AgentSwitch() {
  const { admin, why } = useSmoAdmin();
  const jobs = useJobs();
  const running = (jobs.data ?? []).some((j) => j.state === "running");
  return (
    <ServiceSwitch unit="tossi-smo-deploy" what="the SMO deploy agent" invalidate={["smo"]} adminWhy={admin ? undefined : why}
      busyWhy={running ? "A deploy is running." : undefined}
      stopDetail="Deploying, the server list and the install history stop until it is started again. The pages keep showing live data from the cluster." />
  );
}
