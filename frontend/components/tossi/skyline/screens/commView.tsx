// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Communication metrics of the scene's UEs, as the communication simulation computed them (ray-traced channel,
 * Sionna SYS link adaptation and BLER, Sionna PHY BER): headline tiles, one card per UE (its numbers, then effective
 * SINR, spectral efficiency against Shannon, achieved BLER against its target and throughput along its path, with
 * one hover shared by the four charts), a per-UE table, and the scene's communication runs side by side.
 * UE colours follow the categorical order, one per UE.
 */
import { useMemo, useState } from 'react'
import { T, GLASS } from './panelKit'
import { Curtain3D, Viewer3D } from './surface3d'
import type { CommResult, CommUe, CommRunSummary } from '../lib/mapApi'

export const UE_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#7c3aed', '#be185d']
const INK = '#14232B'
const f = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d))
const ber = (v: number | null | undefined) => (v == null ? '—' : v === 0 ? '0' : v < 1e-3 ? v.toExponential(1) : v.toFixed(4))
const GOOD = '#0B6B4A', BAD = '#B3272C'

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div style={{ background: 'rgba(255,255,255,.55)', border: '1px solid rgba(226,233,234,.8)', borderRadius: 10, padding: '10px 14px', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 750, color: T.mut, letterSpacing: '.3px' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 850, color: tone ?? INK, letterSpacing: '-.4px', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: T.mut, fontWeight: 600, marginTop: 1 }}>{sub}</div>}
    </div>
  )
}

export function CommKpis({ r }: { r: CommResult }) {
  const s = r.summary
  return (
    <div data-comm-kpis style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
      <Tile label="SINR (median)" value={`${f(s.sinr_eff_db_median)} dB`} />
      <Tile label="Throughput (mean)" value={`${f(s.throughput_mbps_mean)} Mbit/s`} sub={`${(r.config.bandwidth_hz / 1e6).toFixed(0)} MHz, all resource blocks`} />
      <Tile label="BLER (achieved)" value={`${(100 * s.bler_achieved).toFixed(1)}%`} sub={`target ${(100 * r.config.bler_target).toFixed(0)}%`}
        tone={s.bler_achieved > 1.5 * r.config.bler_target ? BAD : GOOD} />
      <Tile label="BER after decoding" value={ber(s.ber_coded)} />
      <Tile label="BER before decoding" value={ber(s.ber_uncoded)} />
      <Tile label="Runtime" value={`${f(r.timing_s?.total ?? (r.timing_s?.channel ?? 0) + (r.timing_s?.link ?? 0), 0)} s`}
        sub={`channel ${f(r.timing_s?.channel, 0)} s · link ${f(r.timing_s?.link, 0)} s`} />
    </div>
  )
}

/** Round axis ticks covering [lo, hi]: about four steps of 1, 2, 2.5 or 5 x 10^k. */
function niceTicks(lo: number, hi: number) {
  if (!(hi > lo)) hi = lo + 1
  const raw = (hi - lo) / 4, p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p
  const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step
  const out: number[] = []
  for (let v = a; v <= b + step / 2; v += step) out.push(+v.toFixed(6))
  return out
}

type Series = { name: string; ys: number[]; color: string; dash?: boolean; area?: boolean; dots?: boolean; bars?: boolean }

/** One chart of a UE card: lines (optionally filled), shaded no-path positions, an optional reference line, and the
 *  card's shared crosshair. x is the position index; xs labels it (metres along the route, or the position). */
