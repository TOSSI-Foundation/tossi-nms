// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Fragment, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@/components/tossi/Icon";
import { Empty, PageHead, Seg, useNow, zoneOf } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { DL, Legend, LineChart, UL } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { agoS, clockS, hex, pct, useRanPoll, type LogEntry, type Proc, type State as RanState, type TelemetryRecord } from "@/utils/ran/api";
import { cqiOf, lastKnown } from "../net/common";
import { Check, download, fileStamp, ueQuery, useDebounced, usePickerUes, useStickToBottom } from "./shared";

// TOSSI RAN, Logs (redesign 2026-12-06, the Core pages' parts). The summary card says whether the logs show trouble,
// and its counts open the view that explains each. Log files: the RAN backend's files on the left, the one picked on
// the right, filtered by text, UE, level and layer tag (the backend greps the newest part of the file). Layer
// telemetry: the records every layer streams over remote control, per UE where the layer knows the UE.

const LAYERS: { id: string; label: string; flag: string }[] = [
  { id: "phy", label: "PHY", flag: "enable_du_low" },
  { id: "mac", label: "MAC and scheduler", flag: "enable_sched" },
  { id: "rlc", label: "RLC", flag: "enable_rlc" },
  { id: "pdcp", label: "PDCP", flag: "enable_pdcp" },
  { id: "rrc", label: "RRC and NGAP", flag: "enable_rrc and enable_ngap" },
  { id: "ru", label: "RU and fronthaul", flag: "enable_ru" },
  { id: "app", label: "App and executors", flag: "enable_executor and enable_app_usage" },
];
const ALL = LAYERS.map((l) => l.id).join(",");
const LEVELS: [string, string][] = [
  ["E", "Error"],
  ["W", "Warning"],
  ["I", "Info"],
  ["D", "Debug"],
];
const EVERY_LEVEL = LEVELS.map(([l]) => l);
// the window the summary's error and warning counts read: the newest 8 MB of the gNB's app log, as the file view
const SCAN_MB = 8;
// telemetry rows the table asks for: the newest ones in the window
const ROWS = 400;
// the newest record this old when the backend answers, and nothing streams, whatever the 2-minute counts say (the layers
// report every 1 to 5 s): a gNB that stopped or crashed a minute ago still has records in the window
const QUIET_S = 15;
// the files a long run leaves can be hundreds: the biggest few, the rest on request
const FILES_SHOWN = 8;
// a log's layer tags, most used first: these many, the rest on request
const TAGS_SHOWN = 4;

type Telemetry = { records: TelemetryRecord[]; counts: Record<string, number>; available: string[] };
type Source = { id: string; label: string; size: number; path?: string; proc?: string | number };
type Sources = { sources: Source[] };
type FileTail = { entries: LogEntry[]; matched: number; layers: Record<string, number>; size: number; scanned: number; path: string };
type Tab = "files" | "telemetry";

const mb = (b: number) => (b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 1);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const names = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const procOf = (s: Source) => String(s.proc ?? s.id.split(":")[0]);
// a process's console: its terminal output, with no layer tags or levels to filter by
const isConsole = (id: string) => id.endsWith(":console");
/** A log file as the list names it: the processes that write it, and what it is. An app log several runs write (each
 *  gNB start appends to the same file) is listed once, under its first run: its name says every process that writes it. */
function partsOf(s: Source, procs?: Proc[]): { name: string; kind: string } {
  const by = s.path && s.id.endsWith(":app log") ? (procs ?? []).filter((p) => p.app_log === s.path) : [];
  const [name, kind = ""] = s.label.split(" · ");
  return {
    name: by.length > 1 ? `${by[0].binary.split("/").pop()} #${by.map((p) => p.id).join(", #")}` : name,
    kind: kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : "Log",
  };
}
/**
 * The log the summary counts and the file view opens first: the app log of the newest running gNB, CU or DU, else the
 * newest app log (a log several runs share is listed once, under its first run), else the first file.
 */
