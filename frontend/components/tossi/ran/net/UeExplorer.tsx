// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, Empty, Pill, Seg } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { agoS, hex, mbps, pct, useRanPoll, type CellCfg, type Ue } from "@/utils/ran/api";
import { useDebounced } from "../ops/shared";
import { CallFlow } from "./CallFlow";
import { cqiOf, cqiPoor, sliceText } from "./common";
import { UeDashboard } from "./UeDashboard";

/** One UE as the RAN backend reports it in /api/ues: every UE seen in the last 15 minutes. */
export type UeInfo = { endpoint: string; rnti: number; pci: number; first: number; last: number; live: boolean; imsi: string | null; metrics: Ue; config: CellCfg | null };
type LogLine = { t: string; layer: string; level: string; text: string };
const key = (u: { endpoint: string; rnti: number }) => `${u.endpoint}/${u.rnti}`;

/** Every UE the RAN backend reported in the last 15 minutes, every 2 s (shared by the UE pages and the consoles). */
export const useRanUes = () => useRanPoll<{ ues: UeInfo[] }>("/api/ues", 2000);

export const ueBad = (m: Ue) => (m.ul_bler ?? 0) > 0.1 || (m.dl_bler ?? 0) > 0.1;
/** A low CQI or PUSCH SNR (the RAN UI's marks: CQI below 7, SNR below 5 dB): worth a look, not yet an alarm. */
export const ueWeak = (m: Ue) => cqiPoor(m.cqi) || (m.pusch_snr_db ?? 99) < 5;

// a value marked in the UE's strip: bad (BLER over 10 %, as the backend's major alarm) or weak (an early mark)
type Mark = "bad" | "weak" | undefined;

/** the UE's latest values, each marked as the RAN UI marks them */
function valuesOf(m: Ue): [string, string | number, Mark][] {
  return [
    ["CQI", cqiOf(m.cqi) ?? "—", cqiPoor(m.cqi) ? "weak" : undefined],
    ["PUSCH SNR", m.pusch_snr_db != null ? `${m.pusch_snr_db.toFixed(0)} dB` : "—", (m.pusch_snr_db ?? 99) < 5 ? "weak" : undefined],
    ["MCS DL / UL", `${m.dl_mcs ?? "—"} / ${m.ul_mcs ?? "—"}`, undefined],
    ["DL", `${mbps(m.dl_brate)} Mbit/s`, undefined],
    ["UL", `${mbps(m.ul_brate)} Mbit/s`, undefined],
    ["DL BLER", pct(m.dl_bler), (m.dl_bler ?? 0) > 0.1 ? "bad" : undefined],
    ["UL BLER", pct(m.ul_bler), (m.ul_bler ?? 0) > 0.1 ? "bad" : undefined],
    ["Slice", sliceText(m), undefined],
  ];
}

// the list: problems first (BLER over 10 %, then a low CQI or SNR), then the connected UEs, then those that left
const rankOf = (u: UeInfo) => (!u.live ? 3 : ueBad(u.metrics) ? 0 : ueWeak(u.metrics) ? 1 : 2);
/** the list's filter, picked with the counts on the UEs page's summary */
export type UeFilter = "all" | "connected" | "bad" | "weak" | "left";
export const UE_FILTERS: { value: UeFilter; label: string }[] = [
  { value: "all", label: "All UEs" },
  { value: "connected", label: "Connected" },
  { value: "bad", label: "BLER over 10 %" },
  { value: "weak", label: "Low CQI or SNR" },
  { value: "left", label: "Left" },
];
// a UE with BLER over 10 % counts there only, not also under a low CQI or SNR
export const inFilter = (u: UeInfo, f: UeFilter) =>
  f === "connected" ? u.live : f === "left" ? !u.live : f === "bad" ? u.live && ueBad(u.metrics) : f === "weak" ? u.live && !ueBad(u.metrics) && ueWeak(u.metrics) : true;

