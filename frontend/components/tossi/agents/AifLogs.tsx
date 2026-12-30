// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useMemo, type SelectHTMLAttributes } from "react";
import { useQuery } from "@tanstack/react-query";
import { aifLog } from "@/utils/platform";
import { AGENTS, TEST, agentName, linesOf, runsOf, toolsIn, type LogRow, type LogRun } from "@/utils/aifLog";
import { Card, CardHead, Seg, clock, stamp } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { download, fileStamp } from "@/components/tossi/ran/ops/shared";
import { Err } from "@/components/tossi/unms/shared";
import { SmoTerm } from "@/components/tossi/smo/common";
import { useStoredState } from "@/components/tossi/smo/unmsApi";
import { LINES, pickLines } from "@/components/tossi/smo/unmsLogic";

export function Download({ name, text, type }: { name: string; text: string; type?: string }) {
  return (
    <button type="button" className="t-btn t-btn--sm" disabled={!text} onClick={() => download(name.replace("*", fileStamp()), text, type)}>
      <Icon.download size={14} /> Download
    </button>
  );
}

export function Choice({ label, width, shown = false, ...select }: { label: string; width: number; shown?: boolean } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="t-field" style={{ flex: `0 1 ${width}px`, margin: 0, gap: shown ? 6 : 0 }}>
      <span className={`t-field__label${shown ? "" : " u-off-screen"}`}>{label}</span>
      <select className="t-input" aria-label={label} {...select} />
    </label>
  );
}

function Row({ r }: { r: LogRow }) {
  return (
    <div className={`t-story__row${r.tone ? ` is-${r.tone}` : ""}`}>
      <time dateTime={r.at}>{clock(r.at)}</time>
      {r.kind && <span className="t-story__kind">{r.kind}</span>}
      <span className={`t-story__text${r.kind ? "" : " is-wide"}`}>
        {r.tool && <b>{r.tool}</b>}
        {r.asks && <span className="t-story__asks">{r.tool ? ` ${r.asks}` : r.asks}</span>}
        {r.changes && <em> changes something</em>}
        {r.text && `${r.tool ? ": " : ""}${r.text}`}
        {r.times > 1 && <i>{` ×${r.times}${r.to ? `, last at ${clock(r.to)}` : ""}`}</i>}
      </span>
      {(r.answer || r.aif) && (
        <span className="t-story__end">
          {r.aif && <span className="is-ok">✓ AIF allowed</span>}
          {r.answer && <span className={r.answer === "ok" ? "is-ok" : "is-bad"}>{r.answer === "ok" ? "✓ worked" : r.answer === "failed" ? "✗ failed" : "✗ refused"}</span>}
        </span>
      )}
    </div>
  );
}

function Run({ run }: { run: LogRun }) {
  const tools = toolsIn(run);
  const refused = run.rows.filter((r) => r.answer === "refused").length;
  const failed = run.rows.filter((r) => r.answer === "failed").length;
  const first = run.rows[0];
  return (
    <details className="t-story__run" open={tools.length > 0 || run.rows.some((r) => ["Asked", "Repair", "Needs you", "Error"].includes(r.kind))}>
      <summary>
        <time dateTime={run.from}>{stamp(run.from)}</time>
        <b>{run.who === TEST ? "Test now" : agentName(run.who)}</b>
        <span className="t-story__why">{run.who === TEST ? `${run.rows.length} ${run.rows.length === 1 ? "agent" : "agents"} made a test call` : run.why || (tools.length ? "The agent did not write down a reason" : `${first.kind}: ${first.text}`)}</span>
        {tools.length > 0 && <span className="t-story__sum">{`${tools.length} tool ${tools.length === 1 ? "call" : "calls"}`}</span>}
        {failed > 0 && <span className="t-story__sum is-bad">{`${failed} failed`}</span>}
        {refused > 0 && <span className="t-story__sum is-bad">{`${refused} refused`}</span>}
      </summary>
      {run.rows.map((r, i) => <Row key={i} r={r} />)}
    </details>
  );
}

function Organised({ text, agents }: { text: string; agents: boolean }) {
  const runs = useMemo(() => (agents ? runsOf(text) : []), [text, agents]);
  const lines = useMemo(() => (agents ? [] : linesOf(text)), [text, agents]);
  if (!runs.length && !lines.length)
    return <span className="t-story__none">{agents ? "No agent found a problem or used a tool in the lines read. Its first step shows here by itself." : "Nothing to show. Raw has every line."}</span>;
  return <div className="t-story">{agents ? runs.map((r) => <Run key={r.key} run={r} />) : lines.map((r, i) => <Row key={i} r={r} />)}</div>;
}

export function AifLogs({ pods }: { pods: string[] }) {
  const [src, setSrc] = useStoredState("agents.aif.log", "agents");
  const [stored, setTail] = useStoredState("agents.aif.log.lines", 300);
  const [auto, setAuto] = useStoredState("agents.aif.log.live", true);
  const [raw, setRaw] = useStoredState("agents.aif.log.raw", false);
  const tail = pickLines(stored);
  const use = src in AGENTS || pods.includes(src) ? src : "agents";
  const agents = !pods.includes(use);
  const q = useQuery({
    queryKey: ["deploy", "aif", "logs", use, tail, raw],
    queryFn: () => aifLog(use, tail, !raw),
    placeholderData: (had, old) => (old?.queryKey[3] === use && old?.queryKey[5] === raw ? had : undefined),
    refetchInterval: auto ? (agents ? 4000 : 2000) : false,
    retry: false,
  });
  const text = q.data?.text ?? "";
  const title = use === "agents" ? "All agents" : agentName(use) === use ? use : agentName(use);
  return (
    <Card>
      <CardHead title="Logs" meta="which agent worked, why, which tools it used, and what AIF said" actions={<Download name={`tossi-aif-${use}-*.txt`} text={text} />} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <div className="t-row" style={{ gap: 12, flexWrap: "wrap" }}>
          <Choice label="Log of" width={260} value={use} onChange={(e) => setSrc(e.target.value)}>
            <option value="agents">All agents</option>
            <optgroup label="One agent">{Object.entries(AGENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</optgroup>
            <optgroup label="Parts of AIF">{pods.map((n) => <option key={n} value={n}>{n}</option>)}</optgroup>
          </Choice>
          <Choice label="Lines" width={140} value={tail} onChange={(e) => setTail(Number(e.target.value))}>
            {LINES.map((n) => <option key={n} value={n}>{`${n} lines`}</option>)}
          </Choice>
          <Seg label="Show the log" value={raw ? "raw" : "organised"} onChange={(v) => setRaw(v === "raw")} options={[{ value: "organised", label: "Organised" }, { value: "raw", label: "Raw" }]} />
          <label className="t-row" style={{ gap: 6 }}>
            <input type="checkbox" checked={auto === true} onChange={(e) => setAuto(e.target.checked)} /> Live
          </label>
          {!auto && <button type="button" className="t-btn t-btn--sm" disabled={q.isFetching} onClick={() => q.refetch()}>Refresh</button>}
        </div>
        <Err text={q.error?.message ?? ""} />
        <SmoTerm dark title={title} state={auto ? "live" : undefined} text={text}>
          {raw ? undefined : q.data ? <Organised text={text} agents={agents} /> : <span className="t-story__none">Reading the log…</span>}
        </SmoTerm>
      </div>
    </Card>
  );
}
