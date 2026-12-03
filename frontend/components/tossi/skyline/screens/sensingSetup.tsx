// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Sensing setup - what a sensing run is made of, set where the scene is made.
 *
 * The Scenario Builder holds it: which way each gNB antenna faces, the targets (drones, people,
 * vehicles, each a 3GPP TR 38.901 sensing-target model, standing still or flying a route) and
 * the sensing coverage map (where a target of one kind would be detected). The Sensing pages
 * read all three and only run the radar.
 *
 * Targets are saved beside the scene (targets.json), not in it: a Build makes a new scene, so a
 * target inside the package could only be moved by rebuilding the city. The antenna direction
 * for sensing is kept per scene in this browser, under the key the Sensing pages read.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  mapApi, isError, pollJob,
  type SensingTarget, type TargetClass, type SenseConfig, type RcsView, type SenseCoverage,
} from '../lib/mapApi'
import { T, S, Section, Hint } from './panelKit'

export const CLASS_LABEL: Record<TargetClass, string> = {
  'uav-small': 'Small drone (0.3 m)',
  'uav-large': 'Large drone (1.6 m)',
  human: 'Person',
  vehicle: 'Car',
  agv: 'Factory robot (AGV)',
  constant: 'Fixed RCS',
}
export const CLASS_HEIGHT: Record<TargetClass, number> = {
  'uav-small': 60, 'uav-large': 80, human: 1.5, vehicle: 0.8, agv: 0.5, constant: 30,
}

export type MapTarget = { id: string; name: string; lonlat: [number, number]; heightAGL: number;
                          target: { cls: TargetClass; speed_mps: number; heading_deg: number; climb_mps: number; turn_dps?: number; rcs_dbsm: number
                                    route?: [number, number, number][] | null; route_loop?: boolean; bank?: boolean } }

export function toSaved(t: MapTarget): SensingTarget {
  return {
    id: t.id, name: t.name, cls: t.target.cls, lonlat: t.lonlat, height_m: +t.heightAGL || 0,
    speed_mps: +t.target.speed_mps || 0, heading_deg: +t.target.heading_deg || 0,
    climb_mps: +t.target.climb_mps || 0, turn_dps: +(t.target.turn_dps ?? 0) || 0,
    // in the order the backend stores them, so "unsaved changes" compares like with like
    ...(t.target.route && t.target.route.length >= 2 ? { route: t.target.route, route_loop: !!t.target.route_loop } : {}),
    ...(t.target.bank ? { bank: true } : {}),
    ...(t.target.cls === 'constant' ? { rcs_dbsm: +t.target.rcs_dbsm || 0 } : {}),
  }
}

/** The key the antenna directions chosen for sensing are kept under, per scene. */
export const azimuthKey = (sceneId: string) => `skyline.sensing.azimuth.${sceneId}`
export function readAzimuths(sceneId: string | null | undefined): Record<string, number> {
  if (!sceneId) return {}
  try { return JSON.parse(localStorage.getItem(azimuthKey(sceneId)) || '{}') || {} } catch { return {} }
}

/** The scene's antenna directions as saved on the server, so every browser senses with the same ones (they were
 *  kept in one browser only: another browser sensed with the antenna facing north). This browser's copy is
 *  refreshed from the server; a direction that only this browser has, with nothing saved yet, is sent up once. */
export async function syncAzimuths(sceneId: string): Promise<Record<string, number>> {
  const local = readAzimuths(sceneId)
  const r = await mapApi.antenna(sceneId)
  if (isError(r)) return local
  if (r.saved) {
    const server = r.azimuth_deg || {}
    try { localStorage.setItem(azimuthKey(sceneId), JSON.stringify(server)) } catch { /* the server has it */ }
    return server
  }
  if (Object.keys(local).length) void mapApi.saveAntenna(sceneId, local)
  return local
}

/** A field's name, as the Scenario Builder's fields carry it (panelKit's FieldLabel). */
export function Label({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>{children}</div>
}

export function Num({ value, onChange, unit, width = 64, title, step }: {
  value: number; onChange: (v: number) => void; unit: string; width?: number; title: string; step?: number
}) {
  return (
    <label title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11.5, color: T.mut, fontWeight: 650 }}>
      <input type="number" value={Number.isFinite(value) ? value : 0} step={step ?? 1}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ width, padding: '4px 6px', borderRadius: 6, border: '1px solid ' + T.bd, fontSize: 12,
                 fontWeight: 650, color: T.ink, background: '#fff', fontFamily: 'inherit' }} />
      {unit}
    </label>
  )
}

export function Pick<V extends string | number>({ label, value, onChange, options }: {
  label: string; value: V; onChange: (v: V) => void; options: { v: V; label: string }[]
}) {
  return (
    <label style={{ display: 'block', minWidth: 0 }}>
      <Label>{label}</Label>
      <select value={String(value)}
        onChange={(e) => {
          const hit = options.find((o) => String(o.v) === e.target.value)
          if (hit) onChange(hit.v)
        }}
        /* panelKit's SelectField style, so a typed choice here reads like every other field in the Builder. */
        style={{ width: '100%', border: '1px solid ' + T.bd, borderRadius: 8, padding: '6px 9px',
                 fontSize: 13, fontWeight: 600, fontFamily: 'inherit', color: T.ink, background: T.card }}>
        {options.map((o) => <option key={String(o.v)} value={String(o.v)}>{o.label}</option>)}
      </select>
    </label>
  )
}

