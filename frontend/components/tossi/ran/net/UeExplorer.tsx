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

// a value marked in a UE box: bad (BLER over 10 %, as the backend's major alarm) or weak (an early mark)
type Mark = "bad" | "weak" | undefined;

function UeBox({ u, open, onClick }: { u: UeInfo; open: boolean; onClick: () => void }) {
  const m = u.metrics;
  const bad = ueBad(m);
  const facts: [string, string | number, Mark][] = [
    ["CQI", cqiOf(m.cqi) ?? "—", cqiPoor(m.cqi) ? "weak" : undefined],
    ["SNR", m.pusch_snr_db != null ? `${m.pusch_snr_db.toFixed(0)} dB` : "—", (m.pusch_snr_db ?? 99) < 5 ? "weak" : undefined],
    ["DL", mbps(m.dl_brate), undefined],
    ["UL", mbps(m.ul_brate), undefined],
    ["MCS DL/UL", `${m.dl_mcs ?? "—"}/${m.ul_mcs ?? "—"}`, undefined],
    ["DL BLER", pct(m.dl_bler), (m.dl_bler ?? 0) > 0.1 ? "bad" : undefined],
    ["UL BLER", pct(m.ul_bler), (m.ul_bler ?? 0) > 0.1 ? "bad" : undefined],
    ["Slice", sliceText(m), undefined],
  ];
  return (
    <button
      type="button"
      className={`t-ran-uebox${open ? " is-open" : ""}${bad ? " is-bad" : ""}${u.live ? "" : " is-left"}`}
      onClick={onClick}
      aria-expanded={open}
      aria-controls={open ? "t-ran-ue-panel" : undefined}
    >
      <span className="t-ran-uebox__top">
        <span className="t-ran-uebox__rnti t-mono">{hex(u.rnti)}</span>
        {bad && (
          <span className="t-ran-uebox__flag">
            <Icon.alert size={13} width={2.6} />
            BLER over 10 %
          </span>
        )}
        <Pill tone={u.live ? "ok" : "idle"}>{u.live ? "connected" : `left ${agoS(u.last)}`}</Pill>
      </span>
      <span className="t-ran-uebox__sub">
        {u.imsi ? `IMSI ${u.imsi} · ` : ""}PCI {u.pci}
        {u.config ? ` · n${u.config.band} ${u.config.bw_mhz} MHz` : ""} · first seen {agoS(u.first)}
      </span>
      <span className="t-ran-uebox__facts">
        {facts.map(([k, v, mark]) => (
          <span key={k} className={mark ? `is-${mark}` : undefined}>
            <span className="t-ran-uebox__k">{k}</span>
            <span className="t-ran-uebox__v">
              {mark && <Icon.alert size={11} width={2.8} />}
              {v}
              {mark && <span className="u-off-screen">{mark === "bad" ? " (over the alarm level)" : " (low)"}</span>}
            </span>
          </span>
        ))}
      </span>
    </button>
  );
}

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
          {r ? `${r.lines.length} of ${r.total} lines since its latest attach${r.ue_index != null ? ` · ue=${r.ue_index}` : ""} · times as the gNB logs them` : error ? "Not read" : "Reading…"}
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

/** UE boxes; a click opens that UE below them: call flow and logs side by side, then its radio KPIs. The open UE is
 *  in the address (?ep=…&rnti=…), so a UE can be linked to (Cells does). Needs a Suspense boundary above it. */
