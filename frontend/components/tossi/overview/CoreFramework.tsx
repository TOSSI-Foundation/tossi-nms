// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Core, RAN, dApps, SMO, Near-RT RIC, O1 and the NMS's services as the NMS reads them itself, from each one's own
// interface (the core NFs' KPI endpoints, the domains' services). One line each, the problems named, and the details
// (every NF, every stack's parts, E2 nodes, xApps) a row opens to.
// H2 (2026-12-03): these are rows of the Overview's Domains table, so each also says its state in one word.
import type { ReactNode } from "react";
import { useCoreStatus, useDomainsStatus, useFrameworkStatus, type DomainView } from "@/utils/coreStatus";

const n = (v: unknown) => (typeof v === "number" ? String(v) : "—");
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const word = (s: unknown) => { const t = String(s ?? ""); return t ? t[0].toUpperCase() + t.slice(1) : ""; };

export type RowTone = "ok" | "warn" | "danger" | "info" | "idle";
export type DomainRow = {
  key: "core" | "ran" | "dapps" | "smo" | "ric" | "o1" | "services";
  name: string;
  tone: RowTone;
  word: string;
  /** the one line the NMS reads from its interface */
  line: string;
  /** what is wrong, one line per problem */
  bad: string[];
  details?: ReactNode;
  href: string;
};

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
const why = (d?: DomainView) => (d && !d.answers ? [d.why ?? "not answering"] : []);

