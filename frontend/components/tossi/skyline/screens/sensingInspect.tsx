// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Seeing the physics of a sensing run: the range-Doppler map drawn from the run's own numbers (not a
 * picture of them), each target's SNR budget, what made its echo, and the angle spectrum at a
 * detection. Colours: one-hue blue ramp for magnitude (dataviz sequential), blue/red for the budget's
 * gains and losses (diverging), the categorical order for kinds of echo path.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { T } from './panelKit'
import { Surface3D, Viewer3D, Enlargeable, type Marker3D, type View3D } from './surface3d'
import type { SenseRd, SenseBudget, SenseEcho, SenseAngle, SenseTruth, SenseDetection, SenseRunSummary, SenseSweep } from '../lib/mapApi'

// Sequential ramp (light = low, dark = high) and the diverging poles.
const RAMP = ['#cde2fb', '#b7d3f6', '#9ec5f4', '#86b6ef', '#6da7ec', '#5598e7', '#3987e5', '#2a78d6', '#256abf',
              '#1c5cab', '#184f95', '#104281', '#0d366b']
const GAIN = '#2a78d6'
const LOSS = '#e34948'
const SURFACE = '#fcfcfb'
const TRUTH = '#e34948'
const PICK = '#eda100'
// Kinds of echo path, in the categorical palette's fixed order.
const KIND_ORDER = ['line of sight', 'reflection', 'diffraction', 'diffuse'] as const
const KIND_COLOR: Record<string, string> = { 'line of sight': '#2a78d6', reflection: '#eb6834', diffraction: '#1baf7a', diffuse: '#eda100' }

function hexRgb(h: string): [number, number, number] {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}
const RAMP_RGB = RAMP.map(hexRgb)
/** 0..1 -> the ramp, interpolated. */
export function rampAt(x: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, x)) * (RAMP_RGB.length - 1)
  const i = Math.min(RAMP_RGB.length - 2, Math.floor(t))
  const f = t - i
  const a = RAMP_RGB[i], b = RAMP_RGB[i + 1]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}