export function Chip({ fg, bg, children, title }: { fg: string; bg: string; children: React.ReactNode; title?: string }) {
  return <span title={title} style={{ display: 'inline-block', fontSize: 11, fontWeight: 750, color: fg, background: bg,
                               borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>{children}</span>
}

/** Compass name of an azimuth (degrees clockwise from north). */
export function compass(az: number): string {
  const n = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']
  return n[Math.round((((az % 360) + 360) % 360) / 45) % 8]
}

/** Which way the antenna points, and the +-50 degree sector it sees best, on a small compass. */
export function AntennaCompass({ az }: { az: number }) {
  const R = 30, c = 36
  const pt = (deg: number, r: number) => [c + r * Math.sin((deg * Math.PI) / 180), c - r * Math.cos((deg * Math.PI) / 180)]
  const [x1, y1] = pt(az - 50, R), [x2, y2] = pt(az + 50, R), [ax, ay] = pt(az, R - 4)
  return (
    <svg width={72} height={72} viewBox="0 0 72 72" role="img" aria-label={`Antenna faces ${compass(az)}`} style={{ flex: '0 0 auto' }}>
      <circle cx={c} cy={c} r={R} fill="#F3F7F8" stroke="#C9D6DA" />
      <path d={`M${c},${c} L${x1},${y1} A${R},${R} 0 0,1 ${x2},${y2} Z`} fill="rgba(14,124,134,.28)" stroke="#0E7C86" strokeWidth={1} />
      <line x1={c} y1={c} x2={ax} y2={ay} stroke="#0E7C86" strokeWidth={2.5} strokeLinecap="round" />
      <circle cx={c} cy={c} r={3.5} fill="#D9343A" />
      {(['N', 'E', 'S', 'W'] as const).map((l, i) => {
        const [tx, ty] = pt(i * 90, R + 0.5)
        return <text key={l} x={tx} y={ty + 3.5} textAnchor="middle" fontSize={9} fontWeight={800} fill="#5B6E77"
                     style={{ paintOrder: 'stroke', stroke: '#fff', strokeWidth: 3 }}>{l}</text>
      })}
    </svg>
  )
}

const btn = (primary: boolean, disabled?: boolean): React.CSSProperties => ({
  padding: '7px 11px', borderRadius: 9, fontSize: 12.5, fontWeight: 750, fontFamily: 'inherit',
  cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
  border: primary ? 'none' : '1px solid ' + T.bd,
  background: primary ? T.brandFill : '#fff', color: primary ? '#fff' : T.ink,
})

type CovPanel = 'own' | '4x4' | '8x8' | '16x16'

/** The Builder's Sensing setup: antenna direction, targets and the sensing coverage map, as three sections.
 *
 * `loadKey` changes whenever the map has just been given a scene (opened or restored): the saved targets
 * are put back on it then, after the scene, so they land on the map that shows it. */
export function SensingSetupSections({ sceneId, built, mapReady, nodeList, mode, post, loadKey, step, openStep, first,
                                       onSenseCoverageComputed, saveRef }: {
  sceneId: string | null; built: boolean; mapReady: boolean; nodeList: any[]; mode: string | null
  post: (msg: unknown) => void; loadKey: number; step: string; openStep: (k: string) => void; first: number
  /** A coverage map was just computed and drawn (the Builder photographs the scene for its card then). */
  onSenseCoverageComputed: () => void
  /** Set to "save the targets (and their routes) if they changed": the Builder's Save the scene calls it. */
  saveRef?: React.MutableRefObject<(() => Promise<string | null>) | null>
}) {
  const [cfg, setCfg] = useState<SenseConfig | null>(null)
  const [az, setAz] = useState<Record<string, number>>({})
  const [savedJson, setSavedJson] = useState('[]')
  const [newClass, setNewClass] = useState<TargetClass>('uav-large')
  const [error, setError] = useState<string | null>(null)
  const [rcsView, setRcsView] = useState<RcsView | null>(null)
  const [cov, setCov] = useState<SenseCoverage | null>(null)
  const [covShown, setCovShown] = useState(false)
  const [covMetric, setCovMetric] = useState<'pd' | 'snr'>('pd')
  const [covBusy, setCovBusy] = useState(false)
  const [covMsg, setCovMsg] = useState<string | null>(null)
  const [covPct, setCovPct] = useState<number | null>(null)
  const [covJob, setCovJob] = useState<string | null>(null)
  const [covIn, setCovIn] = useState<{ cls: Exclude<TargetClass, 'constant'>; height_m: number; speed_mps: number }>(
    { cls: 'uav-large', height_m: 80, speed_mps: 10 })
  const [covPanel, setCovPanel] = useState<CovPanel>('own')
  const [covCell, setCovCell] = useState<'own' | 'fr2-28ghz'>('own')
  const [covMode, setCovMode] = useState<'fast' | 'exact'>('fast')
  const [covExactCell, setCovExactCell] = useState(30)
  const [covPfa, setCovPfa] = useState(1e-6)
  const [covPower, setCovPower] = useState<'ran' | '3gpp'>('ran')

  const mapTargets = useMemo(() => nodeList.filter((n) => n?.type === 'target' && n.target) as MapTarget[], [nodeList])
  const placing = mode === 'target'
  const drawingRoute = mode === 'target-route'
  const current = useMemo(() => mapTargets.map(toSaved), [mapTargets])
  const dirty = JSON.stringify(current) !== savedJson
  const g = cfg?.gnb ?? null

  // A new scene: its gNB radio, its antenna directions, its coverage. Targets wait for the map (below).
  useEffect(() => {
    setCfg(null); setCov(null); setError(null)
    setAz(readAzimuths(sceneId))
    // A rebuild keeps the targets on the map; against the new scene they are unsaved until Save.
    setSavedJson('[]')
    if (!sceneId) return
    let live = true
    void (async () => {
      const a = await syncAzimuths(sceneId)
      if (live) setAz(a)
      const sc = await mapApi.senseConfig(sceneId)
      if (live && !isError(sc)) setCfg(sc)
      const c = await mapApi.sceneSenseCoverage(sceneId)
      if (live && !isError(c)) { setCov(c.result); setCovShown(!!c.result) }
    })()
    return () => { live = false }
  }, [sceneId])

  // The saved targets, onto the map that has just been given this scene.
  useEffect(() => {
    if (!mapReady || !sceneId || !loadKey) return
    let live = true
    void (async () => {
      const t = await mapApi.targets(sceneId)
      if (!live) return
      const saved = isError(t) ? [] : t.targets
      setSavedJson(JSON.stringify(saved))
      if (!isError(t)) loadedFor.current = sceneId
      post({ type: 'sk-load-targets', targets: saved })
    })()
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, loadKey])

  // The kind the next click places, told to the map whenever it changes.
  useEffect(() => {
    if (mapReady) post({ type: 'sk-target-defaults', cls: newClass, height: CLASS_HEIGHT[newClass] })
  }, [mapReady, newClass, post])
  useEffect(() => {
    if (newClass !== 'constant') setCovIn((c) => ({ ...c, cls: newClass, height_m: CLASS_HEIGHT[newClass] }))
  }, [newClass])

  // The sensing coverage on the map, as the metric chosen here.
  useEffect(() => {
    if (!mapReady || !cov || !covShown) return
    const img = cov.images[covMetric]
    post({ type: 'sk-load-coverage', sceneId, overlay: { ...cov, metric: covMetric, image: img, images: { [covMetric]: img } } })
  }, [mapReady, cov, covMetric, covShown, post, sceneId])

  const setTarget = (id: string, key: string, value: unknown) => post({ type: 'sk-set-node-target', id, key, value })
  const setHeight = (id: string, value: number) => post({ type: 'sk-set-node-height', id, value })

  async function save(): Promise<string | null> {
    if (!sceneId) return null
    setError(null)
    const r = await mapApi.saveTargets(sceneId, current)
    if (isError(r) || !r.ok) { const e = (r as any)?.error || 'could not save the targets'; setError(e); return e }
    setSavedJson(JSON.stringify(r.targets))
    return null
  }
  // Only once the saved targets have been read back for this scene, so an empty map never overwrites them.
  const loadedFor = useRef<string | null>(null)
  if (saveRef) saveRef.current = async () => (sceneId && built && dirty && loadedFor.current === sceneId ? save() : null)

  function setAzimuth(name: string, v: number, sceneAz: number) {
    if (!sceneId) return
    setAz((cur) => {
      const a = { ...cur }
      if (v === sceneAz) delete a[name]; else a[name] = v
      try { localStorage.setItem(azimuthKey(sceneId), JSON.stringify(a)) } catch { /* the server has it */ }
      return a
    })
    // saved with the scene, for every browser and every run
    const cur = { ...readAzimuths(sceneId) }
    if (v === sceneAz) delete cur[name]; else cur[name] = v
    void mapApi.saveAntenna(sceneId, cur)
  }

  async function showRcs(cls: TargetClass) {
    if (cls === 'constant') return
    setRcsView(null)
    const r = await mapApi.rcs(cls)
    if (!isError(r) && r.ok) setRcsView(r)
    else setError((r as any)?.error || 'could not compute the RCS')
  }

  const covRequest = {
    cls: covIn.cls, height_m: covIn.height_m, speed_mps: covIn.speed_mps, pfa: covPfa, n_symbols: 256,
    noise_figure_db: 5, tx_power: covPower, re_share: 1,
    panel: covPanel, cell: covCell, mode: covMode, exact_cell_m: covExactCell, azimuth_deg: az,
  }
  const covStale = cov?.request
    ? (Object.keys(covRequest) as (keyof typeof covRequest)[]).filter((k) => JSON.stringify((cov.request as any)[k]) !== JSON.stringify(covRequest[k]))
    : []

  function runCoverage() {
    if (!sceneId) return
    setCovMsg('Tracing where a target would be seen…')
    void followCoverage(sceneId, () => mapApi.senseCoverage(sceneId, covRequest))
  }

  /* A coverage run: started here, or found running for this scene (an earlier visit, another tab) and followed the
     same way, so its progress and Stop show again and its result lands on the map. */
  const covFollowing = useRef<string | null>(null)
  const sceneNow = useRef(sceneId)
  sceneNow.current = sceneId
  async function followCoverage(sid: string, start: string | (() => Promise<any>)) {
    setError(null); setCovBusy(true); setCovPct(null)
    try {
      let id = typeof start === 'string' ? start : null
      if (!id) {
        const r = await (start as () => Promise<any>)()
        if (isError(r) || !r?.ok) { setError((r as any)?.error || 'the coverage run did not start'); return }
        id = r.job_id as string
      }
      covFollowing.current = id
      setCovJob(id)
      const j = await pollJob(id, (jj) => { setCovMsg(jj.message || jj.state); setCovPct(typeof jj.pct === 'number' ? jj.pct : null) })
      if (isError(j)) { setError(j.error); return }
      if (j.state === 'cancelled') { setCovMsg('Cancelled.'); return }
      if (j.state !== 'done') { setError(j.error || j.message || `coverage ${j.state}`); return }
      if (sceneNow.current !== sid) return             // another scene is open now: this result is not about it
      const c = await mapApi.sceneSenseCoverage(sid)
      if (!isError(c) && c.result) { setCov(c.result); setCovShown(true); onSenseCoverageComputed() }
      setCovMsg(null)
    } finally {
      setCovBusy(false); setCovJob(null); covFollowing.current = null
    }
  }
  const followCovRef = useRef(followCoverage)
  followCovRef.current = followCoverage
  useEffect(() => {
    if (!sceneId) return
    let live = true
    void mapApi.jobs().then((js) => {
      if (!live || isError(js) || covFollowing.current) return
      const j = js.find((x) => x.scene_id === sceneId && x.kind === 'sense-coverage' && (x.state === 'running' || x.state === 'queued'))
      if (j) { setCovMsg(j.message || 'Mapping…'); void followCovRef.current(sceneId, j.job_id) }
    })
    return () => { live = false }
  }, [sceneId])

  const noScene = !sceneId || !built
  const why = !sceneId ? 'Open or build a scene first.' : !built ? 'Build the scene first.' : null
  const design0 = cfg?.design?.[0] ?? null
  const azOf = (d: { name: string; azimuth_deg: number | null }) => az[d.name] ?? d.azimuth_deg ?? 0

  // The direction picker on the map while this step is open: eight sectors round each gNB to click.
  const azOpen = step === 'sense-az' && !!cfg && !why
  const gnbSpots = useMemo(() => JSON.stringify(nodeList.filter((n) => (n?.type === 'gnb' || n?.type === 'tower') && n.lonlat)
    .map((n) => [n.name, n.lonlat])), [nodeList])
  useEffect(() => {
    if (!mapReady) return
    if (!azOpen || !cfg) { post({ type: 'sk-hide-az-picker' }); return }
    const spots = new Map<string, [number, number]>(JSON.parse(gnbSpots))
    const gnbs = cfg.design.filter((d) => spots.has(d.name))
      .map((d) => ({ name: d.name, lonlat: spots.get(d.name), az: azOf(d), radius_px: 120 }))
    post({ type: 'sk-show-az-picker', gnbs })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, azOpen, cfg, az, gnbSpots, post])
  useEffect(() => () => post({ type: 'sk-hide-az-picker' }), [post])
  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (e.origin !== window.location.origin) return
      const d = e.data || {}
      if (d.type === 'sk-coverage-shown') { setCovShown(!!d.on); return }   // the map's Navigation switch
      if (d.type !== 'sk-az-pick' || !cfg) return
      const des = cfg.design.find((x) => x.name === d.gnb)
      if (des) setAzimuth(d.gnb, Number(d.deg), des.azimuth_deg ?? 0)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, sceneId])

  return (
    <>
      <Section n={first} title="Antenna direction" open={step === 'sense-az'} onToggle={() => openStep('sense-az')}
        summary={design0 ? `${design0.name} faces ${compass(azOf(design0))}` : 'per gNB'}>
        {why ? <Hint>{why}</Hint> : !cfg ? <Hint>Reading the gNB&apos;s config…</Hint> : (
          <div data-antenna-direction>
            {!g && <Hint tone="warn">{cfg.gnb_error}</Hint>}
            {g && (
              <div title={g.config} style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
                {[`${(g.freq_hz / 1e9).toFixed(3)} GHz${g.band ? ` · n${g.band}` : ''}`, `${g.bw_mhz} MHz · ${g.prb} PRB`, `${g.scs_khz} kHz SCS`,
                  `${g.antennas_dl ?? 1} antenna${(g.antennas_dl ?? 1) > 1 ? 's' : ''}`].map((x) => <Chip key={x} fg={T.ink} bg="#EEF3F4">{x}</Chip>)}
              </div>
            )}
            {design0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                <AntennaCompass az={azOf(design0)} />
                <div style={{ fontSize: 12, color: T.ink, fontWeight: 650, lineHeight: 1.45 }}>
                  {design0.name} faces <b>{compass(azOf(design0))}</b>
                  <div style={{ fontSize: 11, color: T.mut, fontWeight: 600 }}>sees best within the shaded ±50°</div>
                  <div data-az-map-hint style={{ fontSize: 11, color: '#0E7C86', fontWeight: 700 }}>
                    Click a direction (N, NE, E…) round the gNB on the map, or choose it below.</div>
                </div>
              </div>
            )}
            {cfg.design.map((d) => {
              const sceneAz = d.azimuth_deg ?? 0
              const vals = Array.from(new Set([0, 45, 90, 135, 180, 225, 270, 315, sceneAz])).sort((a, b) => a - b)
              return (
                <div key={d.name} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 650, marginBottom: 6, flexWrap: 'wrap' }}>
                  <span style={{ minWidth: 56 }}>{d.name}</span>
                  <select aria-label={`Antenna direction of ${d.name}`} value={String(azOf(d))}
                    onChange={(e) => setAzimuth(d.name, Number(e.target.value), sceneAz)}
                    style={{ flex: '1 1 150px', padding: '6px 8px', borderRadius: 8, fontSize: 12.5, fontWeight: 650,
                             border: '1px solid ' + T.bd, background: '#fff', color: T.ink }}>
                    {vals.map((v) => <option key={v} value={String(v)}>{compass(v)} ({v}°){v === sceneAz ? ' - as in the scene' : ''}</option>)}
                  </select>
                  {az[d.name] != null && (
                    <Chip fg="#8A5B0B" bg="#FDF1DC" title="For sensing and coverage only; the scene keeps its own direction">turned (scene {sceneAz}°)</Chip>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <Section n={first + 1} title="Targets" open={step === 'sense-targets'} onToggle={() => openStep('sense-targets')}
        hint={dirty && !noScene ? 'unsaved' : undefined}
        summary={mapTargets.length ? `${mapTargets.length} target${mapTargets.length > 1 ? 's' : ''}${dirty ? ' · unsaved' : ''}` : 'none placed'}>
        {why ? <Hint>{why}</Hint> : (
          <div data-sense-targets>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select value={newClass} aria-label="Kind of target to place"
                onChange={(e) => setNewClass(e.target.value as TargetClass)}
                title="The kind of target the next click places"
                style={{ flex: '1 1 140px', padding: '7px 8px', borderRadius: 8, fontSize: 12.5, fontWeight: 650,
                         border: '1px solid ' + T.bd, background: '#fff', color: T.ink }}>
                {(Object.keys(CLASS_LABEL) as TargetClass[]).map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
              </select>
              <button style={btn(!placing)} onClick={() => post({ type: 'sk-set-mode', mode: 'target' })}>
                {placing ? 'Done placing' : 'Place on map'}
              </button>
              <button style={btn(false, !dirty)} disabled={!dirty} onClick={() => void save()}>Save</button>
            </div>
            {placing && <Hint>Click the map to drop a target.</Hint>}
            {drawingRoute && <Hint>Click each waypoint; click the last one again (or Esc) to finish.</Hint>}
            {mapTargets.length === 0 && !placing && <Hint>No targets yet.</Hint>}
            {dirty && mapTargets.length > 0 && !placing && !drawingRoute && <Hint tone="warn">Unsaved changes. Press Save.</Hint>}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, marginTop: 10 }}>
              {mapTargets.map((t) => (
                <div key={t.id} data-sense-target={t.name} style={{ border: '1px solid ' + T.bd, borderRadius: 10, padding: '8px 10px', background: '#fff', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span aria-hidden style={{ width: 10, height: 10, background: '#d946ef', transform: 'rotate(45deg)', borderRadius: 2, flex: '0 0 auto' }} />
                    <input aria-label="Target name" defaultValue={t.name} key={t.id + t.name}
                      onBlur={(e) => { if (e.target.value.trim() && e.target.value !== t.name) setTarget(t.id, 'name', e.target.value) }}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                      style={{ fontSize: 12.5, fontWeight: 750, flex: 1, minWidth: 0, border: '1px solid transparent',
                               borderRadius: 6, padding: '2px 4px', fontFamily: 'inherit', color: T.ink, background: 'transparent' }} />
                    {t.target.cls !== 'constant' && (
                      <button title="Its radar cross-section (TR 38.901)" onClick={() => void showRcs(t.target.cls)}
                        style={{ border: '1px solid ' + T.bd, background: '#fff', color: T.mut, cursor: 'pointer', fontSize: 10.5,
                                 fontWeight: 750, borderRadius: 6, padding: '2px 5px' }}>RCS</button>
                    )}
                    <button title="Remove this target" aria-label={`Remove ${t.name}`}
                      onClick={() => post({ type: 'sk-remove-node', id: t.id })}
                      style={{ border: 'none', background: 'transparent', color: T.mut, cursor: 'pointer', fontSize: 15, lineHeight: 1 }}>×</button>
                  </div>
                  {/* The kind on its own line: the Builder's column is too narrow to share one with the name. */}
                  <div style={{ marginTop: 6 }}>
                    <select value={t.target.cls} aria-label={`Kind of ${t.name}`}
                      onChange={(e) => {
                        const cls = e.target.value as TargetClass
                        // Keep a height the user set; only a height still at the old kind's default moves.
                        const wasDefault = Math.abs((+t.heightAGL || 0) - CLASS_HEIGHT[t.target.cls]) < 1e-6
                        setTarget(t.id, 'cls', cls)
                        if (wasDefault) setHeight(t.id, CLASS_HEIGHT[cls])
                      }}
                      style={{ width: '100%', padding: '4px 6px', borderRadius: 6, fontSize: 12, fontWeight: 650, border: '1px solid ' + T.bd,
                               background: '#fff', color: T.ink }}>
                      {(Object.keys(CLASS_LABEL) as TargetClass[]).map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                    {!t.target.route && <Num title="Height above ground" value={t.heightAGL} unit="m" onChange={(v) => setHeight(t.id, v)} />}
                    <Num title="Ground speed" value={t.target.speed_mps} unit="m/s" onChange={(v) => setTarget(t.id, 'speed_mps', v)} />
                    {!t.target.route && <>
                      <Num title="Heading, clockwise from north" value={t.target.heading_deg} unit="°" onChange={(v) => setTarget(t.id, 'heading_deg', v)} />
                      <Num title="Climb rate (negative: descending)" value={t.target.climb_mps} unit="m/s up" width={54} step={0.5} onChange={(v) => setTarget(t.id, 'climb_mps', v)} />
                      <Num title="Turn rate, degrees per second (positive turns right)" value={t.target.turn_dps ?? 0} unit="°/s turn" width={54} step={5} onChange={(v) => setTarget(t.id, 'turn_dps', v)} />
                    </>}
                    {t.target.cls === 'constant' && (
                      <Num title="Radar cross-section" value={t.target.rcs_dbsm} unit="dBsm" width={54} onChange={(v) => setTarget(t.id, 'rcs_dbsm', v)} />
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 6, fontSize: 12, fontWeight: 650 }}>
                    {t.target.route
                      ? <>
                          <span style={{ color: T.mut }}>Route: {t.target.route.length} waypoints{t.target.route_loop ? ', looping' : ', stops at the last'}</span>
                          <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                            <input type="checkbox" checked={!!t.target.route_loop} onChange={(e) => setTarget(t.id, 'route_loop', e.target.checked)} /> loop
                          </label>
                          <button style={btn(false)} onClick={() => setTarget(t.id, 'route', null)}>Clear route</button>
                        </>
                      : <button style={btn(false)} title="Click each waypoint on the map; click the last one again (or press Esc) to finish"
                          onClick={() => post({ type: 'sk-target-route', id: t.id })}>Draw route</button>}
                    {!t.target.route && (t.target.turn_dps ?? 0) !== 0 && (
                      <label title="Roll into the turn as a coordinated turn does: tan(roll) = speed x turn rate / g"
                        style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                        <input type="checkbox" checked={!!t.target.bank} onChange={(e) => setTarget(t.id, 'bank', e.target.checked)} /> bank in turns
                      </label>
                    )}
                  </div>
                  {t.target.route && (
                    <details style={{ marginTop: 6 }}>
                      <summary style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, cursor: 'pointer' }}>Waypoint heights ({t.target.route.length})</summary>
                      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '3px 8px', marginTop: 6, alignItems: 'center',
                                    fontSize: 11.5, color: T.mut, fontWeight: 600 }}>
                        {t.target.route.map((p, k) => (
                          <div key={k} style={{ display: 'contents' }}>
                            <span>{k + 1}</span>
                            <span>{p[1].toFixed(5)}, {p[0].toFixed(5)}</span>
                            <Num title={`Waypoint ${k + 1}: height above the ground`} value={p[2]} unit="m" width={52}
                              onChange={(v) => setTarget(t.id, 'route', t.target.route!.map((q, i) => (i === k ? [q[0], q[1], v] : q)))} />
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </div>
            {error && <Hint tone="warn">{error}</Hint>}
          </div>
        )}
      </Section>

      <Section n={first + 2} title="Sensing coverage" open={step === 'sense-cov'} onToggle={() => openStep('sense-cov')}
        summary={cov ? `Pd ≥ 0.9 on ${(100 * cov.stats.area_pd_90).toFixed(1)}%${covStale.length ? ' · out of date' : ''}` : 'where a target is seen'}>
        {why ? <Hint>{why}</Hint> : (
          <div data-sense-coverage>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <Pick label="Kind" value={covIn.cls}
                onChange={(v) => setCovIn({ ...covIn, cls: v as Exclude<TargetClass, 'constant'>, height_m: CLASS_HEIGHT[v as TargetClass] })}
                options={(Object.keys(CLASS_LABEL) as TargetClass[]).filter((c) => c !== 'constant')
                  .map((c) => ({ v: c as Exclude<TargetClass, 'constant'>, label: CLASS_LABEL[c] }))} />
              <Pick label="Panel" value={covPanel} onChange={(v) => { setCovPanel(v); setCovPfa(v === 'own' ? 1e-6 : 1e-10) }}
                options={[{ v: 'own' as const, label: `the gNB's own (${g?.antennas_dl ?? 1} antenna${(g?.antennas_dl ?? 1) > 1 ? 's' : ''})` },
                          { v: '4x4' as const, label: 'hypothetical 4×4' }, { v: '8x8' as const, label: 'hypothetical 8×8' },
                          { v: '16x16' as const, label: 'hypothetical 16×16 (NVIDIA tutorial)' }]} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <Pick label="False-alarm rate" value={covPfa} onChange={setCovPfa}
                options={[{ v: 1e-10, label: '10⁻¹⁰ (fewest)' }, { v: 1e-8, label: '10⁻⁸' },
                          { v: 1e-6, label: '10⁻⁶' }, { v: 1e-4, label: '10⁻⁴ (many)' }]} />
              <Pick label="Transmit power" value={covPower} onChange={setCovPower}
                options={(['ran', '3gpp'] as const).map((k) => {
                  const tp = cfg?.tx_power?.[k]
                  const lv = tp?.epre_dbm != null ? ` · ${tp.epre_dbm} dBm/RE` : ''
                  return { v: k, label: (k === 'ran' ? "the gNB's broadcast SSB power" : 'TR 38.901 calibration') + lv }
                })} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <Pick label="Carrier" value={covCell} onChange={setCovCell}
                options={[{ v: 'own' as const, label: `the gNB's own (${g ? (g.freq_hz / 1e9).toFixed(3) + ' GHz' : 'DU config'})` },
                          { v: 'fr2-28ghz' as const, label: 'hypothetical 28 GHz, 120 kHz, 66 PRB' }]} />
              <Pick label="Mode" value={covMode} onChange={setCovMode}
                options={[{ v: 'fast' as const, label: 'fast: averaged (seconds)' },
                          { v: 'exact' as const, label: 'exact: coherent (minutes)' }]} />
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 8, alignItems: 'center' }}>
              <Num value={covIn.height_m} unit="m up" title="Height above the ground under the target"
                onChange={(v) => setCovIn({ ...covIn, height_m: v })} />
              <Num value={covIn.speed_mps} unit="m/s" title="Speed: the clutter filter removes a target that moves too little towards the radar; heading is averaged"
                onChange={(v) => setCovIn({ ...covIn, speed_mps: v })} />
              {covMode === 'exact' && (
                <div style={{ flex: '1 1 120px' }}>
                  <Pick label="Grid" value={covExactCell} onChange={setCovExactCell}
                    options={[20, 30, 50].map((v) => ({ v, label: `a point every ${v} m` }))} />
                </div>
              )}
            </div>
            <button style={{ ...btn(true, !g || covBusy), width: '100%' }} disabled={!g || covBusy} onClick={() => void runCoverage()}>
              {covBusy ? 'Mapping…' : cov ? 'Update the coverage map' : 'Map where it would be seen'}
            </button>
            {covBusy && covJob && (
              <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, width: '100%', marginTop: 6, padding: '8px 0' }} onClick={() => void mapApi.cancelJob(covJob)}>Stop</button>
            )}
            {covMsg && <Hint>{covMsg}{covPct != null ? ` (${Math.round(covPct)}%)` : ''}</Hint>}
            {!g && cfg && <Hint tone="warn">Needs the scene&apos;s gNB config (the O-DU step).</Hint>}

            {cov && (
              <div style={{ border: '1px solid ' + T.bd, borderRadius: 10, padding: '8px 10px', background: '#fff', marginTop: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                  <Chip fg="#0B6B4A" bg="#E2F4EC">Pd ≥ 0.9 on {(100 * cov.stats.area_pd_90).toFixed(1)}%</Chip>
                  <Chip fg="#7A4B00" bg="#FDF1DC">Pd ≥ 0.5 on {(100 * cov.stats.area_pd_50).toFixed(1)}%</Chip>
                  {covStale.length > 0 && <Chip fg="#B3272C" bg="#FBE7E7" title={covStale.join(', ')}>Out of date</Chip>}
                  <Chip fg="#1F4E79" bg="#E6EEF7" title={cov.inputs.polarisation}>
                    {cov.mode === 'exact' ? `Exact: coherent, full polarisation, every ${cov.inputs.exact_cell_m} m` : 'Fast: averaged, co-polar'}
                  </Chip>
                  {(cov.inputs.hypothetical_panel || cov.inputs.hypothetical_cell) && (
                    <Chip fg="#5B21B6" bg="#EDE9FE" title="Not the gNB's own configuration">
                      Hypothetical{cov.inputs.hypothetical_panel ? ` ${cov.inputs.panel[0]}×${cov.inputs.panel[1]} panel` : ''}
                      {cov.inputs.hypothetical_cell ? ` at ${(cov.inputs.carrier_hz / 1e9).toFixed(0)} GHz` : ''}
                    </Chip>)}
                  {cov.stats.beyond_box && <Chip fg={T.mut} bg="#EEF3F4" title="Paler on the map: outside the scene's box">
                    +{cov.stats.beyond_box.margin_m} m beyond the box</Chip>}
                </div>
                <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 600, marginBottom: 6 }}>
                  {CLASS_LABEL[cov.inputs.cls as TargetClass] ?? cov.inputs.cls} · {cov.request?.height_m ?? covIn.height_m} m · {cov.inputs.speed_mps} m/s
                </div>
                {cov.pairs.map((p) => (
                  <div key={p.pair} style={{ display: 'flex', gap: 8, fontSize: 12, fontWeight: 650, alignItems: 'baseline' }}>
                    <span style={{ flex: 1 }}>{p.mode === 'monostatic' ? `${p.pair} listening to itself` : p.pair}</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{(100 * p.area_pd_90).toFixed(1)}% · {(100 * p.area_pd_50).toFixed(1)}%</span>
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8, fontSize: 12, fontWeight: 650, flexWrap: 'wrap' }}>
                  <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                    <input type="checkbox" checked={covShown}
                      onChange={(e) => { setCovShown(e.target.checked); if (!e.target.checked) post({ type: 'sk-hide-coverage' }) }} /> on the map
                  </label>
                  {(['pd', 'snr'] as const).map((m) => (
                    <label key={m} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                      <input type="radio" name="sk-cov-metric" checked={covMetric === m} onChange={() => setCovMetric(m)} />
                      {m === 'pd' ? 'detection probability' : 'echo SNR'}
                    </label>
                  ))}
                </div>
                <div aria-label="Coverage colour scale" style={{ marginTop: 6, height: 8, borderRadius: 4,
                  background: covMetric === 'pd'
                    ? 'linear-gradient(90deg, #000004, #3b0f70, #8c2981, #de4968, #fe9f6d, #fcfdbf)'
                    : 'linear-gradient(90deg, #440154, #3b528b, #21918c, #5ec962, #fde725)' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: T.mut, fontWeight: 650 }}>
                  {covMetric === 'pd' ? <><span>0 (never)</span><span>0.5</span><span>1 (every frame)</span></>
                    : <><span>0 dB</span><span>20 dB</span><span>40 dB</span></>}
                </div>
                <details style={{ marginTop: 6 }}>
                  <summary style={{ fontSize: 11.5, fontWeight: 700, color: T.ink, cursor: 'pointer' }}>Not in this map</summary>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 11.5, color: T.mut, fontWeight: 550, lineHeight: 1.5 }}>
                    {cov.not_included.map((x) => <li key={x}>{x}</li>)}
                  </ul>
                </details>
              </div>
            )}
          </div>
        )}
      </Section>

      {rcsView && createPortal(
        <div onClick={() => setRcsView(null)} role="dialog" aria-label="Radar cross-section"
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(14,26,32,.25)', backdropFilter: 'blur(10px)',
                   WebkitBackdropFilter: 'blur(10px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: 'rgba(255,255,255,.95)', borderRadius: 14, padding: 16, maxWidth: 760, width: '100%',
                     boxShadow: '0 20px 50px rgba(14,26,32,.25)' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: 15, fontWeight: 800, flex: 1 }}>Radar cross-section · {CLASS_LABEL[rcsView.cls as TargetClass] ?? rcsView.cls}</span>
              <button onClick={() => setRcsView(null)} aria-label="Close"
                style={{ border: 'none', background: 'none', fontSize: 20, cursor: 'pointer', color: T.mut }}>×</button>
            </div>
            <img src={rcsView.image} alt={`Monostatic RCS of ${rcsView.cls} against aspect`} style={{ display: 'block', width: '100%' }} />
            <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 600, marginTop: 6, lineHeight: 1.5 }}>
              TR 38.901 clause 7.9.2 as the sensing run uses it: mean RCS sigma_M {rcsView.sigma_m_dbsm} dBsm, random part
              {' '}sigma_S log-normal with {rcsView.sigma_s_std_db} dB spread, drawn per path and frame.
            </div>
          </div>
        </div>, document.body)}
    </>
  )
}


/** Any built scene, from the page header. Picking one opens it on this page (?scene=) and makes it the Scenario
 *  Builder's scene too, so "Edit the scene" and the other Sensing page follow it. */
export function ScenePicker({ current, disabled, why, onPick }: {
  current: string | null; disabled?: boolean; why?: string
  /** Open the scene in place instead of reloading the page with ?scene= (the Builder does). */
  onPick?: (id: string) => void
}) {
  const [list, setList] = useState<{ id: string; label: string }[] | null>(null)
  useEffect(() => {
    let alive = true
    void mapApi.scenes().then((r) => {
      if (!alive || isError(r)) return
      const built = (r as any[]).filter((s) => s.state === 'built')
        .sort((a, b) => (b.built_at ?? b.created ?? 0) - (a.built_at ?? a.created ?? 0))
      setList(built.map((s) => ({ id: s.scene_id, label: `${s.name || s.city || s.scene_id}${s.name && s.city ? ` · ${s.city}` : ''}` })))
    })
    return () => { alive = false }
  }, [])
  function pick(id: string) {
    if (!id || id === current) return
    try { localStorage.setItem('skyline.twin.lastScene', id) } catch { /* the link still carries it */ }
    if (onPick) { onPick(id); return }
    const u = new URL(window.location.href)
    u.searchParams.set('scene', id)
    window.location.assign(u.toString())
  }
  return (
    <div data-scene-choose style={{ padding: `4px ${S.lg}px 14px` }}>
      <select data-scene-picker value={current ?? ''} disabled={disabled || !list} onChange={(e) => pick(e.target.value)}
        title={disabled ? why : 'Choose the scene to sense'}
        style={{ width: '100%', padding: '8px 10px', borderRadius: 9, border: '1px solid ' + T.bd, background: disabled ? '#F1F4F5' : '#fff',
                 fontFamily: 'inherit', fontSize: 13.5, fontWeight: 750, color: T.ink, cursor: disabled ? 'not-allowed' : 'pointer' }}>
        {!current && <option value="">{list ? (list.length ? 'choose a scene' : 'no built scenes') : 'loading…'}</option>}
        {current && list && !list.some((o) => o.id === current) && <option value={current}>this scene (not built yet)</option>}
        {(list ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      {disabled && why && <div style={{ fontSize: 11, fontWeight: 650, color: T.mut, marginTop: 5 }}>{why}</div>}
    </div>
  )
}


/** What the Scenario Builder saved for this scene, on a Sensing page: its targets (and routes), the antenna
 *  direction and the sensing coverage, which is drawn on the map (Pd or SNR) and can be hidden. */
export function SceneSaved({ sceneId, mapReady, post }: { sceneId: string | null; mapReady: boolean; post: (m: unknown) => void }) {
  const [targets, setTargets] = useState<SensingTarget[] | null>(null)
  const [cov, setCov] = useState<SenseCoverage | null | undefined>(undefined)
  const [shown, setShown] = useState(true)
  const [metric, setMetric] = useState<'pd' | 'snr'>('pd')
  useEffect(() => {
    setTargets(null); setCov(undefined)
    if (!sceneId) return
    let live = true
    void (async () => {
      const t = await mapApi.targets(sceneId)
      if (live) setTargets(isError(t) ? [] : t.targets)
      const c = await mapApi.sceneSenseCoverage(sceneId)
      if (live) setCov(isError(c) ? null : c.result)
    })()
    return () => { live = false }
  }, [sceneId])
  useEffect(() => {
    if (!mapReady || cov === undefined) return
    if (!cov || !shown) { post({ type: 'sk-hide-coverage' }); return }
    const img = cov.images[metric]
    post({ type: 'sk-load-coverage', sceneId, overlay: { ...cov, metric, image: img, images: { [metric]: img } } })
  }, [mapReady, cov, shown, metric, post, sceneId])
  // the map's Navigation switch: this page's "on the map" box follows it
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.origin === window.location.origin && e.data?.type === 'sk-coverage-shown') setShown(!!e.data.on) }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  if (!sceneId) return null
  const az = readAzimuths(sceneId)
  const routed = (targets ?? []).filter((t) => t.route && t.route.length >= 2).length
  const rq = (cov?.request ?? {}) as Record<string, any>
  const row = (k: string, v: React.ReactNode) => (
    <div style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.5 }}>
      <span style={{ flex: '0 0 92px', color: T.mut, fontWeight: 650 }}>{k}</span>
      <span style={{ flex: 1, minWidth: 0, color: T.ink, fontWeight: 650 }}>{v}</span>
    </div>
  )
  return (
    <div data-scene-saved style={{ padding: `0 ${S.lg}px 12px` }}>
      <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '.6px', color: T.mut, marginBottom: 4 }}>SAVED IN THE SCENARIO BUILDER</div>
      {row('Targets', targets === null ? '…' : targets.length
        ? <>{targets.length} · {targets.map((t) => t.name).join(', ')}{routed ? ` · ${routed} on a route` : ''}</>
        : <span style={{ color: T.mut }}>none saved</span>)}
      {row('Antenna', Object.keys(az).length ? Object.entries(az).map(([n, v]) => `${n} faces ${compass(v)}`).join(', ')
        : <span style={{ color: T.mut }}>the scene&apos;s own direction</span>)}
      {row('Coverage', cov === undefined ? '…' : !cov ? <span style={{ color: T.mut }}>not computed</span> : (
        <span data-saved-coverage>
          {rq.cls ? `${CLASS_LABEL[rq.cls as Exclude<TargetClass, 'constant'>] ?? rq.cls} at ${rq.height_m} m` : 'sensing coverage'}
          {cov.at ? ` · ${new Date(cov.at * 1000).toLocaleDateString()}` : ''}
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}>
              <input type="checkbox" data-coverage-shown checked={shown} onChange={(e) => setShown(e.target.checked)} /> on the map
            </label>
            {(['pd', 'snr'] as const).map((m) => (
              <button key={m} onClick={() => setMetric(m)} disabled={!shown}
                style={{ border: '1px solid ' + (metric === m ? '#0E7C86' : T.bd), background: metric === m ? 'rgba(14,124,134,.1)' : '#fff',
                         color: metric === m ? '#0E7C86' : T.mut, borderRadius: 999, padding: '1px 8px', fontSize: 11, fontWeight: 750,
                         cursor: shown ? 'pointer' : 'not-allowed' }}>{m === 'pd' ? 'Pd' : 'SNR'}</button>
            ))}
          </span>
        </span>
      ))}
    </div>
  )
}
