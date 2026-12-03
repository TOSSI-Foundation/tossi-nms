// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Fragment, useMemo, useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import { Card, CardHead, Empty, Field, PageHead, Seg, useNow, zoneOf } from "@/components/tossi/ui";
import { ConCells, ConMeters, Console, type ConCounter } from "@/components/tossi/console/Console";
import { DL, Legend, LineChart, UL } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { agoS, clockS, hex, pct, useRanPoll, type LogEntry, type Proc, type State, type TelemetryRecord } from "@/utils/ran/api";
import { cqiOf, lastKnown } from "../net/common";
import { Check, RAN_DOWN, UeSelect, download, fileStamp, ueQuery, useDebounced, useStickToBottom } from "./shared";

// Live records from every RAN layer the gNB streams over remote control, per UE where the layer knows the UE, and the
// gNB / CU / DU log files filtered by layer tag, level, UE and text (the RAN backend greps the newest part of the file).

const SUB =
  "Live RAN logs and telemetry, filtered by layer, level and UE.";

const LAYERS: { id: string; label: string; flag: string }[] = [
  { id: "phy", label: "PHY", flag: "enable_du_low" },
  { id: "mac", label: "MAC / scheduler", flag: "enable_sched" },
  { id: "rlc", label: "RLC", flag: "enable_rlc" },
  { id: "pdcp", label: "PDCP", flag: "enable_pdcp" },
  { id: "rrc", label: "RRC / NGAP", flag: "enable_rrc, enable_ngap" },
  { id: "ru", label: "RU / fronthaul", flag: "enable_ru" },
  { id: "app", label: "App / executors", flag: "enable_executor, enable_app_usage" },
];
const ALL = LAYERS.map((l) => l.id).join(",");
const LEVELS: [string, string][] = [
  ["E", "Error"],
  ["W", "Warning"],
  ["I", "Info"],
  ["D", "Debug"],
];
// the window the console's error and warning counts read: the newest 8 MB of the gNB's app log, as the file view
const SCAN_MB = 8;
// telemetry rows the table asks for: the newest ones in the window
const ROWS = 400;
// the newest record this old when the backend answers, and nothing streams, whatever the 2-minute counts say (the layers
// report every 1 to 5 s): a gNB that stopped or crashed a minute ago still has records in the window
const QUIET_S = 15;

type Telemetry = { records: TelemetryRecord[]; counts: Record<string, number>; available: string[] };
type Source = { id: string; label: string; size: number; path?: string; proc?: string | number };
type Sources = { sources: Source[] };
type FileTail = { entries: LogEntry[]; matched: number; layers: Record<string, number>; size: number; scanned: number; path: string };
type View = "telemetry" | "files";

const mb = (b: number) => (b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 1);
const procOf = (s: Source) => String(s.proc ?? s.id.split(":")[0]);
// a process's console: its terminal output, with no layer tags or levels to filter by
const isConsole = (id: string) => id.endsWith(":console");
/** A log file's name in a list. An app log several runs write (each gNB start appends to the same file) is listed once,
 *  under its first run, which may have crashed long ago: its name says every process that writes it. */
const labelOf = (s: Source, procs?: Proc[]) => {
  const by = s.path && s.id.endsWith(":app log") ? (procs ?? []).filter((p) => p.app_log === s.path) : [];
  return by.length > 1 ? `${by[0].binary.split("/").pop()} #${by.map((p) => p.id).join(", #")} · app log` : s.label;
};
/**
 * The log the console counts and the file view opens first: the app log of the newest running gNB / CU / DU, else the
 * newest app log (a log several runs share is listed once, under its first run), else the first file.
 */
function appLog(s?: Sources, procs?: Proc[]) {
  const logs = (s?.sources ?? []).filter((x) => x.id.endsWith(":app log"));
  const running = new Set((procs ?? []).filter((p) => p.state === "running").map((p) => p.id));
  const newest = (xs: Source[]) => [...xs].sort((a, b) => Number(procOf(b)) - Number(procOf(a)))[0];
  return (newest(logs.filter((x) => running.has(procOf(x)))) ?? newest(logs) ?? s?.sources[0])?.id ?? "";
}