/** encode_rd_map's map back: dB over the noise of one cell, [doppler][range] flattened. */
export function decodeRd(rd: SenseRd, name: string, mask = false): Float32Array | Uint8Array {
  const src = (mask ? rd.masks : rd.maps)[name]
  const bin = atob(src)
  const n = bin.length
  if (mask) {
    const m = new Uint8Array(n)
    for (let i = 0; i < n; i++) m[i] = bin.charCodeAt(i)
    return m
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = rd.db_lo + bin.charCodeAt(i) * rd.db_step
  return out
}

type View = { r0: number; r1: number; v0: number; v1: number }
const NO_MARKS: Marker3D[] = []

export function RdPlot({ rd, truths, dets, mono, selected, onSelect, r4, sweep, nested = false, maxH }: {
  rd: SenseRd; truths: SenseTruth[]; dets: SenseDetection[]; mono: boolean
  selected: string | null; onSelect: (name: string | null) => void; r4: boolean; sweep?: SenseSweep | null; nested?: boolean; maxH?: number
}) {
  const [big2, setBig2] = useState(false)
  const [layer, setLayer] = useState<'mti' | 'raw'>('mti')
  const [showMask, setShowMask] = useState(true)
  // With a sweep the threshold slider re-runs the detection: a false-alarm rate on the run's grid, applied to every
  // candidate's CFAR statistic (all frames counted; frame 1 drawn). Older results: a fixed level to explore with.
  const cfarMode = !!(sweep && sweep.frame1 && rd.maps.cfar_ratio)
  const runIdx = useMemo(() => (sweep ? sweep.pfa.reduce((b, q, k) => (Math.abs(Math.log10(q / sweep.run_pfa)) < Math.abs(Math.log10(sweep.pfa[b] / sweep.run_pfa)) ? k : b), 0) : 0), [sweep])
  const [si, setSi] = useState(runIdx)
  useEffect(() => setSi(runIdx), [runIdx])
  const ratio = useMemo(() => (cfarMode ? decodeRd(rd, 'cfar_ratio') as Float32Array : null), [rd, cfarMode])
  const alphaDb = cfarMode ? sweep!.alpha_db[si] : 0
  // A threshold to explore with: a fixed level over the mean noise of one cell, on the plotted (pooled) map.
  // It starts at the run's CFAR factor, the level the run's own threshold sits at over its background.
  const [thr, setThr] = useState<number>(rd.threshold_over_noise_db)
  useEffect(() => setThr(rd.threshold_over_noise_db), [rd])
  const [hideBelow, setHideBelow] = useState(false)
  const [dim] = useState<'2d' | '3d'>('2d')   // 2D only (user 2026-11-05: no 3D option on 2D charts)
  const [big, setBig] = useState(false)
  const [v3, setV3] = useState<View3D>('3d')
  const [plane3, setPlane3] = useState(true)
  const [marks3On, setMarks3On] = useState(true)
  const [exag, setExag] = useState(1)
  const [showPeaks, setShowPeaks] = useState(true)
  const fdk = rd.doppler_hz_per_mps
  const full: View = useMemo(() => ({ r0: 0, r1: rd.range_max, v0: -rd.v_max, v1: rd.v_max }), [rd])
  const [view, setView] = useState<View>(full)
  useEffect(() => setView(full), [full])
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const wrap = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ x: number; y: number; v: View } | null>(null)
  const [W, setW] = useState(560)
  useEffect(() => {
    const el = wrap.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setW(Math.max(320, Math.round(el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // In the large viewer the height is capped to what the screen has, so the whole map shows without scrolling.
  const H = Math.round(Math.min(W * 0.58, maxH ?? Infinity)), PL = 46, PB = 34, PT = 8, PR = 10
  const pw = W - PL - PR, ph = H - PT - PB
  const data = useMemo(() => ({ mti: decodeRd(rd, 'mti') as Float32Array, raw: decodeRd(rd, 'raw') as Float32Array,
                                mask: rd.masks.detected ? decodeRd(rd, 'detected', true) as Uint8Array : null }), [rd])
  const [nd, nr] = rd.shape
  const dr = nr > 1 ? rd.range_m[1] - rd.range_m[0] : 1
  const dv = nd > 1 ? rd.velocity_mps[1] - rd.velocity_mps[0] : 1
  const sx = (r: number) => PL + (r - view.r0) / (view.r1 - view.r0) * pw
  const sy = (v: number) => PT + (1 - (v - view.v0) / (view.v1 - view.v0)) * ph
  const ix = (x: number) => view.r0 + (x - PL) / pw * (view.r1 - view.r0)
  const iy = (y: number) => view.v0 + (1 - (y - PT) / ph) * (view.v1 - view.v0)
  const cellDb = (i: number, j: number) => {
    let v = data[layer][i * nr + j]
    if (r4) v += 40 * Math.log10(Math.max(rd.range_m[j], 1) / 100)
    return v
  }
  const vmax = useMemo(() => {
    let m = 0
    for (let i = 0; i < nd; i++) for (let j = 0; j < nr; j++) m = Math.max(m, cellDb(i, j))
    return Math.max(m, 10)
  }, [data, layer, r4]) // eslint-disable-line react-hooks/exhaustive-deps

  // The strongest peaks above the threshold: local maxima (8 neighbours) of the uncompensated map, strongest
  // first; each set beside the nearest true target within two plotted cells in range and in speed.
  const peaks = useMemo((): { all: number; top: { r: number; v: number; db: number; truth: SenseTruth | null; label: string | null }[] } => {
    if (cfarMode) {
      const list = sweep!.frame1![si] ?? []
      return { all: list.length, top: list.slice(0, 5).map((d) => ({
        r: d.range_m, v: d.velocity_mps, db: d.snr_db,
        truth: d.target ? truths.find((t) => t.target === d.target) ?? null : null,
        label: d.target ? `= ${d.target}` : d.mover ? 'a background mover' : 'false alarm' })) }
    }
    const m = data[layer]
    const out: { i: number; j: number; db: number }[] = []
    for (let i = 0; i < nd; i++) for (let j = 0; j < nr; j++) {
      const v = m[i * nr + j]
      if (v < thr) continue
      let top = true
      for (let a = -1; a <= 1 && top; a++) for (let b = -1; b <= 1; b++) {
        if (!a && !b) continue
        const ii = i + a, jj = j + b
        if (ii < 0 || ii >= nd || jj < 0 || jj >= nr) continue
        const w = m[ii * nr + jj]
        if (w > v || (w === v && (a > 0 || (a === 0 && b > 0)))) { top = false; break }
      }
      if (top) out.push({ i, j, db: v })
    }
    out.sort((a, b) => b.db - a.db)
    const all = out.length
    return { all, top: out.slice(0, 5).map((p) => {
      const r = rd.range_m[p.j], v = rd.velocity_mps[p.i]
      const t = truths.filter((x) => Math.abs(x.range_m - r) <= 2 * Math.abs(dr) && Math.abs(x.velocity_mps - v) <= 2 * Math.abs(dv))
        .sort((a, b) => Math.hypot((a.range_m - r) / dr, (a.velocity_mps - v) / dv) - Math.hypot((b.range_m - r) / dr, (b.velocity_mps - v) / dv))[0]
      return { r, v, db: p.db, truth: t ?? null, label: null }
    }) }
  }, [data, layer, thr, truths, cfarMode, si, sweep]) // eslint-disable-line react-hooks/exhaustive-deps

  // The outline: where the threshold is crossed (the chosen rate's, or the run's own mask).
  // The 3D view: the plotted map (as on the 2D canvas) as heights, the truth as pins, detections as beads.
  const z3 = useMemo(() => {
    if (dim !== '3d') return null
    const out = new Float32Array(nd * nr)
    for (let i = 0; i < nd; i++) for (let j = 0; j < nr; j++) out[i * nr + j] = Math.max(0, cellDb(i, j))
    return out
  }, [dim, data, layer, r4]) // eslint-disable-line react-hooks/exhaustive-deps
  const marks3 = useMemo((): Marker3D[] => {
    if (!z3) return []
    const zAt = (r: number, v: number) => {
      const j = Math.max(0, Math.min(nr - 1, Math.round((r - rd.range_m[0]) / dr))), i = Math.max(0, Math.min(nd - 1, Math.round((v - rd.velocity_mps[0]) / dv)))
      return z3[i * nr + j]
    }
    return [
      ...truths.filter((t) => !t.mover).map((t) => ({ x: t.range_m, y: t.velocity_mps, z: zAt(t.range_m, t.velocity_mps), color: TRUTH, kind: 'pin' as const, label: t.target })),
      ...dets.map((d) => ({ x: d.range_m, y: d.velocity_mps, z: zAt(d.range_m, d.velocity_mps), color: T.ink, kind: 'bead' as const })),
    ]
  }, [z3, truths, dets]) // eslint-disable-line react-hooks/exhaustive-deps
  // The same readout as the 2D map's hover: range, speed, Doppler, echo strength, and a target within two cells.
  const hover3 = (r: number, v: number, db: number) => {
    const t = truths.find((x) => !x.mover && Math.abs(x.range_m - r) <= 2 * Math.abs(dr) && Math.abs(x.velocity_mps - v) <= 2 * Math.abs(dv))
    return `${r.toFixed(1)} m · ${v.toFixed(1)} m/s${fdk != null ? ` · ${(fdk * v).toFixed(0)} Hz` : ''} · ${db <= 0 ? '≤ 0' : db.toFixed(1)} dB${r4 ? ' (×R⁴)' : ''}${t ? ` · ${t.target}` : ''}`
  }
  // The detection threshold as a plane: the level over the mean noise of one cell (CFAR adapts it cell by cell).
  const thr3 = cfarMode ? alphaDb : thr
  const plane3v = useMemo(() => (plane3 ? { z: thr3, label: `detection threshold ${thr3.toFixed(1)} dB` } : null), [plane3, thr3])
  const peak3 = useMemo(() => {
    if (!z3) return null
    let k = 0
    for (let q = 1; q < z3.length; q++) if (z3[q] > z3[k]) k = q
    return { db: z3[k], r: rd.range_m[k % nr], v: rd.velocity_mps[Math.floor(k / nr)] }
  }, [z3]) // eslint-disable-line react-hooks/exhaustive-deps
  const xLab = mono ? 'range (m)' : 'path length (m)', yLab = 'speed (m/s)', zLab = `echo (dB${r4 ? ' ×R⁴' : ''})`
  const maskNow = useMemo(() => (ratio ? Uint8Array.from(ratio, (x) => (x >= alphaDb ? 1 : 0)) : data.mask), [ratio, alphaDb, data])

  useEffect(() => {
    const c = cv.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = W * dpr; c.height = H * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H)
    g.fillStyle = SURFACE; g.fillRect(PL, PT, pw, ph)
    g.save(); g.beginPath(); g.rect(PL, PT, pw, ph); g.clip()
    for (let i = 0; i < nd; i++) {
      const v = rd.velocity_mps[i]
      const y0 = sy(v + dv / 2), y1 = sy(v - dv / 2)
      if (y1 < PT || y0 > PT + ph) continue
      for (let j = 0; j < nr; j++) {
        const r = rd.range_m[j]
        const x0 = sx(r - dr / 2), x1 = sx(r + dr / 2)
        if (x1 < PL || x0 > PL + pw) continue
        const db = cellDb(i, j)
        if (db <= 0) continue                                  // under the noise: the surface
        if (hideBelow && (ratio ? ratio[i * nr + j] < alphaDb : data[layer][i * nr + j] < thr)) continue   // under the threshold
        const [cr, cg, cb] = rampAt(db / vmax)
        g.fillStyle = `rgb(${cr | 0},${cg | 0},${cb | 0})`
        g.fillRect(x0, y0, x1 - x0 + 0.6, y1 - y0 + 0.6)
      }
    }
    // The detection mask's edge: where the CFAR threshold was crossed.
    if (showMask && maskNow) {
      g.strokeStyle = '#eb6834'; g.lineWidth = 1.4
      const m = maskNow
      for (let i = 0; i < nd; i++) for (let j = 0; j < nr; j++) {
        if (!m[i * nr + j]) continue
        const x0 = sx(rd.range_m[j] - dr / 2), x1 = sx(rd.range_m[j] + dr / 2)
        const y0 = sy(rd.velocity_mps[i] + dv / 2), y1 = sy(rd.velocity_mps[i] - dv / 2)
        g.beginPath()
        if (i === 0 || !m[(i - 1) * nr + j]) { g.moveTo(x0, y1); g.lineTo(x1, y1) }
        if (i === nd - 1 || !m[(i + 1) * nr + j]) { g.moveTo(x0, y0); g.lineTo(x1, y0) }
        if (j === 0 || !m[i * nr + j - 1]) { g.moveTo(x0, y0); g.lineTo(x0, y1) }
        if (j === nr - 1 || !m[i * nr + j + 1]) { g.moveTo(x1, y0); g.lineTo(x1, y1) }
        g.stroke()
      }
    }
    // Detections (crosses) and the truth (rings; the selected one marked).
    dets.forEach((d) => {
      const x = sx(d.range_m), y = sy(d.velocity_mps)
      g.strokeStyle = SURFACE; g.lineWidth = 4
      g.beginPath(); g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5); g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5); g.stroke()
      g.strokeStyle = T.ink; g.lineWidth = 2
      g.beginPath(); g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5); g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5); g.stroke()
    })
    truths.forEach((t) => {
      const x = sx(t.range_m), y = sy(t.velocity_mps)
      const on = t.target === selected
      g.beginPath(); g.arc(x, y, on ? 9 : (t.mover ? 4 : 6), 0, 2 * Math.PI)
      g.strokeStyle = SURFACE; g.lineWidth = on ? 6 : 4; g.stroke()
      g.strokeStyle = on ? PICK : (t.mover ? '#9AAAB1' : TRUTH); g.lineWidth = on ? 3 : 2; g.stroke()
    })
    // The strongest peaks above the explored threshold: numbered diamonds.
    if (showPeaks) peaks.top.forEach((p, k) => {
      const x = sx(p.r), y = sy(p.v)
      g.beginPath(); g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.closePath()
      g.strokeStyle = SURFACE; g.lineWidth = 4; g.stroke()
      g.strokeStyle = PICK; g.lineWidth = 2; g.stroke()
      g.font = '800 10px system-ui, sans-serif'; g.textAlign = 'left'
      g.lineWidth = 3; g.strokeStyle = SURFACE; g.strokeText(String(k + 1), x + 8, y - 6)
      g.fillStyle = T.ink; g.fillText(String(k + 1), x + 8, y - 6)
    })
    g.restore()
    // Axes: recessive.
    g.strokeStyle = T.bd; g.lineWidth = 1; g.strokeRect(PL, PT, pw, ph)
    g.fillStyle = T.mut; g.font = '600 10px system-ui, sans-serif'
    g.textAlign = 'center'
    for (let k = 0; k <= 4; k++) {
      const r = view.r0 + k / 4 * (view.r1 - view.r0)
      g.fillText(r.toFixed(r < 10 ? 1 : 0), sx(r), H - PB + 13)
    }
    g.fillText(mono ? 'range (m)' : 'path length (m)', PL + pw / 2, H - 2)
    g.textAlign = 'right'
    for (let k = 0; k <= 4; k++) {
      const v = view.v0 + k / 4 * (view.v1 - view.v0)
      g.fillText(v.toFixed(Math.abs(v) < 10 ? 1 : 0), PL - 4, sy(v) + 3)
    }
    g.save(); g.translate(10, PT + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'
    g.fillText('speed (m/s, + receding)', 0, 0); g.restore()
  }, [data, layer, view, truths, dets, selected, showMask, r4, vmax, thr, hideBelow, showPeaks, peaks, maskNow, alphaDb, W]) // eslint-disable-line react-hooks/exhaustive-deps

  function at(e: React.MouseEvent) {
    const b = cv.current!.getBoundingClientRect()
    return { x: (e.clientX - b.left) * W / b.width, y: (e.clientY - b.top) * H / b.height }
  }
  function nearest(x: number, y: number): string | null {
    let best: string | null = null, bd = 12
    truths.forEach((t) => { const d = Math.hypot(sx(t.range_m) - x, sy(t.velocity_mps) - y); if (d < bd && !t.mover) { bd = d; best = t.target } })
    dets.forEach((d) => { const q = Math.hypot(sx(d.range_m) - x, sy(d.velocity_mps) - y); if (q < bd && d.target) { bd = q; best = d.target! } })
    return best
  }
  function zoom(f: number, cx?: number, cy?: number) {
    const r = cx ?? (view.r0 + view.r1) / 2, v = cy ?? (view.v0 + view.v1) / 2
    const nv = { r0: r - (r - view.r0) * f, r1: r + (view.r1 - r) * f, v0: v - (v - view.v0) * f, v1: v + (view.v1 - v) * f }
    if (nv.r1 - nv.r0 > full.r1 - full.r0) { setView(full); return }
    setView(nv)
  }
  useEffect(() => {
    const el = cv.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const b = el.getBoundingClientRect()
      const x = (e.clientX - b.left) * W / b.width, y = (e.clientY - b.top) * H / b.height
      zoom(e.deltaY < 0 ? 0.8 : 1.25, ix(x), iy(y))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const seg = (on: boolean): React.CSSProperties => ({ padding: '4px 11px', fontSize: 11.5, fontWeight: 750, border: 'none', cursor: 'pointer',
                                                      background: on ? '#14232B' : '#fff', color: on ? '#fff' : T.ink })
  const chipLbl: React.CSSProperties = { display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 11.5, fontWeight: 700, color: T.ink,
                                         border: '1px solid ' + T.bd, borderRadius: 999, padding: '3px 10px', cursor: 'pointer', background: '#fff' }
  return (
    <div ref={wrap} style={{ position: 'relative' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <div role="group" aria-label="Map layer" style={{ display: 'inline-flex', border: '1px solid ' + T.bd, borderRadius: 8, overflow: 'hidden' }}>
          {(['mti', 'raw'] as const).map((k) => (
            <button key={k} aria-pressed={layer === k} onClick={() => setLayer(k)} style={seg(layer === k)}>{k === 'mti' ? 'Clutter removed' : 'Raw'}</button>
          ))}
        </div>
        <label style={chipLbl} title={rd.mask_note}>
          <input type="checkbox" checked={showMask} onChange={(e) => setShowMask(e.target.checked)} style={{ margin: 0 }} /> detection threshold
        </label>
        <span style={{ flex: 1 }} />
        {dim === '2d' && <div role="group" aria-label="Zoom" style={{ display: 'inline-flex', border: '1px solid ' + T.bd, borderRadius: 8, overflow: 'hidden' }}>
          <button aria-label="Zoom in" onClick={() => zoom(0.6)} style={{ ...seg(false), padding: '4px 10px' }}>+</button>
          <button aria-label="Zoom out" onClick={() => zoom(1.6)} style={{ ...seg(false), padding: '4px 10px', borderLeft: '1px solid ' + T.bd }}>−</button>
          <button aria-label="Reset zoom" onClick={() => setView(full)} style={{ ...seg(false), padding: '4px 10px', borderLeft: '1px solid ' + T.bd }}>⤢</button>
        </div>}
      </div>
      {dim === '3d' && z3 && (
        <button data-rd-3d-open onClick={() => setBig(true)} title="Open in 3D"
          style={{ position: 'relative', display: 'block', width: '100%', padding: 0, border: '1px solid ' + T.bd, borderRadius: 10, background: SURFACE, cursor: 'zoom-in', overflow: 'hidden' }}>
          <Surface3D z={z3} nx={nr} ny={nd} xs={rd.range_m} ys={rd.velocity_mps} zMax={vmax} xLabel={xLab} yLabel={yLab} zLabel={zLab}
            ramp={rampAt} markers={marks3} height={H} hoverText={hover3} plane={plane3v} />
          <span style={{ position: 'absolute', right: 10, top: 10, background: T.ink, color: '#fff', fontSize: 11.5, fontWeight: 750, borderRadius: 999, padding: '4px 11px' }}>
            click to open in 3D</span>
        </button>
      )}
      {big2 && (
        <Viewer3D title="Range-Doppler map" hint="Esc or a click outside to close" onClose={() => setBig2(false)}>
          {(h) => <RdPlot rd={rd} truths={truths} dets={dets} mono={mono} selected={selected} onSelect={onSelect} r4={r4} sweep={sweep} nested maxH={Math.max(260, h - 70)} />}
        </Viewer3D>
      )}
      {big && z3 && (
        <Viewer3D title="Range-Doppler map in 3D" onClose={() => setBig(false)}
          sub={`height and colour: echo strength over the noise · ${layer === 'mti' ? 'clutter removed' : 'raw'}${peak3 ? ` · strongest echo ${peak3.db.toFixed(1)} dB at ${peak3.r.toFixed(1)} m, ${peak3.v.toFixed(1)} m/s` : ''}`}
          toolbar={<>
            <div role="group" aria-label="View" style={{ display: 'inline-flex', border: '1px solid ' + T.bd, borderRadius: 8, overflow: 'hidden' }}>
              {([['3d', '3D'], ['top', 'From above'], ['range', 'Side: range'], ['speed', 'Side: speed']] as const).map(([k, l]) => (
                <button key={k} data-view3d={k} aria-pressed={v3 === k} onClick={() => setV3(k)} style={seg(v3 === k)}>{l}</button>))}
            </div>
            <label style={chipLbl}><input type="checkbox" checked={plane3} onChange={(e) => setPlane3(e.target.checked)} style={{ margin: 0 }} /> threshold plane</label>
            <label style={chipLbl}><input type="checkbox" checked={marks3On} onChange={(e) => setMarks3On(e.target.checked)} style={{ margin: 0 }} /> targets and detections</label>
            <label style={{ ...chipLbl, cursor: 'default' }}>height
              <input type="range" min={0.5} max={2.5} step={0.25} value={exag} onChange={(e) => setExag(+e.target.value)} style={{ width: 90, accentColor: '#0E7C86' }} />
              ×{exag.toFixed(2).replace(/\.?0+$/, '')}</label>
          </>}
          legend={<>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 6, background: TRUTH }} />true target</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 5, background: T.ink }} />detection</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 14, height: 8, background: 'rgba(235,104,52,.25)', border: '1px solid #eb6834' }} />threshold: peaks through it can be detected</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>0<span style={{ width: 120, height: 7, borderRadius: 4, background: `linear-gradient(90deg, ${RAMP.join(',')})` }} />{vmax.toFixed(0)} dB</span>
          </>}>
          {(h) => <Surface3D z={z3} nx={nr} ny={nd} xs={rd.range_m} ys={rd.velocity_mps} zMax={vmax} xLabel={xLab} yLabel={yLab} zLabel={zLab}
            ramp={rampAt} markers={marks3On ? marks3 : NO_MARKS} height={h} interactive hoverText={hover3}
            plane={plane3v} view={v3} exaggerate={exag} />}
        </Viewer3D>
      )}
      <canvas ref={cv} data-rd-plot style={{ width: '100%', aspectRatio: `${W} / ${H}`, display: dim === '2d' ? 'block' : 'none', borderRadius: 10,
                                              cursor: drag.current ? 'grabbing' : 'crosshair', border: '1px solid ' + T.bd }}
        onMouseDown={(e) => { const p = at(e); drag.current = { x: p.x, y: p.y, v: view } }}
        onMouseUp={(e) => {
          const p = at(e), d = drag.current
          drag.current = null
          if (d && Math.hypot(p.x - d.x, p.y - d.y) < 4) onSelect(nearest(p.x, p.y))
        }}
        onMouseLeave={() => { drag.current = null; setHover(null) }}
        onDoubleClick={() => { if (!nested) setBig2(true) }}
        onMouseMove={(e) => {
          const p = at(e), d = drag.current
          if (d && Math.hypot(p.x - d.x, p.y - d.y) >= 4) {
            const kr = (d.v.r1 - d.v.r0) / pw, kv = (d.v.v1 - d.v.v0) / ph
            const shR = -(p.x - d.x) * kr, shV = (p.y - d.y) * kv
            setView({ r0: d.v.r0 + shR, r1: d.v.r1 + shR, v0: d.v.v0 + shV, v1: d.v.v1 + shV })
            return
          }
          if (p.x < PL || p.x > PL + pw || p.y < PT || p.y > PT + ph) { setHover(null); return }
          const r = ix(p.x), v = iy(p.y)
          const j = Math.round((r - rd.range_m[0]) / dr), i = Math.round((v - rd.velocity_mps[0]) / dv)
          const name = nearest(p.x, p.y)
          const val = i >= 0 && i < nd && j >= 0 && j < nr ? cellDb(i, j) : null
          setHover({ x: p.x, y: p.y, text: `${r.toFixed(1)} m · ${v.toFixed(1)} m/s${fdk != null ? ` · ${(fdk * v).toFixed(0)} Hz` : ''} · ${val == null ? '—' : (val <= rd.db_lo ? `≤ ${rd.db_lo}` : val.toFixed(1)) + ' dB'}${r4 ? ' (×R⁴)' : ''}${name ? ` · ${name}` : ''}` })
        }} />
      {hover && (
        <div style={{ position: 'absolute', left: `${Math.min(hover.x / W * 100, 62)}%`, top: `calc(${hover.y / H * 100}% + 26px)`,
                      background: T.ink, color: '#fff', fontSize: 11, fontWeight: 650, padding: '3px 7px', borderRadius: 6,
                      pointerEvents: 'none', whiteSpace: 'nowrap' }}>{hover.text}</div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 11, color: T.mut, fontWeight: 650, marginTop: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 6, border: '2px solid ' + TRUTH }} />true target</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ fontWeight: 900, color: T.ink }}>×</span>detection</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 9, height: 9, border: '2px solid ' + PICK, transform: 'rotate(45deg)' }} />strongest peaks</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 12, height: 8, border: '1.5px solid #eb6834' }} />threshold crossed</span>
        <span style={{ flex: 1 }} />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 180 }}>
          0<span style={{ flex: 1, height: 7, minWidth: 90, borderRadius: 4, background: `linear-gradient(90deg, ${RAMP.join(',')})` }} />{vmax.toFixed(0)} dB{r4 ? ' ×R⁴' : ''}
        </span>
      </div>
      <div data-rd-threshold style={{ marginTop: 12, border: '1px solid ' + T.bd, borderRadius: 10, padding: '10px 12px', background: '#F8FAFB' }}>
        {cfarMode ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, fontWeight: 800, color: '#14232B' }}>
              <span style={{ whiteSpace: 'nowrap' }}>Detection threshold</span>
              <input type="range" min={0} max={sweep!.pfa.length - 1} step={1} value={si} aria-label="Detection threshold (false-alarm rate)"
                onChange={(e) => setSi(parseInt(e.target.value, 10))} style={{ flex: 1, accentColor: '#0E7C86' }} />
              <span style={{ fontSize: 11.5, fontWeight: 800, color: '#0E7C86', background: '#E8F6F5', borderRadius: 999, padding: '2px 9px', whiteSpace: 'nowrap',
                             fontVariantNumeric: 'tabular-nums' }} title="False-alarm rate per cell and the CFAR threshold over each cell's local background">
                pfa {sweep!.pfa[si].toExponential(0)} · {alphaDb.toFixed(1)} dB</span>
              <button aria-label="Reset the threshold" onClick={() => setSi(runIdx)} style={{ ...zbtn, width: 'auto', padding: '0 8px', fontSize: 11 }}>run&apos;s</button>
            </div>
            <div data-rd-sweep-scores style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 8, fontSize: 11.5, fontWeight: 650 }}>
              <span style={{ background: '#fff', border: '1px solid ' + T.bd, borderRadius: 8, padding: '3px 9px' }}>missed <b>{sweep!.missed[si]}</b>, false alarms <b>{sweep!.false_alarms[si]}</b> of {sweep!.detections[si]} detections</span>
              <span style={{ color: T.mut }}>over {sweep!.target_frames} target-frames{si === runIdx ? " · the run's own setting" : ` · run's: missed ${sweep!.missed[runIdx]}, false alarms ${sweep!.false_alarms[runIdx]}`}</span>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, fontWeight: 800 }}>
            <span style={{ whiteSpace: 'nowrap' }}>Threshold</span>
            <input type="range" min={0} max={Math.ceil(vmax)} step={0.5} value={thr} aria-label="Detection threshold (dB over the noise)"
              onChange={(e) => setThr(parseFloat(e.target.value))} style={{ flex: 1, accentColor: '#0E7C86' }} />
            <span style={{ minWidth: 52, fontVariantNumeric: 'tabular-nums' }}>{thr.toFixed(1)} dB</span>
            <button aria-label="Reset the threshold" onClick={() => setThr(rd.threshold_over_noise_db)} style={{ ...zbtn, width: 'auto', padding: '0 8px', fontSize: 11 }}>run&apos;s</button>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <label style={chipLbl}><input type="checkbox" checked={hideBelow} onChange={(e) => setHideBelow(e.target.checked)} style={{ margin: 0 }} /> hide cells under it</label>
          <label style={chipLbl}><input type="checkbox" checked={showPeaks} onChange={(e) => setShowPeaks(e.target.checked)} style={{ margin: 0 }} /> mark the strongest peaks</label>
        </div>
        <div data-rd-peaks style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>
            {peaks.all === 0 ? (cfarMode ? 'Frame 1: no detection at this threshold' : 'No peak above this threshold')
              : `${cfarMode ? 'Frame 1 detections' : 'Peaks above it'}: ${peaks.all}${peaks.all > 5 ? ' (the 5 strongest)' : ''}`}
          </div>
          {peaks.top.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontWeight: 650, fontVariantNumeric: 'tabular-nums' }}>
              <thead><tr>{['#', 'Range', 'Speed', 'Doppler', 'Level', 'Is'].map((h) => (
                <th key={h} style={{ textAlign: 'left', padding: '3px 6px', color: T.mut, fontWeight: 750, borderBottom: '1px solid ' + T.bd }}>{h}</th>))}</tr></thead>
              <tbody>{peaks.top.map((p, k) => (
                <tr key={k} data-rd-peak={k + 1} style={{ color: p.truth ? T.ink : '#8A5B0B' }}>
                  <td style={{ padding: '3px 6px' }}><span style={{ display: 'inline-block', width: 16, height: 16, lineHeight: '16px', textAlign: 'center', borderRadius: 4,
                                                                   background: '#FDF1DC', color: '#7A4B00', fontWeight: 800, fontSize: 10.5 }}>{k + 1}</span></td>
                  <td style={{ padding: '3px 6px' }}>{p.r.toFixed(1)} m</td>
                  <td style={{ padding: '3px 6px' }}>{p.v.toFixed(2)} m/s</td>
                  <td style={{ padding: '3px 6px' }}>{fdk != null ? `${(fdk * p.v).toFixed(0)} Hz` : '—'}</td>
                  <td style={{ padding: '3px 6px' }}>{p.db.toFixed(1)} dB</td>
                  <td style={{ padding: '3px 6px' }}>{p.label
                    ? <>{p.label.replace(/^= /, '')}{p.truth ? <span style={{ color: T.mut }}> (true {p.truth.range_m.toFixed(1)} m, {p.truth.velocity_mps.toFixed(2)} m/s)</span> : null}</>
                    : p.truth ? <>near {p.truth.target}<span style={{ color: T.mut }}> (true {p.truth.range_m.toFixed(1)} m, {p.truth.velocity_mps.toFixed(2)} m/s)</span></>
                    : 'false peak'}</td>
                </tr>))}</tbody>
            </table>
          )}
          {!cfarMode && <div style={{ fontSize: 10.5, color: T.dim, fontWeight: 600, marginTop: 4 }}>A fixed level on the plotted map; the run used CA-CFAR.</div>}
        </div>
      </div>
    </div>
  )
}
const zbtn: React.CSSProperties = { border: '1px solid ' + T.bd, background: '#fff', borderRadius: 6, width: 24, height: 22,
                                    fontWeight: 800, cursor: 'pointer', lineHeight: '18px', padding: 0 }

