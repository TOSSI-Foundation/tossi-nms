// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Charts for Live Simulation: one line/dot chart (single axis, gridlines, legend, hover readout) and the
 * live range-Doppler map (dark-to-bright scale fitted to the map, hover readout per cell). */
import { useEffect, useMemo, useRef, useState } from 'react'
import { T } from './panelKit'

/** Ticks at 1 / 2 / 2.5 / 5 x 10^k covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, n = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return [lo]
  const raw = (hi - lo) / Math.max(1, n - 1)
  const p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw
  const out: number[] = []
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10))
  return out
}
const fmtTick = (v: number) => (Math.abs(v) >= 100 || Number.isInteger(v) ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2).replace(/0$/, ''))

export type XYSeries = {
  name: string; color: string; kind: 'line' | 'dots'
  points: [number, number | null][]
  /** Break the line where it jumps by more than this (a folded value wrapping round). */
  breakOver?: number
  /** Dashed, so a series lying exactly on another stays visible. */
  dashed?: boolean
}

/** One quantity against time, one axis. */
export function XYChart({ title, series, unit, yDomain, minSpan = 1, band, xLabel = 's into the run', digits = 1, height = 190 }: {
  title: string; series: XYSeries[]; unit: string
  /** Fixed y range (MCS 0-28, velocity across the fold); otherwise fitted to the data with minSpan at least. */
  yDomain?: [number, number]; minSpan?: number
  /** A shaded y band, e.g. beyond what the stack can see. */
  band?: { from: number; to: number; label: string }
  xLabel?: string; digits?: number; height?: number
}) {
  const box = useRef<HTMLDivElement | null>(null)
  const [W, setW] = useState(560)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(280, Math.round(el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const H = height, L = 46, R = 12, TP = 12, B = 36
  const [hx, setHx] = useState<number | null>(null)
  const all = series.flatMap((s) => s.points.filter((p): p is [number, number] => p[1] != null && Number.isFinite(p[1])))
  const last = series.map((s) => {
    const q = [...s.points].reverse().find((p) => p[1] != null)
    return q ? q[1] : null
  })
  const head = (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: '2px 8px', marginBottom: 2, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 12.5, fontWeight: 800, color: T.ink }}>{title}</span>
      <span style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '2px 10px', fontSize: 11, fontWeight: 650, color: T.mut }}>
        {series.map((s, i) => (
          <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
            {s.kind === 'line'
              ? <span style={{ width: 14, height: 0, borderTop: `2px ${s.dashed ? 'dashed' : 'solid'} ${s.color}`, display: 'inline-block' }} />
              : <span style={{ width: 7, height: 7, borderRadius: 4, background: s.color, display: 'inline-block' }} />}
            {s.name}{last[i] != null && <b style={{ color: T.ink, fontVariantNumeric: 'tabular-nums' }}>&nbsp;{(last[i] as number).toFixed(digits)}{unit ? ` ${unit}` : ''}</b>}
          </span>
        ))}
      </span>
    </div>
  )
  if (all.length < 2) return <div ref={box}>{head}<div style={{ fontSize: 12, color: T.mut, padding: '18px 0' }}>Waiting for data…</div></div>
  const xs = all.map((p) => p[0])
  const x0 = Math.min(...xs), x1 = Math.max(...xs)
  let lo: number, hi: number
  if (yDomain) [lo, hi] = yDomain
  else {
    lo = Math.min(...all.map((p) => p[1])); hi = Math.max(...all.map((p) => p[1]))
    if (hi - lo < minSpan) { const c = (hi + lo) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2 }
    const pad = (hi - lo) * 0.08
    lo -= pad; hi += pad
  }
  const yt = niceTicks(lo, hi, 5).filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9)
  const xt = niceTicks(x0, x1, 6).filter((v) => v >= x0 - 1e-9 && v <= x1 + 1e-9)
  const X = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R)
  const Y = (y: number) => TP + (1 - (y - lo) / (hi - lo || 1)) * (H - TP - B)
  const clampY = (y: number) => Math.min(Math.max(y, lo), hi)
  const lineD = (s: XYSeries) => {
    let d = '', prev: [number, number] | null = null
    for (const [x, y] of s.points) {
      if (y == null || !Number.isFinite(y)) { prev = null; continue }
      const brk = !prev || (s.breakOver != null && Math.abs(y - prev[1]) > s.breakOver)
      d += `${brk ? 'M' : 'L'}${X(x).toFixed(1)},${Y(clampY(y)).toFixed(1)}`
      prev = [x, y]
    }
    return d
  }
  // hover: the nearest sample of each series to the pointer's time
  const near = hx == null ? null : series.map((s) => {
    let best: [number, number] | null = null
    for (const p of s.points) if (p[1] != null && (!best || Math.abs(p[0] - hx) < Math.abs(best[0] - hx))) best = p as [number, number]
    return best && Math.abs(best[0] - hx) <= (x1 - x0) / 40 + 1e-9 ? best : null
  })
  return (
    <div ref={box} style={{ position: 'relative' }}>
      {head}
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block', touchAction: 'none' }} role="img" aria-label={title}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const px = ((e.clientX - r.left) / r.width) * W
          setHx(px < L || px > W - R ? null : x0 + ((px - L) / (W - L - R)) * (x1 - x0))
        }} onMouseLeave={() => setHx(null)}>
        {band && band.to > lo && band.from < hi && (
          <g>
            <rect x={L} width={W - L - R} y={Y(Math.min(band.to, hi))} height={Math.max(0, Y(Math.max(band.from, lo)) - Y(Math.min(band.to, hi)))}
              fill="#F6E7C8" opacity={0.55} />
            <text x={W - R - 4} y={Y(Math.min(band.to, hi)) + 12} fontSize="10" textAnchor="end" fill="#8A5B0B" fontWeight={700}>{band.label}</text>
          </g>
        )}
        {yt.map((v) => <g key={'y' + v}>
          <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="#E4EBED" />
          <text x={L - 6} y={Y(v) + 4} fontSize="11" textAnchor="end" fill={T.mut}>{fmtTick(v)}</text></g>)}
        {xt.map((v) => <g key={'x' + v}>
          <line x1={X(v)} x2={X(v)} y1={H - B} y2={H - B + 4} stroke="#B8C6CB" />
          <text x={X(v)} y={H - B + 16} fontSize="11" textAnchor="middle" fill={T.mut}>{fmtTick(v)}</text></g>)}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="#B8C6CB" />
        <text x={(L + W - R) / 2} y={H - 2} fontSize="11" textAnchor="middle" fill={T.mut}>{xLabel}</text>
        {unit && <text x={4} y={TP - 2} fontSize="11" fill={T.mut} dominantBaseline="hanging">{unit}</text>}
        {series.map((s) => s.kind === 'line'
          ? <path key={s.name} d={lineD(s)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
              strokeDasharray={s.dashed ? '6 4' : undefined} />
          : <g key={s.name}>{s.points.filter((p) => p[1] != null).map((p, i) =>
              <circle key={i} cx={X(p[0])} cy={Y(clampY(p[1] as number))} r={3} fill={s.color} stroke="#fff" strokeWidth={1} />)}</g>)}
        {hx != null && <line x1={X(hx)} x2={X(hx)} y1={TP} y2={H - B} stroke="#5B6E77" strokeDasharray="3 3" />}
        {near && near.map((p, i) => p && <circle key={'h' + i} cx={X(p[0])} cy={Y(clampY(p[1]))} r={4.5} fill="none" stroke={series[i].color} strokeWidth={2} />)}
      </svg>
      {hx != null && near && near.some(Boolean) && (
        <div style={{ position: 'absolute', top: 22, left: `${Math.min(70, Math.max(8, ((X(hx) / W) * 100) + 2))}%`, pointerEvents: 'none',
                      background: 'rgba(20,35,43,.92)', color: '#fff', borderRadius: 8, padding: '5px 8px', fontSize: 11, fontWeight: 650,
                      fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', zIndex: 2 }}>
          <div style={{ opacity: .75 }}>{fmtTick(hx)} {xLabel}</div>
          {near.map((p, i) => p && <div key={i}><span style={{ color: series[i].color }}>●</span> {series[i].name}: {p[1].toFixed(digits)}{unit ? ` ${unit}` : ''}</div>)}
        </div>
      )}
    </div>
  )
}

// dark navy -> blue -> teal -> green -> yellow: low values recede, echoes stand out
const RAMP: [number, [number, number, number]][] = [[0, [11, 28, 44]], [0.25, [29, 78, 137]], [0.5, [17, 153, 142]], [0.75, [155, 215, 112]], [1, [253, 231, 76]]]
function ramp(x: number): [number, number, number] {
  const v = Math.min(1, Math.max(0, x))
  for (let i = 1; i < RAMP.length; i++) {
    if (v <= RAMP[i][0]) {
      const [a, ca] = RAMP[i - 1], [b, cb] = RAMP[i]
      const u = (v - a) / (b - a)
      return [0, 1, 2].map((k) => ca[k] + u * (cb[k] - ca[k])) as [number, number, number]
    }
  }
  return RAMP[RAMP.length - 1][1]
}
export const RAMP_CSS = `linear-gradient(90deg, ${RAMP.map(([x, c]) => `rgb(${c.join(',')}) ${x * 100}%`).join(',')})`

export type RDFrame = {
  map: { db: number[][]; ranges_m: number[]; velocities_mps: number[]; noise_ceiling_db: number }
  tracks: { id: number; range_m: number; velocity_mps: number; snr_db: number }[]
  detections?: { range_m: number; velocity_mps: number; snr_db: number }[]
  radar: { v_unamb_mps: number; min_range_m: number; unfold: boolean }
  score: { truth_range_m: number | null; truth_velocity_folded_mps: number | null }
}

/** The live range-Doppler map: velocity across, range up, dB over the noise; tracks (white) and the truth (magenta). */
export function RangeDopplerMap({ frame, compact = false, truthColor = '#d946ef' }: { frame: RDFrame; compact?: boolean; truthColor?: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const { db, ranges_m: rs, velocities_mps: vs, noise_ceiling_db: ceil } = frame.map
  const W = compact ? 380 : 640, H = compact ? 250 : 430
  const L = compact ? 40 : 52, B = compact ? 30 : 40, R = 10, TP = 10
  const pw = W - L - R, ph = H - TP - B
  const vMin = vs[0], vMax = vs[vs.length - 1], rMax = rs[rs.length - 1]
  // the scale: from the noise ceiling (dark: only what clears the noise lights up) to the strongest cell, at least 15 dB
  const { lo, hi } = useMemo(() => {
    let mx = -Infinity
    for (const col of db) for (const x of col) if (x > mx) mx = x
    return { lo: ceil, hi: Math.max(ceil + 15, Math.ceil(mx)) }
  }, [db, ceil])
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const nV = db.length, nR = db[0]?.length ?? 0
    c.width = nV; c.height = nR
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(nV, nR)
    for (let r = 0; r < nR; r++) for (let v = 0; v < nV; v++) {
      const [cr, cg, cb] = ramp((db[v][r] - lo) / (hi - lo))
      const k = ((nR - 1 - r) * nV + v) * 4
      img.data[k] = cr; img.data[k + 1] = cg; img.data[k + 2] = cb; img.data[k + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
  }, [db, lo, hi])
  const X = (v: number) => L + ((v - vMin) / (vMax - vMin || 1)) * pw
  const Y = (r: number) => TP + (1 - r / (rMax || 1)) * ph
  const [hover, setHover] = useState<{ v: number; r: number; db: number; px: number; py: number } | null>(null)
  const fs = compact ? 10 : 11
  const vt = niceTicks(vMin, vMax, compact ? 3 : 5).filter((v) => v >= vMin - 1e-9 && v <= vMax + 1e-9)
  const rt = niceTicks(0, rMax, compact ? 4 : 6).filter((r) => r <= rMax + 1e-9)
  const tr = frame.score
  return (
    <div style={{ position: 'relative', width: '100%', maxWidth: W }} data-live-map={compact ? 'compact' : 'full'}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }} role="img" aria-label="Live range-Doppler map"
        onMouseMove={(e) => {
          const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const sx = ((e.clientX - b.left) / b.width) * W, sy = ((e.clientY - b.top) / b.height) * H
          if (sx < L || sx > L + pw || sy < TP || sy > TP + ph) { setHover(null); return }
          const iv = Math.min(db.length - 1, Math.max(0, Math.round(((sx - L) / pw) * (db.length - 1))))
          const ir = Math.min(rs.length - 1, Math.max(0, Math.round((1 - (sy - TP) / ph) * (rs.length - 1))))
          setHover({ v: vs[iv], r: rs[ir], db: db[iv][ir] - ceil, px: (sx / W) * 100, py: (sy / H) * 100 })
        }} onMouseLeave={() => setHover(null)}>
        <foreignObject x={L} y={TP} width={pw} height={ph}>
          <canvas ref={ref} style={{ width: '100%', height: '100%', imageRendering: 'pixelated', display: 'block' }} />
        </foreignObject>
        {/* gridlines over the map, faint */}
        {vt.map((v) => <line key={'gv' + v} x1={X(v)} x2={X(v)} y1={TP} y2={TP + ph} stroke="rgba(255,255,255,.12)" />)}
        {rt.map((r) => <line key={'gr' + r} x1={L} x2={L + pw} y1={Y(r)} y2={Y(r)} stroke="rgba(255,255,255,.12)" />)}
        {/* the direct-path zone the receiver blanks */}
        {frame.radar.min_range_m > 0 && <rect x={L} y={Y(frame.radar.min_range_m)} width={pw} height={TP + ph - Y(frame.radar.min_range_m)} fill="rgba(255,255,255,.18)" />}
        <rect x={L} y={TP} width={pw} height={ph} fill="none" stroke="#9FB1B8" />
        {vt.map((v) => <g key={'v' + v}><line x1={X(v)} x2={X(v)} y1={TP + ph} y2={TP + ph + 4} stroke="#8A9BA3" />
          <text x={X(v)} y={TP + ph + 15} fontSize={fs} textAnchor="middle" fill={T.mut}>{fmtTick(v)}</text></g>)}
        {rt.map((r) => <g key={'r' + r}><line x1={L - 4} x2={L} y1={Y(r)} y2={Y(r)} stroke="#8A9BA3" />
          <text x={L - 6} y={Y(r) + 3.5} fontSize={fs} textAnchor="end" fill={T.mut}>{fmtTick(r)}</text></g>)}
        <text x={L + pw / 2} y={H - 4} fontSize={fs} textAnchor="middle" fill={T.ink} fontWeight={700}>
          Velocity, m/s{frame.radar.unfold ? '' : ` (folded into ±${frame.radar.v_unamb_mps.toFixed(2)})`}</text>
        <text x={12} y={TP + ph / 2} fontSize={fs} textAnchor="middle" fill={T.ink} fontWeight={700}
          transform={`rotate(-90 12 ${TP + ph / 2})`}>Range, m</text>
        {/* the truth: a magenta cross in a ring, its label on the side away from the tracks */}
        {tr.truth_range_m != null && tr.truth_velocity_folded_mps != null && tr.truth_range_m <= rMax && (() => {
          const x = X(tr.truth_velocity_folded_mps), y = Y(tr.truth_range_m)
          const left = x > L + pw * 0.6
          return (
            <g>
              <circle cx={x} cy={y} r={compact ? 6 : 8} fill="none" stroke={truthColor} strokeWidth={2} />
              <path d={`M${x - 4},${y} h8 M${x},${y - 4} v8`} stroke={truthColor} strokeWidth={2} />
              {!compact && <text x={left ? x - 12 : x + 12} y={y - 10} fontSize={fs} fontWeight={800} fill={truthColor} textAnchor={left ? 'end' : 'start'}
                style={{ paintOrder: 'stroke', stroke: '#0B1C2C', strokeWidth: 3 }}>truth</text>}
            </g>
          )
        })()}
        {/* every detection this map (a confirmed track is ringed as well): a small white diamond */}
        {(frame.detections ?? []).filter((d) => d.range_m <= rMax).map((d, i) => {
          const x = X(d.velocity_mps), y = Y(d.range_m), k = compact ? 4 : 5
          return <path key={'d' + i} d={`M${x},${y - k} L${x + k},${y} L${x},${y + k} L${x - k},${y} Z`} fill="none" stroke="#fff" strokeWidth={1.5} />
        })}
        {frame.tracks.map((t) => (
          <g key={t.id}>
            <circle cx={X(t.velocity_mps)} cy={Y(t.range_m)} r={compact ? 6 : 9} fill="none" stroke="#fff" strokeWidth={2} />
            {!compact && <text x={X(t.velocity_mps) + 12} y={Y(t.range_m) + 16} fontSize={fs} fontWeight={800} fill="#fff"
              style={{ paintOrder: 'stroke', stroke: '#0B1C2C', strokeWidth: 3 }}>#{t.id} · {t.range_m.toFixed(0)} m</text>}
          </g>
        ))}
        {hover && <g pointerEvents="none">
          <line x1={L} x2={L + pw} y1={Y(hover.r)} y2={Y(hover.r)} stroke="rgba(255,255,255,.45)" strokeDasharray="3 3" />
          <line x1={X(hover.v)} x2={X(hover.v)} y1={TP} y2={TP + ph} stroke="rgba(255,255,255,.45)" strokeDasharray="3 3" />
        </g>}
      </svg>
      {hover && (
        <div style={{ position: 'absolute', left: `${Math.min(hover.px + 2, 66)}%`, top: `${Math.max(hover.py - 14, 2)}%`, pointerEvents: 'none',
                      background: 'rgba(20,35,43,.92)', color: '#fff', borderRadius: 8, padding: '5px 8px', fontSize: 11, fontWeight: 650,
                      fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {hover.r.toFixed(1)} m · {hover.v >= 0 ? '+' : ''}{hover.v.toFixed(2)} m/s · {hover.db.toFixed(1)} dB over the noise
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: compact ? 10.5 : 11, color: T.mut, fontWeight: 650, marginTop: 4, flexWrap: 'wrap' }}>
        <span>{(lo - ceil).toFixed(0)} dB</span>
        <span style={{ flex: compact ? '0 0 80px' : '0 0 150px', height: 8, borderRadius: 4, background: RAMP_CSS }} />
        <span>{(hi - ceil).toFixed(0)} dB over the noise</span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 10 }}>
          <span><span style={{ display: 'inline-block', width: 8, height: 8, border: '1.5px solid #5B6E77', transform: 'rotate(45deg)', verticalAlign: 'middle' }} /> detection</span>
          <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, border: '2px solid #5B6E77', verticalAlign: 'middle' }} /> track</span>
          <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, border: `2px solid ${truthColor}`, verticalAlign: 'middle' }} /> truth</span>
        </span>
      </div>
    </div>
  )
}