function SeriesChart({ title, note, xLabel, series, ticks, unit, digits, ref_, noPath, xs, path, ue, nested = false }: {
  title: string; note: string; xLabel: string; unit: string; digits: number; ticks: number[]; series: Series[]
  ref_?: { y: number; label: string }; noPath: number[]; xs: (i: number) => string; path: [number, number][]; ue: string; nested?: boolean
}) {
  const [hi, setHi] = useState<number | null>(null)
  const [big2, setBig2] = useState(false)
  const [dim] = useState<'2d' | '3d'>('2d')   // 2D only (user 2026-11-05: no 3D option on 2D charts)
  const [big, setBig] = useState(false)
  const [v3, setV3] = useState<'3d' | 'top'>('3d')
  const second = useMemo(() => (series[1] ? { name: series[1].name, ys: series[1].ys } : undefined), [series])
  const refPlane = useMemo(() => (ref_ ? { z: ref_.y, label: ref_.label } : null), [ref_])
  const curtain = (h: number, interactive: boolean) => (
    <Curtain3D pts={path} values={series[0].ys} second={second} vMin={ticks[0]} vMax={ticks[ticks.length - 1]} color={series[0].color}
      zLabel={title} unit={unit} digits={digits} label={xs} height={h} interactive={interactive} refPlane={refPlane} noPath={noPath}
      view={interactive ? v3 : '3d'} />
  )
  const W = nested ? 1100 : 520, H = nested ? 400 : 200, L = 40, R = 10, Tp = 12, B = 22
  const yMin = ticks[0], yMax = ticks[ticks.length - 1]
  const n = Math.max(...series.map((s) => s.ys.length), 1)
  const sx = (i: number) => L + (n > 1 ? i / (n - 1) : 0.5) * (W - L - R)
  const sy = (v: number) => Tp + (1 - (Math.min(yMax, Math.max(yMin, v)) - yMin) / (yMax - yMin || 1)) * (H - Tp - B)
  const dx = n > 1 ? (W - L - R) / (n - 1) : W - L - R
  const pts = (ys: number[]) => ys.map((v, i) => `${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(' ')
  return (
    <div data-comm-chart style={{ minWidth: 0, background: 'rgba(255,255,255,.72)', border: '1px solid rgba(226,233,234,.95)', borderRadius: 10,
                                  padding: '11px 14px 8px', boxShadow: '0 1px 2px rgba(16,36,48,.04)' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 850, color: INK }}>{title}</div>
          {note && <div style={{ fontSize: 11, fontWeight: 600, color: T.mut, marginTop: 1 }}>{note}</div>}
        </div>
        <span style={{ fontSize: 12, fontWeight: 800, color: INK, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
                       background: hi != null ? '#EEF3F4' : 'transparent', borderRadius: 6, padding: '2px 8px', minHeight: 18 }}>
          {hi != null ? `${xs(hi)}: ` + series.map((s) => `${f(s.ys[hi], digits)}${unit}`).join(' / ') : ''}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 12, fontSize: 10.5, fontWeight: 650, color: T.mut, margin: '6px 0 2px', minHeight: 14 }}>
        {series.map((s) => (
          <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {s.bars ? <span style={{ width: 8, height: 10, background: s.color, opacity: .55, borderRadius: 1 }} />
              : <span style={{ width: 14, height: 0, borderTop: `2px ${s.dash ? 'dashed' : 'solid'} ${s.color}` }} />}{s.name}</span>))}
        {ref_ && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 14, height: 0, borderTop: `1.5px dashed ${INK}` }} />{ref_.label}</span>}
        {noPath.some(Boolean) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, background: '#E3E8EB' }} />no signal path</span>}
      </div>
      {dim === '3d' && (
        <button data-comm-3d-open onClick={() => setBig(true)} title="Open in 3D"
          style={{ position: 'relative', display: 'block', width: '100%', padding: 0, border: '1px solid ' + T.bd, borderRadius: 8, background: '#fcfcfb', cursor: 'zoom-in', overflow: 'hidden' }}>
          {curtain(230, false)}
          <span style={{ position: 'absolute', right: 8, top: 8, background: INK, color: '#fff', fontSize: 11, fontWeight: 750, borderRadius: 999, padding: '3px 10px' }}>click to open in 3D</span>
        </button>
      )}
      {big && (
        <Viewer3D title={`${ue} · ${title} in 3D`} onClose={() => setBig(false)}
          sub={`${note} · the strip's height and colour along the UE's path`}
          toolbar={
            <div role="group" aria-label="View" style={{ display: 'inline-flex', border: '1px solid ' + T.bd, borderRadius: 8, overflow: 'hidden' }}>
              {([['3d', '3D'], ['top', 'From above (north up)']] as const).map(([k, l]) => (
                <button key={k} aria-pressed={v3 === k} onClick={() => setV3(k)}
                  style={{ padding: '4px 11px', fontSize: 11.5, fontWeight: 750, border: 'none', cursor: 'pointer', background: v3 === k ? INK : '#fff', color: v3 === k ? '#fff' : INK }}>{l}</button>))}
            </div>}
          legend={<>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 14, height: 0, borderTop: `2px solid ${series[0].color}` }} />{series[0].name}</span>
            {second && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 14, height: 0, borderTop: '2px dashed #5C6B73' }} />{second.name}</span>}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 22, height: 6, borderRadius: 3, background: `linear-gradient(90deg, ${series[0].color}55, ${series[0].color}, #14232B)` }} />the route on the ground, low to high</span>
            {noPath.some(Boolean) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, background: '#c9d1d6' }} />no signal path</span>}
          </>}>
          {(h) => curtain(h, true)}
        </Viewer3D>
      )}
      {big2 && (
        <Viewer3D title={`${ue} · ${title}`} sub={note} hint="Esc or a click outside to close" onClose={() => setBig2(false)}>
          {(h) => <div style={{ maxWidth: Math.round(h * 2.6), margin: '0 auto' }}>
            <SeriesChart title={title} note={note} xLabel={xLabel} series={series} ticks={ticks} unit={unit} digits={digits} ref_={ref_} noPath={noPath} xs={xs} path={path} ue={ue} nested />
          </div>}
        </Viewer3D>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: dim === '2d' ? 'block' : 'none' }} role="img" aria-label={title}
        onDoubleClick={() => { if (!nested) setBig2(true) }}
        onMouseMove={(e) => {
          const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const x = (e.clientX - b.left) * W / b.width
          setHi(x < L - 4 || x > W - R + 4 ? null : Math.max(0, Math.min(n - 1, Math.round((x - L) / (W - L - R) * (n - 1)))))
        }} onMouseLeave={() => setHi(null)}>
        {noPath.map((v, i) => v ? <rect key={'np' + i} x={sx(i) - dx / 2} width={dx} y={Tp} height={H - Tp - B} fill="#E3E8EB" fillOpacity={0.7} /> : null)}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke={t === 0 ? '#C9D3D7' : '#EEF3F4'} />
            <text x={L - 5} y={sy(t) + 3} fontSize="10" fontWeight="650" fill={T.mut} textAnchor="end">{t}</text>
          </g>
        ))}
        {[0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round(3 * (n - 1) / 4), n - 1].filter((v, i, a) => a.indexOf(v) === i).map((i, k, a) => (
          <text key={i} x={sx(i)} y={H - 7} fontSize="10" fontWeight="650" fill={T.mut}
            textAnchor={k === 0 ? 'start' : k === a.length - 1 ? 'end' : 'middle'}>{xs(i)}</text>
        ))}
        {ref_ && <>
          <line x1={L} x2={W - R} y1={sy(ref_.y)} y2={sy(ref_.y)} stroke={INK} strokeDasharray="5 4" strokeWidth={1.1} />
        </>}
        {series.map((s) => (
          <g key={s.name}>
            {s.bars && s.ys.map((v, i) => v > 0 ? <rect key={i} x={sx(i) - dx * 0.4} width={dx * 0.8} y={sy(v)} height={sy(yMin) - sy(v)} fill={s.color} fillOpacity={0.55} /> : null)}
            {s.area && <polygon fill={s.color} fillOpacity={0.12} points={`${sx(0)},${sy(yMin)} ${pts(s.ys)} ${sx(s.ys.length - 1)},${sy(yMin)}`} />}
            {!s.bars && <polyline fill="none" stroke={s.color} strokeWidth={s.dash ? 1.4 : 2} strokeDasharray={s.dash ? '5 4' : undefined}
              strokeLinejoin="round" points={pts(s.ys)} />}
            {s.dots && n <= 120 && s.ys.map((v, i) => <circle key={i} cx={sx(i)} cy={sy(v)} r={1.8} fill={s.color} />)}
          </g>
        ))}
        {hi != null && <>
          <line x1={sx(hi)} x2={sx(hi)} y1={Tp} y2={H - B} stroke={T.dim} />
          {series.map((s) => <circle key={s.name} cx={sx(hi)} cy={sy(s.ys[hi])} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />)}
        </>}
      </svg>
      {dim === '2d' && <div style={{ textAlign: 'center', fontSize: 10.5, fontWeight: 650, color: T.mut, marginTop: 1 }}>{xLabel}</div>}
    </div>
  )
}