type Levels = "I,W,E" | "W,E" | "";
const LEVELS: { value: Levels; label: string }[] = [
  { value: "I,W,E", label: "Info and above" },
  { value: "W,E", label: "Warnings and errors" },
  { value: "", label: "Everything" },
];
const LEVEL_CLASS: Record<string, string> = { E: "is-e", W: "is-w", I: "is-i", D: "is-d" };

/** Every line of this UE since its latest attach, any layer, by level and text (the backend greps the gNB log). */
function UeLogs({ u }: { u: UeInfo }) {
  const [levels, setLevels] = useState<Levels>("I,W,E");
  const [q, setQ] = useState("");
  // asked once the typing stops, not once per key (each new filter is a new query, which starts empty)
  const text = useDebounced(q.trim(), 400);
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const { data: r, error } = useRanPoll<{ source: string | null; lines: LogLine[]; total: number; ue_index: number | null }>(
    `/api/logs/ue-log?rnti=${u.rnti}&endpoint=${encodeURIComponent(u.endpoint)}&levels=${levels}&q=${encodeURIComponent(text)}&lines=800`,
    4000,
  );
  const count = r?.lines.length;
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [count, follow]);
  return (
    <div className="t-ran-uelog">
      <div className="t-ran-uelog__bar">
        <Seg options={LEVELS} value={levels} onChange={setLevels} />
        <input className="t-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter text, e.g. RRC, HARQ, release" aria-label="Filter log lines" />
        <label className="t-ran-check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow
        </label>
        <span className="t-faint t-ran-uelog__count">
          {r ? `${r.lines.length} of ${r.total} lines since its latest attach${r.ue_index != null ? `, ue=${r.ue_index}` : ""}. Times as the gNB logs them.` : error ? "Not read" : "Reading…"}
        </span>
      </div>
      <div className="t-term">
        {/* a log, but not a live region: 800 lines refreshed every 4 s would talk over everything */}
        <div ref={box} className="t-term__body t-ran-uelog__body" tabIndex={0} role="log" aria-live="off" aria-label={`Log lines of RNTI ${hex(u.rnti)}`}>
          {!r?.lines.length ? (
            <span className="t-term__time">{r ? `No lines for this UE${text ? " with that text" : ""}.` : error ? `Could not read the log: ${error.message}` : "Reading…"}</span>
          ) : (
            r.lines.map((l, i) => (
              <div key={i} className={`t-ran-uelog__line ${LEVEL_CLASS[l.level] ?? "is-i"}`}>
                <span className="t-term__time">{l.t.slice(11, 23)}</span> <span className="t-ran-uelog__layer">{l.layer.padEnd(8)}</span> {l.text}
              </div>
            ))
          )}
        </div>
      </div>
      {r?.source && <div className="t-mono t-faint t-ran-uelog__src">{r.source}</div>}
    </div>
  );
}

/** Every UE of the last 15 minutes as a list, the selected one beside it: its latest values, then its radio KPIs (in
 *  groups), its call flow or its logs. The selected UE is in the address (?ep=…&rnti=…), so a UE can be linked to (Cells,
 *  Find and the alarms do); with none chosen, the first of the list (the worst) is shown. Needs a Suspense boundary. */
