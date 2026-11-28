"use client";

import { Card, CardHead } from "@/components/tossi/ui";
import { Sparkline } from "@/components/tossi/ml/MlUi";
import { useUsage, type Capacity, type UsageRow } from "@/utils/cluster/usage";
import { Rows } from "./PlatformParts";

const GIB = 2 ** 30;
const gib = (b: number) => (b / GIB).toFixed(1);
const pct = (v: number, of: number) => (of ? ` · ${((v / of) * 100).toFixed(1)}%` : "");
const cores = (c: number) => c.toFixed(2);

const line = (r: UsageRow, cap: Capacity) => ({
  key: r.key,
  cells: [r.title, `${cores(r.cpu)} cores${pct(r.cpu, cap.cpu)}`, `${gib(r.mem)} GiB${pct(r.mem, cap.mem)}`, <Sparkline key="t" values={r.trend} />],
});

export function ResourceCard() {
  const { view, stale, error, capacity, pending } = useUsage();
  const meta = capacity.cpu ? `Node capacity ${cores(capacity.cpu)} cores · ${gib(capacity.mem)} GiB` : undefined;
  return (
    <Card>
      <CardHead title="Resource use" meta={meta} />
      {view ? (
        <>
          {stale && <div className="t-faint" style={{ padding: "0 16px 8px" }}>Prometheus not answering, showing the last answer</div>}
          <Rows head={["Platform", "CPU", "Memory", "CPU, last hour"]} rows={view.rows.map((r) => line(r, capacity))} />
          {view.top.length > 0 && <Rows head={["Top pods by memory", "Memory", "CPU"]} rows={view.top.map((p) => ({ key: p.name, cells: [p.name, `${gib(p.mem)} GiB`, `${cores(p.cpu)} cores`] }))} />}
        </>
      ) : (
        <div className="t-faint" style={{ padding: "0 16px 16px" }}>{pending ? "Reading…" : error || "CPU and memory use come from the cluster's Prometheus, installed with the Near-RT RIC."}</div>
      )}
    </Card>
  );
}