export function CommUeCharts({ r }: { r: CommResult }) {
  return (
    <div data-comm-charts style={{ display: 'grid', gap: 16 }}>
      {r.ues.map((u, k) => <UeCard key={u.name} u={u} color={UE_COLORS[k % UE_COLORS.length]} target={r.config.bler_target} />)}
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div style={{ padding: '2px 14px', borderLeft: '1px solid ' + T.bd, minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 750, color: T.mut, whiteSpace: 'nowrap' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 850, color: tone ?? INK, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</div>
    </div>
  )
}

function UeCard({ u, color, target }: { u: CommUe; color: string; target: number }) {
  const s = u.series, n = s.sinr_eff_db.length
  const xs = (i: number) => u.route ? `${(n > 1 ? i / (n - 1) * u.route_length_m : 0).toFixed(0)} m` : `slot ${i}`
  const sinrAll = s.sinr_eff_db.filter(Number.isFinite)
  const sinrTicks = niceTicks(Math.min(-10, ...sinrAll), Math.max(10, ...sinrAll))
  const seTicks = niceTicks(0, Math.max(2, ...s.se, ...s.shannon))
  const blerTicks = Math.max(...s.tbler_achieved) > 0.3 ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.1, 0.2, 0.3]
  const thrTicks = niceTicks(0, Math.max(5, ...s.throughput_mbps))
  // The path in metres from the positions' longitude and latitude (east x, north y), for the 3D view.
  const path = useMemo((): [number, number][] => {
    const [lon0, lat0] = u.lonlat[0] ?? [0, 0], kx = 111320 * Math.cos(lat0 * Math.PI / 180)
    return u.lonlat.map(([lo, la]) => [(lo - lon0) * kx, (la - lat0) * 110540])
  }, [u.lonlat])
  const chart = { noPath: s.no_path, xs, path, ue: u.name, xLabel: u.route ? 'distance along the route (m)' : 'slot (the UE stays at one spot)' }
  const servers = Array.from(new Set(u.serving))
  const sm = u.summary
  return (
    <div data-comm-ue={u.name} style={{ ...GLASS, borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', rowGap: 10, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, paddingRight: 16, minWidth: 0 }}>
          <span style={{ width: 12, height: 12, borderRadius: 6, background: color, flex: 'none' }} />
          <div>
            <div style={{ fontSize: 15, fontWeight: 850, color: INK }}>{u.name}</div>
            <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 650 }}>
              {u.route ? `on a route, ${u.route_length_m.toFixed(0)} m` : 'fixed position'} · served by {servers.join(', ')}
            </div>
          </div>
        </div>
        <Stat label="SINR median" value={`${f(sm.sinr_eff_db.median)} dB`} />
        <Stat label="Throughput mean" value={`${f(sm.throughput_mbps.mean)} Mbit/s`} />
        <Stat label="BLER" value={`${(100 * sm.bler_achieved).toFixed(1)}%`} tone={sm.bler_achieved > 1.5 * target ? BAD : GOOD} />
        <Stat label="BER decoded" value={ber(sm.ber_coded)} />
        <Stat label="No signal path" value={`${(100 * sm.no_path_share).toFixed(0)}%`} tone={sm.no_path_share > 0 ? BAD : undefined} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(max(420px, calc(50% - 8px)), 1fr))', gap: 14 }}>
        <SeriesChart title="Effective SINR (dB)" note="" unit=" dB" digits={1} ticks={sinrTicks} {...chart}
          series={[{ name: 'effective SINR', ys: s.sinr_eff_db, color, area: true }]} />
        <SeriesChart title="Spectral efficiency (bit/s/Hz)" note="" unit="" digits={2} ticks={seTicks} {...chart}
          series={[{ name: 'link adaptation', ys: s.se, color }, { name: 'Shannon limit', ys: s.shannon, color: '#5C6B73', dash: true }]} />
        <SeriesChart title="Achieved BLER" note="" unit="" digits={3} ticks={blerTicks} {...chart}
          series={[{ name: 'achieved BLER', ys: s.tbler_achieved, color, dots: true }]} ref_={{ y: target, label: `target ${(100 * target).toFixed(0)}%` }} />
        <SeriesChart title="Throughput (Mbit/s)" note="" unit=" Mbit/s" digits={1} ticks={thrTicks} {...chart}
          series={[{ name: 'delivered', ys: s.throughput_mbps, color, bars: true }]} />
      </div>
    </div>
  )
}

