// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * The wall-roughness (scattering) study: the same sensing run repeated at wall scattering S = 0 ... 0.5, to show how
 * much the answer depends on that one modelling assumption. Per sensing pair: a one-line verdict, a table (clutter
 * power, its diffuse share, false alarms, frames detected per target) and three small charts against S.
 */
import { T } from './panelKit'
import { Enlargeable } from './surface3d'
import type { SenseSensitivity } from '../lib/mapApi'

const INK = '#14232B', BLUE = '#2a78d6'
const COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#7c3aed', '#be185d']
const f = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d))

type MiniProps = Parameters<typeof MiniChartBody>[0]
/** A small chart that opens large on a double-click. */
function MiniChart(p: MiniProps) {
  return <Enlargeable title={p.title} sub={p.note} aspect={1.9}>{(big) => <MiniChartBody {...p} big={big} />}</Enlargeable>
}

/** A small chart against S: points joined by a line, round y ticks, the S values as x ticks. */
function MiniChartBody({ title, note, xs, series, ticks, fmt, big = false }: {
  title: string; note: string; xs: number[]; ticks: number[]; fmt: (v: number) => string
  big?: boolean
  series: { name: string; ys: (number | null)[]; color: string }[]
}) {
  const W = big ? 860 : 320, H = big ? 400 : 170, L = 44, R = 12, Tp = 10, B = 26
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = ticks[0], y1 = ticks[ticks.length - 1]
  const sx = (x: number) => L + (x1 > x0 ? (x - x0) / (x1 - x0) : 0.5) * (W - L - R)
  const sy = (v: number) => Tp + (1 - (v - y0) / (y1 - y0 || 1)) * (H - Tp - B)
  return (
    <div style={{ background: 'rgba(255,255,255,.72)', border: '1px solid rgba(226,233,234,.95)', borderRadius: 10, padding: '10px 12px 6px', minWidth: 0 }}>
      <div style={{ fontSize: 12.5, fontWeight: 850, color: INK }}>{title}</div>
      <div style={{ fontSize: 10.5, fontWeight: 600, color: T.mut, marginBottom: 2 }}>{note}</div>
      {series.length > 1 && (
        <div style={{ display: 'flex', gap: 10, fontSize: 10.5, fontWeight: 650, color: T.mut, flexWrap: 'wrap' }}>
          {series.map((s) => <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 12, height: 0, borderTop: `2px solid ${s.color}` }} />{s.name}</span>)}
        </div>)}
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke="#EEF3F4" />
            <text x={L - 6} y={sy(t) + 3.5} fontSize="10.5" fontWeight="650" fill={T.mut} textAnchor="end">{fmt(t)}</text>
          </g>
        ))}
        {xs.map((x) => <text key={x} x={sx(x)} y={H - 8} fontSize="10.5" fontWeight="650" fill={T.mut} textAnchor="middle">{x}</text>)}
        {series.map((s) => {
          const pts = xs.map((x, i) => (s.ys[i] == null ? null : [sx(x), sy(s.ys[i] as number)])).filter(Boolean) as number[][]
          return (
            <g key={s.name}>
              <polyline fill="none" stroke={s.color} strokeWidth={2} points={pts.map((p) => p.join(',')).join(' ')} />
              {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={4} fill={s.color} stroke="#fff" strokeWidth={1.5} />)}
            </g>
          )
        })}
      </svg>
      <div style={{ textAlign: 'center', fontSize: 10.5, fontWeight: 650, color: T.mut }}>wall scattering S</div>
    </div>
  )
}