/** The SNR budget as a waterfall: each term moves the running total (blue up, red down). */
export function BudgetWaterfall({ b, big = false }: { b: SenseBudget; big?: boolean }) {
  const [tip, setTip] = useState<number | null>(null)
  if (!b.available) return <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 600 }}>{b.why}</div>
  const rows: { label: string; from: number; to: number; db: number; unit?: string; detail?: string }[] = []
  let run = 0
  b.terms.forEach((t) => {
    const v = t.db ?? 0
    rows.push({ label: t.term, from: run, to: run + v, db: v, unit: t.unit, detail: t.detail })
    run += v
  })
  const lo = Math.min(0, ...rows.map((r) => Math.min(r.from, r.to)), b.applied_threshold_db)
  const hi = Math.max(0, ...rows.map((r) => Math.max(r.from, r.to)), b.run_snr_db, b.applied_threshold_db)
  const W = big ? 900 : 388, rowH = big ? 34 : 30, LBL = 0, top = 4
  const sx = (v: number) => LBL + 8 + (v - lo) / (hi - lo || 1) * (W - 16)
  const H = top + (rows.length + 1) * rowH + 18
  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }} role="img" aria-label="SNR budget">
        {rows.map((r, k) => {
          const y = top + k * rowH
          const x0 = sx(Math.min(r.from, r.to)), x1 = sx(Math.max(r.from, r.to))
          return (
            <g key={k} onMouseEnter={() => setTip(k)} onMouseLeave={() => setTip(null)}>
              <rect x={0} y={y} width={W} height={rowH} fill="transparent" />
              <text x={8} y={y + 10} fontSize="9.5" fontWeight="650" fill={T.mut}>{r.label}</text>
              <rect x={x0} y={y + 14} width={Math.max(2, x1 - x0)} height={9} rx={2} fill={r.db >= 0 ? GAIN : LOSS} />
              <text x={r.db >= 0 ? Math.min(x1 + 4, W - 2) : Math.max(x0 - 4, 2)} y={y + 22} fontSize="10" fontWeight="750" fill={T.ink}
                textAnchor={r.db >= 0 ? (x1 + 4 > W - 50 ? 'end' : 'start') : (x0 - 4 < 50 ? 'start' : 'end')}>
                {r.db >= 0 ? '+' : ''}{r.db.toFixed(1)} {r.unit ?? 'dB'}
              </text>
              {k < rows.length - 1 && <line x1={sx(r.to)} x2={sx(r.to)} y1={y + 23} y2={y + rowH + 14} stroke={T.dim} strokeDasharray="2 2" />}
            </g>
          )
        })}
        {(() => {
          const y = top + rows.length * rowH
          return (
            <g>
              <text x={8} y={y + 10} fontSize="9.5" fontWeight="750" fill={T.ink}>SNR: these terms added</text>
              <rect x={sx(Math.min(0, b.closed_form_snr_db))} y={y + 14} width={Math.abs(sx(b.closed_form_snr_db) - sx(0))} height={9} rx={2} fill={T.ink} />
              <line x1={sx(b.applied_threshold_db)} x2={sx(b.applied_threshold_db)} y1={y + 8} y2={y + 28} stroke="#eb6834" strokeWidth={2} />
              <line x1={sx(0)} x2={sx(0)} y1={top} y2={y + 28} stroke={T.bd} />
              <text x={8} y={y + 40} fontSize="9.5" fontWeight="650" fill={T.mut}>
                {b.closed_form_snr_db.toFixed(1)} dB; the run measured {b.run_snr_db.toFixed(1)} dB ({b.difference_db >= 0 ? '+' : ''}{b.difference_db.toFixed(2)});
                threshold {b.applied_threshold_db.toFixed(1)} dB (orange), margin {b.margin_db >= 0 ? '+' : ''}{b.margin_db.toFixed(1)} dB
              </text>
            </g>
          )
        })()}
      </svg>
      {tip != null && (
        <div style={{ position: 'absolute', right: 0, top: top + tip * rowH * (100 / H) + '%', background: T.ink, color: '#fff', fontSize: 11,
                      fontWeight: 650, padding: '3px 7px', borderRadius: 6, pointerEvents: 'none', maxWidth: 260 }}>
          {rows[tip].label}: {rows[tip].db >= 0 ? '+' : ''}{rows[tip].db.toFixed(2)} {rows[tip].unit ?? 'dB'}
          {rows[tip].detail ? ` (${rows[tip].detail})` : ''}; running total {rows[tip].to.toFixed(1)}
        </div>
      )}
    </div>
  )
}

