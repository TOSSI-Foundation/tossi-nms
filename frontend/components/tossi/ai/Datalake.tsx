// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// AI studio › Datalake: every file every RAN run left behind, from every stack (the DU's ML loggers' CSVs, ISAC
// recordings, the gNB / CU / DU logs, captures), from the runs the live backend keeps (frontend/live/ran-ai.mjs over
// ran-logs.mjs), and the simulations'. Filter by kind and stack, sort, preview, download, keep a run from being pruned,
// delete it, or take a dataset to training.
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardHead, Drawer, Empty, Kv, Pill, Seg, Stat, stamp } from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { RanProblem } from "@/components/tossi/ran/RanGate";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { ranApi, useRanPoll, useRanRefresh } from "@/utils/ran/api";
import { type Dataset, type DeployJob, type Lake, type Preview, type StackRels, featureLabel, rowsText, runTime, size, stackOf } from "./data";

type Filter = "all" | "bsr" | "csi" | "mcs" | "isac" | "log" | "sim" | "other";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "bsr", label: "BSR" },
  { value: "csi", label: "CSI" },
  { value: "mcs", label: "UL MCS" },
  { value: "isac", label: "ISAC" },
  { value: "log", label: "Logs" },
  { value: "sim", label: "Simulation" },
  { value: "other", label: "Other" },
];
const inFilter = (d: Dataset, f: Filter) =>
  f === "all" || (f === "sim" ? d.source === "sim" : d.source === "sim" ? false : f === "csi" ? d.feature === "csi" || d.feature === "csi-kpi" : f === "other" ? !d.feature || d.feature === "slice" || d.feature === "pcap" : d.feature === f);
type Sort = "new" | "stack" | "big" | "name";
const SORTS: [Sort, string][] = [["new", "Newest first"], ["stack", "By stack"], ["big", "Biggest first"], ["name", "By name"]];
const SORT: Record<Sort, (a: Row, b: Row) => number> = {
  new: (a, b) => b.mtime - a.mtime,
  stack: (a, b) => a.stack.localeCompare(b.stack) || b.mtime - a.mtime,
  big: (a, b) => b.bytes - a.bytes,
  name: (a, b) => a.file.localeCompare(b.file) || b.mtime - a.mtime,
};
type Row = Dataset & { stack: string };
// a RAN run's file from the live backend, a simulation's from the ISAC simulation service (isac-sim app/ai_ran.py)
export const fileHref = (id: string) => `${id.startsWith("sim:") ? "/api/ran/isac-sim/api/ai" : "/api/ran/ai"}/datasets/file?id=${encodeURIComponent(id)}`;