function appLog(s?: Sources, procs?: Proc[]) {
  const logs = (s?.sources ?? []).filter((x) => x.id.endsWith(":app log"));
  const running = new Set((procs ?? []).filter((p) => p.state === "running").map((p) => p.id));
  const newest = (xs: Source[]) => [...xs].sort((a, b) => Number(procOf(b)) - Number(procOf(a)))[0];
  return (newest(logs.filter((x) => running.has(procOf(x)))) ?? newest(logs) ?? s?.sources[0])?.id ?? "";
}

/** a control in a toolbar: its name before it, on one line */
function Ctl({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="t-logs-ctl">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Every UE the scheduler reports now, to show one UE's lines or records. */
function UePick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ues = usePickerUes();
  return (
    <Ctl label="UE">
      <select className="t-input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All UEs</option>
        {ues.map((u) => (
          <option key={u.rnti} value={`${u.rnti}:${u.ue ?? ""}`}>
            {`RNTI ${hex(u.rnti)}${u.ue != null ? `, UE ${u.ue}` : ""}, PCI ${u.pci}`}
          </option>
        ))}
        {/* a UE that left keeps its filter until the operator changes it */}
        {value && !ues.some((u) => `${u.rnti}:${u.ue ?? ""}` === value) && <option value={value}>{`RNTI ${hex(Number(value.split(":")[0]))}, not reported now`}</option>}
      </select>
    </Ctl>
  );
}

/** a toggle in a filter group: pressed or not, with its count when there is one */
function Chip({ on, label, count, quiet, title, onClick }: { on: boolean; label: string; count?: number; quiet?: boolean; title?: string; onClick: () => void }) {
  return (
    <button type="button" className={`t-logs-chip${on ? " is-on" : ""}${quiet ? " is-quiet" : ""}`} aria-pressed={on} title={title} onClick={onClick}>
      {label}
      {count != null && <b>{count.toLocaleString("en")}</b>}
    </button>
  );
}

/** the words of `text` that match `q`, marked */
function marked(text: string, q: string) {
  if (!q) return text;
  const lower = text.toLowerCase(), needle = q.toLowerCase();
  const out: ReactNode[] = [];
  let at = 0;
  for (let i = lower.indexOf(needle); i >= 0 && out.length < 40; i = lower.indexOf(needle, at)) {
    if (i > at) out.push(text.slice(at, i));
    out.push(<mark key={i}>{text.slice(i, i + q.length)}</mark>);
    at = i + q.length;
  }
  out.push(text.slice(at));
  return out;
}

// ---- Log files --------------------------------------------------------------------------------------------------

function FileList({ files, cur, procs, onPick }: { files: Source[]; cur: string; procs?: Proc[]; onPick: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => [...files].sort((a, b) => b.size - a.size), [files]);
  const biggest = Math.max(1, sorted[0]?.size ?? 1);
  // the file open stays in the list when the list is cut to the biggest few
  const shown = all ? sorted : sorted.filter((f, i) => i < FILES_SHOWN || f.id === cur);
  const total = files.reduce((t, f) => t + f.size, 0);
  return (
    <nav className="t-logs-files" aria-label="Log files">
      <div className="t-logs-files__head">
        <b>{files.length === 1 ? "1 file" : `${files.length} files`}</b>
        <span className="t-num">{files.length ? `${mb(total)} MB in all` : ""}</span>
      </div>
      {!files.length ? (
        <p className="t-logs-files__none">No log file yet. A gNB, CU or DU started from TOSSI RAN writes one.</p>
      ) : (
        <ul>
          {shown.map((f) => {
            const { name, kind } = partsOf(f, procs);
            return (
              <li key={f.id}>
                <button type="button" className={`t-logs-file${f.id === cur ? " is-on" : ""}`} aria-current={f.id === cur || undefined} title={f.path} onClick={() => onPick(f.id)}>
                  <span className="t-logs-file__name">{name}</span>
                  <span className="t-logs-file__size t-num">{`${mb(f.size)} MB`}</span>
                  <span className="t-logs-file__kind">{kind}</span>
                  <span className="t-logs-file__bar" aria-hidden>
                    <i style={{ width: `${Math.max(1.5, (100 * f.size) / biggest)}%` }} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {files.length > FILES_SHOWN && (
        <button type="button" className="t-logs-files__more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? `Show the biggest ${FILES_SHOWN}` : `Show all ${files.length}`}
        </button>
      )}
    </nav>
  );
}

function FileView({ src, procs, levels, setLevels }: { src?: Sources; procs?: Proc[]; levels: string[]; setLevels: (l: string[]) => void }) {
  const [source, setSource] = useState("");
  const [layers, setLayers] = useState<string[]>([]); // empty: every layer
  const [ue, setUe] = useState("");
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 400);
  const [lines, setLines] = useState("400");
  const [win, setWin] = useState("8");
  const [follow, setFollow] = useState(true);
  const [allTags, setAllTags] = useState(false);
  const files = src?.sources ?? [];
  // the picked file while the RAN backend still lists it (a removed process takes its logs off the list)
  const cur = source && files.some((s) => s.id === source) ? source : appLog(src, procs);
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
  const toggle = (xs: string[], x: string) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  const fileName = (data?.path ?? files.find((f) => f.id === cur)?.path ?? "").split("/").pop() || "log";
  const say = (t: string) => <p className="t-logs-view__say">{t}</p>;

  return (
    <section className="t-core-sec t-logs" aria-labelledby="logs-files-h">
      <h2 id="logs-files-h" className="u-off-screen">
        Log files
      </h2>
      <div className="t-logs__split">
        <FileList
          files={files}
          cur={cur}
          procs={procs}
          onPick={(id) => {
            setSource(id);
            setLayers([]);
          }}
        />
        <div className="t-logs-view">
          <div className="t-logs-bar">
            <input className="t-input t-logs-bar__search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search the lines" aria-label="Search the lines" />
            <UePick value={ue} onChange={setUe} />
            {!plain && (
              <div className="t-logs-seg" role="group" aria-label="Levels">
                {LEVELS.map(([l, word]) => (
                  <button key={l} type="button" className={`is-${l.toLowerCase()}${levels.includes(l) ? " is-on" : ""}`} aria-pressed={levels.includes(l)} onClick={() => setLevels(toggle(levels, l))}>
                    {word}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="t-logs-bar is-second">
            {plain ? (
              <span className="t-logs-bar__note">A console is the process&apos;s terminal output. It has no layer tags or levels, so every line shows.</span>
            ) : (
              <div className="t-logs-chips" role="group" aria-label="Layer tags">
                <span className="t-logs-chips__k">Layers</span>
                <Chip label="All" on={layers.length === 0} onClick={() => setLayers([])} />
                {/* the most used tags, and any picked; the rest on request */}
                {tags
                  .filter(([t], i) => allTags || i < TAGS_SHOWN || layers.includes(t))
                  .map(([t, n]) => (
                    <Chip key={t} label={t} count={n} on={layers.includes(t)} title={`${n} lines tagged ${t} in the scanned part`} onClick={() => setLayers(toggle(layers, t))} />
                  ))}
                {tags.length > TAGS_SHOWN && (
                  <button type="button" className="t-logs-chips__all" aria-expanded={allTags} onClick={() => setAllTags(!allTags)}>
                    {allTags ? "Fewer" : `${tags.length - TAGS_SHOWN} more`}
                  </button>
                )}
              </div>
            )}
            <span className="t-logs-bar__end">
              <select className="t-input" value={lines} onChange={(e) => setLines(e.target.value)} aria-label="Lines to show" title="The newest matching lines shown">
                {["200", "400", "1000", "3000"].map((v) => (
                  <option key={v} value={v}>{`Last ${Number(v).toLocaleString("en")} lines`}</option>
                ))}
              </select>
              <select className="t-input" value={win} onChange={(e) => setWin(e.target.value)} aria-label="Part of the file to read" title="How much of the end of the file the RAN backend reads">
                {["2", "8", "32", "128"].map((v) => (
                  <option key={v} value={v}>{`Newest ${v} MB`}</option>
                ))}
              </select>
            </span>
          </div>
          <div className="t-logs-status">
            <span className="t-mono t-logs-status__path">{data?.path ?? files.find((f) => f.id === cur)?.path ?? ""}</span>
            <span>
              {data
                ? plain
                  ? `The newest ${mb(data.scanned)} of ${mb(data.size)} MB.`
                  : `${plural(data.matched, "matching line")} in the newest ${mb(data.scanned)} of ${mb(data.size)} MB${data.matched > data.entries.length ? `, the last ${data.entries.length.toLocaleString("en")} shown` : ""}. Times as the gNB logs them.`
                : ""}
            </span>
            <span className="t-logs-bar__end">
              <Check checked={follow} onChange={setFollow}>
                Follow
              </Check>
              <button
                type="button"
                className="t-btn t-btn--sm"
                disabled={!data?.entries.length}
                title="The lines shown, as a text file"
                onClick={() =>
                  data &&
                  download(
                    `${fileName.replace(/\.log$/, "")}-${fileStamp()}.txt`,
                    data.entries.map((e) => [e.t, e.layer && `[${e.layer}]`, e.level && `[${e.level}]`, e.text].filter(Boolean).join(" ")).join("\n"),
                  )
                }
              >
                <Icon.download size={15} />
                Download
              </button>
            </span>
          </div>
          {tail.isError && !data ? (
            <div className="t-logs-view__problem">
              <RanProblem error={tail.error} what="log lines" />
            </div>
          ) : (
            <div ref={box} onScroll={onScroll} className="t-logs-lines" tabIndex={0} role="log" aria-label={`Lines of ${fileName}`}>
              {!cur ? (
                say(src ? "No log file yet." : "Reading the log files.")
              ) : !ready ? (
                say("No level selected. Select at least one level.")
              ) : !data ? (
                say("Reading the lines.")
              ) : !data.entries.length ? (
                say(filtered ? "No line matches these filters." : "No lines in the scanned part of this file.")
              ) : (
                <>
                  {!plain && (
                    <div className="t-logs-line is-head" aria-hidden>
                      <span>{`Time (gNB)`}</span>
                      <span>Level</span>
                      <span>Layer</span>
                      <span>Message</span>
                    </div>
                  )}
                  {data.entries.map((e, i) =>
                    plain ? (
                      <div key={i} className="t-logs-line is-plain">
                        <span>{marked(e.text, q)}</span>
                      </div>
                    ) : (
                      <div key={i} className={`t-logs-line${e.level ? ` is-${e.level.toLowerCase()}` : ""}`}>
                        <span className="t-logs-line__t" title={e.t ?? undefined}>
                          {e.t ? e.t.slice(11, 23) : ""}
                        </span>
                        <span className="t-logs-line__lv">{LEVELS.find(([l]) => l === e.level)?.[1] ?? e.level ?? ""}</span>
                        <span className="t-logs-line__layer">{e.layer ?? ""}</span>
                        <span className="t-logs-line__msg">{marked(e.text, q)}</span>
                      </div>
                    ),
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// ---- Layer telemetry --------------------------------------------------------------------------------------------

function UeScheduler({ rnti }: { rnti: number }) {
  type Row = { t: number; dl: number; ul: number; cqi: number; dl_mcs: number; ul_mcs: number; dl_bler: number | null; ul_bler: number | null; snr: number; bsr: number; ri: number };
  const q = useRanPoll<{ series: Row[] }>(`/api/logs/ue?rnti=${rnti}&since_s=300`, 2000);
  const s = q.data?.series ?? [];
  const last = s[s.length - 1];
  const series = [
    { key: "dl", label: "Downlink", color: DL },
    { key: "ul", label: "Uplink", color: UL },
  ];
  return (
    <section className="t-core-sec" aria-labelledby="logs-sched-h">
      <div className="t-core-sec__head">
        <h2 id="logs-sched-h">{`Scheduler, RNTI ${hex(rnti)}`}</h2>
        <p>The last 5 minutes.</p>
        <span className="t-logs-sec__end">
          <Legend series={series} />
        </span>
      </div>
      <div className="t-core-sec__body">
        {last && (
          <dl className="t-ran-readout">
            <div>
              <dt>CQI</dt>
              <dd>{cqiOf(last.cqi) ?? "—"}</dd>
            </div>
            <div>
              <dt>MCS, DL and UL</dt>
              <dd>{`${last.dl_mcs ?? "—"} and ${last.ul_mcs ?? "—"}`}</dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>{last.ri ?? "—"}</dd>
            </div>
            <div>
              <dt>BLER, DL and UL</dt>
              <dd>{`${pct(last.dl_bler)} and ${pct(last.ul_bler)}`}</dd>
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
          series={series}
          empty={q.isError && !q.data ? "Could not read this UE's reports" : q.data ? "No scheduler report of this UE in the last 5 minutes" : "Reading this UE's reports"}
        />
      </div>
    </section>
  );
}

// a row's own name, the same from one poll to the next: an opened row stays open on the record it was opened on
const rowKey = (r: TelemetryRecord) => `${r.t}|${r.layer}|${r.kind}|${r.endpoint}|${r.rnti ?? r.ue ?? ""}|${r.summary}`;
const scopeOf = (r: TelemetryRecord) =>
  r.kind === "ue" ? (r.rnti != null ? `UE ${hex(r.rnti)}` : `UE index ${r.ue}`) : r.kind === "cell" ? "Cell" : r.kind === "event" ? "Event" : r.endpoint;
const WINDOWS: [string, string][] = [
  ["60", "1 minute"],
  ["120", "2 minutes"],
  ["300", "5 minutes"],
  ["900", "15 minutes"],
  ["3600", "1 hour"],
];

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
  const toggle = (k: string) => setOpen(open === k ? null : k);
  const rowClick = (k: string) => (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a, button")) toggle(k);
  };
  const span = WINDOWS.find(([v]) => v === since)?.[1] ?? "";

  return (
    <>
      {rnti != null && <UeScheduler rnti={rnti} />}
      <section className="t-core-sec t-logs" aria-labelledby="logs-tel-h">
        <div className="t-core-sec__head">
          <h2 id="logs-tel-h">Layer telemetry</h2>
          <p>What each layer streams over remote control. Select a row for its full record.</p>
        </div>
        <div className="t-logs-bar">
          <UePick value={ue} onChange={setUe} />
          <Ctl label="Window">
            <select className="t-input" value={since} onChange={(e) => setSince(e.target.value)}>
              {WINDOWS.map(([v, l]) => (
                <option key={v} value={v}>{`Last ${l}`}</option>
              ))}
            </select>
          </Ctl>
          <span className="t-logs-bar__end">
            <Check checked={follow} onChange={setFollow}>
              Live
            </Check>
            <button
              type="button"
              className="t-btn t-btn--sm"
              disabled={!rows.length}
              title="The rows shown, one JSON record a line"
              onClick={() => download(`tossi-ran-telemetry-${fileStamp()}.jsonl`, rows.map(({ r }) => JSON.stringify(r)).join("\n"), "application/x-ndjson")}
            >
              <Icon.download size={15} />
              Download
            </button>
          </span>
        </div>
        <div className="t-logs-bar is-second">
          <div className="t-logs-chips" role="group" aria-label="Layers">
            <span className="t-logs-chips__k">Layers</span>
            {LAYERS.map((l) => (
              <Chip
                key={l.id}
                label={l.label}
                count={data ? data.counts?.[l.id] ?? 0 : undefined}
                on={on.includes(l.id)}
                quiet={!!data && !avail.has(l.id)}
                title={data && !avail.has(l.id) ? `${l.label}: no data yet. The gNB sends it with the metrics flag ${l.flag}.` : `${l.label}: records in the last ${span}`}
                onClick={() => setOn(on.includes(l.id) ? on.filter((x) => x !== l.id) : [...on, l.id])}
              />
            ))}
            {on.length < LAYERS.length && (
              <button type="button" className="t-logs-chips__all" onClick={() => setOn(LAYERS.map((l) => l.id))}>
                Every layer
              </button>
            )}
          </div>
        </div>
        {data && missing.length > 0 && (
          <p className="t-logs-hint">{`No data yet from ${names(missing.map((l) => l.label))}. The gNB sends ${missing.length === 1 ? "it" : "them"} with the metrics flag ${names(missing.map((l) => l.flag))}.`}</p>
        )}
        {!path ? (
          <Empty icon="logs" title="No layer selected">
            Select at least one layer.
          </Empty>
        ) : q.isError && !data ? (
          <div className="t-core-sec__body">
            <RanProblem error={q.error} what="telemetry" />
          </div>
        ) : !data ? (
          <Empty icon="logs" title="Reading the telemetry" />
        ) : rows.length === 0 ? (
          <Empty icon="logs" title={rnti != null ? `No record of RNTI ${hex(rnti)} in this window` : "No telemetry in this window"}>
            {rnti != null ? "The UE may have left, or its layers do not report per UE." : "Telemetry needs a gNB running with remote control and JSON metrics on."}
          </Empty>
        ) : (
          <>
            <div className="t-logs-scroll">
              <table className="t-alm-table t-logs-tel">
                <thead>
                  <tr>
                    <th scope="col">{`Time (${zoneOf()})`}</th>
                    <th scope="col">Layer</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Record</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ r, key }) => (
                    <Fragment key={key}>
                      <tr className={`t-alm-row${open === key ? " is-open" : ""}`} onClick={rowClick(key)}>
                        <td className="t-num t-logs-tel__t">
                          <button type="button" className="t-alm-what__btn" aria-expanded={open === key} onClick={() => toggle(key)}>
                            <Icon.chevronDown size={14} className="t-alm-what__chev" />
                            <span>{clockS(r.t)}</span>
                          </button>
                        </td>
                        <td className="t-logs-tel__layer">{r.layer.toUpperCase()}</td>
                        <td className={r.kind === "ue" || !["cell", "event"].includes(r.kind) ? "t-mono t-logs-tel__scope" : "t-logs-tel__scope"}>{scopeOf(r)}</td>
                        <td className="t-logs-tel__rec">
                          {r.summary.split(" · ").map((part, i) => (
                            <span key={i}>{part}</span>
                          ))}
                        </td>
                      </tr>
                      {open === key && (
                        <tr className="t-alm-more">
                          <td colSpan={4}>
                            <pre className="t-logs-json">{JSON.stringify(r.data, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="t-logs-foot">{`${plural(rows.length, "record")} in the last ${span}, newest first${rows.length >= ROWS ? `. The newest ${ROWS} are shown` : ""}.`}</p>
          </>
        )}
      </section>
    </>
  );
}

// ---- the page ---------------------------------------------------------------------------------------------------

export function RanLogs() {
  const [tab, setTab] = useState<Tab>("files");
  const [levels, setLevels] = useState<string[]>(EVERY_LEVEL);
  // the summary count that set the view, lit until the operator changes the view another way
  const [pick, setPick] = useState("");
  const now = useNow(5000);
  // what the summary counts: every layer over 2 minutes, the log files, and the error and warning lines of the app log
  const tel = useRanPoll<Telemetry>(`/api/logs/telemetry?layers=${ALL}&since_s=120&limit=1`, 5000);
  const src = useRanPoll<Sources>("/api/logs/sources", 10_000);
  // which processes run, to count and open the running gNB's log first (the UE pickers read the same state)
  const procs = useRanPoll<RanState>("/api/state", 5000).data?.procs;
  const logId = appLog(src.data, procs);
  // the error and warning counts read an app log: a console has no levels to count
  const log = src.data?.sources.find((s) => s.id === logId && !isConsole(s.id));
  const count = (lv: string) => (log ? `/api/logs/file?src=${encodeURIComponent(log.id)}&levels=${lv}&lines=1&window_mb=${SCAN_MB}` : null);
  const errors = useRanPoll<FileTail>(count("E"), 15_000).data;
  const warnings = useRanPoll<FileTail>(count("W"), 15_000).data;
  const failing = tel.isError || src.isError;
  const head = <PageHead title="Logs" sub="The gNB, CU and DU log files, and the telemetry each RAN layer streams." />;
  if (!tel.data && !src.data && failing)
    return (
      <>
        {head}
        <RanProblem error={tel.error ?? src.error} what="logs" />
      </>
    );

  const t = tel.data;
  const counts = t?.counts ?? {};
  const newest = t?.records?.at(-1);
  // streaming: sent records in the last 2 minutes while records still come in (available only says a layer has reported
  // since the backend started)
  const quiet = !newest || tel.dataUpdatedAt / 1000 - newest.t > QUIET_S;
  const streaming = quiet ? [] : LAYERS.filter((l) => (counts[l.id] ?? 0) > 0);
  const silent = LAYERS.filter((l) => !streaming.includes(l));
  const records = Object.values(counts).reduce((a, b) => a + b, 0);
  const files = src.data?.sources ?? [];
  const total = files.reduce((s, f) => s + f.size, 0);
  // the file itself: a log several runs share is listed under its first run, so the path says which file it is
  const where = errors?.path ?? warnings?.path ?? log?.path;
  const whereName = where?.split("/").pop();
  const e = errors?.matched, w = warnings?.matched;

  const title = !log
    ? files.length
      ? "No gNB app log yet"
      : "No log file yet"
    : e == null
      ? "Reading the gNB log"
      : e
        ? `${plural(e, "error line")} in the gNB log`
        : "No error lines in the gNB log";
  const lines = [
    log && w != null ? `${plural(w, "warning line")} in the newest ${SCAN_MB} MB of ${where}.` : "",
    t
      ? streaming.length
        ? `${streaming.length} of ${LAYERS.length} layers streaming telemetry${silent.length ? `. Nothing from ${names(silent.map((l) => l.label))}` : ""}. Last record ${agoS(newest!.t, now)}.`
        : newest
          ? `No layer streaming telemetry. The last record came ${agoS(newest.t, now)}.`
          : "No layer telemetry yet. It needs a gNB with remote control and JSON metrics on."
      : "",
  ];
  const tallies: Tally[] = [
    { k: "errors", label: "Error lines", n: e ?? null, tone: e ? "danger" : undefined, means: whereName ? `Newest ${SCAN_MB} MB of ${whereName}` : "No app log yet" },
    { k: "warnings", label: "Warning lines", n: w ?? null, tone: w ? "warn" : undefined, means: whereName ? `Newest ${SCAN_MB} MB of ${whereName}` : "No app log yet" },
    { k: "files", label: "Log files", n: src.data ? files.length : null, means: src.data ? `${mb(total)} MB in all` : undefined },
    { k: "layers", label: "Layers streaming", n: t ? streaming.length : null, unit: t ? `of ${LAYERS.length}` : undefined, tone: t && !streaming.length ? "warn" : undefined, means: t ? (silent.length ? `Silent: ${names(silent.map((l) => l.label))}` : "Every layer") : undefined },
    { k: "records", label: "Telemetry records", n: t ? records : null, fig: t ? records.toLocaleString("en") : undefined, means: "Last 2 minutes" },
  ];
  const onPick = (k: string) => {
    if (k === pick) {
      setPick("");
      if (k === "errors" || k === "warnings") setLevels(EVERY_LEVEL);
      return;
    }
    setPick(k);
    if (k === "errors" || k === "warnings" || k === "files") {
      setTab("files");
      setLevels(k === "errors" ? ["E"] : k === "warnings" ? ["W"] : EVERY_LEVEL);
    } else setTab("telemetry");
  };

  return (
    <>
      {head}
      <Summary
        id="logs-head"
        title={lastKnown(title, failing)}
        lines={lines}
        source={failing ? "TOSSI RAN is not answering. These are its last answers." : undefined}
        tallies={tallies}
        value={pick}
        onPick={onPick}
        label="Open what these count"
      />
      <RanStale show={failing} at={(tel.isError ? tel : src).dataUpdatedAt} error={tel.error ?? src.error} />
      <div className="t-ran-tabswitch t-logs-tabs">
        <Seg<Tab>
          label="Logs"
          options={[
            { value: "files", label: "Log files" },
            { value: "telemetry", label: "Layer telemetry" },
          ]}
          value={tab}
          onChange={(v) => {
            setPick("");
            setTab(v);
          }}
        />
      </div>
      {tab === "files" ? (
        <FileView
          src={src.data}
          procs={procs}
          levels={levels}
          setLevels={(l) => {
            setPick("");
            setLevels(l);
          }}
        />
      ) : (
        <TelemetryView />
      )}
    </>
  );
}