function Chip({ on, label, count, quiet, title, onClick, disabled }: { on: boolean; label: string; count?: number; quiet?: boolean; title?: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`t-chipbtn${on ? " is-on" : ""}${quiet ? " t-ran-chip--quiet" : ""}`}
      aria-pressed={on}
      title={title ?? (quiet ? "No data from this layer yet" : undefined)}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
      {count != null && <b>{count}</b>}
    </button>
  );
}

function LogsConsole({
  tel,
  src,
  log,
  errors,
  warnings,
  failing,
  now,
  at,
  procs,
}: {
  tel?: Telemetry;
  src?: Sources;
  log?: Source;
  errors?: FileTail;
  warnings?: FileTail;
  failing: boolean;
  now: number;
  /** when the telemetry answer came (ms) */
  at: number;
  procs?: Proc[];
}) {
  const counts = tel?.counts ?? {};
  const avail = new Set(tel?.available ?? []);
  const newest = tel?.records?.at(-1);
  // streaming: sent records in the last 2 minutes while records still come in (available only says a layer has reported
  // since the backend started)
  const quiet = !newest || at / 1000 - newest.t > QUIET_S;
  const streaming = quiet ? 0 : LAYERS.filter((l) => (counts[l.id] ?? 0) > 0).length;
  const records = Object.values(counts).reduce((a, b) => a + b, 0);
  const files = src?.sources ?? [];
  // the file itself: a log several runs share is listed under its first run, so the path says which file it is
  const where = errors?.path ?? warnings?.path ?? log?.label;
  const counters: ConCounter[] = [
    {
      key: "records",
      label: "telemetry records, 2 min",
      value: tel ? records : null,
      stale: failing,
      title: "Records every layer sent in the last 2 minutes (a record can carry a cell and each of its UEs)",
    },
    {
      key: "layers",
      label: "layers streaming",
      value: tel ? streaming : null,
      of: LAYERS.length,
      tone: tel && streaming === 0 ? "warn" : "none",
      stale: failing,
      title: `Layers that sent telemetry in the last 2 minutes, while records still come in (none for ${QUIET_S} s: none streams)`,
    },
    { key: "files", label: files.length === 1 ? "log file" : "log files", value: src ? files.length : null, stale: failing, title: "gNB / CU / DU app logs and consoles the RAN backend knows" },
    {
      key: "errors",
      label: "error lines",
      value: errors ? errors.matched : null,
      tone: errors && errors.matched > 0 ? "warn" : "none",
      stale: failing,
      title: where ? `[E] lines in the newest ${SCAN_MB} MB of ${where}` : "No app log yet",
    },
    {
      key: "warnings",
      label: "warning lines",
      value: warnings ? warnings.matched : null,
      stale: failing,
      title: where ? `[W] lines in the newest ${SCAN_MB} MB of ${where}` : "No app log yet",
    },
  ];
  const max = Math.max(1, ...Object.values(counts));
  return (
    <Console
      ran
      label="Logs at a glance"
      title={lastKnown(tel ? (streaming ? `${streaming} of ${LAYERS.length} layers streaming` : avail.size ? "No layer streaming now" : "No layer telemetry yet") : "Reading the RAN logs", failing && !!tel)}
      sub={where ? `Error and warning lines: the newest ${SCAN_MB} MB of ${where}` : "Telemetry needs a gNB with remote control and JSON metrics on."}
      side={failing ? RAN_DOWN : newest ? `Last record ${agoS(newest.t, now)}` : tel ? "No record in 2 min" : undefined}
      counters={counters}
    >
      <ConMeters
        title="Records per layer, last 2 min"
        rows={LAYERS.map((l) => ({
          key: l.id,
          label: l.label,
          value: tel ? counts[l.id] ?? 0 : null,
          max,
          title: `${l.label}: records in the last 2 minutes (gNB metrics flag ${l.flag})`,
        }))}
      />
      <ConCells
        title="Layers"
        empty="No layer yet"
        cells={LAYERS.map((l) => {
          const n = counts[l.id] ?? 0;
          return {
            key: l.id,
            label: l.label,
            value: 1,
            // streaming; silent now after it reported (in the window, or before it); never reported
            tone: n > 0 ? (failing ? "idle" : quiet ? "warn" : "ok") : avail.has(l.id) ? "warn" : "idle",
            title:
              n > 0
                ? quiet
                  ? `${l.label}: silent now, after ${n} records in the last 2 min`
                  : `${l.label}: ${n} records in 2 min`
                : avail.has(l.id)
                  ? `${l.label}: silent for 2 min (it reported before)`
                  : `${l.label}: no data yet (${l.flag})`,
          };
        })}
      />
    </Console>
  );
}

