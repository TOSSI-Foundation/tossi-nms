// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Field } from "@/components/tossi/ui";
import { SmoTerm } from "@/components/tossi/smo/common";
import { useStoredState } from "@/components/tossi/smo/unmsApi";
import { useUnmsQuery } from "./api";
import { LINES, PORTAL_LEVELS, logPath, pickLines, pollMs, portalText, toRapps, type Comp, type Prefs, type RappRaw } from "./logic";
import { Err, Updated, asList, useUnmsSite } from "./shared";

type LogAnswer = { podName?: string; namespace?: string; logs?: string; logError?: string };

function SourceSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const hq = useUnmsQuery<Comp[]>("/health/smo", 60_000);
  const rq = useUnmsQuery<RappRaw[]>("/rapps/live", 60_000);
  const { host } = useUnmsSite();
  return (
    <Field label="Source">
      <select className="t-input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="portal">Portal</option>
        <optgroup label="SMO components">
          {asList<Comp>(hq.data).filter((c) => !c.absent).map((c) => <option key={c.id} value={`smo:${c.id}`}>{c.name}</option>)}
        </optgroup>
        <optgroup label="rApps">
          {toRapps(asList<RappRaw>(rq.data), host).map((r) => <option key={r.id} value={`rapp:${r.id}`}>{r.name}</option>)}
        </optgroup>
      </select>
    </Field>
  );
}

function Controls(p: { source: string; setSource: (v: string) => void; lines: number; setLines: (n: number) => void; level: string; setLevel: (v: string) => void; auto: boolean; setAuto: (b: boolean) => void }) {
  return (
    <div className="t-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", alignItems: "end", padding: "0 16px 16px" }}>
      <SourceSelect value={p.source} onChange={p.setSource} />
      <Field label="Lines">
        <select className="t-input" value={p.lines} onChange={(e) => p.setLines(pickLines(e.target.value))}>
          {LINES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </Field>
      {p.source === "portal" && (
        <Field label="Level">
          <select className="t-input" value={p.level} onChange={(e) => p.setLevel(e.target.value)}>
            {PORTAL_LEVELS.map((l) => <option key={l} value={l}>{l === "all" ? "all levels" : `${l} and more severe`}</option>)}
          </select>
        </Field>
      )}
      <label className="t-row" style={{ gap: 8 }}>
        <input type="checkbox" checked={p.auto} onChange={(e) => p.setAuto(e.target.checked)} />
        Auto-refresh
      </label>
    </div>
  );
}

export function LogsTab() {
  const [source, setSource] = useStoredState<string>("tossi.unms.logs.source", "portal");
  const [auto, setAuto] = useStoredState<boolean>("tossi.unms.logs.auto", true);
  const [lines, setLines] = useState<number>(LINES[0]);
  const [level, setLevel] = useState("all");
  const prefs = useUnmsQuery<Prefs>("/portal/preferences", 300_000);
  const q = useUnmsQuery<LogAnswer>(logPath(source, lines, level), auto ? pollMs(prefs.data?.logTailMs, 5000) : undefined);
  const text = q.data?.logs ?? "";
  const where = [q.data?.namespace, q.data?.podName].filter(Boolean).join("/");
  return (
    <Card>
      <CardHead title="Log viewer" meta={<Updated at={q.dataUpdatedAt} />} />
      <Controls {...{ source, setSource, lines, setLines, level, setLevel, auto, setAuto }} />
      <div className="t-stack" style={{ gap: 10, padding: "0 16px 16px" }}>
        <Err text={q.error ? q.error.message : q.data?.logError ?? ""} />
        {q.data === undefined && !q.error ? <span className="t-faint">Reading the log…</span> : <SmoTerm title={where || "Log"} text={source === "portal" ? portalText(text) : text} />}
      </div>
    </Card>
  );
}
