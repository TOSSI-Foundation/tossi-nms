"use client";

// TOSSI CORE › Components (operator 2026-11-28: "like the SMO components, in core too, working without agents"): every
// component of TossiCore on the chosen server, from the core deploy agent's read of its pods (GET /api/deploy/workloads),
// beside whether each network function answers on its own interface (the NMS's own check, /api/core/status). No TOSSI
// Agents needed. Read only.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Empty, PageHead, Pill, ago, useNow } from "@/components/tossi/ui";
import { getTargets, getWorkloads, type LiveNf } from "@/utils/deploy";
import { useCoreStatus } from "@/utils/coreStatus";
import { CoreAgentTile } from "@/components/tossi/smo/AgentSwitch";

type Row = { nf: string; pods: LiveNf[]; ready: number; total: number; restarts: number; version: string; since?: string | null; up: boolean; why: string };

const isUp = (p: LiveNf) => p.phase === "Running" && p.containers > 0 && p.ready >= p.containers;

/** one row per component: its pods together (a UPF statefulset, the NFs' deployments) */
export function rowsOf(pods: LiveNf[]): Row[] {
  const by = new Map<string, LiveNf[]>();
  for (const p of pods) by.set(p.nf, [...(by.get(p.nf) ?? []), p]);
  return Array.from(by.entries())
    .map(([nf, ps]) => {
      const bad = ps.find((p) => !isUp(p));
      const oldest = ps.map((p) => p.since).filter((x): x is string => !!x).sort()[0];
      return {
        nf, pods: ps, ready: ps.reduce((a, p) => a + p.ready, 0), total: ps.reduce((a, p) => a + p.containers, 0),
        restarts: ps.reduce((a, p) => a + p.restarts, 0), version: ps[0].version, since: oldest, up: !bad,
        why: bad ? bad.reason || bad.phase || "not ready" : "",
      };
    })
    .sort((a, b) => Number(a.up) - Number(b.up) || a.nf.localeCompare(b.nf));
}

export function CoreComponents() {
  const now = useNow(10_000);
  const tq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30_000 });
  const cores = (tq.data ?? []).filter((t) => t.deployed);
  const [pick, setPick] = useState("");
  const target = cores.find((t) => t.name === pick)?.name ?? cores.find((t) => t.host)?.name ?? cores[0]?.name ?? "";
  const wq = useQuery({ queryKey: ["deploy", "workloads", target], queryFn: () => getWorkloads(target), enabled: !!target, retry: false, refetchInterval: 10_000 });
  const cs = useCoreStatus();
  const answers = new Map((cs.data?.nfs ?? []).map((x) => [x.nf, x]));
  const rows = rowsOf(wq.data?.nfs ?? []);
  const up = rows.filter((r) => r.up).length;

  return (
    <>
      <PageHead
        title="Core components"
        sub="Every component of TossiCore on the chosen server, its pods, and whether each network function answers. Read only; no TOSSI Agents needed."
        actions={cores.length > 1 ? (
          <select className="t-input" style={{ width: "auto" }} value={target} onChange={(e) => setPick(e.target.value)} aria-label="Server">
            {cores.map((t) => <option key={t.name} value={t.name}>{t.host ? `${t.name} (this server)` : t.name}</option>)}
          </select>
        ) : undefined}
      />
      <div className="t-grid t-ov-metrics">
        <CoreAgentTile />
      </div>
      {tq.isError && <div className="t-banner t-banner--warn">The core deploy agent does not answer this NMS ({(tq.error as Error).message}).</div>}
      {tq.data && !cores.length ? (
        <Card>
          <CardHead title="Components" />
          <Empty icon="servers" title="No TossiCore deployed">Deploy TossiCore from Deploy › TossiCore; its components show here.</Empty>
        </Card>
      ) : (
        <Card>
          <CardHead title="Components" meta={wq.data?.ok ? `${up} of ${rows.length} components up · ${wq.data.namespace} on ${target}` : undefined} />
          {wq.data && !wq.data.ok && <div className="t-card__body"><div className="t-banner t-banner--warn">The pods could not be read: {wq.data.why}</div></div>}
          {wq.isPending && target && <div className="t-card__body t-faint">Reading the core&apos;s pods…</div>}
          {rows.length > 0 && (
            <div className="t-card__body" style={{ overflowX: "auto" }}>
              <table className="t-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>Up</th>
                    <th>State</th>
                    <th title="Its own interface, checked by the NMS (KPI page, else its service port)">Answers</th>
                    <th>Restarts</th>
                    <th>Version</th>
                    <th>Up for</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const a = answers.get(r.nf);
                    return (
                      <tr key={r.nf}>
                        <td className="t-mono">{r.nf}{r.pods.length > 1 ? <span className="t-faint"> · {r.pods.length} pods</span> : null}</td>
                        <td className="t-mono">{r.ready}/{r.total}</td>
                        <td><Pill tone={r.up ? "ok" : "danger"} dot={false}>{r.up ? "Up" : r.why}</Pill></td>
                        <td>
                          {a ? (
                            <span style={{ color: a.answers ? (a.why ? "var(--warn-fg)" : "var(--ok-fg)") : "var(--danger-fg)" }} title={a.why}>
                              {a.answers ? (a.why ? "runs, no KPIs" : "answers") : "not answering"}
                            </span>
                          ) : <span className="t-faint" title="Not one of the network functions the NMS checks (a database, a helper)">—</span>}
                        </td>
                        <td className="t-mono" style={{ color: r.restarts > 0 ? "var(--warn-fg)" : undefined }}>{r.restarts}</td>
                        <td className="t-mono" style={{ fontSize: 12.5 }}>{r.version || "—"}</td>
                        <td>{r.since ? ago(r.since, now).replace(/ ago$/, "") : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
