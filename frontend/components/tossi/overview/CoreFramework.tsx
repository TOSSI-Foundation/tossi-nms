"use client";

// Core and framework, as the NMS reads them itself (operator 2026-11-27: "if my agents are not running, my core and
// its framework must stay visible"): the core's NFs from Kubernetes and the NRF, the agents' pods and the services the
// NMS uses. Problems only, with their reason; a healthy part is counted, not listed.
import Link from "next/link";
import { Card, CardHead } from "@/components/tossi/ui";
import { useCoreStatus, useFrameworkStatus, type PodView } from "@/utils/coreStatus";

const why = (pods: PodView[]) => pods.find((p) => !p.ready)?.why || (pods.some((p) => !p.ready) ? "not ready" : "");

export function CoreFramework() {
  const core = useCoreStatus();
  const fw = useFrameworkStatus();
  const c = core.data;
  const nfs = (c?.nfs ?? []).filter((n) => n.core);
  const down = nfs.filter((n) => n.total === 0 || n.ready < n.total);
  const unregistered = nfs.filter((n) => n.registered === false && n.ready === n.total && n.total > 0);
  const f = fw.data;
  const agentsDown = (f?.agents ?? []).filter((a) => !a.pod.ready);
  const agentsUp = (f?.agents ?? []).length - agentsDown.length;
  const svcDown = (f?.services ?? []).filter((s) => s.set && !s.answers);
  const coreLine = core.isError
    ? "The NMS could not read the core"
    : !c
      ? "Reading the core…"
      : c.pods_error
        ? c.pods_error
        : `${c.summary?.ready ?? 0} of ${c.summary?.nfs ?? 0} network functions ready` + (c.nrf_error ? " · NRF records not read" : ` · ${c.summary?.registered ?? 0} registered in the NRF`);
  const fwLine = fw.isError
    ? "The NMS could not read the framework"
    : !f
      ? "Reading the framework…"
      : f.agents_error
        ? f.agents_error
        : `${agentsUp} of ${f.agents.length} agents running` + (svcDown.length ? ` · ${svcDown.length} service${svcDown.length === 1 ? "" : "s"} not answering` : " · every service answers");
  const bad = down.length + unregistered.length + agentsDown.length + svcDown.length;
  return (
    <Card bar={bad ? "warn" : "steel"} style={{ marginBottom: 16 }}>
      <CardHead title="Core and framework" meta={<span className="t-faint">read by the NMS itself · works without TOSSI Agents</span>} />
      <div className="t-card__body t-corefw">
        <div className="t-corefw__line">
          <b>TossiCore</b>
          <span>{coreLine}</span>
        </div>
        {down.map((n) => (
          <div key={n.nf} className="t-corefw__bad">
            {n.nf.toUpperCase()}: {n.total ? `${n.ready}/${n.total} ready` : "no pod"}
            {why(n.pods) ? ` · ${why(n.pods)}` : ""}
            {n.restarts ? ` · ${n.restarts} restarts` : ""}
          </div>
        ))}
        {unregistered.map((n) => (
          <div key={`r-${n.nf}`} className="t-corefw__bad">{n.nf.toUpperCase()}: running but not registered in the NRF</div>
        ))}
        <div className="t-corefw__line">
          <b>Framework</b>
          <span>{fwLine}</span>
        </div>
        {agentsDown.map((a) => (
          <div key={a.pod.name} className="t-corefw__bad">
            {a.agent}: not running{a.pod.why ? ` · ${a.pod.why}` : ""}
            {a.pod.restarts ? ` · ${a.pod.restarts} restarts` : ""}
          </div>
        ))}
        {svcDown.map((s) => (
          <div key={s.env} className="t-corefw__bad">{s.name}: {s.why ?? "not answering"}</div>
        ))}
        {!bad && c && f && <div className="t-faint" style={{ fontSize: 13.5 }}>Everything the NMS can see is up. <Link href="/agents">Agents</Link> add diagnosis and repair on top.</div>}
      </div>
    </Card>
  );
}
