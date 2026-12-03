// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// ISAC (coRAN Labs): the ISAC node's live range-Doppler map and its receiver's options. The receiver is the node's
// own isac_range_doppler.py (tools/isac in the isac-node image), run by the isac-node chart's viz container; the
// TOSSI RAN deploy agent reaches it and answers /api/deploy/isac/{map,status,config} (here /api/ran/deploy/...).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardHead, Empty, PageHead, Pill } from "@/components/tossi/ui";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";

type Track = { id: number; range: number; vel: number };
type RdMap = {
  waiting?: boolean;
  mode?: string;
  t: number;
  ranges: number[];
  velocities?: number[];
  v_max?: number;
  db: number[][];
  floor?: number;
  top?: number;
  prf?: number;
  drops?: number;
  walk_m?: number | null;
  cancel_db?: number | null;
  on_grid?: number | null;
  tracks?: Track[];
};
type Status = { running: boolean; exit: number | null; maps: number; started: number; last_map: number | null; config: Record<string, unknown>; recordings: string[]; log: string[] };
type Opt = { key: string; kind: "int" | "float" | "bool" | "choice" | "text"; choices: string[] | null; min: number | null; max: number | null; default: unknown; help: string };
type Cfg = { saved: Record<string, unknown>; live: Record<string, unknown> | null; schema: Opt[] };

// the receiver's own colour map (matplotlib "jet"), as a 5-stop ramp
const JET: [number, number, number][] = [
  [0, 0, 143],
  [0, 128, 255],
  [128, 255, 128],
  [255, 128, 0],
  [128, 0, 0],
];
function jet(x: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, x)) * (JET.length - 1);
  const i = Math.min(JET.length - 2, Math.floor(t));
  const f = t - i;
  return JET[i].map((c, k) => Math.round(c + (JET[i + 1][k] - c) * f)) as [number, number, number];
}

