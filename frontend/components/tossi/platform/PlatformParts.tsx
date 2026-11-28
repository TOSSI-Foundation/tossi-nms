"use client";

import type { ReactNode } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { attentionRows, plural, type A1Ric, type E2Node } from "@/utils/cluster/model";

type Q<T> = { data?: T; error: Error | null; fetchStatus?: string; isPending?: boolean };

const words = (s: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "Unknown");

const Note = ({ text }: { text: string }) => <div className="t-faint" style={{ padding: "0 16px 16px" }}>{text}</div>;

export function Block<T>({ q, what, children }: { q: Q<T>; what: string; children: (d: T) => ReactNode }) {
  if (q.data === undefined) return <Note text={q.error ? `${what} not answering` : q.fetchStatus === "idle" && q.isPending ? "Not deployed" : "Reading…"} />;
  return <>{children(q.data)}{q.error && <Note text={`${what} not answering, showing the last answer`} />}</>;
}

export function Rows({ head, rows }: { head: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t-table">
        <thead>
          <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>{r.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function E2Card({ q }: { q: Q<E2Node[]> }) {
  return (
    <Card>
      <CardHead title="E2 nodes" />
      <Block q={q} what="The E2 manager">
        {(nodes) => nodes.length ? <Rows head={["Node", "Connection"]} rows={nodes.map((n) => ({ key: n.name, cells: [<><div style={{ wordBreak: "break-all" }}>{n.name}</div><div className="t-faint">{n.part}</div></>, <span key="p" style={{ whiteSpace: "nowrap" }}><Pill tone={n.connected ? "ok" : "danger"}>{n.connected ? "Connected" : words(n.status)}</Pill></span>] }))} /> : <Empty icon="radio" title="No E2 nodes registered" />}
      </Block>
    </Card>
  );
}

export function A1Card({ q }: { q: Q<{ rics: A1Ric[]; types: number; policies: number }> }) {
  return (
    <Card>
      <CardHead title="A1 policy" meta={q.data ? `${plural(q.data.types, "policy type")} · ${plural(q.data.policies, "policy", "policies")}` : undefined} />
      <Block q={q} what="The A1 policy service">
        {(a) => a.rics.length ? <Rows head={["RIC", "State", "Policy types"]} rows={a.rics.map((r) => ({ key: r.id, cells: [r.id, <Pill key="p" tone={r.available ? "ok" : "danger"}>{r.available ? "Available" : "Unavailable"}</Pill>, r.types] }))} /> : <Empty icon="radio" title="No RICs known to the A1 policy service" />}
      </Block>
    </Card>
  );
}

type Apps = { xapps: Q<{ name: string; version: string; status: string }[]>; rapps: Q<{ name: string; state: string }[]>; infoTypes: Q<string[]> };

export function AppsCard({ xapps, rapps, infoTypes }: Apps) {
  return (
    <Card>
      <CardHead title="Applications" meta={infoTypes.data ? plural(infoTypes.data.length, "information type") : undefined} />
      <Block q={xapps} what="The xApp manager">
        {(x) => !x.length ? <Note text="No xApps deployed" /> : <Rows head={["xApp", "Version", "Status"]} rows={x.map((a) => ({ key: a.name, cells: [a.name, a.version, a.status] }))} />}
      </Block>
      <Block q={rapps} what="The rApp manager">
        {(r) => !r.length ? <Note text="No rApps registered" /> : <Rows head={["rApp", "State"]} rows={r.map((a) => ({ key: a.name, cells: [a.name, a.state] }))} />}
      </Block>
    </Card>
  );
}

export function AttentionCard({ rows }: { rows: ReturnType<typeof attentionRows> }) {
  return (
    <Card bar={rows.length ? "rose" : "leaf"}>
      <CardHead title="Needs attention" meta={rows.length ? plural(rows.length, "item") : undefined} />
      {rows.length ? <Rows head={["Type", "Name", "Detail"]} rows={rows.map((r) => ({ key: r.key, cells: [r.kind, r.name, r.detail] }))} /> : <Note text="All platform components are running." />}
    </Card>
  );
}