export function useDomainRows(): DomainRow[] {
  const core = useCoreStatus();
  const dq = useDomainsStatus();
  const fw = useFrameworkStatus();
  const c = core.data;
  const nfs = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const down = nfs.filter((x) => !x.answers);
  const D = dq.data;
  // before the domains' status is read: reading, or that it could not be read (never "Reading…" for good)
  const rd = dq.isError ? "The NMS could not read the domains' status" : "Reading…";
  const unread = { tone: "idle" as RowTone, word: dq.isError ? "Not read" : "Reading…" };
  const notRead = { tone: "idle" as RowTone, word: "Not read" };
  const ran = D?.ran?.data ?? {};
  const stacks = list(ran.stacks);
  const dapps = list(ran.dapp_stacks);
  const smo = D?.smo?.data ?? {};
  const ric = D?.ric?.data ?? {};
  const e2 = list(ric.e2_nodes);
  const xapps = list(ric.xapps);
  const f = fw.data;
  const svcSet = (f?.services ?? []).filter((s) => s.set);
  const svcDown = (f?.services ?? []).filter((s) => s.set && !s.answers && !s.with_stack);   // a stack's own agent with no stack is not down
  const deployLine = (d: Record<string, unknown>) =>
    d.deployed ? `${d.phase} · ${n(d.pods_up)}/${n(d.pods_total)} pods up${d.problems ? ` · ${d.problems} problems` : ""}` : `not deployed${d.phase ? ` (${d.phase})` : ""}`;
  const deployState = (d: Record<string, unknown>) =>
    !d.deployed ? { tone: "idle" as RowTone, word: "Not deployed" }
      : d.phase === "healthy" ? { tone: "ok" as RowTone, word: "Healthy" }
      : d.phase === "failing" || d.phase === "failed" ? { tone: "danger" as RowTone, word: word(d.phase) }
      : { tone: "warn" as RowTone, word: word(d.phase) || "Deployed" };

  return [
    {
      key: "core",
      name: "TOSSI Core",
      ...(!c ? (core.isError ? { tone: "danger" as RowTone, word: "Not reached" } : { tone: "idle" as RowTone, word: "Reading…" })
        : c.summary.nfs === 0 ? { tone: "idle" as RowTone, word: "Not deployed" }
        : down.length ? { tone: "danger" as RowTone, word: "Problem" } : { tone: "ok" as RowTone, word: "Running" }),
      line: !c ? (core.isError ? "The NMS could not reach the core" : "Reading…") : `${c.summary.answering} of ${c.summary.nfs} network functions answering · ${n(c.summary.gnbs_connected)} gNB connected · ${n(c.summary.pdu_sessions)} PDU sessions`,
      bad: down.map((x) => `${x.nf.toUpperCase()}: ${x.why ?? "not answering"}`),
      href: "/core/components",
      details: c ? (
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
      ) : undefined,
    },
    {
      key: "ran",
      name: "RAN",
      ...(!D ? unread : D.ran?.answers ? (stacks.length ? { tone: "ok" as RowTone, word: "Running" } : { tone: "idle" as RowTone, word: "No stack" }) : notRead),
      line: !D ? rd : D.ran?.answers ? `${stacks.length} stack${stacks.length === 1 ? "" : "s"} running · ${n(ran.cells)} cells · ${n(ran.ues)} UEs` : "—",
      bad: [...why(D?.ran), ...(typeof ran.live_why === "string" ? [ran.live_why] : [])],
      href: "/ran/overview",
      details: D?.ran?.answers ? (
        stacks.length ? (
          <>
            {stacks.map((s, i) => (
              <div key={i} className="t-corefw__stack">
                <b>{String(s.stack)}</b> <span className="t-faint">· {String(s.group ?? "")} · {String(s.address || s.server || "")}</span>
                <Parts rows={list(s.parts).map((p) => ({ name: String(p.name), ok: p.state === "deployed", note: String(p.state ?? "") }))} />
              </div>
            ))}
          </>
        ) : <div className="t-faint">No RAN stack running.</div>
      ) : undefined,
    },
    {
      key: "dapps",
      name: "dApps",
      ...(!D ? unread : D.ran?.answers ? (dapps.length ? { tone: "ok" as RowTone, word: "Running" } : { tone: "idle" as RowTone, word: "None" }) : notRead),
      line: !D ? rd : D.ran?.answers ? (dapps.length ? `${dapps.length} stack${dapps.length === 1 ? "" : "s"} with dApps running` : "no dApp stack running") : "—",
      bad: [],
      href: "/apps/dapps",
      details: dapps.length ? <>{dapps.map((s, i) => <div key={i} className="t-mono" style={{ fontSize: 13 }}>{String(s.stack)} · {String(s.address || s.server || "")}</div>)}</> : undefined,
    },
    {
      key: "smo",
      name: "SMO",
      ...(!D ? unread : D.smo?.answers ? deployState(smo) : notRead),
      line: !D ? rd : D.smo?.answers ? deployLine(smo) : "—",
      bad: why(D?.smo),
      href: "/smo/overview",
      details: D?.smo?.answers && smo.deployed ? <Parts rows={comps(smo.components)} /> : undefined,
    },
    {
      key: "ric",
      name: "Near-RT RIC",
      ...(!D ? unread : D.ric?.answers ? deployState(ric) : notRead),
      line: !D ? rd : D.ric?.answers ? `${deployLine(ric)} · ${e2.filter((x) => x.state === "CONNECTED").length}/${e2.length} E2 nodes · ${xapps.length} xApps` : "—",
      bad: why(D?.ric),
      href: "/ric/overview",
      details: D?.ric?.answers && (ric.deployed || e2.length || xapps.length) ? (
        <>
          <Parts rows={comps(ric.components)} />
          {e2.map((x, i) => <div key={`e${i}`} className="t-mono" style={{ fontSize: 13 }}>E2 {String(x.name)} · {String(x.state)}</div>)}
          {xapps.map((x, i) => <div key={`x${i}`} className="t-mono" style={{ fontSize: 13 }}>xApp {String(x.name)} · {String(x.state ?? "")}</div>)}
        </>
      ) : undefined,
    },
    {
      key: "o1",
      name: "O1",
      ...(!D ? unread : D.o1?.answers ? { tone: "ok" as RowTone, word: "Answering" } : notRead),
      line: !D ? rd : D.o1?.answers ? `${n(D.o1.data?.rans)} RANs managed` : "—",
      bad: why(D?.o1),
      href: "/smo/o1/overview",
    },
    {
      key: "services",
      name: "Services",
      ...(!f ? (fw.isError ? { tone: "idle" as RowTone, word: "Not checked" } : { tone: "idle" as RowTone, word: "Checking…" })
        : svcDown.length ? { tone: "warn" as RowTone, word: `${svcDown.length} down` } : { tone: "ok" as RowTone, word: "All answer" }),
      line: !f ? (fw.isError ? "The NMS could not check the services" : "Checking…") : svcDown.length ? `${svcDown.length} of ${svcSet.length} not answering` : `all ${svcSet.length} answer`,
      bad: svcDown.map((s) => `${s.name}: ${s.why ?? "not answering"}`),
      href: "/system/servers",
    },
  ];
}