/** What made the echo: power by kind of path (a 100% bar with its labels), and the strongest paths. */
export function EchoKinds({ e }: { e: SenseEcho }) {
  const parts = KIND_ORDER.filter((k) => e.by_kind[k]).map((k) => ({ k, ...e.by_kind[k] }))
  return (
    <div>
      <div style={{ display: 'flex', height: 12, borderRadius: 4, overflow: 'hidden', gap: 2, background: '#fff' }} role="img"
           aria-label="Echo power by kind of path">
        {parts.map((p) => <div key={p.k} title={`${p.k}: ${(100 * p.share).toFixed(1)}% of the echo power, ${p.paths} paths`}
                               style={{ width: `${Math.max(0.8, 100 * p.share)}%`, background: KIND_COLOR[p.k] }} />)}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11, fontWeight: 650, color: T.ink, marginTop: 4 }}>
        {parts.map((p) => (
          <span key={p.k} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 9, height: 9, borderRadius: 2, background: KIND_COLOR[p.k] }} />
            {p.k} {(100 * p.share).toFixed(1)}% ({p.paths})
          </span>
        ))}
      </div>
      <div style={{ marginTop: 6, display: 'grid', gap: 2 }}>
        {e.paths.slice(0, 5).map((p, i) => (
          <div key={i} style={{ fontSize: 11, color: T.mut, fontWeight: 600 }}>
            {(100 * p.share).toFixed(1)}% · {p.kinds.map((k) => (k === 'target' ? 'target' : k)).join(' → ')} · {p.path_m.toFixed(1)} m path
            {p.gain_db != null ? ` · ${p.gain_db.toFixed(1)} dB` : ''}
          </div>
        ))}
      </div>
    </div>
  )
}