function UeScheduler({ rnti }: { rnti: number }) {
  type Row = { t: number; dl: number; ul: number; cqi: number; dl_mcs: number; ul_mcs: number; dl_bler: number | null; ul_bler: number | null; snr: number; bsr: number; ri: number };
  const q = useRanPoll<{ series: Row[] }>(`/api/logs/ue?rnti=${rnti}&since_s=300`, 2000);
  const s = q.data?.series ?? [];
  const last = s[s.length - 1];
  return (
    <Card>
      <CardHead
        title={`Scheduler · RNTI ${hex(rnti)}`}
        meta="last 5 min"
        actions={
          <Legend
            series={[
              { key: "dl", label: "DL", color: DL },
              { key: "ul", label: "UL", color: UL },
            ]}
          />
        }
      />
      <div className="t-card__body">
        {last && (
          <dl className="t-ran-readout">
            <div>
              <dt>CQI</dt>
              <dd>{cqiOf(last.cqi) ?? "—"}</dd>
            </div>
            <div>
              <dt>MCS DL / UL</dt>
              <dd>
                {last.dl_mcs ?? "—"} / {last.ul_mcs ?? "—"}
              </dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>{last.ri ?? "—"}</dd>
            </div>
            <div>
              <dt>BLER DL / UL</dt>
              <dd>
                {pct(last.dl_bler)} / {pct(last.ul_bler)}
              </dd>
            </div>
            <div>
              <dt>PUSCH SNR</dt>
              <dd>{typeof last.snr === "number" ? `${last.snr.toFixed(1)} dB` : "—"}</dd>
            </div>
            <div>
              <dt>BSR</dt>
              <dd>{last.bsr != null ? `${last.bsr} bytes` : "—"}</dd>
            </div>
          </dl>
        )}
        <LineChart
          data={s.map((r) => ({ t: r.t, dl: r.dl / 1e6, ul: r.ul / 1e6 }))}
          height={170}
          unit="Mbit/s"
          min={0}
          series={[
            { key: "dl", label: "DL", color: DL },
            { key: "ul", label: "UL", color: UL },
          ]}
          empty={q.isError && !q.data ? "Could not read this UE's reports" : q.data ? "No scheduler report of this UE in the last 5 minutes" : "Reading this UE's reports…"}
        />
      </div>
    </Card>
  );
}

// a row's own name, the same from one poll to the next: an opened row stays open on the record it was opened on
const rowKey = (r: TelemetryRecord) => `${r.t}|${r.layer}|${r.kind}|${r.endpoint}|${r.rnti ?? r.ue ?? ""}|${r.summary}`;