export function UeExplorer({ filter = "all", onFilter }: { filter?: UeFilter; onFilter?: (f: UeFilter) => void }) {
  const { data, error } = useRanUes();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [q, setQ] = useState("");
  const ues = data?.ues ?? [];
  const sorted = [...ues].sort((a, b) => rankOf(a) - rankOf(b) || a.pci - b.pci || a.rnti - b.rnti);
  // the open UE: ?rnti= (decimal), with ?ep= when the link knows the endpoint; without it (the top bar's Find), the
  // connected UE with that RNTI first, then one that left
  const wantR = params.get("rnti");
  const wantEp = params.get("ep");
  const asked = wantR ? ues.filter((u) => String(u.rnti) === wantR && (!wantEp || u.endpoint === wantEp)).sort((a, b) => Number(b.live) - Number(a.live))[0] : undefined;
  const cur = asked ?? (wantR ? undefined : sorted[0]);
  const go = (query: string) => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  const pick = (u: UeInfo) => go(`ep=${encodeURIComponent(u.endpoint)}&rnti=${u.rnti}`);
  const text = q.trim().toLowerCase();
  const shown = sorted.filter((u) => inFilter(u, filter) && (!text || hex(u.rnti).toLowerCase().includes(text) || String(u.rnti).includes(text) || (u.imsi ?? "").includes(text) || `pci ${u.pci}`.includes(text)));
  const live = ues.filter((u) => u.live).length;
  const fname = UE_FILTERS.find((x) => x.value === filter)?.label ?? "";
  if (!data)
    return (
      <Card>
        <Empty icon="phone" title={error ? "Could not read the UEs" : "Reading the UEs"}>
          {error?.message}
        </Empty>
      </Card>
    );
  if (!ues.length)
    return (
      <Card>
        <Empty icon="phone" title="No UE reported yet">
          UEs show here once the gNB reports them. Test UEs: <Link href="/ran/uesim">UE simulator</Link>.
        </Empty>
      </Card>
    );
  return (
    <section className="t-ues2" aria-label="UEs">
      <Card className="t-ues2__list">
        <div className="t-card__head">
          <div className="t-row" style={{ gap: 10 }}>
            <span className="t-card__title">UEs</span>
            <span className="t-card__meta">
              {filter === "all" ? `${live} connected, ${ues.length - live} left in the last 15 minutes.` : `${fname}: ${shown.length} of ${ues.length}.`}
            </span>
            {filter !== "all" && onFilter && (
              <button type="button" className="t-btn t-btn--sm" style={{ marginLeft: "auto" }} onClick={() => onFilter("all")}>
                Show all
              </button>
            )}
          </div>
        </div>
        <div className="t-ues2__tools">
          <input className="t-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="RNTI, IMSI or PCI" aria-label="Find a UE by RNTI, IMSI or PCI" />
        </div>
        <table className="t-table t-ues2__table">
          <thead>
            <tr>
              <th scope="col">UE</th>
              <th scope="col">PCI</th>
              <th scope="col" className="t-num">CQI</th>
              <th scope="col" className="t-num">DL / UL</th>
              <th scope="col" className="t-num">BLER</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => {
              const m = u.metrics;
              const bad = ueBad(m), weak = !bad && ueWeak(m);
              const on = cur && key(u) === key(cur);
              const bler = Math.max(m.dl_bler ?? 0, m.ul_bler ?? 0);
              return (
                <tr key={key(u)} className={`t-ues2__row${on ? " is-on" : ""}${u.live ? "" : " is-left"}${bad ? " is-bad" : weak ? " is-weak" : ""}`} onClick={() => pick(u)}>
                  <td>
                    <button type="button" className="t-ues2__ue" onClick={(e) => { e.stopPropagation(); pick(u); }} aria-current={on ? "true" : undefined} aria-label={`UE ${hex(u.rnti)}${u.imsi ? `, IMSI ${u.imsi}` : ""}: ${u.live ? (bad ? "BLER over 10 %" : weak ? "low CQI or SNR" : "connected") : `left ${agoS(u.last)}`}`}>
                      <span className={`t-ues2__dot${!u.live ? " is-left" : bad ? " is-bad" : weak ? " is-weak" : ""}`} aria-hidden />
                      <span className="t-mono t-ues2__rnti">{hex(u.rnti)}</span>
                      <span className="t-ues2__sub">{u.live ? (u.imsi ? `IMSI …${u.imsi.slice(-6)}` : "IMSI not known") : `left ${agoS(u.last)}`}</span>
                    </button>
                  </td>
                  <td>{u.pci}</td>
                  <td className={`t-num${cqiPoor(m.cqi) ? " is-weak" : ""}`}>{cqiOf(m.cqi) ?? "—"}</td>
                  <td className="t-num t-mono">{`${mbps(m.dl_brate)} / ${mbps(m.ul_brate)}`}</td>
                  <td className={`t-num${bad ? " is-bad" : ""}`}>{pct(bler)}</td>
                </tr>
              );
            })}
            {!shown.length && (
              <tr>
                <td colSpan={5} className="t-faint">
                  {text ? `No UE${filter === "all" ? "" : ` in ${fname}`} matches that text.` : filter === "all" ? "No UE now." : `No UE in ${fname} now.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="t-ues2__note t-faint">Marked: BLER over 10 %, CQI below 7 or SNR below 5 dB.</div>
      </Card>
      <div className="t-ues2__detail">
        {cur ? (
          <UeDetail key={key(cur)} u={cur} pinned={!!asked} onClose={() => go("")} />
        ) : (
          <Card>
            <Empty icon="phone" title="That UE is no longer reported" action={<button type="button" className="t-btn" onClick={() => go("")}>Show the first UE</button>} />
          </Card>
        )}
      </div>
    </section>
  );
}

type View = "kpis" | "flow" | "logs";
const VIEWS: { value: View; label: string }[] = [
  { value: "kpis", label: "Radio KPIs" },
  { value: "flow", label: "Call flow" },
  { value: "logs", label: "Logs" },
];

/** One UE: who it is and its latest values, then its radio KPIs, call flow or logs. */
function UeDetail({ u, pinned, onClose }: { u: UeInfo; pinned: boolean; onClose: () => void }) {
  const [view, setView] = useState<View>("kpis");
  const m = u.metrics;
  const bad = ueBad(m), weak = !bad && ueWeak(m);
  return (
    <Card className={`t-ues2__card${bad ? " is-bad" : weak ? " is-weak" : ""}`}>
      <div className="t-ues2__head">
        <div className="t-ues2__id">
          <span className="t-mono t-ues2__big">{hex(u.rnti)}</span>
          <Pill tone={u.live ? (bad ? "danger" : weak ? "warn" : "ok") : "idle"}>{u.live ? (bad ? "BLER over 10 %" : weak ? "Low CQI or SNR" : "Connected") : `Left ${agoS(u.last)}`}</Pill>
        </div>
        <div className="t-ues2__meta">
          <span>{u.imsi ? <>IMSI <span className="t-mono">{u.imsi}</span></> : "IMSI not known"}</span>
          <span>
            <Link href={`/ran/cells?ep=${encodeURIComponent(u.endpoint)}&pci=${u.pci}`}>PCI {u.pci}</Link>
            {u.config ? `, n${u.config.band}, ${u.config.bw_mhz} MHz` : ""}
          </span>
          <span className="t-mono t-ran-wrap">ws://{u.endpoint}</span>
          <span>first seen {agoS(u.first)}</span>
        </div>
        {pinned && (
          <button type="button" className="t-btn t-btn--ghost t-btn--sm t-ues2__close" onClick={onClose} aria-label={`Close UE ${hex(u.rnti)}`}>
            <Icon.x size={16} />
          </button>
        )}
      </div>
      <dl className="t-ues2__vals">
        {valuesOf(m).map(([k, v, mark]) => (
          <div key={k} className={mark ? `is-${mark}` : undefined}>
            <dt>{k}</dt>
            <dd>
              {mark && <Icon.alert size={12} width={2.8} />}
              {v}
              {mark && <span className="u-off-screen">{mark === "bad" ? " (over the alarm level)" : " (low)"}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <div className="t-ues2__views">
        <Seg label="UE view" options={VIEWS} value={view} onChange={setView} />
      </div>
      <div className="t-ues2__body">
        {view === "kpis" && <UeDashboard rnti={u.rnti} title="Radio KPIs" grouped />}
        {view === "flow" && <CallFlow rnti={u.rnti} endpoint={u.endpoint} />}
        {view === "logs" && <UeLogs u={u} />}
      </div>
    </Card>
  );
}
