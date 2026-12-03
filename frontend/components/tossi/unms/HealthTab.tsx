// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { KeyboardEvent } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { SmoTerm } from "@/components/tossi/smo/common";
import { useStoredState } from "@/components/tossi/smo/unmsApi";
import { useUnmsQuery } from "./api";
import { ageText, pollMs, restartsOf, statusText, statusTone, type Comp, type Prefs } from "./logic";
import { Err, Gate, Updated, asList } from "./shared";

type CompLog = { podName?: string; namespace?: string; container?: string; logs?: string };

function rowProps(c: Comp, picked: string, onPick: (id: string) => void) {
  if (c.absent) return {};
  return {
    className: `is-clickable${c.id === picked ? " is-selected" : ""}`,
    "aria-selected": c.id === picked,
    tabIndex: 0,
    onClick: () => onPick(c.id),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => (e.key === "Enter" || e.key === " ") && onPick(c.id),
  };
}

function Rows({ comps, picked, onPick }: { comps: Comp[]; picked: string; onPick: (id: string) => void }) {
  if (!comps.length) return <Empty icon="servers" title="No SMO components">UNMS reports none.</Empty>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t-table">
        <thead>
          <tr>{["Component", "Namespace", "Status", "Restarts", "Age"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {comps.map((c) => (
            <tr key={c.id} title={c.reason} {...rowProps(c, picked, onPick)}>
              <td>{c.name}</td>
              <td className="t-mono">{c.namespace ?? "—"}</td>
              <td><Pill tone={statusTone(c)}>{statusText(c)}</Pill></td>
              <td className="t-mono">{c.absent ? "—" : restartsOf(c)}</td>
              <td className="t-mono">{ageText(c.details?.ageSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ComponentLog({ comp }: { comp: Comp }) {
  const q = useUnmsQuery<CompLog>(`/health/smo/${encodeURIComponent(comp.id)}/logs?lines=200`, 10_000);
  const where = [q.data?.namespace, q.data?.podName].filter(Boolean).join("/");
  if (q.data === undefined) return q.error ? <Err text={q.error.message} /> : <span className="t-faint">{`Reading the log of ${comp.name}…`}</span>;
  return (
    <>
      {q.error && <Err text={`${q.error.message} Showing the last answer.`} />}
      <SmoTerm title={`${comp.name}${where ? ` · ${where}` : ""} · last 200 lines`} text={q.data.logs ?? ""} />
    </>
  );
}

export function HealthTab() {
  const prefs = useUnmsQuery<Prefs>("/portal/preferences", 300_000);
  const q = useUnmsQuery<Comp[]>("/health/smo", pollMs(prefs.data?.healthPollMs, 30_000));
  const [picked, setPicked] = useStoredState<string>("tossi.unms.health", "");
  const comps = asList<Comp>(q.data);
  const comp = comps.find((c) => c.id === picked && !c.absent);
  return (
    <div className="t-stack" style={{ gap: 16 }}>
      <Card>
        <CardHead title="SMO components" meta={<Updated at={q.dataUpdatedAt} />} />
        <Gate q={q} what="the SMO components">{() => <Rows comps={comps} picked={picked} onPick={setPicked} />}</Gate>
      </Card>
      {comp ? <ComponentLog comp={comp} /> : comps.length > 0 && <span className="t-faint">Select a component to read its last 200 log lines.</span>}
    </div>
  );
}