function TelemetryView() {
  const [on, setOn] = useState<string[]>(LAYERS.map((l) => l.id));
  const [ue, setUe] = useState("");
  const [since, setSince] = useState("120");
  const [follow, setFollow] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  // no layer picked: nothing to ask for (the backend would read an empty list as every layer)
  const path = on.length ? `/api/logs/telemetry?layers=${on.join(",")}&since_s=${since}&limit=${ROWS}${ueQuery(ue)}` : null;
  const q = useRanPoll<Telemetry>(path, follow ? 2000 : 60_000);
  const data = q.data;
  const rows = useMemo(() => {
    const seen = new Map<string, number>();
    return [...(data?.records ?? [])].reverse().map((r) => {
      const k = rowKey(r);
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return { r, key: n ? `${k}#${n}` : k };
    });
  }, [data]);
  const avail = new Set(data?.available ?? []);
  const missing = LAYERS.filter((l) => !avail.has(l.id));
  const rnti = ue ? Number(ue.split(":")[0]) : null;
  const scope = (r: TelemetryRecord) =>
    r.kind === "ue" ? (r.rnti != null ? `UE ${hex(r.rnti)}` : `ue ${r.ue}`) : r.kind === "cell" ? "cell" : r.kind === "event" ? "event" : r.endpoint;
  const toggle = (k: string) => setOpen(open === k ? null : k);

  return (
    <div className="t-stack">
      <Card>
        <div className="t-card__body t-ran-filters">
          <div className="t-ran-filters__row">
            <UeSelect value={ue} onChange={setUe} />
            <Field label="Window">
              <select className="t-input" value={since} onChange={(e) => setSince(e.target.value)}>
                {[
                  ["60", "1 min"],
                  ["120", "2 min"],
                  ["300", "5 min"],
                  ["900", "15 min"],
                  ["3600", "1 h"],
                ].map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Check checked={follow} onChange={setFollow}>
              Live
            </Check>
          </div>
          <div className="t-ran-chips" role="group" aria-label="Layers">
            {LAYERS.map((l) => (
              <Chip
                key={l.id}
                label={l.label}
                count={data?.counts?.[l.id]}
                on={on.includes(l.id)}
                quiet={!!data && !avail.has(l.id)}
                title={data && avail.has(l.id) ? `${l.label}: ${data.counts?.[l.id] ?? 0} records in this window` : undefined}
                onClick={() => setOn(on.includes(l.id) ? on.filter((x) => x !== l.id) : [...on, l.id])}
              />
            ))}
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" disabled={on.length === LAYERS.length} onClick={() => setOn(LAYERS.map((l) => l.id))}>
              All layers
            </button>
          </div>
          {data && missing.length > 0 && (
            <p className="t-ran-hint">
              No data yet from {missing.map((l) => l.label).join(", ")}.
            </p>
          )}
        </div>
      </Card>

      {rnti != null && <UeScheduler rnti={rnti} />}

      <Card>
        <CardHead
          title="Layer telemetry"
          meta={data && path ? `${rows.length} rows${rows.length >= ROWS ? ` (the newest ${ROWS})` : ""} · newest first · open a row for its raw JSON` : undefined}
          actions={
            rows.length > 0 && (
              <button
                type="button"
                className="t-btn t-btn--sm"
                title="The rows shown, one JSON record a line"
                onClick={() => download(`tossi-ran-telemetry-${fileStamp()}.jsonl`, rows.map(({ r }) => JSON.stringify(r)).join("\n"), "application/x-ndjson")}
              >
                <Icon.download size={15} />
                Download
              </button>
            )
          }
        />
        {!path ? (
          <Empty icon="logs" title="No layer selected">
            Pick at least one layer above.
          </Empty>
        ) : q.isError && !data ? (
          <div className="t-card__body">
            <RanProblem error={q.error} what="telemetry" />
          </div>
        ) : !data ? (
          <Empty icon="logs" title="Reading the telemetry…" />
        ) : rows.length === 0 ? (
          <Empty icon="logs" title={rnti != null ? `No record of RNTI ${hex(rnti)} in this window` : "No telemetry in this window"}>
            {rnti != null ? "The UE may have left, or its layers do not report per UE." : "Is a gNB running with remote control and JSON metrics on?"}
          </Empty>
        ) : (
          <div className="t-ran-tablebox">
            <table className="t-table t-ran-telemetry">
              <thead>
                <tr>
                  <th>{`Time (${zoneOf()})`}</th>
                  <th>Layer</th>
                  <th>Scope</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ r, key }) => (
                  <Fragment key={key}>
                    <tr className={open === key ? "is-selected" : undefined}>
                      <td className="t-mono t-ran-telemetry__time">
                        <button
                          type="button"
                          className="t-ran-rowbtn"
                          aria-expanded={open === key}
                          aria-label={`${clockS(r.t)} ${r.layer}: ${open === key ? "hide" : "show"} raw JSON`}
                          onClick={() => toggle(key)}
                        >
                          {clockS(r.t)}
                        </button>
                      </td>
                      <td>
                        <span className="t-ran-layer">{r.layer.toUpperCase()}</span>
                      </td>
                      <td className="t-ran-telemetry__scope">{scope(r)}</td>
                      <td className="t-ran-telemetry__summary" onClick={() => toggle(key)}>
                        {r.summary}
                      </td>
                    </tr>
                    {open === key && (
                      <tr className="t-ran-telemetry__json">
                        <td colSpan={4}>
                          <div className="t-term">
                            <pre className="t-term__body">{JSON.stringify(r.data, null, 2)}</pre>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function FileView({ src, procs }: { src?: Sources; procs?: Proc[] }) {
  const [source, setSource] = useState("");
  const [layers, setLayers] = useState<string[]>([]); // empty: every layer
  const [levels, setLevels] = useState<string[]>(["E", "W", "I", "D"]);
  const [ue, setUe] = useState("");
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 400);
  const [lines, setLines] = useState("400");
  const [win, setWin] = useState("8");
  const [follow, setFollow] = useState(true);
  // the picked file while the RAN backend still lists it (a removed process takes its logs off the list)
  const cur = source && src?.sources.some((s) => s.id === source) ? source : appLog(src, procs);
  // a console has no layer tags or levels: filtering by them would hide every line
  const plain = isConsole(cur);
  // no level picked: nothing to ask for (the backend would read an empty list as every level)
  const ready = !!cur && (plain || levels.length > 0);
  const path = ready
    ? `/api/logs/file?src=${encodeURIComponent(cur)}&lines=${lines}&window_mb=${win}` +
      `${plain ? "" : `&levels=${levels.join(",")}`}${!plain && layers.length ? `&layers=${encodeURIComponent(layers.join(","))}` : ""}` +
      `${q ? `&q=${encodeURIComponent(q)}` : ""}${ueQuery(ue)}`
    : null;
  const tail = useRanPoll<FileTail>(path, follow ? 2500 : 60_000);
  const data = tail.data;
  const { ref: box, onScroll } = useStickToBottom<HTMLDivElement>(follow, data);
  // the file's tags, and any picked tag the newest part of the file no longer has (so it can be unpicked)
  const tags: [string, number][] = [
    ...Object.entries(data?.layers ?? {}).sort((a, b) => b[1] - a[1]),
    ...layers.filter((l) => !(data?.layers ?? {})[l]).map((l): [string, number] => [l, 0]),
  ];
  const filtered = !!q || !!ue || (!plain && (layers.length > 0 || levels.length < LEVELS.length));
  const dim = (t: string) => <span className="t-ran-log__dim">{t}</span>;

  return (
    <div className="t-stack">
      <Card>
        <div className="t-card__body t-ran-filters">
          <div className="t-ran-filters__grid">
            <Field label="Log file">
              <select
                className="t-input"
                value={cur}
                onChange={(e) => {
                  setSource(e.target.value);
                  setLayers([]);
                }}
                disabled={!src?.sources.length}
              >
                {!src?.sources.length && <option value="">{src ? "No log file yet" : "Reading…"}</option>}
                {src?.sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {labelOf(s, procs)} ({mb(s.size)} MB)
                  </option>
                ))}
              </select>
            </Field>
            <UeSelect value={ue} onChange={setUe} />
            <Field label="Search">
              <input className="t-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="text" />
            </Field>
            <Field label="Lines">
              <select className="t-input" value={lines} onChange={(e) => setLines(e.target.value)}>
                {["200", "400", "1000", "3000"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </Field>
            <Field label="Scan newest">
              <select className="t-input" value={win} onChange={(e) => setWin(e.target.value)}>
                {["2", "8", "32", "128"].map((v) => (
                  <option key={v} value={v}>
                    {v} MB
                  </option>
                ))}
              </select>
            </Field>
            <Check checked={follow} onChange={setFollow}>
              Follow
            </Check>
          </div>
          {plain ? (
            <p className="t-ran-hint">A console is the process&apos;s terminal output: it has no layer tags or levels, so every line shows.</p>
          ) : (
            <>
              <div className="t-ran-chips" role="group" aria-label="Layers">
                <span className="t-ran-chips__label">Layers</span>
                <Chip label="All" on={layers.length === 0} onClick={() => setLayers([])} />
                {tags.map(([t, n]) => (
                  <Chip
                    key={t}
                    label={t}
                    count={n}
                    on={layers.includes(t)}
                    title={`${n} entries tagged ${t} in the scanned part`}
                    onClick={() => setLayers(layers.includes(t) ? layers.filter((x) => x !== t) : [...layers, t])}
                  />
                ))}
              </div>
              <div className="t-ran-chips" role="group" aria-label="Levels">
                <span className="t-ran-chips__label">Levels</span>
                {LEVELS.map(([l, label]) => (
                  <Chip key={l} label={label} on={levels.includes(l)} onClick={() => setLevels(levels.includes(l) ? levels.filter((x) => x !== l) : [...levels, l])} />
                ))}
              </div>
            </>
          )}
        </div>
      </Card>

      <Card>
        <CardHead
          title={<span className="t-mono t-ran-path">{data?.path ?? "Log"}</span>}
          meta={
            data
              ? plain
                ? `the newest ${mb(data.scanned)} of ${mb(data.size)} MB`
                : `${data.matched} matching in the newest ${mb(data.scanned)} of ${mb(data.size)} MB${data.matched > data.entries.length ? `, the last ${data.entries.length} shown` : ""} · times as the gNB logs them`
              : undefined
          }
          actions={
            !!data?.entries.length && (
              <button
                type="button"
                className="t-btn t-btn--sm"
                title="The lines shown, as a text file"
                onClick={() =>
                  download(
                    `${(data.path.split("/").pop() || "log").replace(/\.log$/, "")}-${fileStamp()}.txt`,
                    data.entries.map((e) => [e.t, e.layer && `[${e.layer}]`, e.level && `[${e.level}]`, e.text].filter(Boolean).join(" ")).join("\n"),
                  )
                }
              >
                <Icon.download size={15} />
                Download
              </button>
            )
          }
        />
        <div className="t-card__body">
          {tail.isError && !data ? (
            <RanProblem error={tail.error} what="log lines" />
          ) : (
            <div className="t-term t-ran-log t-ran-log--tall">
              <div ref={box} onScroll={onScroll} className="t-term__body" tabIndex={0} role="region" aria-label={data?.path ?? "Log lines"}>
                {!cur
                  ? dim(src ? "No log file yet." : "Reading the log files…")
                  : !ready
                    ? dim("No level selected: pick at least one level above.")
                    : !data
                      ? dim("Reading…")
                      : !data.entries.length
                        ? dim(filtered ? "No line matches these filters." : "No lines in the scanned part of this file.")
                        : data.entries.map((e, i) => (
                            <div key={i} className={`t-ran-log__line${e.level ? ` is-${e.level.toLowerCase()}` : ""}`}>
                              {e.t && <span className="t-ran-log__time">{e.t.slice(11)} </span>}
                              {e.layer && <span className="t-ran-log__layer">[{e.layer.padEnd(8)}]</span>}
                              {e.level && <span className="t-ran-log__level"> [{e.level}] </span>}
                              {e.text}
                            </div>
                          ))}
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

// the files a long run leaves can be hundreds: the biggest few, the rest on request
const FILES_SHOWN = 8;

/** Every log file the RAN backend knows, biggest first: below the console, so the console stays one screen. */
function LogFiles({ src, procs }: { src?: Sources; procs?: Proc[] }) {
  const [all, setAll] = useState(false);
  const files = useMemo(() => [...(src?.sources ?? [])].filter((f) => f.size > 0).sort((a, b) => b.size - a.size), [src]);
  if (!files.length) return null;
  const biggest = files[0].size;
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  return (
    <Card className="t-ran-logfiles">
      <CardHead
        title="Log files by size"
        meta={`${files.length} files, biggest first`}
        actions={
          files.length > FILES_SHOWN && (
            <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setAll(!all)} aria-expanded={all}>
              {all ? `Show the biggest ${FILES_SHOWN}` : `Show all ${files.length}`}
            </button>
          )
        }
      />
      <ul className="t-ran-logfiles__list">
        {shown.map((f) => (
          <li key={f.id} title={f.label}>
            <span className="t-ran-logfiles__name">{labelOf(f, procs)}</span>
            <span className="t-mono t-ran-logfiles__size">{mb(f.size)} MB</span>
            <span className="t-ran-logfiles__bar" style={{ width: `${Math.max(1, (100 * f.size) / biggest)}%` }} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function RanLogs() {
  const [view, setView] = useState<View>("telemetry");
  const now = useNow(5000);
  // what the console counts: every layer over 2 minutes, the log files, and the error / warning lines of the app log
  const tel = useRanPoll<Telemetry>(`/api/logs/telemetry?layers=${ALL}&since_s=120&limit=1`, 5000);
  const src = useRanPoll<Sources>("/api/logs/sources", 10_000);
  // which processes run, to count and open the running gNB's log first (the UE pickers read the same state)
  const procs = useRanPoll<State>("/api/state", 5000).data?.procs;
  const logId = appLog(src.data, procs);
  // the error and warning counts read an app log: a console has no levels to count
  const log = src.data?.sources.find((s) => s.id === logId && !isConsole(s.id));
  const count = (lv: string) => (log ? `/api/logs/file?src=${encodeURIComponent(log.id)}&levels=${lv}&lines=1&window_mb=${SCAN_MB}` : null);
  const errors = useRanPoll<FileTail>(count("E"), 15_000);
  const warnings = useRanPoll<FileTail>(count("W"), 15_000);
  const head = (
    <PageHead
      title="Logs"
      sub={SUB}
      actions={
        <Seg<View>
          options={[
            { value: "telemetry", label: "Layer telemetry" },
            { value: "files", label: "Log files" },
          ]}
          value={view}
          onChange={setView}
        />
      }
    />
  );
  if (!tel.data && !src.data && (tel.isError || src.isError))
    return (
      <>
        {head}
        <RanProblem error={tel.error ?? src.error} what="logs" />
      </>
    );
  return (
    <>
      {head}
      <LogsConsole tel={tel.data} src={src.data} log={log} errors={errors.data} warnings={warnings.data} failing={tel.isError || src.isError} now={now} at={tel.dataUpdatedAt} procs={procs} />
      <RanStale show={tel.isError || src.isError} at={(tel.isError ? tel : src).dataUpdatedAt} error={tel.error ?? src.error} />
      <LogFiles src={src.data} procs={procs} />
      {view === "telemetry" ? <TelemetryView /> : <FileView src={src.data} procs={procs} />}
    </>
  );
}