/** The angle spectrum at a detection (u: across the panel, left; v: up), its peak and the true direction. */
export function AngleView({ a }: { a: SenseAngle }) {
  const cuts = a.cuts ?? null
  const views = ([['map', 'u–v map'], ['azimuth', 'Azimuth cut'], ['elevation', 'Elevation cut']] as const)
    .filter(([k]) => k === 'map' || (cuts != null && (k === 'azimuth' ? cuts.azimuth : cuts.elevation) != null))
  const [view, setView] = useState<'map' | 'azimuth' | 'elevation'>(cuts?.azimuth ? 'azimuth' : 'map')
  const [dim] = useState<'2d' | '3d'>('2d')   // 2D only (user 2026-11-05: no 3D option on 2D charts)
  const can3d = a.u.length > 1 && a.v.length > 1
  const f1 = (x: number | null | undefined) => (x == null ? '—' : `${x.toFixed(1)}°`)
  const isCone = a.angle_kind === 'cone'
  return (
    <div data-angle-view>
      <div style={{ display: 'flex', gap: 4, marginBottom: 6, flexWrap: 'wrap' }}>
        {views.map(([k, label]) => (
          <button key={k} onClick={() => setView(k)} aria-pressed={view === k}
            style={{ border: '1px solid ' + (view === k ? T.ink : T.bd), background: view === k ? T.ink : '#fff', color: view === k ? '#fff' : T.ink,
                     borderRadius: 6, fontSize: 11, fontWeight: 700, padding: '3px 8px', cursor: 'pointer' }}>{label}</button>
        ))}
      </div>
      {dim === '3d' && can3d ? <Angle3D a={a} which={view} /> : (
        <Enlargeable title={view === 'map' ? 'Angle spectrum (u–v map)' : view === 'azimuth' ? 'Azimuth cut' : 'Elevation cut'} aspect={view === 'map' ? 1.25 : 2.3}>
          {(big) => (view === 'map' ? <AngleMap a={a} big={big} /> : <AngleCut a={a} which={view} big={big} />)}
        </Enlargeable>
      )}
      {(() => {
        const chip = (c: React.ReactNode, strong = false) => (
          <span style={{ fontSize: 11.5, fontWeight: 650, color: T.ink, background: strong ? '#FDF1DC' : 'rgba(238,243,244,.85)', borderRadius: 7, padding: '3px 9px', fontVariantNumeric: 'tabular-nums' }}>{c}</span>)
        const w = [cuts?.azimuth?.width_3db_deg != null ? `azimuth ${cuts.azimuth.width_3db_deg.toFixed(1)}°` : null,
                   cuts?.elevation?.width_3db_deg != null ? `elevation ${cuts.elevation.width_3db_deg.toFixed(1)}°` : null].filter(Boolean)
        return (
          <div data-angle-error style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
            {isCone ? <>
              {chip(<>Cone angle: estimated {f1(a.est_cone_deg)}, true {f1(a.truth_cone_deg)}</>)}
              {a.angle_error_deg != null && chip(<>error <b>{a.angle_error_deg.toFixed(1)}°</b></>, true)}
            </> : a.est_azel ? <>
              {chip(<>Estimated azimuth {f1(a.est_azel[0])}, elevation {f1(a.est_azel[1])}</>)}
              {a.truth_azel && chip(<>true {f1(a.truth_azel[0])}, {f1(a.truth_azel[1])}</>)}
              {a.angle_error_deg != null && chip(<>error <b>{a.angle_error_deg.toFixed(1)}°</b> (az {f1(a.azimuth_error_deg)}, el {f1(a.elevation_error_deg)})</>, true)}
            </> : chip('No estimate against the truth for this detection')}
            {w.length > 0 && chip(<>main lobe −3 dB: {w.join(', ')}</>)}
          </div>
        )
      })()}
      {cuts && cuts.peaks.length > 0 && (
        <div data-angle-peaks style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 6 }}>
          <span style={{ fontSize: 11, color: T.mut, fontWeight: 750 }}>Strongest peaks</span>
          {cuts.peaks.map((p, k) => (
            <span key={k} title={k === 0 ? 'the estimate' : 'a sidelobe or another echo'}
              style={{ fontSize: 11, fontWeight: 650, color: T.ink, border: '1px solid ' + (k === 0 ? T.ink : T.bd), borderRadius: 7, padding: '2px 8px', fontVariantNumeric: 'tabular-nums', background: '#fff' }}>
              {k + 1} · az {f1(p.az_deg)}{p.el_deg != null ? `, el ${f1(p.el_deg)}` : ''} · {p.db.toFixed(1)} dB
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/** One cut through the spectrum's peak: dB against azimuth (at the peak's elevation) or elevation. */
function AngleCut({ a, which, big = false }: { a: SenseAngle; which: 'azimuth' | 'elevation'; big?: boolean }) {
  const c = a.cuts![which]!
  const [hx, setHx] = useState<number | null>(null)
  const W = big ? 780 : 388, H = big ? 340 : 190, PL = 34, PR = 8, PT = 8, PB = 28, LO = -40
  const pw = W - PL - PR, ph = H - PT - PB
  const sx = (d: number) => PL + (d + 90) / 180 * pw
  const sy = (db: number) => PT + (Math.max(LO, Math.min(0, db)) / LO) * ph
  const k = which === 'azimuth' ? 0 : 1
  const truth = a.angle_kind === 'cone' ? (which === 'azimuth' ? a.truth_cone_deg : undefined) : a.truth_azel?.[k]
  const est = a.cuts!.peak_azel[k]
  const pts = c.deg.map((d, i) => `${sx(d).toFixed(1)},${sy(c.db[i]).toFixed(1)}`).join(' ')
  const peaks = a.cuts!.peaks.map((p, i) => ({ i, d: which === 'azimuth' ? p.az_deg : p.el_deg, db: p.db,
                                                on: which === 'azimuth' ? (p.el_deg == null || Math.abs(p.el_deg - a.cuts!.peak_azel[1]) <= 1.5)
                                                                        : Math.abs((p.az_deg ?? 0) - a.cuts!.peak_azel[0]) <= 1.5 }))
    .filter((p) => p.d != null && p.on)
  const hi = hx == null ? null : Math.max(0, Math.min(c.deg.length - 1, Math.round((hx + 90) / (c.deg[1] - c.deg[0]))))
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block', background: '#fff', borderRadius: 8, border: '1px solid ' + T.bd }}
         role="img" aria-label={`Angle spectrum, ${which} cut`}
         onMouseMove={(e) => {
           const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
           const x = (e.clientX - b.left) * W / b.width
           setHx(x < PL || x > PL + pw ? null : -90 + (x - PL) / pw * 180)
         }} onMouseLeave={() => setHx(null)}>
      {[0, -10, -20, -30, -40].map((g) => (
        <g key={g}>
          <line x1={PL} x2={PL + pw} y1={sy(g)} y2={sy(g)} stroke={T.bd} strokeWidth={g === 0 ? 1 : 0.6} />
          <text x={PL - 4} y={sy(g) + 3} fontSize="9" fontWeight="650" fill={T.mut} textAnchor="end">{g}</text>
        </g>
      ))}
      <line x1={PL} x2={PL + pw} y1={sy(-3)} y2={sy(-3)} stroke="#eb6834" strokeDasharray="3 3" strokeWidth={1} />
      <text x={PL + pw - 2} y={sy(-3) - 3} fontSize="9" fontWeight="700" fill="#eb6834" textAnchor="end">−3 dB</text>
      {[-90, -60, -30, 0, 30, 60, 90].map((d) => (
        <text key={d} x={sx(d)} y={H - PB + 12} fontSize="9" fontWeight="650" fill={T.mut} textAnchor="middle">{d}</text>
      ))}
      <text x={PL + pw / 2} y={H - 3} fontSize="9.5" fontWeight="700" fill={T.mut} textAnchor="middle">
        {which === 'azimuth' ? `azimuth (°, + left of boresight) at elevation ${(c.at_elevation_deg ?? 0).toFixed(1)}°${a.cuts!.level_assumed ? ' (level assumed: one row)' : ''}`
                             : `elevation (°, + up) at azimuth ${(c.at_azimuth_deg ?? 0).toFixed(1)}°`}
      </text>
      <polyline points={pts} fill="none" stroke={GAIN} strokeWidth={2} strokeLinejoin="round" />
      {truth != null && <>
        <line x1={sx(truth)} x2={sx(truth)} y1={PT} y2={PT + ph} stroke={TRUTH} strokeWidth={2} />
        <text x={sx(truth) + 3} y={PT + 10} fontSize="9.5" fontWeight="750" fill={TRUTH}>true</text>
      </>}
      <line x1={sx(est)} x2={sx(est)} y1={PT} y2={PT + ph} stroke={T.ink} strokeWidth={1.5} strokeDasharray="4 3" />
      <text x={sx(est) + 3} y={PT + 22} fontSize="9.5" fontWeight="750" fill={T.ink}>estimate</text>
      {peaks.map((p) => (
        <g key={p.i}>
          <circle cx={sx(p.d!)} cy={sy(p.db)} r={5} fill={SURFACE} stroke={PICK} strokeWidth={2} />
          <text x={sx(p.d!)} y={sy(p.db) - 8} fontSize="9.5" fontWeight="800" fill={T.ink} textAnchor="middle">{p.i + 1}</text>
        </g>
      ))}
      {hi != null && <>
        <line x1={sx(c.deg[hi])} x2={sx(c.deg[hi])} y1={PT} y2={PT + ph} stroke={T.dim} />
        <circle cx={sx(c.deg[hi])} cy={sy(c.db[hi])} r={3.5} fill={T.ink} />
        <text x={Math.min(sx(c.deg[hi]) + 6, W - 96)} y={PT + ph - 6} fontSize="10" fontWeight="750" fill={T.ink}>
          {c.deg[hi].toFixed(1)}°: {c.db[hi].toFixed(1)} dB
        </text>
      </>}
    </svg>
  )
}

function AngleMap({ a, big = false }: { a: SenseAngle; big?: boolean }) {
  const [tip, setTip] = useState<string | null>(null)
  const S = big ? 460 : 200, n = a.u.length, m = a.v.length
  const cw = S / n, ch = S / Math.max(m, 1)
  const px = (u: number) => (u + 1) / 2 * S
  const py = (v: number) => (1 - (v + 1) / 2) * S
  return (
    <div>
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <svg viewBox={`-14 -4 ${S + 18} ${S + 22}`} style={{ width: big ? 620 : 210, flex: '0 0 auto' }} role="img" aria-label="Angle spectrum"
           onMouseLeave={() => setTip(null)}>
        <rect x={0} y={0} width={S} height={S} fill={SURFACE} stroke={T.bd} />
        {a.db.map((row, iv) => row.map((v, iu) => {
          if (v == null) return null
          const [r, g, b] = rampAt((v + 30) / 30)
          return <rect key={`${iv}-${iu}`} x={iu * cw} y={(m - 1 - iv) * ch} width={cw + 0.4} height={ch + 0.4}
                       fill={`rgb(${r | 0},${g | 0},${b | 0})`}
                       onMouseEnter={() => setTip(`u ${a.u[iu].toFixed(2)}, v ${a.v[iv].toFixed(2)}: ${v.toFixed(1)} dB`)} />
        }))}
        <circle cx={S / 2} cy={S / 2} r={S / 2} fill="none" stroke={T.dim} strokeDasharray="3 3" />
        {a.truth_uv && <circle cx={px(a.truth_uv[0])} cy={py(a.truth_uv[1] ?? 0)} r={7} fill="none" stroke={SURFACE} strokeWidth={4} />}
        {a.truth_uv && <circle cx={px(a.truth_uv[0])} cy={py(a.truth_uv[1] ?? 0)} r={7} fill="none" stroke={TRUTH} strokeWidth={2} />}
        {a.peak_uv[0] != null && (
          <g stroke={T.ink} strokeWidth={2}>
            <line x1={px(a.peak_uv[0]) - 5} x2={px(a.peak_uv[0]) + 5} y1={py(a.peak_uv[1] ?? 0) - 5} y2={py(a.peak_uv[1] ?? 0) + 5} />
            <line x1={px(a.peak_uv[0]) + 5} x2={px(a.peak_uv[0]) - 5} y1={py(a.peak_uv[1] ?? 0) - 5} y2={py(a.peak_uv[1] ?? 0) + 5} />
          </g>
        )}
        <text x={S / 2} y={S + 14} fontSize="9" fontWeight="650" fill={T.mut} textAnchor="middle">u (across the panel, + left)</text>
        <text x={-6} y={S / 2} fontSize="9" fontWeight="650" fill={T.mut} textAnchor="middle" transform={`rotate(-90 -6 ${S / 2})`}>v (+ up)</text>
      </svg>
      <div style={{ fontSize: 11, color: T.mut, fontWeight: 600, lineHeight: 1.5 }}>
        0 dB at the peak (cross); red ring: the true direction.
        {tip && <div style={{ color: T.ink, marginTop: 4 }}>{tip}</div>}
      </div>
    </div>
    </div>
  )
}

/** The angle spectrum in 3D: the u-v surface (level over -30 dB as height), the truth as a pin, the estimate as a bead,
 *  the -3 dB plane; for a cut, the cut drawn on the surface as an orange line (u = cos(el) sin(az), v = sin(el)). */
function Angle3D({ a, which }: { a: SenseAngle; which: 'map' | 'azimuth' | 'elevation' }) {
  const [big, setBig] = useState(false)
  const [v3, setV3] = useState<View3D>('3d')
  const [lobe, setLobe] = useState(true)
  const z3 = useMemo(() => {
    const out = new Float32Array(a.u.length * a.v.length)
    a.db.forEach((row, iv) => row.forEach((v, iu) => { out[iv * a.u.length + iu] = v == null ? 0 : Math.max(0, v + 30) }))
    return out
  }, [a])
  const mask3 = useMemo(() => Uint8Array.from(a.db.flatMap((row) => row.map((v) => (v == null ? 0 : 1)))), [a])
  const marks = useMemo((): Marker3D[] => {
    const at = (u: number, v: number) => {
      const iu = a.u.reduce((b, x, k) => (Math.abs(x - u) < Math.abs(a.u[b] - u) ? k : b), 0), iv = a.v.reduce((b, x, k) => (Math.abs(x - v) < Math.abs(a.v[b] - v) ? k : b), 0)
      return z3[iv * a.u.length + iu]
    }
    const out: Marker3D[] = []
    if (a.truth_uv) out.push({ x: a.truth_uv[0], y: a.truth_uv[1] ?? 0, z: at(a.truth_uv[0], a.truth_uv[1] ?? 0), color: TRUTH, kind: 'pin', label: 'truth' })
    if (a.peak_uv[0] != null) out.push({ x: a.peak_uv[0], y: a.peak_uv[1] ?? 0, z: at(a.peak_uv[0], a.peak_uv[1] ?? 0), color: T.ink, kind: 'bead' })
    return out
  }, [a, z3])
  const cut = which === 'map' ? null : a.cuts?.[which] ?? null
  const path = useMemo(() => {
    if (!cut) return null
    const r = Math.PI / 180
    const pts = cut.deg.map((d, i): [number, number, number] => {
      const az = which === 'azimuth' ? d : (cut.at_azimuth_deg ?? 0), el = which === 'azimuth' ? (cut.at_elevation_deg ?? 0) : d
      return [Math.cos(el * r) * Math.sin(az * r), Math.sin(el * r), Math.max(0, cut.db[i] + 30)]
    })
    return { pts, color: '#eb6834' }
  }, [cut, which])
  const lobePlane = useMemo(() => (lobe ? { z: 27, label: '-3 dB: the main lobe' } : null), [lobe])
  const hover = (u: number, v: number, h: number) => `u ${u.toFixed(2)}, v ${v.toFixed(2)}: ${h <= 0 ? '≤ -30' : (h - 30).toFixed(1)} dB`
  const seg3 = (on: boolean): React.CSSProperties => ({ padding: '4px 11px', fontSize: 11.5, fontWeight: 750, border: 'none', cursor: 'pointer',
                                                       background: on ? '#14232B' : '#fff', color: on ? '#fff' : T.ink })
  const what = which === 'map' ? 'Angle spectrum' : which === 'azimuth' ? 'Azimuth cut' : 'Elevation cut'
  const sub = which === 'map' ? 'u across the panel (+ left), v up; height and colour: the level, 0 dB at the peak'
    : which === 'azimuth' ? `the azimuth cut (orange) at elevation ${(cut?.at_elevation_deg ?? 0).toFixed(1)}°, across the full spectrum`
      : `the elevation cut (orange) at azimuth ${(cut?.at_azimuth_deg ?? 0).toFixed(1)}°, across the full spectrum`
  const surf = (h: number, interactive: boolean) => (
    <Surface3D z={z3} nx={a.u.length} ny={a.v.length} xs={a.u} ys={a.v} zMax={30} zOffset={-30} square xLabel="u (+ left)" yLabel="v (+ up)" zLabel="level (dB)"
      ramp={rampAt} markers={marks} height={h} interactive={interactive} hoverText={hover} plane={lobePlane} view={interactive ? v3 : '3d'} mask={mask3} path={path} />
  )
  return (
    <div>
      <button data-angle-3d-open onClick={() => setBig(true)} title="Open in 3D"
        style={{ position: 'relative', display: 'block', width: '100%', padding: 0, border: '1px solid ' + T.bd, borderRadius: 10, background: SURFACE, cursor: 'zoom-in', overflow: 'hidden' }}>
        {surf(300, false)}
        <span style={{ position: 'absolute', right: 10, top: 10, background: T.ink, color: '#fff', fontSize: 11.5, fontWeight: 750, borderRadius: 999, padding: '4px 11px' }}>click to open in 3D</span>
      </button>
      {big && (
        <Viewer3D title={`${what} in 3D`} onClose={() => setBig(false)} sub={sub}
          toolbar={<>
            <div role="group" aria-label="View" style={{ display: 'inline-flex', border: '1px solid ' + T.bd, borderRadius: 8, overflow: 'hidden' }}>
              {([['3d', '3D'], ['top', 'From above'], ['range', 'Side: u'], ['speed', 'Side: v']] as const).map(([k, l]) => (
                <button key={k} aria-pressed={v3 === k} onClick={() => setV3(k)} style={seg3(v3 === k)}>{l}</button>))}
            </div>
            <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 11.5, fontWeight: 700, color: T.ink, border: '1px solid ' + T.bd, borderRadius: 999, padding: '3px 10px', cursor: 'pointer', background: '#fff' }}>
              <input type="checkbox" checked={lobe} onChange={(e) => setLobe(e.target.checked)} style={{ margin: 0 }} /> -3 dB plane</label>
          </>}
          legend={<>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 6, background: TRUTH }} />true direction</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 5, background: T.ink }} />estimate (the peak)</span>
            {path && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 16, height: 4, borderRadius: 2, background: '#eb6834' }} />{what.toLowerCase()}</span>}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 14, height: 8, background: 'rgba(235,104,52,.25)', border: '1px solid #eb6834' }} />-3 dB: what rises through it is the main lobe</span>
          </>}>
          {(h) => surf(h, true)}
        </Viewer3D>
      )}
    </div>
  )
}