export function Datalake() {
  const q = useRanPoll<Lake>("/api/ai/datasets", 15000);
  // the simulation side (channel exports, AI-RAN recordings): none when the simulation service is not connected
  const sim = useRanPoll<Lake>("/api/isac-sim/api/ai/datasets", 30000);
  const refresh = useRanRefresh();
  const router = useRouter();
  const { admin, why } = useRanAdmin();
  // the stack each run came from: the deploy agent's stacks (their releases) and its deploy jobs
  const stacks = useRanPoll<{ stacks: StackRels }>("/api/deploy/stacks", 60000);
  const jobs = useRanPoll<DeployJob[]>("/api/deploy/jobs?limit=500", 60000);
  const [filter, setFilter] = useState<Filter>("all");
  const [stack, setStack] = useState("");
  const [sort, setSort] = useState<Sort>("new");
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<Row | null>(null);
  const [drop, setDrop] = useState<Row | null>(null);
  const [err, setErr] = useState("");

  const all = useMemo<Row[]>(() => {
    const st = stacks.data?.stacks ?? [];
    const jb = Array.isArray(jobs.data) ? jobs.data : [];
    return [...(q.data?.datasets ?? []), ...(sim.data?.datasets ?? [])].map((d) => ({ ...d, stack: stackOf(d, st, jb) }));
  }, [q.data, sim.data, stacks.data, jobs.data]);
  const shown = useMemo(() => {
    const f = find.trim().toLowerCase();
    return all
      .filter((d) => inFilter(d, filter) && (!stack || d.stack === stack) && (!f || `${d.file} ${d.stack} ${d.release} ${d.pod ?? ""} ${d.node ?? ""}`.toLowerCase().includes(f)))
      .sort(SORT[sort]);
  }, [all, filter, stack, find, sort]);
  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((o) => [o.value, all.filter((d) => inFilter(d, o.value) && (!stack || d.stack === stack)).length])),
    [all, stack],
  );
  // every stack with files, and how many under the kind picked
  const stackCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of all) if (inFilter(d, filter)) m.set(d.stack, (m.get(d.stack) ?? 0) + 1);
    for (const d of all) if (!m.has(d.stack)) m.set(d.stack, 0);
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [all, filter]);
  const runs = new Set(all.map((d) => `${d.release}/${d.run}`)).size;

  if (q.error && !q.data) return <RanProblem error={q.error} what="the data lake" />;

  const keep = async (d: Dataset) => {
    setErr("");
    try {
      await ranApi("/api/ai/runs/keep", { method: "POST", json: { run: `${d.release}/${d.run}`, keep: !d.keep } });
      refresh();
    } catch (e) {
      setErr(`Keep: ${(e as Error).message}`);
    }
  };

  return (
    <>
      <div className="t-ai-stats">
        <Stat icon="dataset" label="Files" value={all.length} sub={`${stackCounts.length} stacks`} bar="teal" />
        <Stat icon="logs" label="Rows" value={rowsText(all.reduce((a, d) => a + (d.rows ?? 0), 0))} bar="sea" />
        <Stat icon="download" label="Size" value={size(all.reduce((a, d) => a + d.bytes, 0))} bar="sky" />
        <Stat icon="journal" label="Runs" value={runs} sub="with data" bar="steel" />
      </div>
      <Card bar="teal">
        <CardHead
          title="Data lake"
          meta="every run's files, from every stack"
          actions={
            <input className="t-input" style={{ width: 220, margin: 0 }} placeholder="Find a file, stack, pod" value={find}
              onChange={(e) => setFind(e.target.value)} aria-label="Find a file" />
          }
        />
        <div className="t-ai-bar">
          <Seg options={FILTERS} value={filter} onChange={setFilter} counts={counts} label="Kind" />
          <label className="t-ai-pick">
            <span>Stack</span>
            <select className="t-input" value={stack} onChange={(e) => setStack(e.target.value)}>
              <option value="">All stacks ({all.filter((d) => inFilter(d, filter)).length})</option>
              {stackCounts.map(([n, c]) => (
                <option key={n} value={n}>{`${n} (${c})`}</option>
              ))}
            </select>
          </label>
          <label className="t-ai-pick">
            <span>Sort</span>
            <select className="t-input" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {SORTS.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
        </div>
        <ErrLine text={err} />
        {q.data && !q.data.runs_dir ? (
          <Empty icon="dataset" title="Runs are not being saved">
            The live RAN backend keeps every run&apos;s files only when TOSSI_RAN_RUNS_DIR names a folder (the platform sets
            /var/lib/tossi/ran-runs).
          </Empty>
        ) : !shown.length ? (
          <Empty icon="dataset" title={q.data ? (all.length ? "No file matches" : "No files yet") : "Reading the data lake…"}>
            {q.data && !all.length && "Deploy any TOSSI RAN stack: its pods' logs and data files appear here within a minute."}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Kind</th>
                  <th>Stack</th>
                  <th>Run</th>
                  <th style={{ textAlign: "right" }}>Rows</th>
                  <th style={{ textAlign: "right" }}>Size</th>
                  <th>Written</th>
                  <th>
                    <span className="u-off-screen">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} className="t-ai-row" onClick={() => setOpen(d)}>
                    <td className="t-mono">{d.file}</td>
                    <td>
                      <Pill tone={d.feature ? "brand" : "idle"} dot={false}>{featureLabel(d.feature)}</Pill>
                    </td>
                    <td className="t-ai-nowrap">{d.stack}</td>
                    <td>
                      {d.release !== d.stack && <>{d.release} </>}<span className="t-faint">{stamp(runTime(d))}{d.node ? ` · ${d.node}` : ""}</span>
                      {d.keep && d.source !== "sim" && <> <Pill tone="ok" dot={false}>Kept</Pill></>}
                    </td>
                    <td style={{ textAlign: "right" }} className="t-mono">{rowsText(d.rows)}</td>
                    <td style={{ textAlign: "right" }} className="t-mono">{size(d.bytes)}</td>
                    <td>{stamp(d.mtime * 1000)}</td>
                    <td onClick={(e) => e.stopPropagation()} className="t-ai-actions">
                      <a className="t-btn t-btn--sm t-btn--ghost" href={fileHref(d.id)} download={d.file}>Download</a>
                      {d.source !== "sim" && <>
                      <button className="t-btn t-btn--sm t-btn--ghost" disabled={!admin} title={why || (d.keep ? "Let pruning remove this run again" : "Never prune this run")}
                        onClick={() => keep(d)}>{d.keep ? "Unkeep" : "Keep"}</button>
                      <button className="t-btn t-btn--sm t-btn--ghost t-btn--danger" disabled={!admin} title={why || "Delete this run and all its files"}
                        onClick={() => setDrop(d)}>Delete run</button>
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
      {open && <PreviewDrawer d={open} onClose={() => setOpen(null)} onTrain={() => router.push(`/ran/ai-studio?view=training&ds=${encodeURIComponent(open.id)}`)} />}
      {drop && (
        <ConfirmBox
          question={`Delete run ${drop.release} · ${stamp(runTime(drop))}?`}
          detail={`Every file it kept goes, ${drop.file} among them. A model already trained on it stays.`}
          yes="Yes, delete the run"
          onCancel={() => setDrop(null)}
          onYes={async () => {
            await ranApi(`/api/ai/runs?run=${encodeURIComponent(`${drop.release}/${drop.run}`)}`, { method: "DELETE" });
            setDrop(null);
            refresh();
          }}
        />
      )}
    </>
  );
}

function PreviewDrawer({ d, onClose, onTrain }: { d: Row; onClose: () => void; onTrain: () => void }) {
  const unit = d.kind === "csv" ? "rows" : "lines";
  const p = useRanPoll<Preview>(d.source === "sim" ? null : `/api/ai/datasets/preview?id=${encodeURIComponent(d.id)}&n=15`, 60000);
  const trainable = d.kind === "csv" && ["bsr", "csi", "mcs"].includes(d.feature ?? "");
  const table = (rows: string[][]) => (
    <Scroll>
      <table className="t-table t-mono" style={{ fontSize: 12 }}>
        <thead>
          <tr>{(p.data?.columns ?? []).map((c, i) => <th key={i}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </Scroll>
  );
  return (
    <Drawer open onClose={onClose} wide title={d.file}
      foot={
        <>
          <a className="t-btn t-btn--ghost" href={fileHref(d.id)} download={d.file}>Download</a>
          <button className="t-btn t-btn--primary" disabled={!trainable} title={trainable ? "" : "Only the DU's BSR, CSI and UL MCS datasets train a model"} onClick={onTrain}>
            Train on this
          </button>
        </>
      }>
      <Kv rows={[
        ["Kind", featureLabel(d.feature)],
        ["Stack", d.stack],
        ["Run", `${d.release} · ${stamp(runTime(d))}`],
        ["Pod", d.pod ?? "—"],
        ["Node", d.node ?? "—"],
        ["Image", d.image ?? "—"],
        ["Rows", rowsText(p.data?.rows ?? d.rows)],
        ["Size", size(d.bytes)],
        ["Columns", d.columns.length ? d.columns.join(", ") : "—"],
      ]} />
      {d.source === "sim" ? (
        <p className="t-faint">A simulation file (AI studio › Simulation): download it to open it.</p>
      ) : p.error && !p.data ? (
        <ErrLine text={`Preview: ${p.error.message}`} />
      ) : !p.data ? (
        <p className="t-faint">Reading…</p>
      ) : p.data.binary ? (
        <p className="t-faint">A binary file ({d.kind}): download it to open it.</p>
      ) : (
        <>
          <h4>First {unit}</h4>
          {table(p.data.head)}
          {p.data.tail.length > 0 && (
            <>
              <h4>Last {unit}</h4>
              {table(p.data.tail)}
            </>
          )}
        </>
      )}
    </Drawer>
  );
}