/** The map: range up (rows), velocity across (columns), each cell coloured between the floor and the top. */
function Heatmap({ m, floor, top }: { m: RdMap; floor: number; top: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rows = m.db.length;
  const cols = rows ? m.db[0].length : 0;
  useEffect(() => {
    const c = ref.current;
    if (!c || !rows || !cols) return;
    c.width = cols;
    c.height = rows;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(cols, rows);
    for (let r = 0; r < rows; r++)
      for (let v = 0; v < cols; v++) {
        const [R, G, B] = jet((m.db[r][v] - floor) / Math.max(1, top - floor));
        const o = ((rows - 1 - r) * cols + v) * 4; // nearest range at the bottom
        img.data[o] = R;
        img.data[o + 1] = G;
        img.data[o + 2] = B;
        img.data[o + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
  }, [m, rows, cols, floor, top]);
  const r0 = m.ranges[0] ?? 0;
  const r1 = m.ranges[m.ranges.length - 1] ?? 1;
  const vm = m.v_max ?? 1;
  return (
    <div className="t-isac-map">
      <div className="t-isac-map__y">
        <span>{r1.toFixed(1)} m</span>
        <span>Range</span>
        <span>{r0.toFixed(1)} m</span>
      </div>
      <div className="t-isac-map__plot">
        <canvas ref={ref} className="t-isac-map__canvas" aria-label="Range-Doppler map" />
        {m.mode !== "range-time" &&
          (m.tracks ?? []).map((t) => (
            <span
              key={t.id}
              className="t-isac-map__track"
              style={{ left: `${((t.vel + vm) / (2 * vm)) * 100}%`, bottom: `${((t.range - r0) / Math.max(0.01, r1 - r0)) * 100}%` }}
              title={`track #${t.id}: ${t.range} m, ${t.vel} m/s`}
            >
              #{t.id}
            </span>
          ))}
      </div>
      <div className="t-isac-map__x">
        {m.mode === "range-time" ? (
          <span>time →</span>
        ) : (
          <>
            <span>−{vm.toFixed(2)} m/s</span>
            <span>Velocity (approaching ← → receding)</span>
            <span>+{vm.toFixed(2)} m/s</span>
          </>
        )}
      </div>
      <div className="t-isac-map__scale">
        <span>{floor.toFixed(0)} dB</span>
        <span className="t-isac-map__ramp" />
        <span>{top.toFixed(0)} dB</span>
      </div>
    </div>
  );
}

/** What the receiver reads: the UE's live stream or a recording (replayed in a loop); switching restarts it. */
function Source({ st, admin }: { st: Status; admin: boolean }) {
  const [err, setErr] = useState("");
  const cur = String(st.config?.replay ?? "");
  const pick = (replay: string) =>
    ranApi("/api/deploy/isac/config", { method: "PUT", json: { config: { replay } } })
      .then(() => setErr(""))
      .catch((e: Error) => setErr(e.message));
  return (
    <span className="t-row" style={{ gap: 6 }}>
      <select className="t-input t-mono t-isac-src" value={cur} disabled={!admin} onChange={(e) => pick(e.target.value)} aria-label="Source">
        <option value="">Live UE</option>
        {Array.from(new Set([...st.recordings, ...(cur ? [cur] : [])])).map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      {err && <span className="t-ran-err">{err}</span>}
    </span>
  );
}

export function IsacMapPage({ tabs }: { tabs?: ReactNode }) {
  const { admin } = useRanAdmin();
  const mapQ = useRanPoll<RdMap>("/api/deploy/isac/map", 500);
  const stQ = useRanPoll<Status>("/api/deploy/isac/status", 3000);
  const [hold, setHold] = useState<RdMap | null>(null);
  // colour scale sliders, as in the receiver's own window (display only); null = the receiver's noise floor
  const [clim, setClim] = useState<{ floor: number; top: number } | null>(null);
  const live = mapQ.data && !mapQ.data.waiting ? mapQ.data : null;
  const m = hold ?? live;
  const st = stQ.data;
  const age = m ? Date.now() / 1000 - m.t : null;
  // the log follows its newest line
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [st?.log]);
  const tracks = m?.tracks ?? [];
  return (
    <>
      <PageHead title="ISAC" />
      {tabs}
      <div className="t-isac-split">
      <Card>
        <CardHead
          title="Map"
          meta={
            <span className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {st && <Pill tone={st.running ? (age !== null && age < 5 ? "ok" : "warn") : "danger"}>{st.running ? (age !== null && age < 5 ? "live" : "waiting") : "stopped"}</Pill>}
              {st && <Source st={st} admin={admin} />}
              {m && (
                <button type="button" className="t-btn t-btn--sm" onClick={() => setHold(hold ? null : live)}>
                  {hold ? "Resume" : "Freeze"}
                </button>
              )}
            </span>
          }
        />
        <div className="t-card__body">
          {m ? (
            <div className="t-isac">
              <div className="t-isac__plot">
                <Heatmap m={m} floor={clim?.floor ?? m.floor ?? 0} top={clim?.top ?? m.top ?? 15} />
                <div className="t-isac-clim">
                  {(["floor", "top"] as const).map((k) => {
                    const cur = clim ?? { floor: m.floor ?? 0, top: m.top ?? 15 };
                    return (
                      <label key={k}>
                        <span>
                          {k === "floor" ? "Floor" : "Top"} {cur[k].toFixed(1)} dB
                        </span>
                        <input
                          type="range"
                          min={-30}
                          max={40}
                          step={0.5}
                          value={cur[k]}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setClim(k === "floor" ? { floor: v, top: Math.max(cur.top, v + 1) } : { floor: Math.min(cur.floor, v - 1), top: v });
                          }}
                        />
                      </label>
                    );
                  })}
                  <button type="button" className="t-btn t-btn--sm" disabled={!clim} onClick={() => setClim(null)}>
                    Reset
                  </button>
                </div>
              </div>
              <dl className="t-isac__stats">
                <dt>Targets</dt>
                <dd>{tracks.length ? tracks.map((t) => <div key={t.id}>{`#${t.id} · ${t.range} m · ${t.vel > 0 ? "+" : ""}${t.vel} m/s`}</div>) : "none"}</dd>
                <dt>PRF</dt>
                <dd>{m.prf != null ? `${m.prf} Hz` : "—"}</dd>
                <dt>Path walk</dt>
                <dd>{m.walk_m != null ? `${m.walk_m} m` : "—"}</dd>
                <dt>Clutter cut</dt>
                <dd>{m.cancel_db != null ? `${m.cancel_db} dB` : "—"}</dd>
                <dt>On-grid</dt>
                <dd>{m.on_grid != null ? `${Math.round(m.on_grid * 100)} %` : "—"}</dd>
                <dt>Dropped</dt>
                <dd>{m.drops ?? 0}</dd>
              </dl>
            </div>
          ) : (
            <Empty icon={mapQ.isError ? "info" : "spinner"} title={mapQ.isError ? "No ISAC receiver running" : "Waiting for the first map"}>
              {mapQ.isError ? "Deploy isac-liteon or isac-replay on ISAC deploy." : null}
            </Empty>
          )}
        </div>
      </Card>
      {st && (
        <Card>
          <CardHead title="Receiver log" />
          <div className="t-card__body">
            <div className="t-term">
              <pre className="t-term__body t-isac__log" ref={logRef}>
                {st.log.join("\n")}
              </pre>
            </div>
          </div>
        </Card>
      )}
      </div>
    </>
  );
}

/** The receiver's options (isac_range_doppler.py's flags): the Visualizer tab of ISAC deploy. Saving restarts a
 *  running receiver with them, and the next ISAC deploy starts with them. */
export function IsacConfig() {
  const { admin, why } = useRanAdmin();
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [recs, setRecs] = useState<string[]>([]);
  useEffect(() => {
    ranApi<Cfg>("/api/deploy/isac/config")
      .then((c) => {
        setCfg(c);
        setDraft(c.saved);
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
    ranApi<Status>("/api/deploy/isac/status")
      .then((s) => setRecs(s.recordings))
      .catch(() => {});
  }, []);
  if (!cfg) return <Empty icon={msg ? "info" : "spinner"} title={msg?.text ?? "Reading"} />;
  const dirty = JSON.stringify(draft) !== JSON.stringify(cfg.saved);
  const save = (next: Record<string, unknown>) =>
    ranApi<{ saved: Record<string, unknown>; applied: boolean }>("/api/deploy/isac/config", { method: "PUT", json: { config: next } })
      .then((r) => {
        setCfg({ ...cfg, saved: r.saved });
        setDraft(r.saved);
        setMsg({ ok: true, text: r.applied ? "Applied" : "Saved for the next deploy" });
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  const set = (k: string, v: unknown) => setDraft({ ...draft, [k]: v });
  return (
    <div className="t-isac-cfg">
      <div className="t-isac-cfg__grid">
        {cfg.schema.map((o) => {
          const v = draft[o.key];
          const changed = JSON.stringify(v) !== JSON.stringify(o.default);
          return (
            <label key={o.key} className={`t-isac-cfg__f${changed ? " is-changed" : ""}`} title={o.help}>
              <span className="t-mono">{o.key.replace(/_/g, "-")}</span>
              {o.kind === "bool" ? (
                <input type="checkbox" checked={!!v} disabled={!admin} onChange={(e) => set(o.key, e.target.checked)} />
              ) : o.kind === "choice" || o.key === "replay" ? (
                <select className="t-input t-mono" value={String(v ?? "")} disabled={!admin} onChange={(e) => set(o.key, e.target.value)}>
                  {o.key === "replay" && <option value="">live UE</option>}
                  {(o.key === "replay" ? Array.from(new Set([...recs, ...(v ? [String(v)] : [])])) : (o.choices ?? [])).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              ) : (
                <input
                  className="t-input t-mono"
                  type={o.kind === "text" ? "text" : "number"}
                  step={o.kind === "float" ? "any" : 1}
                  min={o.min ?? undefined}
                  max={o.max ?? undefined}
                  value={String(v ?? "")}
                  disabled={!admin}
                  onChange={(e) => set(o.key, o.kind === "text" ? e.target.value : e.target.value === "" ? "" : Number(e.target.value))}
                />
              )}
            </label>
          );
        })}
      </div>
      <div className="t-ran-fields__go">
        <button type="button" className="t-btn t-btn--primary" disabled={!admin || !dirty} title={why || undefined} onClick={() => save(draft)}>
          Apply
        </button>
        <button type="button" className="t-btn" disabled={!dirty} onClick={() => setDraft(cfg.saved)}>
          Discard
        </button>
        <button type="button" className="t-btn" disabled={!admin} onClick={() => save(Object.fromEntries(cfg.schema.map((o) => [o.key, o.default])))}>
          Defaults
        </button>
        {msg && <span className={msg.ok ? "t-ran-ok" : "t-ran-err"}>{msg.text}</span>}
      </div>
    </div>
  );
}
