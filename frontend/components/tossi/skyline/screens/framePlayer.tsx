/**
 * The run as a playable sequence of frames: a timeline strip (one cell per frame, coloured by its outcome), the scene
 * from above at the current frame (gNB, each target's path so far and where it truly is, where the radar put it, the
 * measured range as a ring, the confirmed track), and range over time with a cursor on the current frame. Positions
 * are the run's own ENU metres; track positions come back from their longitude/latitude around the run's origin.
 */
import { useMemo, useState } from 'react'
import { T } from './panelKit'

const TRUTH = '#e34948', DET = '#14232B', TRACK = '#0E7C86', GNB = '#2a78d6', FA = '#eda100'

type Frame = { t_s: number; truth: any[]; detections: any[]; metrics: Record<string, number> }
type Track = { id: number; label?: string | null; confirmed: boolean; t_s: number[]; range_m: number[]; lonlat?: [number, number][] }

/** One cell per frame: green all targets found, amber a target missed, red a false alarm (red wins). */
export function FrameStrip({ frames, idx, onPick }: { frames: Frame[]; idx: number; onPick: (i: number) => void }) {
  return (
    <div data-frame-strip style={{ display: 'flex', gap: 2, height: 14 }}>
      {frames.map((f, i) => {
        const m = f.metrics
        const c = m.false_alarms > 0 ? '#e34948' : m.detected < m.targets ? '#eda100' : '#1baf7a'
        return <button key={i} onClick={() => onPick(i)} title={`frame ${i + 1} · ${f.t_s.toFixed(1)} s · ${m.detected}/${m.targets} detected${m.false_alarms ? ` · ${m.false_alarms} false alarm${m.false_alarms > 1 ? 's' : ''}` : ''}`}
          style={{ flex: 1, border: 'none', padding: 0, cursor: 'pointer', borderRadius: 3, background: c, opacity: i === idx ? 1 : 0.45,
                   outline: i === idx ? '2px solid #14232B' : 'none', outlineOffset: 1 }} />
      })}
    </div>
  )
}

function useScene(frames: Frame[], tracks: Track[], origin: [number, number] | null) {
  return useMemo(() => {
    const names = Array.from(new Set(frames.flatMap((f) => f.truth.filter((t) => !t.mover).map((t) => t.target as string))))
    const trail: Record<string, ([number, number] | null)[]> = {}
    names.forEach((n) => { trail[n] = frames.map((f) => { const t = f.truth.find((x) => x.target === n); return t?.enu_m ? [t.enu_m[0], t.enu_m[1]] : null }) })
    let tx: [number, number] | null = null, rx: [number, number] | null = null
    for (const f of frames) for (const d of f.detections) {
      const pts = d.paths?.[0]?.points
      if (pts?.length) { tx = [pts[0][0], pts[0][1]]; rx = [pts[pts.length - 1][0], pts[pts.length - 1][1]]; break }
    }
    const toEnu = (ll: [number, number]): [number, number] => {
      if (!origin) return [0, 0]
      const [lon0, lat0] = origin
      return [(ll[0] - lon0) * Math.cos(lat0 * Math.PI / 180) * 111320, (ll[1] - lat0) * 110540]
    }
    const trk = tracks.filter((t) => t.confirmed && t.lonlat && origin).map((t) => ({ ...t, enu: t.lonlat!.map(toEnu) }))
    const all: [number, number][] = [...Object.values(trail).flat().filter(Boolean) as [number, number][],
      ...frames.flatMap((f) => f.detections.filter((d) => d.enu_m).map((d) => [d.enu_m[0], d.enu_m[1]] as [number, number])),
      ...(tx ? [tx] : []), ...(rx ? [rx] : [])]
    const xs = all.map((p) => p[0]), ys = all.map((p) => p[1])
    return { names, trail, tx, rx, trk, box: all.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, 1, 0, 1] }
  }, [frames, tracks, origin])
}

