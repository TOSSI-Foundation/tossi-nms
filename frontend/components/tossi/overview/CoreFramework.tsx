// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Core, RAN, dApps, SMO, Near-RT RIC and O1 as the NMS reads them itself, from each one's own interface (the core NFs'
// KPI endpoints, the domains' services). One line each; a line opens to its details. Problems are named.
import { useState, type ReactNode } from "react";
import { Card, CardHead } from "@/components/tossi/ui";
import { useCoreStatus, useDomainsStatus, useFrameworkStatus, type DomainView } from "@/utils/coreStatus";

const n = (v: unknown) => (typeof v === "number" ? String(v) : "—");
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

function Row({ name, line, bad, children }: { name: string; line: ReactNode; bad?: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="t-corefw__row">
      <button type="button" className="t-corefw__line" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!children}>
        <b>{name}</b>
        <span>{line}</span>
        {children && <span className="t-corefw__more">{open ? "Hide" : "Details"}</span>}
      </button>
      {bad}
      {open && children && <div className="t-corefw__detail">{children}</div>}
    </div>
  );
}

type PartRow = { name: string; ok: boolean; note: string };
/** a deploy service's components: each one up when all its pods are */
const comps = (v: unknown): PartRow[] =>
  list(v).map((c) => {
    const up = Number(c.up ?? 0), total = Number(c.total ?? 0);
    return { name: String(c.name ?? "?") + (c.namespace ? ` (${c.namespace})` : ""), ok: total > 0 && up >= total, note: `${up}/${total} pods` };
  });
/** every component of one stack, each with its state (operator 2026-11-28: "which, which") */
function Parts({ rows }: { rows: PartRow[] }) {
  if (!rows.length) return <div className="t-faint">Its service lists no components.</div>;
  return (
    <div className="t-corefw__parts">
      {rows.map((r) => (
        <span key={r.name} className={r.ok ? "" : "is-bad"}><b>{r.name}</b> {r.note}</span>
      ))}
    </div>
  );
}
const why = (d?: DomainView) => (d && !d.answers ? <div className="t-corefw__bad">{d.why ?? "not answering"}</div> : null);

export function CoreFramework() {
  const core = useCoreStatus();
  const dq = useDomainsStatus();
  const fw = useFrameworkStatus();
  const c = core.data;
  const nfs = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const down = nfs.filter((x) => !x.answers);
  const D = dq.data;
  const ran = D?.ran?.data ?? {};
  const stacks = list(ran.stacks);
  const dapps = list(ran.dapp_stacks);
  const smo = D?.smo?.data ?? {};
  const ric = D?.ric?.data ?? {};
  const e2 = list(ric.e2_nodes);
  const xapps = list(ric.xapps);
  const f = fw.data;
  const svcDown = (f?.services ?? []).filter((s) => s.set && !s.answers && !s.with_stack);   // a stack's own agent with no stack is not down
  const deployLine = (d: Record<string, unknown>) =>
    d.deployed ? `${d.phase} · ${n(d.pods_up)}/${n(d.pods_total)} pods up${d.problems ? ` · ${d.problems} problems` : ""}` : `not deployed${d.phase ? ` (${d.phase})` : ""}`;
  return (
    <Card bar={down.length || svcDown.length ? "rose" : "steel"} className="t-corefw-card">
      <CardHead title="Core and domains" />
      <div className="t-card__body t-corefw">
        <Row
          name="TossiCore"
          line={!c ? (core.isError ? "The NMS could not reach the core" : "Reading…") : `${c.summary.answering} of ${c.summary.nfs} network functions answering · ${n(c.summary.gnbs_connected)} gNB connected · ${n(c.summary.pdu_sessions)} PDU sessions`}
          bad={down.map((x) => <div key={x.nf} className="t-corefw__bad">{x.nf.toUpperCase()}: {x.why ?? "not answering"}</div>)}
        >
          <table className="t-table">
            <thead><tr><th>NF</th><th>State</th><th>KPIs (its own)</th></tr></thead>
            <tbody>
              {nfs.map((x) => (
                <tr key={x.nf}>
                  <td className="t-mono">{x.nf.toUpperCase()}</td>
                  <td style={{ color: x.answers ? (x.why ? "var(--warn-fg)" : "var(--ok-fg)") : "var(--danger-fg)" }}>{x.answers ? (x.why ? "running, no KPIs" : "answering") : x.why}</td>
                  <td className="t-mono" style={{ fontSize: 13 }}>
                    {Object.entries(x.kpis ?? {})
                      .filter(([, v]) => typeof v !== "object")
                      .map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`)
                      .join(" · ") || (x.kind === "port" ? "service port answers" : "—")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Row>
        <Row
          name="RAN"
          line={!D ? "Reading…" : D.ran?.answers ? `${stacks.length} stack${stacks.length === 1 ? "" : "s"} running · ${n(ran.cells)} cells · ${n(ran.ues)} UEs` : "—"}
          bad={why(D?.ran)}
        >
          {stacks.length ? stacks.map((s, i) => (
            <div key={i} className="t-corefw__stack">
              <b>{String(s.stack)}</b> <span className="t-faint">· {String(s.group ?? "")} · {String(s.address || s.server || "")}</span>
              <Parts rows={list(s.parts).map((p) => ({ name: String(p.name), ok: p.state === "deployed", note: String(p.state ?? "") }))} />
            </div>
          )) : <div className="t-faint">No RAN stack running.</div>}
          {typeof ran.live_why === "string" && <div className="t-corefw__bad">{ran.live_why}</div>}
        </Row>
        <Row name="dApps" line={!D ? "Reading…" : D.ran?.answers ? (dapps.length ? `${dapps.length} stack${dapps.length === 1 ? "" : "s"} with dApps running` : "no dApp stack running") : "—"}>
          {dapps.length ? dapps.map((s, i) => <div key={i} className="t-mono" style={{ fontSize: 13 }}>{String(s.stack)} · {String(s.address || s.server || "")}</div>) : undefined}
        </Row>
        <Row name="SMO" line={!D ? "Reading…" : D.smo?.answers ? deployLine(smo) : "—"} bad={why(D?.smo)}>
          {D?.smo?.answers ? <Parts rows={comps(smo.components)} /> : undefined}
        </Row>
        <Row
          name="Near-RT RIC"
          line={!D ? "Reading…" : D.ric?.answers ? `${deployLine(ric)} · ${e2.filter((x) => x.state === "CONNECTED").length}/${e2.length} E2 nodes · ${xapps.length} xApps` : "—"}
          bad={why(D?.ric)}
        >
          {D?.ric?.answers ? <Parts rows={comps(ric.components)} /> : null}
          {e2.map((x, i) => <div key={`e${i}`} className="t-mono" style={{ fontSize: 13 }}>E2 {String(x.name)} · {String(x.state)}</div>)}
          {xapps.map((x, i) => <div key={`x${i}`} className="t-mono" style={{ fontSize: 13 }}>xApp {String(x.name)} · {String(x.state ?? "")}</div>)}
        </Row>
        <Row name="O1" line={!D ? "Reading…" : D.o1?.answers ? `${n(D.o1.data?.rans)} RANs managed` : "—"} bad={why(D?.o1)} />
        <Row
          name="Services"
          line={!f ? "Checking…" : svcDown.length ? `${svcDown.length} of ${f.services.filter((s) => s.set).length} not answering` : `all ${f.services.filter((s) => s.set).length} answer`}
          bad={svcDown.map((s) => <div key={s.env} className="t-corefw__bad">{s.name}: {s.why ?? "not answering"}</div>)}
        />
      </div>
    </Card>
  );
}