/** Ground truth beside the estimate, per target, for one frame: one block per target (its status and echo strength),
 *  then one row per quantity - what it means, the true value, the estimate and how far off it is, in plain units.
 *  A target without a detection shows its truth, its expected SNR and the threshold it had to cross. */
export function EstimateTable({ truths, dets, mono }: { truths: SenseTruth[]; dets: SenseDetection[]; mono: boolean }) {
  const rows = truths.filter((t) => !t.mover)
  const n = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d))
  const off = (e: number | null | undefined, unit: string, d: number) => {
    if (e == null || !Number.isFinite(e)) return null
    const m = Math.abs(e)
    if (unit === 'm' && m < 1) return `${(m * 100).toFixed(0)} cm`
    return `${m.toFixed(d)} ${unit}`
  }
  const th: React.CSSProperties = { textAlign: 'left', fontWeight: 750, fontSize: 10.5, color: T.mut, padding: '6px 10px',
                                    background: 'rgba(238,243,244,.7)', whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '7px 10px', borderTop: '1px solid ' + T.bd, verticalAlign: 'middle', fontVariantNumeric: 'tabular-nums' }
  const num: React.CSSProperties = { ...td, textAlign: 'right', fontSize: 12.5, fontWeight: 750, whiteSpace: 'nowrap' }
  return (
    <div data-estimate-table style={{ display: 'grid', gap: 12 }}>
      {rows.map((t) => {
        const d = t.detection != null ? dets[t.detection] : undefined
        const a = d?.angle
        const lines: { q: string; what: string; tru: string; est: string; err: string | null; unit: string }[] = [
          { q: mono ? 'Range' : 'Path length', what: mono ? 'distance from the gNB to the target' : 'gNB → target → receiver, in total',
            tru: n(t.range_m, 2), est: d ? n(d.range_m, 2) : '—', err: d ? off(t.range_error_m, 'm', 2) : null, unit: 'm' },
          { q: 'Speed', what: 'towards or away from the radar (+ away)', tru: n(t.velocity_mps, 2), est: d ? n(d.velocity_mps, 2) : '—',
            err: d ? off(t.velocity_error_mps, 'm/s', 2) : null, unit: 'm/s' },
          { q: 'Doppler', what: 'frequency shift its motion causes', tru: n(t.doppler_hz, 0), est: d?.doppler_hz != null ? n(d.doppler_hz, 0) : '—',
            err: d ? off(t.doppler_error_hz, 'Hz', 0) : null, unit: 'Hz' },
        ]
        if (a?.angle_kind === 'cone') {
          lines.push({ q: 'Direction', what: 'angle from the array axis (a cone)', tru: n(a.truth_cone_deg), est: n(a.est_cone_deg),
                       err: off(t.angle_error_deg, '°', 1), unit: '°' })
        } else if (a?.est_azel) {
          const ta = a.truth_azel
          lines.push({ q: 'Azimuth', what: 'left or right of where the antenna points (+ left)', tru: n(ta?.[0]), est: n(a.est_azel[0]),
                       err: ta ? off(a.est_azel[0] - ta[0], '°', 1) : null, unit: '°' })
          lines.push({ q: 'Elevation', what: 'above or below the antenna (+ up)', tru: n(ta?.[1]), est: n(a.est_azel[1]),
                       err: ta ? off(a.est_azel[1] - ta[1], '°', 1) : null, unit: '°' })
        } else {
          lines.push({ q: 'Direction', what: d ? 'not measured: one antenna cannot tell direction' : 'not detected', tru: '—', est: '—', err: null, unit: '' })
        }
        return (
          <div key={t.target} data-estimate-row={t.target} style={{ border: '1px solid ' + T.bd, borderRadius: 10, overflow: 'hidden', background: 'rgba(255,255,255,.7)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '9px 12px' }}>
              <span style={{ fontSize: 14, fontWeight: 850, color: T.ink }}>{t.target}</span>
              <span style={{ fontSize: 11, fontWeight: 800, borderRadius: 999, padding: '2px 9px',
                             color: d ? '#0B6B4A' : '#B3272C', background: d ? '#E3F4EC' : '#FBE7E7' }}>{d ? '✓ detected' : t.status}</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {d ? <>
                  <span title="Signal-to-noise ratio: how far the echo stands above the noise" style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, background: '#EEF3F4', borderRadius: 6, padding: '3px 8px' }}>
                    echo over noise (SNR) <b style={{ color: T.ink }}>{n(d.snr_db)} dB</b></span>
                  <span title="Peak-to-background ratio: how far the peak stands above the cells around it" style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, background: '#EEF3F4', borderRadius: 6, padding: '3px 8px' }}>
                    peak over surroundings (PBR) <b style={{ color: T.ink }}>{n(d.pbr_db)} dB</b></span>
                </> : <>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, background: '#EEF3F4', borderRadius: 6, padding: '3px 8px' }}>
                    expected SNR <b style={{ color: T.ink }}>{n(t.expected_snr_db)} dB</b></span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, background: '#EEF3F4', borderRadius: 6, padding: '3px 8px' }}>
                    needed <b style={{ color: T.ink }}>{n(t.threshold_db)} dB</b></span>
                </>}
              </span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, fontWeight: 650, color: T.ink }}>
                <thead><tr>
                  <th style={th}>Measured</th>
                  <th style={{ ...th, textAlign: 'right' }}>True</th>
                  <th style={{ ...th, textAlign: 'right' }}>Estimated</th>
                  <th style={{ ...th, textAlign: 'right' }}>Off by</th>
                </tr></thead>
                <tbody>{lines.map((l) => (
                  <tr key={l.q}>
                    <td style={td}><div style={{ fontWeight: 800 }}>{l.q}{l.unit ? <span style={{ color: T.mut, fontWeight: 650 }}> ({l.unit})</span> : null}</div>
                      <div style={{ fontSize: 10.5, color: T.mut, fontWeight: 600 }}>{l.what}</div></td>
                    <td style={num}>{l.tru}</td>
                    <td style={{ ...num, color: '#0E7C86' }}>{l.est}</td>
                    <td style={{ ...num, color: T.mut, fontWeight: 700 }}>{l.err ?? '—'}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Earlier runs side by side: their settings, scores and runtime, for the pair shown. */
export function RunsCompare({ runs, pairKey, current, onOpen, limit = 6 }: {
  runs: SenseRunSummary[]; pairKey: string; current: string; onOpen: (run: string) => void; limit?: number
}) {
  const [all, setAll] = useState(false)
  const n = (x: number | null | undefined, d = 1, u = '') => (x == null ? '—' : `${x.toFixed(d)}${u}`)
  const th: React.CSSProperties = { textAlign: 'right', fontWeight: 750, fontSize: 10.5, color: T.mut, padding: '7px 9px', background: 'rgba(238,243,244,.7)', whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { textAlign: 'right', padding: '6px 9px', borderTop: '1px solid ' + T.bd, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
  const when = (r: string) => r.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$3/$2 $4:$5')
  const shown = all ? runs : runs.slice(0, limit)
  const heads: [string, boolean][] = [['Run', false], ['Panel', false], ['False-alarm rate', true], ['Missed', true], ['False alarms', true],
    ['Range err 90%', true], ['Speed err 90%', true], ['Doppler err 90%', true], ['Angle err 90%', true], ['Azimuth lobe', true],
    ['Elevation lobe', true], ['PBR median', true], ['Runtime', true]]
  return (
    <div>
      <div style={{ overflowX: 'auto', border: '1px solid ' + T.bd, borderRadius: 10, background: 'rgba(255,255,255,.55)' }}>
        <table data-runs-compare style={{ borderCollapse: 'collapse', fontSize: 11.5, fontWeight: 650, color: T.ink, width: '100%' }}>
          <thead><tr>{heads.map(([h, num]) => <th key={h} style={{ ...th, textAlign: num ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
          <tbody>
            {shown.map((r) => {
              const p = r.detected.find((x) => x.pair === pairKey) ?? r.detected[0]
              const s: Record<string, number | null> = p?.scores ?? {}
              const on = r.run === current
              return (
                <tr key={r.run} data-run-row={r.run} onClick={() => onOpen(r.run)} title="Open this run"
                    style={{ cursor: 'pointer', background: on ? '#FDF1DC' : 'transparent' }}>
                  <td style={{ ...td, textAlign: 'left', fontWeight: 800, boxShadow: on ? 'inset 3px 0 0 #E09A1F' : undefined }}>{when(r.run)}</td>
                  <td style={{ ...td, textAlign: 'left' }}>{r.panel ?? '—'}</td>
                  <td style={td}>{r.pfa != null ? r.pfa.toExponential(0) : '—'}</td>
                  <td style={td}>{s.missed != null && s.target_frames != null ? `${s.missed}/${s.target_frames}` : '—'}</td>
                  <td style={td}>{s.false_alarms != null && s.detections != null ? `${s.false_alarms}/${s.detections}` : '—'}</td>
                  <td style={td}>{n(s.range_error_p90_m, 2, ' m')}</td>
                  <td style={td}>{n(s.velocity_error_p90_mps, 2, ' m/s')}</td>
                  <td style={td}>{n(s.doppler_error_p90_hz, 1, ' Hz')}</td>
                  <td style={td}>{n(s.angle_error_p90_deg, 1, '°')}</td>
                  <td style={td}>{n(r.azimuth_width_deg, 1, '°')}</td>
                  <td style={td}>{n(r.elevation_width_deg, 1, '°')}</td>
                  <td style={td}>{n(s.pbr_median_db, 1, ' dB')}</td>
                  <td style={td}>{n(r.runtime_s, 0, ' s')}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {runs.length > limit && (
        <button onClick={() => setAll(!all)}
          style={{ marginTop: 8, border: '1px solid ' + T.bd, background: '#fff', borderRadius: 8, padding: '4px 12px', fontSize: 11.5, fontWeight: 750, cursor: 'pointer', color: T.ink }}>
          {all ? 'Show the latest only' : `Show all ${runs.length} runs`}</button>
      )}
    </div>
  )
}