const TH: React.CSSProperties = { textAlign: 'left', padding: '7px 10px', color: T.mut, fontWeight: 750, fontSize: 11, background: 'rgba(255,255,255,.5)', borderBottom: '1px solid ' + T.bd, whiteSpace: 'nowrap' }
const TD: React.CSSProperties = { padding: '7px 10px', borderBottom: '1px solid ' + T.bd, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
const NUM: React.CSSProperties = { textAlign: 'right' }

export function CommUeTable({ r }: { r: CommResult }) {
  const heads: [string, boolean][] = [['UE', false], ['Path', false], ['Serving gNB', false], ['SINR median', true], ['SINR 10%', true],
    ['Throughput mean', true], ['Throughput 10%', true], ['BLER', true], ['BER decoded', true], ['BER raw', true], ['No path', true]]
  return (
    <div style={{ overflowX: 'auto', border: '1px solid rgba(226,233,234,.8)', borderRadius: 10, background: 'rgba(255,255,255,.35)' }}>
      <table data-comm-table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontWeight: 650, color: T.ink }}>
        <thead><tr>{heads.map(([h, num]) => <th key={h} style={{ ...TH, ...(num ? NUM : {}) }}>{h}</th>)}</tr></thead>
        <tbody>{r.ues.map((u, k) => (
          <tr key={u.name}>
            <td style={{ ...TD, fontWeight: 800 }}><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: UE_COLORS[k % UE_COLORS.length], marginRight: 7 }} />{u.name}</td>
            <td style={TD}>{u.route ? `route ${u.route_length_m.toFixed(0)} m` : 'fixed'}</td>
            <td style={TD}>{Array.from(new Set(u.serving)).join(', ')}</td>
            <td style={{ ...TD, ...NUM }}>{f(u.summary.sinr_eff_db.median)} dB</td>
            <td style={{ ...TD, ...NUM }}>{f(u.summary.sinr_eff_db.p10)} dB</td>
            <td style={{ ...TD, ...NUM }}>{f(u.summary.throughput_mbps.mean)} Mbit/s</td>
            <td style={{ ...TD, ...NUM }}>{f(u.summary.throughput_mbps.p10)} Mbit/s</td>
            <td style={{ ...TD, ...NUM, color: u.summary.bler_achieved > 1.5 * r.config.bler_target ? BAD : GOOD }}>{(100 * u.summary.bler_achieved).toFixed(1)}%</td>
            <td style={{ ...TD, ...NUM }}>{ber(u.summary.ber_coded)}</td>
            <td style={{ ...TD, ...NUM }}>{ber(u.summary.ber_uncoded)}</td>
            <td style={{ ...TD, ...NUM }}>{(100 * u.summary.no_path_share).toFixed(0)}%</td>
          </tr>))}</tbody>
      </table>
    </div>
  )
}

