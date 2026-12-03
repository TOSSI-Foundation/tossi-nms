// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isStale, useMlDatasets, useMlRuns, type MlDataset, type MlField, type MlRun } from "@/utils/ml";
import { Card, CardHead, Drawer, Empty, Kv, PageHead, Term, ago, useNow, zoneOf } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { type ConPartTone } from "@/components/tossi/console/Console";
import { Idents, KIND_LABEL, PiiPill, RunStatusPill, Scroll, Share, SourceLabel, fmtCount, fmtDay, fmtMb, fmtWhen, fmtWhenZ, mlState, MlStale, pctShare } from "@/components/tossi/ml/MlUi";

const SUB =
  "What the models learn from: this network's telemetry, incidents, changes and fixes.";

type Kind = MlDataset["kind"] | "all";

const TYPE_LABEL: Record<string, string> = {
  timestamp: "Time",
  id: "Identifier",
  category: "Category",
  number: "Number",
  integer: "Whole number",
  boolean: "Yes or no",
  hash: "Hash",
  text: "Text",
};
// identifiers, hashes and machine names read in mono; words and numbers do not
const monoField = (f: MlField) => f.type === "id" || f.type === "hash";

function cell(f: MlField, v: unknown) {
  if (v === null || v === undefined || v === "") return <span className="t-faint">—</span>;
  if (f.type === "timestamp" && typeof v === "number") return <span className="t-num">{fmtWhen(new Date(v * 1000).toISOString())}</span>;
  if (f.type === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return <span className="t-num">{v.toLocaleString("en-GB", { maximumFractionDigits: 2 })}</span>;
  return monoField(f) ? <span className="t-mono">{String(v)}</span> : String(v);
}

function Freshness({ d, now }: { d: MlDataset; now: number }) {
  if (isStale(d, now)) return <span className="t-fact t-fact--warn">No new data for {d.updatedAt ? ago(d.updatedAt, now).replace(/ ago$/, "") : "a while"}</span>;
  return <span className="t-fact">{d.updatedAt ? `Updated ${ago(d.updatedAt, now)}` : d.refresh}</span>;
}

const rangeText = (d: MlDataset) => `${fmtDay(d.from)} – ${d.to ? fmtDay(d.to) : "now"}`;

const KIND_TONE: Record<MlDataset["kind"], ConPartTone> = { timeseries: "teal", events: "info", text: "idle" };
const PII_ORDER: [MlDataset["pii"]["state"], string][] = [
  ["hashed", "with IMSIs hashed"],
  ["masked", "with names masked"],
  ["none", "with none"],
  ["review", "not checked yet"],
];

function DatasetDrawer({ d, runs, now, onClose }: { d: MlDataset | null; runs: MlRun[] | undefined; now: number; onClose: () => void }) {
  const stale = d ? isStale(d, now) : false;
  return (
    <Drawer
      wide
      open={!!d}
      onClose={onClose}
      tone={stale ? "warn" : undefined}
      title={d?.name}
      head={
        d && (
          <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="t-tag">{KIND_LABEL[d.kind]}</span>
            <SourceLabel source={d.source} />
            <span className="t-faint t-mono" style={{ fontSize: 13 }}>
              {d.id}
            </span>
            <Freshness d={d} now={now} />
          </div>
        )
      }
    >
      {d && (
        <>
          <div className="t-muted" style={{ fontSize: 15.5, lineHeight: "20px" }}>
            <Idents text={d.description} />
          </div>
          {stale && d.staleWhy && (
            <div className="t-banner t-banner--warn">
              <Icon.info size={18} />
              <span>
                <Idents text={d.staleWhy} />
              </span>
            </div>
          )}
          <Kv
            rows={[
              ["Source", d.source.agents.length ? <span key="s">{d.source.label} · <span className="t-mono">{d.source.agents.join(", ")}</span></span> : d.source.label],
              ["Size", `${fmtCount(d.rows)} rows${d.rowsNote ? ` (${d.rowsNote})` : ""} · ${fmtMb(d.sizeMb)}`],
              ["Time range", `${rangeText(d)}${d.updatedAt ? ` · last row ${fmtWhenZ(d.updatedAt)}` : ""}`],
              ["Refresh", d.refresh || "—"],
              ["Kept for", d.retention || "—"],
              ["Labels", d.labels.coverage === null ? d.labels.how || "None" : `${pctShare(d.labels.coverage)} ${d.labels.of}. ${d.labels.how}`],
              [
                "Personal data",
                <span key="p" className="t-row" style={{ gap: 8, alignItems: "flex-start" }}>
                  <PiiPill pii={d.pii} />
                  <span>
                    <Idents text={d.pii.text} />
                    {d.pii.state === "hashed" || d.pii.state === "masked" ? (
                      <>
                        . <Term t="Pseudonymised">Pseudonymised</Term>, not anonymous: still personal data, under the same rules.
                      </>
                    ) : null}
                  </span>
                </span>,
              ],
            ]}
          />

          {d.fields.length > 0 && (
            <div className="t-ml-section">
              <div className="t-section-title">Fields</div>
              <div className="t-ml-frame">
                <table className="t-table t-ml-table--static">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Type</th>
                      <th>What it holds</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.fields.map((f) => (
                      <tr key={f.name}>
                        <td className="t-mono" style={{ whiteSpace: "nowrap" }}>
                          {f.name}
                        </td>
                        <td className="t-muted" style={{ whiteSpace: "nowrap" }}>
                          {TYPE_LABEL[f.type] ?? f.type}
                        </td>
                        <td>
                          {f.desc}
                          {f.pii && (
                            <span className="t-ml-fieldpii">
                              <Icon.shield size={13} /> {f.pii}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {d.sample.length > 0 && (
            <div className="t-ml-section">
              <div className="t-section-title">
                Sample rows <span className="t-card__meta">{d.sample.length} of {fmtCount(d.rows)}, as stored</span>
              </div>
              <div className="t-ml-frame">
                <Scroll>
                  <table className="t-table t-ml-table--static t-ml-sample">
                    <thead>
                      <tr>
                        {d.fields.map((f) => (
                          <th key={f.name} className="t-mono">
                            {f.name}
                            {f.type === "timestamp" ? ` (${zoneOf()})` : ""}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {d.sample.map((row, i) => (
                        <tr key={i}>
                          {d.fields.map((f) => (
                            <td key={f.name} className={f.type === "text" ? "t-ml-sample__text" : undefined}>
                              {cell(f, row[f.name])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Scroll>
              </div>
            </div>
          )}

          <div className="t-ml-section">
            <div className="t-section-title">Used by</div>
            {d.usedBy.length === 0 ? (
              <div className="t-muted" style={{ fontSize: 15.5 }}>
                No training run has used it yet.
              </div>
            ) : (
              <div className="t-ml-frame t-ml-list">
                {d.usedBy.map((id) => {
                  const r = runs?.find((x) => x.id === id);
                  return (
                    <Link key={id} href={`/ml/runs?id=${encodeURIComponent(id)}`} className="t-ml-list__row">
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="t-ml-list__title">{r?.taskLabel ?? id}</span>
                        <span className="t-cell-sub">
                          <span className="t-mono">{r?.name ?? ""}</span>
                          {r ? " · " : ""}
                          <span className="t-mono">{id}</span>
                          {r?.startedAt ? ` · ${ago(r.startedAt, now)}` : ""}
                        </span>
                      </span>
                      {r && <RunStatusPill status={r.status} />}
                      <Icon.chevronRight size={16} />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

function DatasetsInner() {
  const now = useNow(30_000);
  const q = useMlDatasets();
  const runs = useMlRuns();
  const params = useSearchParams();
  const router = useRouter();
  const [kind, setKind] = useState<Kind>("all");

  const head = <PageHead title="Datasets" sub={SUB} />;
  const state = mlState(q, "datasets", "docs", "Datasets");
  if (state || !q.data)
    return (
      <>
        {head}
        {state}
      </>
    );

  const all = q.data;
  const shown = all.filter((d) => kind === "all" || d.kind === kind);
  const kinds = (["timeseries", "events", "text"] as const).filter((k) => all.some((d) => d.kind === k));
  const open = all.find((d) => d.id === params.get("id")) ?? null;
  const href = (d: MlDataset) => `/ml/datasets?id=${encodeURIComponent(d.id)}`;
  const rows = shown.reduce((n, d) => n + d.rows, 0);
  const mb = shown.reduce((n, d) => n + d.sizeMb, 0);
  const stale = shown.filter((d) => isStale(d, now)).length;

  return (
    <>
      {head}
      <MlStale q={q} what="datasets" />
      {kinds.length > 1 && (
        <div className="t-row" style={{ marginBottom: 16, gap: 6, flexWrap: "wrap" }}>
          <button className={`t-chipbtn${kind === "all" ? " is-on" : ""}`} aria-pressed={kind === "all"} onClick={() => setKind("all")}>
            Every kind <b>{all.length}</b>
          </button>
          {kinds.map((k) => (
            <button key={k} className={`t-chipbtn${kind === k ? " is-on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(kind === k ? "all" : k)}>
              {KIND_LABEL[k]} <b>{all.filter((d) => d.kind === k).length}</b>
            </button>
          ))}
        </div>
      )}

      <Card>
        <CardHead
          title={kind === "all" ? "All datasets" : KIND_LABEL[kind]}
          meta={`${shown.length} · ${fmtCount(rows)} rows · ${fmtMb(mb)}${stale ? ` · ${stale} without new data` : ""}`}
        />
        {shown.length === 0 ? (
          <Empty icon="docs" title={all.length ? "Nothing here" : "No datasets yet"}>
            {all.length ? "No datasets match this filter." : "Datasets show here once TOSSI Agents collect this network's data to train on."}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table t-ml-table">
              <thead>
                <tr>
                  <th>Dataset</th>
                  <th>Source</th>
                  <th className="t-ml-r">Size</th>
                  <th>Time range</th>
                  <th>Labelled</th>
                  <th className="t-ml-col-pii">Personal data</th>
                  <th className="t-ml-r t-ml-col-used">Used by</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  // the name is a real link; the rest of the row is a pointer shortcut to it
                  <tr key={d.id} className="is-clickable" onClick={() => router.push(href(d))}>
                    <td style={{ minWidth: 190, maxWidth: 260 }}>
                      <Link className="t-ml-rowlink" href={href(d)} onClick={(e) => e.stopPropagation()}>
                        {d.name}
                      </Link>
                      <div className="t-cell-sub">
                        <span className="t-mono">{d.id}</span> · {KIND_LABEL[d.kind]}
                      </div>
                      {/* on narrower screens the personal-data column folds in here */}
                      <div className="t-ml-folded">
                        <PiiPill pii={d.pii} />
                      </div>
                    </td>
                    <td>
                      <SourceLabel source={d.source} />
                    </td>
                    <td className="t-ml-r t-num" style={{ whiteSpace: "nowrap" }}>
                      {fmtCount(d.rows)} rows
                      <div className="t-cell-sub">{fmtMb(d.sizeMb)}</div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <span className="t-num">{rangeText(d)}</span>
                      <div className="t-ml-sub">
                        <Freshness d={d} now={now} />
                      </div>
                    </td>
                    <td className="t-ml-col-labels">
                      {d.labels.coverage === null ? (
                        <span className="t-faint">—</span>
                      ) : (
                        <>
                          <span className="t-num">{pctShare(d.labels.coverage)}</span>
                          <Share value={d.labels.coverage} />
                          <div className="t-cell-sub" title={d.labels.how}>
                            {d.labels.of}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="t-ml-col-pii">
                      <PiiPill pii={d.pii} />
                    </td>
                    <td className="t-ml-r t-num t-ml-col-used" style={{ whiteSpace: "nowrap" }}>
                      {d.usedBy.length ? `${d.usedBy.length} ${d.usedBy.length === 1 ? "run" : "runs"}` : <span className="t-faint">None</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>

      <DatasetDrawer d={open} runs={runs.data?.runs} now={now} onClose={() => router.push("/ml/datasets")} />
    </>
  );
}

export default function DatasetsPage() {
  return (
    <Suspense fallback={null}>
      <DatasetsInner />
    </Suspense>
  );
}