/** The scene from above at frame idx. */
export function FramePlan({ frames, tracks, origin, idx, mono, big = false }: {
  frames: Frame[]; tracks: Track[]; origin: [number, number] | null; idx: number; mono: boolean; big?: boolean
}) {
  const sc = useScene(frames, tracks, origin)
  const W = big ? 900 : 560, H = big ? 560 : 360, pad = 34
  const [x0, x1, y0, y1] = sc.box
  const span = Math.max(x1 - x0, y1 - y0, 50) * 1.12
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
  const k = Math.min((W - 2 * pad) / span, (H - 2 * pad) / span)
  const px = (x: number) => W / 2 + (x - cx) * k, py = (y: number) => H / 2 - (y - cy) * k
  const f = frames[idx]
  // A scale bar of a round length about a fifth of the width.
  const raw = (W / 5) / k, p10 = 10 ** Math.floor(Math.log10(raw)), bar = [1, 2, 5, 10].map((m) => m * p10).find((q) => q >= raw) ?? 10 * p10
  const t = f.t_s
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block', background: '#fcfcfb', borderRadius: 10, border: '1px solid ' + T.bd }}
         role="img" aria-label="Scene from above">
      {/* grid */}
      {Array.from({ length: 9 }, (_, i) => <line key={'g' + i} x1={0} x2={W} y1={(i + 1) * H / 10} y2={(i + 1) * H / 10} stroke="#EEF3F4" />)}
      {Array.from({ length: 14 }, (_, i) => <line key={'v' + i} y1={0} y2={H} x1={(i + 1) * W / 15} x2={(i + 1) * W / 15} stroke="#EEF3F4" />)}
      {/* each target's whole path, faint; the part flown so far, solid */}
      {sc.names.map((n) => {
        const pts = sc.trail[n]
        const all = pts.filter(Boolean) as [number, number][]
        const past = pts.slice(0, idx + 1).filter(Boolean) as [number, number][]
        return (
          <g key={n}>
            <polyline points={all.map((p) => `${px(p[0])},${py(p[1])}`).join(' ')} fill="none" stroke={TRUTH} strokeOpacity={0.18} strokeWidth={2} strokeDasharray="4 4" />
            <polyline points={past.map((p) => `${px(p[0])},${py(p[1])}`).join(' ')} fill="none" stroke={TRUTH} strokeOpacity={0.55} strokeWidth={2} />
          </g>
        )
      })}
      {/* the confirmed track up to now */}
      {sc.trk.map((tr) => {
        const pts = tr.enu.filter((_, i) => tr.t_s[i] <= t + 1e-6)
        return pts.length > 1 ? <polyline key={tr.id} points={pts.map((p) => `${px(p[0])},${py(p[1])}`).join(' ')} fill="none" stroke={TRACK} strokeWidth={2.5} /> : null
      })}
      {/* the gNB, the measured range as a ring (monostatic), the line of sight to each detection */}
      {sc.tx && f.detections.map((d, i) => d.enu_m ? (
        <g key={'d' + i}>
          {mono && <circle cx={px(sc.tx![0])} cy={py(sc.tx![1])} r={d.range_m * k} fill="none" stroke={d.target ? DET : FA} strokeOpacity={0.25} strokeDasharray="3 4" />}
          <line x1={px(sc.tx![0])} y1={py(sc.tx![1])} x2={px(d.enu_m[0])} y2={py(d.enu_m[1])} stroke={d.target ? DET : FA} strokeOpacity={0.3} />
        </g>) : null)}
      {sc.tx && <g>
        <rect x={px(sc.tx[0]) - 7} y={py(sc.tx[1]) - 7} width={14} height={14} rx={3} fill={GNB} stroke="#fff" strokeWidth={2} />
        <text x={px(sc.tx[0])} y={py(sc.tx[1]) + 22} fontSize="11" fontWeight="800" fill={GNB} textAnchor="middle">gNB</text>
      </g>}
      {!mono && sc.rx && <g>
        <rect x={px(sc.rx[0]) - 7} y={py(sc.rx[1]) - 7} width={14} height={14} rx={3} fill="#7c3aed" stroke="#fff" strokeWidth={2} />
        <text x={px(sc.rx[0])} y={py(sc.rx[1]) + 22} fontSize="11" fontWeight="800" fill="#7c3aed" textAnchor="middle">receiver</text>
      </g>}
      {/* where each target truly is now, and where the radar put it */}
      {sc.names.map((n) => {
        const p = sc.trail[n][idx]
        return p ? <g key={'t' + n}>
          <circle cx={px(p[0])} cy={py(p[1])} r={8} fill="#fff" stroke={TRUTH} strokeWidth={2.5} />
          <text x={px(p[0]) + 12} y={py(p[1]) - 10} fontSize="11.5" fontWeight="800" fill={TRUTH}>{n}</text>
        </g> : null
      })}
      {f.detections.map((d, i) => d.enu_m ? (
        <g key={'x' + i} stroke={d.target ? DET : FA} strokeWidth={2.5}>
          <line x1={px(d.enu_m[0]) - 5} x2={px(d.enu_m[0]) + 5} y1={py(d.enu_m[1]) - 5} y2={py(d.enu_m[1]) + 5} />
          <line x1={px(d.enu_m[0]) + 5} x2={px(d.enu_m[0]) - 5} y1={py(d.enu_m[1]) - 5} y2={py(d.enu_m[1]) + 5} />
        </g>) : null)}
      {/* north and scale */}
      <g transform={`translate(${W - 26}, 26)`}>
        <path d="M0,-12 L6,6 L0,2 L-6,6 Z" fill="#14232B" />
        <text y={20} fontSize="10" fontWeight="800" fill="#14232B" textAnchor="middle">N</text>
      </g>
      <g transform={`translate(16, ${H - 16})`}>
        <line x1={0} x2={bar * k} y1={0} y2={0} stroke="#14232B" strokeWidth={2} />
        <line x1={0} x2={0} y1={-4} y2={4} stroke="#14232B" strokeWidth={2} /><line x1={bar * k} x2={bar * k} y1={-4} y2={4} stroke="#14232B" strokeWidth={2} />
        <text x={bar * k / 2} y={-6} fontSize="10" fontWeight="750" fill="#14232B" textAnchor="middle">{bar} m</text>
      </g>
      <text x={W - 12} y={H - 10} fontSize="11" fontWeight="800" fill="#14232B" textAnchor="end">t = {t.toFixed(1)} s</text>
    </svg>
  )
}