export function ScatterStudy({ sens }: { sens: SenseSensitivity }) {
  const xs = sens.rows.map((r) => r.scattering)
  const req = sens.request ?? {}
  const th: React.CSSProperties = { textAlign: 'right', padding: '6px 10px', color: T.mut, fontWeight: 750, fontSize: 10.5, background: 'rgba(238,243,244,.7)', whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { textAlign: 'right', padding: '6px 10px', borderTop: '1px solid ' + T.bd, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
  return (
    <div data-scatter-study style={{ display: 'grid', gap: 14 }}>
      <div style={{ fontSize: 11, fontWeight: 650, color: T.mut }}>
        Studied {new Date(sens.at * 1000).toLocaleString()}
        {req.frames ? ` · ${req.frames} frames per S` : ''}{req.panel ? ` · ${req.panel === 'own' ? "the gNB's own antenna" : `panel ${req.panel}`}` : ''}{req.pfa ? ` · false-alarm rate ${req.pfa}` : ''}
        {sens.request?.scene_scattering != null ? ` · the scene itself uses S = ${sens.request.scene_scattering}` : ''}
      </div>
      {sens.rows[0].pairs.map((p0, pi) => {
        const at = (r: SenseSensitivity['rows'][number]) => r.pairs[pi]
        const clutter = sens.rows.map((r) => at(r)?.clutter?.power_dbm_per_re ?? null)
        const fa = sens.rows.map((r) => at(r)?.false_alarms_per_frame ?? null)
        const rates = p0.targets.map((t, ti) => sens.rows.map((r) => {
          const q = at(r)?.targets[ti]
          return q && q.frames ? q.detected / q.frames : null
        }))
        // The verdict: how much the clutter grew, and whether detection or false alarms followed it.
        const cl = clutter.filter((v): v is number => v != null)
        const rise = cl.length > 1 ? cl[cl.length - 1] - cl[0] : null
        const spread = (ys: (number | null)[]) => { const v = ys.filter((y): y is number => y != null); return v.length ? Math.max(...v) - Math.min(...v) : 0 }
        // Detection "moves" when a target's frame count differs by more than one frame across S.
        const detMoves = p0.targets.some((_, ti) => spread(sens.rows.map((r) => at(r)?.targets[ti]?.detected ?? null)) > 1)
        const faMoves = spread(fa) > 0.1
        const steady = !detMoves && !faMoves
        const lo = cl.length ? Math.floor(Math.min(...cl) / 5) * 5 : -110
        const hi = cl.length ? Math.max(Math.ceil(Math.max(...cl) / 5) * 5, lo + 5) : -90
        const clT: number[] = []
        for (let v = lo; v <= hi + 1e-9; v += (hi - lo) / 5 > 2 ? 5 : 2.5) clT.push(v)
        const faMax = Math.max(1, ...fa.filter((v): v is number => v != null))
        const faT = faMax <= 1 ? [0, 0.25, 0.5, 0.75, 1] : [0, faMax / 4, faMax / 2, (3 * faMax) / 4, faMax].map((v) => +v.toFixed(1))
        return (
          <div key={p0.pair} data-scatter-pair={p0.pair} style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 850, color: INK }}>{p0.mode === 'monostatic' ? `${p0.pair} listening to its own echo` : p0.pair}</div>
            <div data-scatter-verdict style={{ borderRadius: 10, padding: '9px 12px', fontSize: 12.5, fontWeight: 650, lineHeight: 1.5,
                                               background: steady ? 'rgba(227,244,236,.85)' : 'rgba(253,241,220,.9)', color: steady ? '#0B4F3A' : '#7A4A00',
                                               border: '1px solid ' + (steady ? '#BFE3CF' : '#F1D7A6') }}>
              <b>{steady ? 'Not sensitive to wall roughness.' : 'Sensitive to wall roughness.'}</b>{' '}
              {rise != null && `Rougher walls raised the clutter by ${f(rise)} dB (S ${xs[0]} → ${xs[xs.length - 1]}), `}
              {steady
                ? `yet detections (${p0.targets.map((t) => `${t.target} ${t.detected}/${t.frames}`).join(', ')}) and false alarms (${f(fa[0], 2)} per frame) stayed the same: the clutter is removed before detection, so the result does not hang on this assumption.`
                : `and ${detMoves ? 'detections' : ''}${detMoves && faMoves ? ' and ' : ''}${faMoves ? 'false alarms' : ''} changed with it: the result depends on how rough the walls are assumed to be.`}
            </div>
            <div style={{ overflowX: 'auto', border: '1px solid ' + T.bd, borderRadius: 10, background: 'rgba(255,255,255,.6)' }}>
              <table data-scatter-table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontWeight: 650, color: T.ink }}>
                <thead><tr>
                  <th style={{ ...th, textAlign: 'left' }}>Wall scattering S</th>
                  <th style={th} title="Static clutter power per subcarrier: every static echo except the direct path">Clutter power (dBm)</th>
                  <th style={th} title="Share of that clutter from diffuse (rough-wall) scattering">From diffuse scattering</th>
                  <th style={th}>False alarms per frame</th>
                  {p0.targets.map((t) => <th key={t.target} style={th}>{t.target} detected</th>)}
                </tr></thead>
                <tbody>{sens.rows.map((r) => {
                  const p = at(r)
                  if (!p) return null
                  return (
                    <tr key={r.scattering}>
                      <td style={{ ...td, textAlign: 'left', fontWeight: 800 }}>{r.scattering}{r.scattering === sens.request?.scene_scattering ? <span style={{ color: T.mut, fontWeight: 650 }}> (the scene&apos;s)</span> : null}</td>
                      <td style={td}>{f(p.clutter?.power_dbm_per_re)}</td>
                      <td style={td}>{p.clutter?.diffuse_share == null ? '—' : `${(100 * p.clutter.diffuse_share).toFixed(0)}%`}</td>
                      <td style={td}>{f(p.false_alarms_per_frame, 2)}</td>
                      {p.targets.map((t) => <td key={t.target} style={td}>{t.detected} of {t.frames}</td>)}
                    </tr>
                  )
                })}</tbody>
              </table>
            </div>
            {sens.rows.length > 1 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                <MiniChart title="Clutter power (dBm)" note="echoes from walls and the ground" xs={xs} ticks={clT} fmt={(v) => v.toFixed(0)}
                  series={[{ name: 'clutter', ys: clutter, color: '#5C6B73' }]} />
                <MiniChart title="Detection rate" note="share of frames the target was found" xs={xs} ticks={[0, 0.25, 0.5, 0.75, 1]}
                  fmt={(v) => `${(100 * v).toFixed(0)}%`} series={p0.targets.map((t, ti) => ({ name: t.target, ys: rates[ti], color: COLORS[ti % COLORS.length] }))} />
                <MiniChart title="False alarms per frame" note="detections where there is no target" xs={xs} ticks={faT}
                  fmt={(v) => v.toFixed(v < 10 ? 2 : 0)} series={[{ name: 'false alarms', ys: fa, color: BLUE }]} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