export function CommRunsCompare({ runs, current, onOpen }: { runs: CommRunSummary[]; current: string; onOpen: (run: string) => void }) {
  const when = (r: string) => r.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$3/$2 $4:$5:$6')
  const best = Math.max(...runs.map((x) => x.summary?.throughput_mbps_mean ?? -Infinity))
  const heads: [string, boolean][] = [['Run', false], ['Positions', true], ['UE noise figure', true], ['Power', false], ['Antenna turned', false],
    ['SINR median', true], ['Throughput mean', true], ['BLER', true], ['BER decoded', true], ['Runtime', true]]
  return (
    <div style={{ overflowX: 'auto', border: '1px solid rgba(226,233,234,.8)', borderRadius: 10, background: 'rgba(255,255,255,.35)' }}>
      <table data-comm-runs style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontWeight: 650, color: T.ink }}>
        <thead><tr>{heads.map(([h, num]) => <th key={h} style={{ ...TH, ...(num ? NUM : {}) }}>{h}</th>)}</tr></thead>
        <tbody>{runs.map((x) => {
          const on = x.run === current
          return (
            <tr key={x.run} data-comm-run={x.run} onClick={() => onOpen(x.run)} title="Open this run"
              style={{ cursor: 'pointer', background: on ? '#FDF1DC' : 'transparent' }}>
              <td style={{ ...TD, fontWeight: 800, boxShadow: on ? 'inset 3px 0 0 #E09A1F' : undefined }}>{when(x.run)}{on && <span style={{ marginLeft: 8, fontSize: 10.5, color: '#9A5B00' }}>shown</span>}</td>
              <td style={{ ...TD, ...NUM }}>{x.inputs?.steps ?? '—'}</td>
              <td style={{ ...TD, ...NUM }}>{x.inputs?.noise_figure_db != null ? `${x.inputs.noise_figure_db} dB` : '—'}</td>
              <td style={TD}>{x.inputs?.tx_power === '3gpp' ? 'TR 38.901' : x.inputs?.tx_power === 'ran' ? 'gNB SSB' : x.inputs?.tx_power ?? '—'}</td>
              <td style={TD}>{x.inputs?.azimuth_deg && Object.keys(x.inputs.azimuth_deg).length ? Object.entries(x.inputs.azimuth_deg).map(([k, v]) => `${k} ${v}°`).join(', ') : '—'}</td>
              <td style={{ ...TD, ...NUM }}>{f(x.summary?.sinr_eff_db_median)} dB</td>
              <td style={{ ...TD, ...NUM, fontWeight: x.summary?.throughput_mbps_mean === best && runs.length > 1 ? 850 : 650 }}>{f(x.summary?.throughput_mbps_mean)} Mbit/s</td>
              <td style={{ ...TD, ...NUM }}>{x.summary ? `${(100 * x.summary.bler_achieved).toFixed(1)}%` : '—'}</td>
              <td style={{ ...TD, ...NUM }}>{ber(x.summary?.ber_coded)}</td>
              <td style={{ ...TD, ...NUM }}>{f(x.runtime_s, 0)} s</td>
            </tr>)
        })}</tbody>
      </table>
    </div>
  )
}
