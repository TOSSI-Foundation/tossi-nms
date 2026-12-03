// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * A run's record on the Runs page: header, headline tiles, then Charts | Details | Files and logs.
 * The charts are drawn from the run's own folder (result.json; for Live the recording and its maps), with the
 * same components the Sionna Simulation and Live Simulation pages use, so a run looks as it did when it ran.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { authHeader, SK } from '../lib/auth'
import type { CommResult, SenseResult, SenseSensitivity } from '../lib/mapApi'
import { T } from './panelKit'
import { Enlargeable } from './surface3d'
import { FramePlan, FrameStrip, PlayerLegend, RangeTime } from './framePlayer'
import { AngleView, EstimateTable, RdPlot } from './sensingInspect'
import { CommKpis, CommUeCharts, CommUeTable } from './commView'
import { ScatterStudy } from './scatterStudy'
import { RangeDopplerMap, XYChart, type RDFrame } from './liveCharts'

const TEAL = '#0E7C86'
const TARGET = '#d946ef'
const fmt = (v: any, d = 1, u = '') => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v).toFixed(d)}${u}`)

/* ---------------------------------------------------------------- layout */

export const CARD: React.CSSProperties = { background: '#fff', border: '1px solid ' + T.bd, borderRadius: 12, padding: '14px 16px', minWidth: 0 }
const GRID2: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))', gap: 14 }

export function Card({ title, sub, right, children, ...rest }: { title: string; sub?: string; right?: React.ReactNode; children: React.ReactNode } & Record<string, any>) {
  return (
    <div style={CARD} {...rest}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13.5, fontWeight: 800, color: T.ink }}>{title}</span>
        {sub && <span style={{ fontSize: 11.5, fontWeight: 650, color: T.mut }}>{sub}</span>}
        {right && <span style={{ marginLeft: 'auto' }}>{right}</span>}
      </div>
      {children}
    </div>
  )
}

export type Tile = { label: string; value: string; sub?: string; tone?: 'good' | 'warn' | 'bad' }
const TONE: Record<string, string> = { good: '#0B6B4A', warn: '#8A5B0B', bad: '#B3272C' }

const STATE: Record<string, [string, string]> = { done: ['#0B6B4A', '#E2F4EC'], running: ['#8A5B0B', '#FDF1DC'] }

/** The record frame every run kind shares. */
export function RecordShell({ kindLabel, r, actions, tiles, error, charts, details, files }: {
  kindLabel: string
  r: { id: string; started: number; ended?: number; state: string; scene_name?: string; scene_id?: string }
  actions: React.ReactNode; tiles: Tile[]; error?: string | null
  charts: React.ReactNode; details: React.ReactNode; files: React.ReactNode
}) {
  const [tab, setTab] = useState<'charts' | 'details' | 'files'>('charts')
  const [fg, bg] = STATE[r.state] || ['#B3272C', '#FBE7E7']
  const dur = r.ended ? r.ended - r.started : null
  return (
    <div data-run-record style={{ background: '#F6F9FA', padding: '16px 18px 20px', display: 'grid', gap: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.5px', color: TEAL, background: '#E3F3F5', borderRadius: 6, padding: '3px 8px' }}>{kindLabel.toUpperCase()}</span>
        <span style={{ fontFamily: "'Sora', inherit", fontSize: 17, fontWeight: 750, color: T.ink }}>{r.scene_name || r.scene_id || '—'}</span>
        <span style={{ fontSize: 12.5, fontWeight: 650, color: T.mut }}>
          {new Date(r.started * 1000).toLocaleString()}{dur != null ? ` · ${dur >= 90 ? `${(dur / 60).toFixed(1)} min` : `${dur.toFixed(0)} s`}` : ''}
        </span>
        <span style={{ fontSize: 11, fontWeight: 800, borderRadius: 999, padding: '2px 9px', color: fg, background: bg }}>{r.state}</span>
        <span style={{ fontSize: 11, fontWeight: 600, color: T.dim, fontFamily: "'IBM Plex Mono', monospace" }}>{r.id}</span>
        <span style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>
      </div>
      {error && <div style={{ fontSize: 12.5, fontWeight: 700, color: '#B3272C', background: '#FBE7E7', borderRadius: 8, padding: '7px 11px' }}>Error: {error}</div>}
      {tiles.length > 0 && (
        <div data-run-tiles style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          {tiles.map((t) => (
            <div key={t.label} style={{ background: '#fff', border: '1px solid ' + T.bd, borderRadius: 10, padding: '10px 12px', minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 750, color: T.mut, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.label}</div>
              <div style={{ fontSize: 20, fontWeight: 800, color: t.tone ? TONE[t.tone] : T.ink, fontVariantNumeric: 'tabular-nums', marginTop: 2, whiteSpace: 'nowrap' }}>{t.value}</div>
              {t.sub && <div style={{ fontSize: 11, fontWeight: 600, color: T.mut, marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.sub}</div>}
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 2, borderBottom: '1px solid ' + T.bd }}>
        {([['charts', 'Charts'], ['details', 'Details'], ['files', 'Files and logs']] as const).map(([k, l]) => (
          <button key={k} type="button" data-run-tab={k} onClick={() => setTab(k)}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 750, padding: '8px 14px',
                     color: tab === k ? TEAL : T.mut, borderBottom: `2px solid ${tab === k ? TEAL : 'transparent'}`, marginBottom: -1 }}>{l}</button>
        ))}
      </div>
      <div style={{ minWidth: 0 }}>{tab === 'charts' ? charts : tab === 'details' ? details : files}</div>
    </div>
  )
}

export const actionBtn: React.CSSProperties = { border: '1px solid #CFDCDF', background: '#fff', color: T.ink, fontWeight: 700, fontSize: 12,
                                                padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }

/* ---------------------------------------------------------------- data */

function useRunJson<J>(runId: string, name: string): { data: J | null; err: string | null } {
  const [st, setSt] = useState<{ data: J | null; err: string | null }>({ data: null, err: null })
  useEffect(() => {
    let alive = true
    setSt({ data: null, err: null })
    fetch(`${SK}/api/recordings/${encodeURIComponent(runId)}/file/${name}`, { headers: authHeader() })
      .then(async (x) => { if (!x.ok) throw new Error(x.status === 404 ? 'not kept for this run' : `HTTP ${x.status}`); return x.json() })
      .then((d) => { if (alive) setSt({ data: d, err: null }) })
      .catch((e) => { if (alive) setSt({ data: null, err: String(e.message || e) }) })
    return () => { alive = false }
  }, [runId, name])
  return st
}

const Note = ({ children }: { children: React.ReactNode }) =>
  <div style={{ ...CARD, color: T.mut, fontSize: 12.5, fontWeight: 650, textAlign: 'center', padding: '28px 16px' }}>{children}</div>

function Chip({ children, fg = T.ink, bg = '#EEF3F4' }: { children: React.ReactNode; fg?: string; bg?: string }) {
  return <span style={{ fontSize: 11.5, fontWeight: 700, color: fg, background: bg, borderRadius: 999, padding: '3px 9px', whiteSpace: 'nowrap' }}>{children}</span>
}

const pill = (on: boolean): React.CSSProperties => ({ ...actionBtn, padding: '5px 11px', fontSize: 11.5,
  background: on ? TEAL : '#fff', color: on ? '#fff' : T.ink, border: on ? '1px solid ' + TEAL : actionBtn.border })

/** Frame stepping, shared by the sensing and the live players. */
function usePlayer(n: number, stepMs: number) {
  const [idx, setIdx] = useState(0)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    const h = setInterval(() => setIdx((i) => { if (i + 1 >= n) { setPlaying(false); return i } return i + 1 }), stepMs)
    return () => clearInterval(h)
  }, [playing, n, stepMs])
  const pick = (i: number) => { setPlaying(false); setIdx(Math.max(0, Math.min(n - 1, i))) }
  const controls = n > 1 && (
    <div style={{ display: 'flex', gap: 6 }}>
      <button type="button" aria-label="Previous" style={pill(false)} onClick={() => pick(idx - 1)}>‹</button>
      <button type="button" data-run-play style={{ ...pill(true), minWidth: 80 }}
        onClick={() => { if (!playing && idx >= n - 1) setIdx(0); setPlaying(!playing) }}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
      <button type="button" aria-label="Next" style={pill(false)} onClick={() => pick(idx + 1)}>›</button>
    </div>
  )
  const slider = n > 1 && (
    <input type="range" min={0} max={n - 1} value={Math.min(idx, n - 1)} aria-label="Frame"
      onChange={(e) => pick(parseInt(e.target.value, 10))} style={{ width: '100%', accentColor: TEAL }} />
  )
  return { idx: Math.min(idx, Math.max(0, n - 1)), pick, controls, slider }
}

/* ---------------------------------------------------------------- sensing */

export function SenseCharts({ runId }: { runId: string }) {
  const { data: res, err } = useRunJson<SenseResult>(runId, 'result.json')
  const [pairIdx, setPairIdx] = useState(0)
  if (err) return <Note>Charts: the result file is {err}.</Note>
  if (!res) return <Note>Loading the run&apos;s result…</Note>
  if (!res.pairs?.length) return <Note>This run has no sensing pair.</Note>
  const pair = res.pairs[Math.min(pairIdx, res.pairs.length - 1)]
  return (
    <div data-run-charts="sensing" style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <Chip>{res.config?.panel}{pair.beams > 1 ? ` · ${pair.beams} beams` : ''}</Chip>
        <Chip>{res.config?.frames} frames · {res.config?.frame_interval_s} s apart</Chip>
        <Chip>{fmt((res.config?.carrier_hz ?? NaN) / 1e9, 2, ' GHz')} · {fmt((res.config?.bandwidth_hz ?? NaN) / 1e6, 0, ' MHz')}</Chip>
        {res.pairs.length > 1 && <span style={{ flex: 1 }} />}
        {res.pairs.length > 1 && res.pairs.map((p, i) => (
          <button key={i} type="button" style={pill(i === pairIdx)} onClick={() => setPairIdx(i)}>
            {p.mode === 'monostatic' ? `${p.tx} alone` : `${p.tx} → ${p.rx}`}</button>
        ))}
      </div>
      <SensePair key={pairIdx} res={res} pair={pair} />
    </div>
  )
}

function SensePair({ res, pair }: { res: SenseResult; pair: SenseResult['pairs'][number] }) {
  const mono = pair.mode === 'monostatic'
  const { idx, pick, controls, slider } = usePlayer(pair.frames.length, 800)
  const [sel, setSel] = useState<string | null>(null)
  const [r4, setR4] = useState(false)
  const [angleIdx, setAngleIdx] = useState<number | null>(null)
  const frame = pair.frames[idx]
  const angles = frame.detections.map((d, i) => ({ d, i })).filter((x) => x.d.angle)
  const cur = angles.find((x) => x.i === angleIdx) ?? angles.find((x) => x.d.target) ?? angles[0]
  const img = r4 && pair.image_r4 ? pair.image_r4 : pair.image
  const m = frame.metrics || {}
  return (
    <>
      <Card title={pair.frames.length > 1 ? `Frame ${idx + 1} of ${pair.frames.length}` : 'Frame 1'} sub={`t = ${fmt(frame.t_s, 1)} s`} right={controls} data-run-player>
        {pair.frames.length > 1 && <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
          {slider}
          <FrameStrip frames={pair.frames as any} idx={idx} onPick={pick} />
        </div>}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <Chip fg="#0B6B4A" bg="#E2F4EC">{m.detected ?? 0} of {m.targets ?? 0} detected</Chip>
          <Chip fg={m.false_alarms ? '#A56C08' : T.mut} bg={m.false_alarms ? '#FBF1D6' : '#EEF3F4'}>{m.false_alarms ?? 0} false alarm{m.false_alarms === 1 ? '' : 's'}</Chip>
          {m.mover_detections > 0 && <Chip fg={T.mut}>{m.mover_detections} background mover{m.mover_detections === 1 ? '' : 's'}</Chip>}
          <Chip fg={T.mut}>floor {fmt(frame.floor_dbm_per_re, 1, ' dBm/RE')}</Chip>
        </div>
        <div style={GRID2}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, marginBottom: 6 }}>Scene from above</div>
            <Enlargeable title={`Scene from above · frame ${idx + 1}`} aspect={1.6}>
              {(big) => <FramePlan frames={pair.frames as any} tracks={pair.tracks as any} origin={res.origin_lonlat ?? null} idx={idx} mono={mono} big={big} />}
            </Enlargeable>
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, marginBottom: 6 }}>{mono ? 'Range' : 'Path length'} over time</div>
            <Enlargeable title={`${mono ? 'Range' : 'Path length'} over time`} aspect={1.7}>
              {(big) => <RangeTime frames={pair.frames as any} tracks={pair.tracks as any} idx={idx} mono={mono} big={big} onPick={pick} />}
            </Enlargeable>
          </div>
        </div>
        <div style={{ marginTop: 10 }}><PlayerLegend mono={mono} /></div>
      </Card>
      <div style={{ ...GRID2, alignItems: 'stretch' }}>
        <Card title="Range–Doppler map" sub={`Frame 1 · ${mono ? 'range' : 'path length'} against speed`} data-run-rd
          right={(pair.image_r4 || pair.rd) ? (
            <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 11.5, fontWeight: 700, color: T.mut,
                            border: '1px solid ' + T.bd, borderRadius: 999, padding: '3px 9px', cursor: 'pointer' }}>
              <input type="checkbox" checked={r4} onChange={(e) => setR4(e.target.checked)} style={{ margin: 0 }} /> × R⁴</label>) : undefined}>
          {pair.rd
            ? <RdPlot rd={pair.rd} truths={pair.frames[0].truth} dets={pair.frames[0].detections} mono={mono} selected={sel} onSelect={setSel} r4={r4} sweep={pair.sweep} />
            : img && <img src={img} alt="Range-Doppler map" style={{ display: 'block', width: '100%', borderRadius: 10, border: '1px solid ' + T.bd }} />}
        </Card>
        <Card title="Angular scan" sub={`Frame ${idx + 1} · ${res.config?.panel} receive array`} data-run-angle>
          {!cur ? <div style={{ fontSize: 12.5, color: T.mut, fontWeight: 650 }}>{pair.beams > 1 ? 'No detection with a direction in this frame.' : 'One antenna: no direction.'}</div> : <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 650, marginBottom: 8 }}>
              <span style={{ color: T.mut }}>Detection</span>
              <select value={cur.i} onChange={(e) => setAngleIdx(Number(e.target.value))} aria-label="Detection for the angular scan"
                style={{ flex: 1, padding: '5px 8px', borderRadius: 8, border: '1px solid ' + T.bd, fontSize: 12.5, fontWeight: 650, background: '#fff' }}>
                {angles.map((x) => <option key={x.i} value={x.i}>
                  {x.d.target ? x.d.target : x.d.mover ? `${x.d.mover} (background)` : 'false alarm'} · {fmt(x.d.range_m)} m · {fmt(x.d.velocity_mps)} m/s</option>)}
              </select>
            </label>
            <AngleView a={cur.d.angle!} />
          </>}
        </Card>
      </div>
      <Card title="Ground truth and estimate" sub="frame 1">
        <EstimateTable truths={pair.frames[0].truth} dets={pair.frames[0].detections} mono={mono} />
      </Card>
    </>
  )
}

/* ---------------------------------------------------------------- communication, study */

export function CommCharts({ runId }: { runId: string }) {
  const { data: r, err } = useRunJson<CommResult>(runId, 'result.json')
  if (err) return <Note>Charts: the result file is {err}.</Note>
  if (!r) return <Note>Loading the run&apos;s result…</Note>
  if (!r.ues?.length) return <Note>This run has no UE.</Note>
  return (
    <div data-run-charts="comm" style={{ display: 'grid', gap: 14 }}>
      <Card title="Each UE over its route"><CommUeCharts r={r} /></Card>
      <Card title="UEs"><CommUeTable r={r} /></Card>
    </div>
  )
}

export function StudyCharts({ runId }: { runId: string }) {
  const { data: s, err } = useRunJson<SenseSensitivity>(runId, 'result.json')
  if (err) return <Note>Charts: the result file is {err}.</Note>
  if (!s) return <Note>Loading the study…</Note>
  if (!s.rows?.length) return <Note>This study has no result rows.</Note>
  return <div data-run-charts="study" style={CARD}><ScatterStudy sens={s} /></div>
}

/* ---------------------------------------------------------------- live */

type LiveRec = { meta: any; frames: any[] }

export function LiveCharts({ runId, summary }: { runId: string; summary: Record<string, any> }) {
  const [rec, setRec] = useState<LiveRec | null>(null)
  const [maps, setMaps] = useState<Uint8Array | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const j = await (await fetch(`${SK}/api/isac/live/runs/${encodeURIComponent(runId)}/recording`, { headers: authHeader() })).json()
        if (!j.ok) { if (alive) setErr(j.error || 'no recording'); return }
        const m = await fetch(`${SK}/api/isac/live/runs/${encodeURIComponent(runId)}/maps`, { headers: authHeader() })
        const bytes = m.ok ? new Uint8Array(await m.arrayBuffer()) : null
        if (alive) { setMaps(bytes); setRec({ meta: j.meta, frames: j.frames || [] }) }
      } catch (e) { if (alive) setErr(String(e)) }
    })()
    return () => { alive = false }
  }, [runId])
  if (err) return <Note>Charts: {err}.</Note>
  if (!rec) return <Note>Loading the recording…</Note>
  if (!rec.frames.length) return <Note>This run recorded no range-Doppler map.</Note>
  return <LivePlayer rec={rec} maps={maps} summary={summary} />
}

function LivePlayer({ rec, maps, summary }: { rec: LiveRec; maps: Uint8Array | null; summary: Record<string, any> }) {
  const { meta, frames } = rec
  const { idx, pick, controls, slider } = usePlayer(frames.length, 300)
  const t0 = frames[0].t
  const fr = frames[idx]
  const sc = fr.score || {}
  const rd: RDFrame | null = useMemo(() => {
    if (!maps || !meta?.shape) return null
    const [nV, nR] = meta.shape
    const off = idx * nV * nR
    if (off + nV * nR > maps.length) return null
    const { offset_db, step_db } = meta.quant
    const db = Array.from({ length: nV }, (_, v) => Array.from({ length: nR }, (_, r) => maps[off + v * nR + r] * step_db + offset_db + fr.ceil))
    return { map: { db, ranges_m: meta.ranges_m, velocities_mps: meta.velocities_mps, noise_ceiling_db: fr.ceil },
             tracks: fr.tracks || [], radar: fr.radar, score: sc }
  }, [maps, meta, idx, fr, sc])
  const cell = summary.range_cell_m ?? fr.radar?.range_resolution_m ?? 3.93
  const pts = frames.map((f) => ({ ...f.score, t: f.t - t0 }))
  const vu = fr.radar?.v_unamb_mps ?? 1.1
  const found = sc.range_error_m != null && Math.abs(sc.range_error_m) <= cell
  const bands: any[] = summary.found_by_range || []
  return (
    <div data-run-charts="live" style={{ display: 'grid', gap: 14 }}>
      <div style={{ ...GRID2, alignItems: 'stretch' }}>
        <Card title="Range–Doppler map" sub={`map ${idx + 1} of ${frames.length} · ${(fr.t - t0).toFixed(1)} s`} right={controls} data-run-rd>
          {slider && <div style={{ marginBottom: 8 }}>{slider}</div>}
          {rd ? <RangeDopplerMap frame={rd} truthColor={TARGET} /> : <div style={{ fontSize: 12.5, color: T.mut }}>The maps of this run were not kept.</div>}
        </Card>
        <div style={{ display: 'grid', gap: 14, alignContent: 'start', minWidth: 0 }}>
        <Card title="This map" sub={sc.truth_name || undefined}>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr 1fr', gap: '7px 14px', fontSize: 13, fontWeight: 650, fontVariantNumeric: 'tabular-nums' }}>
            <span />
            <span style={{ fontSize: 11, color: T.mut, fontWeight: 800 }}>TRUE</span>
            <span style={{ fontSize: 11, color: T.mut, fontWeight: 800 }}>MEASURED</span>
            <span style={{ color: T.mut }}>Range</span><span>{fmt(sc.truth_range_m, 1, ' m')}</span><span>{fmt(sc.est_range_m, 1, ' m')}</span>
            <span style={{ color: T.mut }}>Velocity (folded)</span><span>{fmt(sc.truth_velocity_folded_mps, 2, ' m/s')}</span><span>{fmt(sc.est_velocity_mps, 2, ' m/s')}</span>
            <span style={{ color: T.mut }}>Error</span><span>{fmt(sc.range_error_m, 1, ' m')}</span><span>{fmt(sc.velocity_error_mps, 3, ' m/s')}</span>
            <span style={{ color: T.mut }}>SNR</span><span /><span>{fmt(sc.est_snr_db, 1, ' dB')}</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 14 }}>
            {sc.truth_range_m == null ? <Chip fg={T.mut}>no target in view</Chip>
              : found ? <Chip fg="#0B6B4A" bg="#E2F4EC">✓ found (within {fmt(cell, 1, ' m')})</Chip>
              : sc.est_range_m != null ? <Chip fg="#A56C08" bg="#FBF1D6">reported off the target</Chip>
              : <Chip fg="#B3272C" bg="#FBE7E7">✕ missed</Chip>}
            <Chip fg={T.mut}>{(fr.tracks || []).length} track{(fr.tracks || []).length === 1 ? '' : 's'}</Chip>
            <Chip fg={T.mut}>{(fr.detections || []).length} detection{(fr.detections || []).length === 1 ? '' : 's'}</Chip>
          </div>
        </Card>
        {bands.length > 0 && <Card title="Found by true range" sub={`within one range cell (${fmt(cell, 2, ' m')})`} data-run-bands>
        <FoundBars bands={bands} />
      </Card>}
        </div>
      </div>
      <div style={{ ...GRID2 }}>
        <Card title="Range over the run" data-run-range>
          <XYChart title="Range" unit="m" digits={1} minSpan={20} height={230}
            band={{ from: fr.radar?.max_range_amb_m ?? 416, to: 1e6, label: 'beyond the unambiguous range' }}
            series={[{ name: 'truth', color: TARGET, kind: 'line', points: pts.map((h) => [h.t, h.truth_range_m ?? null]) },
                     { name: 'receiver', color: TEAL, kind: 'dots', points: pts.map((h) => [h.t, h.est_range_m ?? null]) }]} />
        </Card>
        <Card title="Velocity over the run" data-run-velocity>
          <XYChart title={`Velocity, folded into ±${vu.toFixed(2)} m/s`} unit="m/s" digits={2} height={230} yDomain={[-vu * 1.05, vu * 1.05]}
            series={[{ name: 'truth', color: TARGET, kind: 'line', breakOver: vu, points: pts.map((h) => [h.t, h.truth_velocity_folded_mps ?? null]) },
                     { name: 'receiver', color: TEAL, kind: 'dots', points: pts.map((h) => [h.t, h.est_velocity_mps ?? null]) }]} />
        </Card>
      </div>
    </div>
  )
}

/** Share of maps the target was found in, per 50 m of true range: one hue, value on each bar. */
function FoundBars({ bands }: { bands: { from_m: number; to_m: number; maps: number; found: number; found_pct: number }[] }) {
  const W = 640, H = 200, L = 40, B = 34, Tp = 18, R = 8
  const bw = (W - L - R) / bands.length
  const y = (p: number) => Tp + (H - Tp - B) * (1 - p / 100)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', maxWidth: 760, display: 'block' }} role="img" aria-label="Found by true range">
      {[0, 25, 50, 75, 100].map((g) => <g key={g}>
        <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} stroke="#E4ECEE" />
        <text x={L - 6} y={y(g) + 4} fontSize={10.5} textAnchor="end" fill={T.mut}>{g}%</text>
      </g>)}
      {bands.map((b, i) => {
        const x = L + i * bw + 3, w = Math.max(4, bw - 6), top = y(b.found_pct)
        return <g key={b.from_m}>
          <title>{`${b.from_m}–${b.to_m} m: found in ${b.found} of ${b.maps} maps (${b.found_pct}%)`}</title>
          <path d={`M${x},${y(0)} V${top + 4} q0,-4 4,-4 H${x + w - 4} q4,0 4,4 V${y(0)} Z`} fill={TEAL} opacity={b.found_pct > 0 ? 1 : 0} />
          <text x={x + w / 2} y={top - 5} fontSize={11} fontWeight={700} textAnchor="middle" fill={T.ink}>{b.found_pct.toFixed(0)}%</text>
          <text x={x + w / 2} y={H - B + 15} fontSize={10.5} textAnchor="middle" fill={T.mut}>{b.from_m}–{b.to_m} m</text>
          <text x={x + w / 2} y={H - B + 28} fontSize={9.5} textAnchor="middle" fill={T.dim}>{b.found}/{b.maps}</text>
        </g>
      })}
      <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#B9C9CD" />
    </svg>
  )
}

/* ---------------------------------------------------------------- details */

export function DetailGrid({ children }: { children: React.ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 12 }}>{children}</div>
}

export function DetailCard({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div style={{ ...CARD, gridColumn: wide ? '1 / -1' : undefined }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: T.mut, letterSpacing: '.5px', marginBottom: 8 }}>{title}</div>
      <div style={{ fontSize: 12.5, color: T.ink, fontWeight: 600, lineHeight: 1.65, overflowWrap: 'anywhere' }}>{children}</div>
    </div>
  )
}

export const Row2 = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', borderBottom: '1px dashed #EEF3F4', padding: '1px 0' }}>
    <span style={{ color: T.mut }}>{k}</span><span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{v}</span>
  </div>
)

export function KVRows({ o }: { o: Record<string, any> | null | undefined }) {
  if (!o) return <span style={{ color: T.mut }}>—</span>
  const entries = Object.entries(o).filter(([, v]) => v != null && v !== '' && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))
  if (!entries.length) return <span style={{ color: T.mut }}>—</span>
  return <>{entries.map(([k, v]) => <Row2 key={k} k={k.replace(/_/g, ' ')} v={typeof v === 'object' ? JSON.stringify(v) : String(v)} />)}</>
}

/** The software the run ran on, from its run.json. */
export function SoftwareCard({ runId }: { runId: string }) {
  const { data } = useRunJson<any>(runId, 'run.json')
  const sw = data?.environment?.software
  if (!sw) return null
  return (
    <DetailCard title="SOFTWARE">
      {Object.entries(sw).map(([k, v]: [string, any]) => <Row2 key={k} k={k.replace(/_/g, ' ')}
        v={v?.commit ? `${v.commit}${v.branch ? ` · ${v.branch}` : ''}${v.modified ? ' · modified' : ''}` : String(v)} />)}
      {data?.environment?.configs?.du && <Row2 k="DU config" v={String(data.environment.configs.du).split('/').pop()} />}
    </DetailCard>
  )
}

/* ---------------------------------------------------------------- the runs list */

export function TileRow({ tiles, min = 150 }: { tiles: Tile[]; min?: number }) {
  return (
    <div data-run-tiles style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 10 }}>
      {tiles.map((t) => (
        <div key={t.label} style={{ background: '#fff', border: '1px solid ' + T.bd, borderRadius: 10, padding: '10px 12px', minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 750, color: T.mut, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.label}</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: t.tone ? TONE[t.tone] : T.ink, fontVariantNumeric: 'tabular-nums', marginTop: 2, whiteSpace: 'nowrap' }}>{t.value}</div>
          {t.sub && <div style={{ fontSize: 11, fontWeight: 600, color: T.mut, marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.sub}</div>}
        </div>
      ))}
    </div>
  )
}

export const timeOf = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

function dayLabel(t: number): string {
  const d = new Date(t * 1000)
  const today = new Date()
  const y = new Date(); y.setDate(today.getDate() - 1)
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  const full = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return same(d, today) ? `Today · ${full}` : same(d, y) ? `Yesterday · ${full}` : full
}

/** 62 s · 3 min 07 s · 1 h 03 min */
export function dur(s: any): string {
  const v = Number(s)
  if (s == null || !Number.isFinite(v)) return '—'
  if (v < 90) return `${v.toFixed(0)} s`
  if (v < 3600) return `${Math.floor(v / 60)} min ${String(Math.round(v % 60)).padStart(2, '0')} s`
  return `${Math.floor(v / 3600)} h ${String(Math.round((v % 3600) / 60)).padStart(2, '0')} min`
}

/** A share as a short bar and its value (one hue: the bar is a magnitude). */
export function PctBar({ v, sub }: { v: number | null | undefined; sub?: string }) {
  if (v == null || !Number.isFinite(v)) return <span style={{ color: T.dim }}>—</span>
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }} title={sub}>
      <span style={{ width: 52, height: 6, borderRadius: 3, background: '#E6EEF0', overflow: 'hidden', display: 'inline-block', flex: '0 0 auto' }}>
        <span style={{ display: 'block', width: `${Math.max(0, Math.min(100, v))}%`, height: '100%', background: TEAL, borderRadius: 3 }} />
      </span>
      <span style={{ minWidth: 34, fontWeight: 750 }}>{v.toFixed(0)} %</span>
      {sub && <span style={{ color: T.dim, fontSize: 11.5 }}>{sub}</span>}
    </span>
  )
}

const PILL: Record<string, [string, string]> = {
  good: ['#0B6B4A', '#E2F4EC'], warn: ['#8A5B0B', '#FDF1DC'], bad: ['#B3272C', '#FBE7E7'], idle: ['#5B6E75', '#EEF3F4'],
}
export function Pill({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'idle'; children: React.ReactNode }) {
  const [fg, bg] = PILL[tone]
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 750, color: fg, background: bg, borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' }}>
    <span style={{ width: 6, height: 6, borderRadius: 3, background: fg }} />{children}</span>
}
export const StatePill = ({ state }: { state: string }) =>
  <Pill tone={state === 'done' ? 'good' : state === 'running' ? 'warn' : 'bad'}>{state}</Pill>

export type ListCol = { label: string; align?: 'left' | 'right' }
export type ListRow = { id: string; started: number; cells: React.ReactNode[] }

/** The runs, newest first, grouped by day; a row opens its record underneath. */
export function RunList({ cols, rows, attr, renderOpen, onOpen, ...rest }: {
  cols: ListCol[]; rows: ListRow[]; attr: (id: string) => Record<string, string>; renderOpen?: (id: string) => React.ReactNode
  /** opens the run as its own view (the Runs page); without it a row opens its record underneath */
  onOpen?: (id: string) => void
} & Record<string, any>) {
  const [open, setOpen] = useState<string | null>(null)
  const groups: { day: string; rows: ListRow[] }[] = []
  for (const r of rows) {
    const d = dayLabel(r.started)
    const g = groups[groups.length - 1]
    if (g && g.day === d) g.rows.push(r)
    else groups.push({ day: d, rows: [r] })
  }
  const n = cols.length + 1
  const th = (align?: string): React.CSSProperties => ({ textAlign: (align || 'left') as any, padding: '10px 10px', fontSize: 10.5, fontWeight: 800, letterSpacing: '.6px',
    textTransform: 'uppercase', color: T.mut, background: '#F7FAFB', borderBottom: '1px solid ' + T.bd, lineHeight: 1.3, verticalAlign: 'bottom' })
  // The opened record is as wide as the card shows, not as the table: on a narrow window the table scrolls
  // sideways and the record stays in view (it used to take the table's width and run past the card).
  const box = useRef<HTMLDivElement | null>(null)
  const [boxW, setBoxW] = useState<number | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth))
    ro.observe(el)
    setBoxW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return (
    <div {...rest} style={{ background: '#fff', border: '1px solid ' + T.bd, borderRadius: 14, overflow: 'hidden', boxShadow: '0 1px 3px rgba(16,36,48,.05)' }}>
      <style>{'.sk-runrow:hover>td{background:#F4F9FA}'}</style>
      <div ref={box} style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', color: T.ink }}>
          <thead><tr>{cols.map((c, i) => <th key={i} style={th(c.align)}>{c.label}</th>)}<th style={{ ...th(), width: 40 }} /></tr></thead>
          <tbody>
            {groups.map((g) => [
              <tr key={'day-' + g.day}>
                <td colSpan={n} style={{ padding: '16px 10px 7px', borderBottom: '1px solid ' + T.bd, background: '#fff' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: T.ink }}>{g.day}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 650, color: T.dim, marginLeft: 8 }}>{g.rows.length} run{g.rows.length === 1 ? '' : 's'}</span>
                </td>
              </tr>,
              ...g.rows.flatMap((r) => {
                const on = open === r.id
                const bg = on ? '#EAF5F6' : undefined
                return [
                  <tr key={r.id} className="sk-runrow" {...attr(r.id)} onClick={() => (onOpen ? onOpen(r.id) : setOpen(on ? null : r.id))} style={{ cursor: 'pointer' }}>
                    {r.cells.map((c, i) => <td key={i} style={{ padding: '12px 10px', borderBottom: '1px solid #EEF3F4', whiteSpace: 'nowrap', fontSize: 13,
                      fontWeight: 600, fontVariantNumeric: 'tabular-nums', textAlign: cols[i]?.align || 'left', background: bg,
                      boxShadow: on && i === 0 ? `inset 3px 0 0 ${TEAL}` : undefined }}>{c}</td>)}
                    <td style={{ padding: '12px 10px', borderBottom: '1px solid #EEF3F4', color: on ? TEAL : T.dim, background: bg, fontSize: 18, lineHeight: 1 }}>
                      <span style={{ display: 'inline-block', transform: on ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>›</span></td>
                  </tr>,
                  on && renderOpen && <tr key={r.id + '-open'}><td colSpan={n} style={{ padding: 0, borderBottom: '1px solid ' + T.bd }}>
                    <div style={{ position: 'sticky', left: 0, width: boxW ?? undefined, maxWidth: '100%', minWidth: 0 }}>{renderOpen(r.id)}</div></td></tr>,
                ]
              }),
            ])}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Time and scene, the first two cells of every list. */
export const whenCell = (t: number) => <span style={{ fontWeight: 750 }}>{timeOf(t)}</span>
export const sceneCell = (name?: string) => <span style={{ fontWeight: 700, color: T.ink }}>{name || '—'}</span>