export function UeExplorer() {
  const { data, error } = useRanUes();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [kpis, setKpis] = useState(false);
  const ues = data?.ues ?? [];
  // the open UE: ?rnti= (decimal), with ?ep= when the link knows the endpoint; without it (the top bar's Find), the
  // connected UE with that RNTI first, then one that left
  const wantR = params.get("rnti");
  const wantEp = params.get("ep");
  const cur = wantR ? ues.filter((u) => String(u.rnti) === wantR && (!wantEp || u.endpoint === wantEp)).sort((a, b) => Number(b.live) - Number(a.live))[0] : undefined;
  const want = cur ? key(cur) : wantR ? `${wantEp ?? ""}/${wantR}` : "";
  const found = !!cur;
  const panel = useRef<HTMLDivElement>(null);
  const go = (q: string) => router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  const pick = (u: UeInfo) => go(key(u) === want ? "" : `ep=${encodeURIComponent(u.endpoint)}&rnti=${u.rnti}`);
  useEffect(() => {
    if (!found) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panel.current?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }, [want, found]);
  const live = ues.filter((u) => u.live).length;
  return (
    <section className="t-ran-ues" aria-label="UEs">
      <div className="t-ran-ues__head">
        <h2 className="t-ran-h2">UEs</h2>
        <Pill tone={live ? "ok" : "idle"} dot={false}>{`${live} connected`}</Pill>
        {ues.length > live && <Pill tone="idle" dot={false}>{`${ues.length - live} left in the last 15 min`}</Pill>}
        <span className="t-faint t-ran-hint">Click a UE for its call flow, logs and KPIs. Marked: BLER over 10 % (the backend&apos;s alarm), CQI below 7 or PUSCH SNR below 5 dB (an early sign).</span>
      </div>
      {!data ? (
        <Card>
          <Empty icon="phone" title={error ? "Could not read the UEs" : "Reading the UEs"}>
            {error?.message}
          </Empty>
        </Card>
      ) : !ues.length ? (
        <Card>
          <Empty icon="phone" title="No UE reported yet">
            A UE shows up here once the gNB reports it in its scheduler metrics. For test UEs, start some on the <Link href="/ran/uesim">UE simulator</Link>.
          </Empty>
        </Card>
      ) : (
        <div className="t-ran-ues__grid">
          {ues.map((u) => (
            <UeBox key={key(u)} u={u} open={key(u) === want} onClick={() => pick(u)} />
          ))}
        </div>
      )}
      {cur && (
        <div ref={panel} id="t-ran-ue-panel" className="t-ran-ues__panel">
          <Card key={key(cur)}>
            <div className="t-card__head">
              <div className="t-row t-ran-ues__panelhead">
                <span className="t-card__title t-mono">{hex(cur.rnti)}</span>
                <span className="t-card__meta">
                  {cur.imsi ? `IMSI ${cur.imsi} · ` : ""}
                  <Link href={`/ran/cells?ep=${encodeURIComponent(cur.endpoint)}&pci=${cur.pci}`}>PCI {cur.pci}</Link> · <span className="t-mono t-ran-wrap">ws://{cur.endpoint}</span> · first seen{" "}
                  {agoS(cur.first)}
                </span>
              </div>
              <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => go("")} aria-label={`Close UE ${hex(cur.rnti)}`}>
                <Icon.x size={16} />
              </button>
            </div>
            <div className="t-card__body">
              <div className="t-ran-ues__split">
                <div>
                  <h3 className="t-ran-h3">Call flow</h3>
                  <CallFlow rnti={cur.rnti} endpoint={cur.endpoint} />
                </div>
                <div>
                  <h3 className="t-ran-h3">Logs of this UE</h3>
                  <UeLogs u={cur} />
                </div>
              </div>
              <div className="t-ran-ues__kpis">
                <button type="button" className="t-btn" onClick={() => setKpis(!kpis)} aria-expanded={kpis}>
                  {kpis ? <Icon.chevronDown size={16} /> : <Icon.chevronRight size={16} />}
                  {kpis ? "Hide" : "Show"} radio KPIs
                </button>
                {kpis && <UeDashboard rnti={cur.rnti} title="Radio KPIs" />}
              </div>
            </div>
          </Card>
        </div>
      )}
      {want && !cur && data && (
        <Card>
          <Empty icon="phone" title="That UE is no longer reported" action={<button type="button" className="t-btn" onClick={() => go("")}>Close</button>} />
        </Card>
      )}
    </section>
  );
}