/** Range (or path length) over time: each target's truth, every detection, confirmed tracks, a cursor at frame idx. */
export function RangeTime({ frames, tracks, idx, mono, onPick, big = false }: {
  frames: Frame[]; tracks: Track[]; idx: number; mono: boolean; onPick: (i: number) => void; big?: boolean
}) {
  const [hi, setHi] = useState<number | null>(null)
  const W = big ? 900 : 560, H = big ? 520 : 360, L = 46, R = 12, Tp = 12, B = 32
  const ts = frames.map((f) => f.t_s)
  const names = Array.from(new Set(frames.flatMap((f) => f.truth.filter((t) => !t.mover).map((t) => t.target as string))))
  const ranges = [...frames.flatMap((f) => f.truth.filter((t) => !t.mover).map((t) => t.range_m)), ...frames.flatMap((f) => f.detections.map((d) => d.range_m))]
  const rMin = Math.max(0, Math.floor(Math.min(...ranges) / 50) * 50), rMax = Math.ceil(Math.max(...ranges) / 50) * 50
  const t0 = ts[0], t1 = ts[ts.length - 1] || 1
  const sx = (t: number) => L + (t - t0) / (t1 - t0 || 1) * (W - L - R)
  const sy = (r: number) => Tp + (1 - (r - rMin) / (rMax - rMin || 1)) * (H - Tp - B)
  const step = (rMax - rMin) / 5 > 100 ? 100 : 50
  const yt: number[] = []; for (let v = rMin; v <= rMax + 1e-6; v += step) yt.push(v)
  const xt = [0, 0.25, 0.5, 0.75, 1].map((q) => t0 + q * (t1 - t0))
  const cur = hi ?? idx
  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block', background: '#fcfcfb', borderRadius: 10, border: '1px solid ' + T.bd, cursor: 'pointer' }}
           role="img" aria-label="Range over time"
           onMouseMove={(e) => {
             const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect(), x = (e.clientX - b.left) * W / b.width
             if (x < L || x > W - R) { setHi(null); return }
             const tt = t0 + (x - L) / (W - L - R) * (t1 - t0)
             setHi(ts.reduce((bi, v, i) => (Math.abs(v - tt) < Math.abs(ts[bi] - tt) ? i : bi), 0))
           }} onMouseLeave={() => setHi(null)} onClick={() => { if (hi != null) onPick(hi) }}>
        {yt.map((v) => <g key={v}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} stroke="#EEF3F4" />
          <text x={L - 6} y={sy(v) + 3.5} fontSize="10.5" fontWeight="650" fill={T.mut} textAnchor="end">{v}</text></g>)}
        {xt.map((v, i) => <text key={i} x={sx(v)} y={H - 14} fontSize="10.5" fontWeight="650" fill={T.mut} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}>{v.toFixed(0)} s</text>)}
        <text x={(L + W - R) / 2} y={H - 2} fontSize="10.5" fontWeight="700" fill={T.mut} textAnchor="middle">time</text>
        <text x={12} y={(Tp + H - B) / 2} fontSize="10.5" fontWeight="700" fill={T.mut} textAnchor="middle" transform={`rotate(-90 12 ${(Tp + H - B) / 2})`}>{mono ? 'range' : 'path length'} (m)</text>
        {names.map((n) => (
          <polyline key={n} fill="none" stroke={TRUTH} strokeWidth={2} strokeOpacity={0.8}
            points={frames.map((f) => { const t = f.truth.find((x) => x.target === n); return t ? `${sx(f.t_s)},${sy(t.range_m)}` : null }).filter(Boolean).join(' ')} />
        ))}
        {tracks.filter((t) => t.confirmed).map((t) => (
          <polyline key={t.id} fill="none" stroke={TRACK} strokeWidth={2} strokeDasharray="6 3" points={t.t_s.map((tt, i) => `${sx(tt)},${sy(t.range_m[i])}`).join(' ')} />
        ))}
        {frames.flatMap((f, i) => f.detections.map((d, j) => (
          <circle key={`${i}-${j}`} cx={sx(f.t_s)} cy={sy(d.range_m)} r={i === idx ? 5 : 3.2} fill={d.target ? DET : FA} stroke="#fff" strokeWidth={1} />
        )))}
        <line x1={sx(ts[cur])} x2={sx(ts[cur])} y1={Tp} y2={H - B} stroke={hi != null ? T.dim : '#14232B'} strokeWidth={hi != null ? 1 : 1.5} />
      </svg>
      <div style={{ position: 'absolute', right: 10, top: 8, background: '#14232B', color: '#fff', fontSize: 11, fontWeight: 700, borderRadius: 6, padding: '3px 8px', pointerEvents: 'none' }}>
        frame {cur + 1} · {ts[cur].toFixed(1)} s{hi != null ? ' · click to go' : ''}
      </div>
    </div>
  )
}

/** The legend shared by both views. */
export function PlayerLegend({ mono }: { mono: boolean }) {
  const item = (sw: React.ReactNode, label: string) => <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>{sw}{label}</span>
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11, fontWeight: 650, color: T.mut }}>
      {item(<span style={{ width: 10, height: 10, borderRadius: 6, border: `2.5px solid ${TRUTH}` }} />, 'true position / range')}
      {item(<span style={{ fontWeight: 900, color: DET }}>×</span>, 'detection')}
      {item(<span style={{ fontWeight: 900, color: FA }}>×</span>, 'false alarm')}
      {item(<span style={{ width: 14, height: 0, borderTop: `2.5px solid ${TRACK}` }} />, 'confirmed track')}
      {item(<span style={{ width: 10, height: 10, borderRadius: 3, background: GNB }} />, mono ? 'gNB (transmits and listens)' : 'transmitting gNB')}
      {mono && item(<span style={{ width: 14, height: 10, borderRadius: 7, border: '1.5px dashed #9AAAB1' }} />, 'measured range')}
    </div>
  )
}

