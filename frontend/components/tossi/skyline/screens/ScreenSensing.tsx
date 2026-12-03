// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Sensing - the scene's gNBs used as a radar (ISAC, Phase 1).
 *
 * Runs the radar on the scene open in the Scenario Builder, which is also where its targets
 * (each a 3GPP TR 38.901 sensing-target model), the antenna directions and the sensing coverage
 * map are set (sensingSetup.tsx). Every gNB listens to its own transmission (monostatic) and,
 * with two gNBs, one listens to the other (bistatic). The result is what a radar would see: a
 * range-Doppler map, the detections on it, and each target's outcome against the truth.
 *
 * Every number on this tab is computed by the backend's sensing run - nothing here is demo
 * data. What the run models and what it does not is listed with its result.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '../lib/router'
import {
  mapApi, isError, pollJob,
  type SceneMeta, type SenseResult, type SenseOptions, type SenseConfig,
  type TruthStatus, type SensePanel, type SenseRunSummary, type SenseSensitivity,
} from '../lib/mapApi'
import { Icon } from '../components/Icon'
import { T, S, Hint, Tag, GLASS, Section, GroupFold, Actions } from './panelKit'
import { SK, getToken } from '../lib/auth'
import { RdPlot, BudgetWaterfall, EchoKinds, AngleView, EstimateTable, RunsCompare } from './sensingInspect'
import { CommKpis, CommUeCharts, CommUeTable, CommRunsCompare } from './commView'
import { ScatterStudy } from './scatterStudy'
import { FrameStrip, FramePlan, RangeTime, PlayerLegend } from './framePlayer'
import { Enlargeable } from './surface3d'
import { PageHeader } from '../components/PageHeader'
import type { CommResult, CommRunSummary, Job } from '../lib/mapApi'
import { type MapTarget, toSaved, Label, Pick, Chip, compass, readAzimuths, syncAzimuths, ScenePicker, SceneSaved } from './sensingSetup'

const MAP_URL = `${SK}/sionna-map/index.html?v=${Date.now()}&chrome=operate`
// The scene open in the Scenario Builder: Sensing runs on it unless a link names another (?scene=).
const BUILDER_SCENE_KEY = 'skyline.twin.lastScene'
const PANEL_W = 380   // the same width as Live Simulation's panel (user 2026-11-05)
const PANEL_INSET = 12
const PANEL_TAB_W = 22
const PANEL_TAB_H = 44
const CONTEXT_KM = 1.2
const C = 299_792_458

const STATUS_TONE: Record<TruthStatus, { fg: string; bg: string; label: string; why: string }> = {
  detected: { fg: '#0B6B4A', bg: '#E2F4EC', label: 'detected', why: 'A detection inside its main lobe (range, speed and, with a 2-D panel, position).' },
  'below threshold': { fg: '#B3272C', bg: '#FBE7E7', label: 'below threshold', why: 'Its own echo, computed alone, stays under the detection threshold: too weak here.' },
  'missed (fluctuation)': { fg: '#B3272C', bg: '#FBE7E7', label: 'missed (fluctuation)', why: 'Expected above the threshold, but in this frame the noise and the RCS draw put it under - see the detection rate over the frames.' },
  masked: { fg: '#A56C08', bg: '#FBF1D6', label: 'masked', why: 'Strong enough on its own, but other energy around it raised the threshold actually applied at its cell.' },
  unresolved: { fg: '#A56C08', bg: '#FBF1D6', label: 'unresolved', why: 'Another return sits inside its main lobe in range and speed - a resolution limit.' },
  'multipath only': { fg: '#A56C08', bg: '#FBF1D6', label: 'multipath only', why: 'Its direct echo is too weak; what reaches the gNB comes over a longer path, at the wrong range.' },
  'removed by clutter filter': { fg: '#5B6E77', bg: '#EEF3F4', label: 'removed with the static scene', why: 'Its radial speed is so low that removing the static scene removed it too.' },
  'no echo': { fg: '#5B6E77', bg: '#EEF3F4', label: 'no echo', why: 'No echo path reached the gNB within the scene\u2019s bounce limit (max depth), diffracted and diffuse ones included: hidden by buildings at that depth. Raising the bounce limit may find one.' },
  'not detected': { fg: '#5B6E77', bg: '#EEF3F4', label: 'not detected', why: 'A background mover the radar did not pick up.' },
}
const PANEL_LABEL = { own: '', '1x4': 'hypothetical 1×4 (azimuth only)', '1x8': 'hypothetical 1×8 (azimuth only)', '4x4': 'hypothetical 4×4 (azimuth + elevation, positions; slow)' } as const

const fmt = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d))

/** One panel of the scattering study: y against S, a line per series, axes labelled with the data's own values. */
function StudyChart({ title, xs, series, yMax, yFmt }: {
  title: string; xs: number[]; series: { name: string; ys: number[] }[]; yMax: number; yFmt: (v: number) => string
}) {
  const W = 180, H = 96, L = 30, B = 18, R = 6, Tp = 6
  const sx = (x: number) => L + ((x - xs[0]) / Math.max(1e-9, xs[xs.length - 1] - xs[0])) * (W - L - R)
  const sy = (y: number) => Tp + (1 - y / Math.max(1e-9, yMax)) * (H - Tp - B)
  const colours = ['#1F6FB2', '#C2410C', '#0B6B4A', '#7C3AED', '#A16207', '#BE185D']
  return (
    <div style={{ flex: 1, minWidth: 0, maxWidth: 420 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: T.mut }}>{title}</div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }} role="img" aria-label={title}>
        <line x1={L} y1={sy(0)} x2={W - R} y2={sy(0)} stroke="#C9D5D8" />
        <line x1={L} y1={Tp} x2={L} y2={sy(0)} stroke="#C9D5D8" />
        <text x={L - 3} y={sy(yMax) + 4} fontSize="8" textAnchor="end" fill="#5B6E77">{yFmt(yMax)}</text>
        <text x={L - 3} y={sy(0) + 3} fontSize="8" textAnchor="end" fill="#5B6E77">{yFmt(0)}</text>
        {xs.map((x) => <text key={x} x={sx(x)} y={H - 5} fontSize="8" textAnchor="middle" fill="#5B6E77">{x}</text>)}
        {series.map((s, k) => (
          <g key={s.name}>
            <polyline fill="none" stroke={colours[k % colours.length]} strokeWidth="1.6"
              points={s.ys.map((y, i) => `${sx(xs[i])},${sy(y)}`).join(' ')} />
            {s.ys.map((y, i) => <circle key={i} cx={sx(xs[i])} cy={sy(y)} r="2" fill={colours[k % colours.length]} />)}
          </g>
        ))}
      </svg>
      {series.length > 1 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 10.5, fontWeight: 650 }}>
          {series.map((s, k) => <span key={s.name} style={{ color: colours[k % colours.length] }}>■ {s.name}</span>)}
        </div>
      )}
    </div>
  )
}

/** One numbered step of the panel: done (tick), the current one (highlighted), or later. */
type SenseTab = 'map' | 'charts' | 'comm' | 'logs'
const SENSE_TABS: [SenseTab, string][] = [['map', 'Map View'], ['charts', 'Charts'], ['comm', 'Communication'], ['logs', 'Logs']]
// The full-page tabs: their parts as cards, side by side where the screen is wide enough.
const GRID: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))', gap: 14, alignItems: 'start' }
const CARD: React.CSSProperties = { ...GLASS, borderRadius: 12, padding: '12px 14px', minWidth: 0 }

/** A chart card's header: title, a short subtitle, and controls on the right. */
function CardHead({ title, sub, right }: { title: string; sub?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid #EEF3F4' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: '#14232B', letterSpacing: '-.2px' }}>{title}</div>
        {sub && <div style={{ fontSize: 11.5, color: '#5B6E77', fontWeight: 600, marginTop: 1 }}>{sub}</div>}
      </div>
      {right}
    </div>
  )
}
const CHART_GRID: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }
const TWO: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }
// One column of cards stacked with even gaps (no holes under a short card).
const COL: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }

/** The advanced settings as the page starts them: what Reset puts back, and what "changed" is counted against. */
const ADVANCED_DEFAULTS = {
  n_symbols: 256, phase_noise: '3gpp', movers: 'none', rcs_fluctuation: true, extra_isolation_db: 0,
  sync: 'spec', tx_power: 'ran', noise_figure_db: 5, adc_bits: 0,
} as const

/** A thin horizontal bar: share of a whole, in one colour. */
function Bar({ share, color }: { share: number; color: string }) {
  return (
    <div style={{ height: 8, borderRadius: 4, background: '#E7EEF0', overflow: 'hidden', flex: 1 }}>
      <div style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, height: '100%', background: color, borderRadius: 4 }} />
    </div>
  )
}

/** Why a target was missed, in words for someone new to radar. */
const MISS_PLAIN: Record<string, string> = {
  'below threshold': 'its echo was too weak (usually: beside or behind the gNB antenna, or too far away)',
  'removed by clutter filter': 'it was not moving towards or away from the gNB, so it was filtered out with the buildings',
  'no echo': 'buildings hid it from the gNB',
  'missed (fluctuation)': 'its echo flickered below the threshold in that frame (the radar cross-section varies)',
  masked: 'something stronger next to it hid it',
  unresolved: 'another object was at the same distance and speed',
  'multipath only': 'only a reflected echo arrived, at the wrong distance',
}

export function ScreenSensing() {
  const nav = useNavigate()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [panelFolded, setPanelFolded] = useState(false)
  const [scene, setScene] = useState<SceneMeta | null>(null)
  // Read once the scene list answers: no scene open in the Builder is a real answer.
  const [sceneChecked, setSceneChecked] = useState(false)
  const [mapTargets, setMapTargets] = useState<MapTarget[]>([])
  const [mapGnbs, setMapGnbs] = useState<{ name: string; lonlat: [number, number]; heightAGL: number }[]>([])
  // The false-alarm rate follows the panel (1 in 10^10 for any multi-beam panel: measured on TESTING with the 4x4, 1e-8
  // left 12 false alarms = 30 % of reports, 1e-10 none, with no detection lost) until the user picks one.
  const [pfaSetByUser, setPfaSetByUser] = useState(false)
  const [savedJson, setSavedJson] = useState('[]')
  const [playing, setPlaying] = useState(false)
  // Defaults: a value the RAN states (transmit power), else one 3GPP states (noise figure 5 dB,
  // phase noise, clock limits), else what the software RAN really has (no ADC, no movers).
  const [opts, setOpts] = useState<Required<Omit<SenseOptions, 'max_depth' | 'waveform' | 'capture_ms'>>>({
    n_symbols: 256, extra_isolation_db: 0, pfa: 1e-6, noise_figure_db: 5, adc_bits: 0, tx_power: 'ran',
    panel: 'own', bistatic: true, frames: 8, frame_interval_s: 0.2, phase_noise: '3gpp', sync: 'spec',
    movers: 'none', rcs_fluctuation: true, azimuth_deg: {}, route_mode: 'saved',
  })
  const [jobId, setJobId] = useState<string | null>(null)
  const [runs, setRuns] = useState<SenseRunSummary[]>([])
  // Frames / interval chosen by the user: then the page no longer fits the run to the routes.
  const [timingSetByUser, setTimingSetByUser] = useState(false)
  const [timingFitted, setTimingFitted] = useState<string | null>(null)
  const [runSel, setRunSel] = useState<string>('')
  const urlQ = useMemo(() => new URLSearchParams(window.location.search), [])
  const [tab, setTab] = useState<SenseTab>(() => {
    const t = urlQ.get('tab') as SenseTab | null
    return t && SENSE_TABS.some(([k]) => k === t) ? t : 'map'
  })
  /* The running bar's View log lands here: open Logs and follow that job (it may have been started on an
     earlier visit to this page, so its log is not in this page's state yet). */
  const attached = useRef<string | null>(null)
  const attachJob = useCallback(async (id: string) => {
    if (attached.current === id || following.current === id) return   // already followed as this page's run
    attached.current = id
    setJobId((cur) => cur ?? id)
    const j = await pollJob(id, (jj) => { setJobMsg(jj.message || jj.state); setJobPct(typeof jj.pct === 'number' ? jj.pct : null); if (jj.log) setJobLog(jj.log) })
    if (!isError(j) && j.state === 'cancelled') setJobMsg('Stopped.')
    setJobId((cur) => (cur === id ? null : cur))
    attached.current = null
  }, [])
  useEffect(() => {
    const id = urlQ.get('job')
    if (id) void attachJob(id)
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {}
      if (d.live) return
      setTab('logs')
      if (d.jobId) void attachJob(d.jobId)
    }
    window.addEventListener('sk-open-logs', on)
    return () => window.removeEventListener('sk-open-logs', on)
  }, [attachJob, urlQ])
  const [comm, setComm] = useState<CommResult | null>(null)
  const [commRuns, setCommRuns] = useState<CommRunSummary[]>([])
  const [commSel, setCommSel] = useState('')
  const [commBusy, setCommBusy] = useState(false)
  const [commOpts, setCommOpts] = useState({ steps: 100, noise_figure_db: 9, tx_power: 'ran' })
  const [legendOpen, setLegendOpen] = useState(false)          // the map legend starts folded to its tab
  const [angleIdx, setAngleIdx] = useState<number | null>(null) // the detection shown in Charts' angular scan
  // The gNB's real cell (from its DU config), the scene's design values, and what is a model.
  const [cfg, setCfg] = useState<SenseConfig | null>(null)
  // Sionna Simulation senses with the modelled signal only; anything from the running RAN is Live Simulation's.
  const signal = 'modelled'
  const [busy, setBusy] = useState<string | null>(null)
  // Communication and the study show only once run on this page; a new Sense hides them again (user 2026-11-13).
  const [commShown, setCommShown] = useState(false)
  // A run started from the Charts ("Sense with it") keeps the charts on screen while it runs.
  const [keepView, setKeepView] = useState(false)
  const [sensShown, setSensShown] = useState(false)
  const [jobMsg, setJobMsg] = useState<string | null>(null)
  const [jobPct, setJobPct] = useState<number | null>(null)
  // What happened in the background, as on Live Simulation: every status message and error of this scene's
  // jobs (radar, communication, study) with its time, and the running job's own log lines.
  const [activity, setActivity] = useState<{ t: number; msg: string; bad: boolean }[]>([])
  const [jobLog, setJobLog] = useState<string[]>([])
  const [rawMsgs, setRawMsgs] = useState<{ t: number; msg: string; bad: boolean }[]>([])
  const activityEnd = useRef<HTMLDivElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SenseResult | null>(null)
  const [pairIdx, setPairIdx] = useState(0)
  const [frameIdx, setFrameIdx] = useState(0)
  const [bigImage, setBigImage] = useState<string | null>(null)
  // The range-Doppler picture with the two-way spreading loss undone (x R^4), for display only.
  const [rdR4, setRdR4] = useState(false)
  // The scattering study: the same run at several building scattering coefficients S.
  const [sens, setSens] = useState<SenseSensitivity | null>(null)
  const [sensBusy, setSensBusy] = useState(false)
  // The target being inspected: picked on the range-Doppler plot, in the list, or on the map.
  const [selTarget, setSelTarget] = useState<string | null>(null)
  // A detection picked in the list: its echo paths on the map, and what its cell was made of.
  const [selDet, setSelDet] = useState<number | null>(null)

  const post = useCallback((msg: unknown) => {
    iframeRef.current?.contentWindow?.postMessage(msg, window.location.origin)
  }, [])

  useEffect(() => {
    post({ type: 'sk-inset', right: panelFolded ? PANEL_TAB_W + PANEL_INSET * 2 : PANEL_W + PANEL_INSET * 2 })
  }, [panelFolded, post, mapReady])

  // The scene: the one a link (or the header's picker) names, else the one open in the Scenario Builder.
  useEffect(() => {
    let alive = true
    void (async () => {
      const list = await mapApi.scenes()
      if (!alive) return
      setSceneChecked(true)
      if (isError(list)) return
      const want = new URLSearchParams(window.location.search).get('scene') || localStorage.getItem(BUILDER_SCENE_KEY)
      setScene((list as SceneMeta[]).find((s) => s.scene_id === want && s.state === 'built') ?? null)
    })()
    return () => { alive = false }
  }, [])
  // The antenna direction chosen for sensing is remembered per scene (in this browser), so a reload or a scene switch
  // does not quietly fall back to the scene's own direction.
  // (in this browser, set in the Scenario Builder's Sensing setup).
  useEffect(() => {
    if (!scene) return
    let alive = true
    setOpts((o) => ({ ...o, azimuth_deg: readAzimuths(scene.scene_id) }))
    void syncAzimuths(scene.scene_id).then((a) => { if (alive) setOpts((o) => ({ ...o, azimuth_deg: a })) })
    return () => { alive = false }
  }, [scene])

  // The map tells us when it is ready, and every change to what is on it.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin) return
      const d = e.data || {}
      if (d.type === 'sk-ready') {
        setMapReady(true)
        // The map document cannot read our token, and it calls /api/map itself (models, edits, sites).
        iframeRef.current?.contentWindow?.postMessage({ type: 'sk-auth', token: getToken() ?? '' }, window.location.origin)
      }
      else if (d.type === 'sk-state') {
        const list = (d.nodeList || []).filter((n: any) => n.type === 'target' && n.target) as MapTarget[]
        setMapTargets(list)
        setMapGnbs((d.nodeList || []).filter((n: any) => (n.type === 'gnb' || n.type === 'tower') && n.lonlat)
          .map((n: any) => ({ name: n.name, lonlat: n.lonlat, heightAGL: Number(n.heightAGL) })))
      }
      else if (d.type === 'sk-sense-pick') { setSelTarget(d.label || null) }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Put the scene, its saved targets and its last sensing result on the map.
  const loadedRef = useRef<string | null>(null)
  // The result section, brought into view when a run finishes (it sits below coverage and the study).
  const resultRef = useRef<HTMLDivElement | null>(null)
  const [scrollToResult, setScrollToResult] = useState(0)
  // Run the radar: the group open, and one of its steps at a time, as the Scenario Builder's are.
  const [radarOpen, setRadarOpen] = useState(false)
  const [sceneOpen, setSceneOpen] = useState(false)
  const [radarStep, setRadarStep] = useState('')
  const openRadarStep = (k: string) => setRadarStep((cur) => (cur === k ? '' : k))
  useEffect(() => {
    if (scrollToResult) setTab('charts')                  // a finished run opens on its charts
  }, [scrollToResult])
  useEffect(() => {
    if (!mapReady || !scene || loadedRef.current === scene.scene_id) return
    loadedRef.current = scene.scene_id
    let live = true
    void (async () => {
      setResult(null); setError(null); setJobMsg(null); setPairIdx(0); setFrameIdx(0); setCfg(null); setActivity([]); setJobLog([]); setRawMsgs([])
      setCommShown(false); setSensShown(false)
      const sc = await mapApi.senseConfig(scene.scene_id)
      if (live && !isError(sc)) setCfg(sc)
      const pkg = await mapApi.scenePackage(scene.scene_id)
      if (!live || isError(pkg)) return
      post({ type: 'sk-load-manifest', manifest: (pkg as any).manifest ?? pkg, padKm: CONTEXT_KM, lock: true })
      const t = await mapApi.targets(scene.scene_id)
      if (!live) return
      const saved = isError(t) ? [] : t.targets
      setSavedJson(JSON.stringify(saved))
      post({ type: 'sk-load-targets', targets: saved })
      const r = await mapApi.sceneSense(scene.scene_id)
      if (live && !isError(r) && r.result) setResult(r.result)
      const h = await mapApi.senseRuns(scene.scene_id)
      if (live && !isError(h)) { setRuns(h.runs); setRunSel('') }
      const cm = await mapApi.sceneComm(scene.scene_id)
      if (live) { setComm(!isError(cm) ? cm.result : null); setCommSel('') }
      const cr = await mapApi.commRuns(scene.scene_id)
      if (live) setCommRuns(!isError(cr) ? cr.runs : [])
      // A run asked for in the URL (from the Runs page) opens once its scene is loaded.
      const want = urlQ.get('run')
      if (live && want && urlQ.get('scene') === scene.scene_id && !isError(h) && h.runs.some((x) => x.run === want)) {
        urlQ.delete('run')
        const rr = await mapApi.senseRun(scene.scene_id, want)
        if (live && !isError(rr) && rr.result) { setRunSel(want); setResult(rr.result) }
      }
      const ss = await mapApi.sceneSenseSensitivity(scene.scene_id)
      if (live) setSens(!isError(ss) ? ss.result : null)
    })()
    return () => { live = false }
  }, [mapReady, scene, post])

  // The selected pairing's echo paths on the map.
  const pair = result?.pairs?.[Math.min(pairIdx, (result?.pairs?.length ?? 1) - 1)] ?? null
  const frame = pair?.frames?.[Math.min(frameIdx, (pair?.frames?.length ?? 1) - 1)] ?? null
  // Where the radar put its detections (a 2-D panel only) and the tracks it kept.
  useEffect(() => {
    if (!mapReady) return
    if (!pair || !frame) { post({ type: 'sk-hide-sense-marks' }); return }
    const dets = frame.detections.filter((d) => d.lonlat || d.ring_lonlat).map((d) => ({
      lonlat: d.lonlat, ring: d.ring_lonlat, kind: d.target ? 'target' : d.mover ? 'mover' : 'false',
      label: d.target || d.mover || d.likely || '' }))
    const tracks = (pair.tracks || []).filter((t) => t.lonlat).map((t) => ({ lonlat: t.lonlat, label: t.label || 'false track', falseTrack: !!t.false_track || !t.label }))
    // The truth beside it: where every target and mover really is in this frame, and its path.
    const org = result?.origin_lonlat
    const ll = (e: number[]) => (org ? [org[0] + e[0] / (111320 * Math.cos(org[1] * Math.PI / 180)), org[1] + e[1] / 111320] : null)
    const truths = org ? frame.truth.filter((t) => t.enu_m).map((t) => ({ lonlat: ll(t.enu_m), mover: t.mover, label: t.target,
                                                                         agl: t.agl_m, selected: t.target === selTarget })) : []
    const trails = org ? Array.from(new Set(pair.frames.flatMap((f) => f.truth.map((t) => t.target)))).map((name) => {
      const pts = pair.frames.map((f) => f.truth.find((t) => t.target === name)).filter((t) => t && t.enu_m)
      return { lonlat: pts.map((t) => ll(t!.enu_m)), mover: !!pts[0]?.mover, label: name, agl: pts.map((t) => t!.agl_m) }
    }) : []
    post({ type: 'sk-load-sense-marks', detections: dets, tracks, truths, trails })
  }, [mapReady, pair, frame, post, result, selTarget])
  useEffect(() => { setSelTarget(null); setSelDet(null) }, [result])
  useEffect(() => { setSelDet(null) }, [frameIdx, pairIdx])
  useEffect(() => {
    if (!mapReady) return
    if (!result || !pair) { post({ type: 'sk-hide-rays' }); return }
    // An inspected target: its own echo paths in this frame; otherwise the pair's strongest.
    const own = selTarget ? frame?.truth.find((t) => t.target === selTarget)?.echo?.paths
      : selDet != null ? frame?.detections[selDet]?.paths : null
    const paths = own && own.length ? own : (result.rays || []).filter((r: any) => r.tx === pair.tx && r.mode === pair.mode)
    if (paths.length) {
      post({ type: 'sk-load-rays', paths, origin_lonlat: result.origin_lonlat })
      post({ type: 'sk-show-rays' })
    } else {
      post({ type: 'sk-hide-rays' })
    }
  }, [mapReady, result, pair, post, selTarget, selDet, frame])

  // The map shows the saved targets; one dragged here is not what the run uses.
  const dirty = JSON.stringify(mapTargets.map(toSaved)) !== savedJson

  /* A drawn route should be flown: fit the run to the longest route (time = length / speed) with 30 frames and the
     shortest interval the page offers that spans it (2 s at most, the backend's limit), unless the user chose. */
  const routeKey = mapTargets.map((t) => `${t.id}:${JSON.stringify(t.target.route)}:${t.target.speed_mps}`).join('|')
  useEffect(() => {
    if (timingSetByUser) return
    const metres = (a: number[], b: number[]) => {
      const k = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180)
      return Math.hypot((b[0] - a[0]) * 111320 * k, (b[1] - a[1]) * 111320)
    }
    let longest = 0
    mapTargets.forEach((t) => {
      const r = t.target.route
      const v = +t.target.speed_mps || 0
      if (r && r.length > 1 && v > 0) longest = Math.max(longest, r.slice(1).reduce((s, p, i) => s + metres(r[i], p), 0) / v)
    })
    if (longest <= 0) { setTimingFitted(null); return }
    const iv = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15].find((x) => 29 * x >= longest) ?? 15
    setOpts((o) => (o.frames === 30 && o.frame_interval_s === iv ? o : { ...o, frames: 30, frame_interval_s: iv }))
    setTimingFitted(`30 frames, ${iv} s apart: covers the ${longest.toFixed(0)} s route${29 * iv < longest ? ' in part' : ''}.`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, timingSetByUser])

  // Every job message as it came, for the Logs tab; Highlights get a short form of it (below).
  useEffect(() => {
    if (jobMsg) setRawMsgs((a) => (a.length && a[a.length - 1].msg === jobMsg ? a : [...a, { t: Date.now(), msg: jobMsg, bad: false }].slice(-500)))
  }, [jobMsg])
  useEffect(() => {
    if (error) setRawMsgs((a) => [...a, { t: Date.now(), msg: error, bad: true }].slice(-500))
  }, [error])
  // Highlights are short: the radar's frames are one rolling line, any other message is cut to its first clause.
  useEffect(() => {
    if (!jobMsg || jobMsg.trim().startsWith('{')) return            // a job's raw JSON result is not a step
    const f = /^frame (\d+)\/(\d+)[^:]*:\s*(\d+) detections?,\s*(\d+)\/(\d+) targets?,\s*(\d+) false alarms?/i.exec(jobMsg)
    let short: string
    if (f) {
      short = `Frame ${f[1]}/${f[2]} · ${f[4]}/${f[5]} target${f[5] === '1' ? '' : 's'} · ${f[6]} false alarm${f[6] === '1' ? '' : 's'}`
    } else {
      let m = jobMsg.replace(/\s*The result is below\.?/, '').replace(/^Done at [0-9:.]+(?:\s*[AP]M)?:\s*/i, 'Done: ')
      m = m.split(/\s[(;]|;\s/)[0].trim()
      short = m.length > 70 ? m.slice(0, 68).trimEnd() + '…' : m
    }
    setActivity((a) => {
      const last = a[a.length - 1]
      if (last && last.msg === short) return a
      if (f && last && last.msg.startsWith('Frame ')) return [...a.slice(0, -1), { t: Date.now(), msg: short, bad: false }]
      return [...a, { t: Date.now(), msg: short, bad: false }].slice(-200)
    })
  }, [jobMsg])
  useEffect(() => {
    if (error) setActivity((a) => [...a, { t: Date.now(), msg: error.length > 90 ? error.slice(0, 88) + '…' : error, bad: true }].slice(-200))
  }, [error])
  useEffect(() => { activityEnd.current?.scrollIntoView({ block: 'nearest' }) }, [activity.length])

  // A job of this page's, started here or found running (an earlier visit, another tab): its id, or how to start it.
  type Start = string | (() => Promise<any>)
  async function started(start: Start, what: string): Promise<string | null> {
    if (typeof start === 'string') return start
    const r = await start()
    if (isError(r) || !r?.ok) { setError((r as any)?.error || `the ${what} did not start`); return null }
    return r.job_id
  }
  const following = useRef<string | null>(null)

  function run(setId?: string, keep = false): Promise<boolean | void> {
    if (!scene) return Promise.resolve()
    setError(null); setJobMsg('Starting the radar…')
    const sid = scene.scene_id
    return followSense(() => mapApi.sense(sid, { ...opts, waveform: signal, ...(setId ? { set_id: setId } : {}) } as any), keep)
  }

  async function followSense(start: Start, keep = false): Promise<boolean | void> {
    if (!scene) return
    // While it runs nothing of the last run shows (map, Charts, Communication, Logs); a Stop or a failure puts
    // the last result back. keep ("Sense with it" on the Charts): everything stays until the new run is in.
    const prevResult = result
    let finished = false
    setKeepView(keep)
    if (!keep) { setResult(null); setCommShown(false); setSensShown(false) }
    setBusy('sense')
    try {
      const id = await started(start, 'sensing run')
      if (!id) return
      following.current = id
      setJobId(id)
      const j = await pollJob(id, (jj) => { setJobMsg(jj.message || jj.state); setJobPct(typeof jj.pct === 'number' ? jj.pct : null); if (jj.log) setJobLog(jj.log) })
      if (isError(j)) { setError(j.error); return }
      if (j.state === 'cancelled') { setJobMsg('Stopped. The last result is unchanged.'); return }
      if (j.state !== 'done') { setError(j.error || j.message || `sensing ${j.state}`); return }
      const res = await mapApi.sceneSense(scene.scene_id)
      if (isError(res) || !res.result) { setError('The run finished but its result could not be read.'); return }
      setResult(res.result); setPairIdx(0); setFrameIdx(0); setRunSel('')
      finished = true
      if (keep) setTimeout(() => document.querySelector('[data-angular-scan]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400)
      const h = await mapApi.senseRuns(scene.scene_id)
      if (!isError(h)) setRuns(h.runs)
      // Say what happened here, where the click was, and show the result.
      const ps = res.result.pairs || []
      let det = 0, tf = 0
      ps.forEach((p: any) => (p.frames || []).forEach((f: any) => { det += f.metrics?.detected ?? 0; tf += f.metrics?.targets ?? 0 }))
      const nf = ps[0]?.frames?.length ?? 0
      setJobMsg(`Done at ${new Date().toLocaleTimeString()}: ${det} of ${tf} target-frames detected (${nf} frame${nf === 1 ? '' : 's'}, `
        + `${ps.length} pair${ps.length === 1 ? '' : 's'}). The result is below.`)
      setScrollToResult((n) => n + 1)
      return true
    } finally {
      if (!finished && !keep) setResult(prevResult)
      setKeepView(false)
      setBusy(null)
      setJobId(null)
      following.current = null
    }
  }

  function runSensitivity(setId?: string) {
    if (!scene) return
    setError(null); setJobMsg('Starting the scattering study…')
    const { waveform: _w, capture_ms: _c, ...o } = { ...opts } as SenseOptions
    const sid = scene.scene_id
    return followSensitivity(() => mapApi.senseSensitivity(sid, { ...o, ...(setId ? { set_id: setId } : {}) } as any))
  }

  async function followSensitivity(start: Start) {
    if (!scene) return
    setSensBusy(true)
    try {
      const id = await started(start, 'scattering study')
      if (!id) return
      following.current = id
      setJobId(id)
      const j = await pollJob(id, (jj) => { setJobMsg(jj.message || jj.state); setJobPct(typeof jj.pct === 'number' ? jj.pct : null); if (jj.log) setJobLog(jj.log) })
      if (isError(j)) { setError(j.error); return }
      if (j.state === 'cancelled') { setJobMsg('Stopped.'); return }
      if (j.state !== 'done') { setError(j.error || j.message || `scattering study ${j.state}`); return }
      const ss = await mapApi.sceneSenseSensitivity(scene.scene_id)
      if (!isError(ss)) { setSens(ss.result); setSensShown(true) }
      setJobMsg(null)
      setTab('charts')
    } finally {
      setSensBusy(false)
      setJobId(null)
      following.current = null
    }
  }

  function runComm(setId?: string) {
    if (!scene) return
    setError(null); setJobMsg('Starting the communication simulation…')
    const sid = scene.scene_id
    return followComm(() => mapApi.comm(sid, { ...commOpts, azimuth_deg: opts.azimuth_deg, ...(setId ? { set_id: setId } : {}) } as any))
  }

  async function followComm(start: Start) {
    if (!scene) return
    setCommBusy(true)
    try {
      const id = await started(start, 'communication simulation')
      if (!id) return
      following.current = id
      setJobId(id)
      const j = await pollJob(id, (jj) => { setJobMsg(jj.message || jj.state); setJobPct(typeof jj.pct === 'number' ? jj.pct : null); if (jj.log) setJobLog(jj.log) })
      if (isError(j)) { setError(j.error); return }
      if (j.state === 'cancelled') { setJobMsg('Stopped.'); return }
      if (j.state !== 'done') { setError(j.error || j.message || `communication simulation ${j.state}`); return }
      const cm = await mapApi.sceneComm(scene.scene_id)
      if (!isError(cm)) { setComm(cm.result); setCommSel(''); setCommShown(true) }
      const cr = await mapApi.commRuns(scene.scene_id)
      if (!isError(cr)) setCommRuns(cr.runs)
      setJobMsg(null)
      setTab('comm')
    } finally {
      setCommBusy(false)
      setJobId(null)
      following.current = null
    }
  }

  /* A run of this scene already going (started on an earlier visit to this page, or in another tab): followed here
     as if started here, so its progress, Stop and result show again. Checked whenever the scene changes. */
  function follow(j: Job) {
    if (following.current === j.job_id) return
    if (j.kind === 'comm') void followComm(j.job_id)
    else if (j.label === 'Scattering study') void followSensitivity(j.job_id)
    else void followSense(j.job_id)
  }
  const followRef = useRef(follow)
  followRef.current = follow
  useEffect(() => {
    const sid = scene?.scene_id
    if (!sid) return
    let live = true
    void mapApi.jobs().then((js) => {
      if (!live || isError(js) || following.current) return
      const j = js.find((x) => x.scene_id === sid && (x.state === 'running' || x.state === 'queued') && (x.kind === 'sense' || x.kind === 'comm'))
      if (j) followRef.current(j)
    })
    return () => { live = false }
  }, [scene?.scene_id])

  async function openCommRun(run: string) {
    if (!scene) return
    const r = await mapApi.commRun(scene.scene_id, run)
    if (!isError(r) && r.result) { setComm(r.result); setCommSel(run) }
  }

  async function cancel() {
    if (!jobId) return
    setJobMsg('Stopping…')
    await mapApi.cancelJob(jobId)
  }

  async function openRun(run: string) {
    if (!scene) return
    setRunSel(run)
    const r = run ? await mapApi.senseRun(scene.scene_id, run) : await mapApi.sceneSense(scene.scene_id)
    if (!isError(r) && r.result) { setResult(r.result); setPairIdx(0); setFrameIdx(0) }
  }

  // The timeline: advance one frame every 0.7 s while playing; stop at the last.
  useEffect(() => {
    if (!playing || !pair) return
    if (frameIdx >= pair.frames.length - 1) { setPlaying(false); return }
    const h = setTimeout(() => setFrameIdx((f) => f + 1), 700)
    return () => clearTimeout(h)
  }, [playing, frameIdx, pair])

  // Out of date: the result was computed from other targets or other settings than the ones now set.
  const staleWhy = useMemo(() => {
    if (!result?.inputs) return null
    const why: string[] = []
    const o = result.inputs.options || {}
    // A run told to fly routes once / on a loop changed route_loop on its copy of the targets, not the saved ones.
    const strip = (ts: any[]) => (o.route_mode === 'once' || o.route_mode === 'loop')
      ? ts.map(({ route_loop: _l, ...t }: any) => t) : ts
    if (JSON.stringify(strip(result.inputs.targets || [])) !== JSON.stringify(strip(JSON.parse(savedJson || '[]')))) why.push('targets changed')
    const now: Record<string, any> = { ...opts, waveform: signal }
    const changed = Object.keys(now).filter((k) => k in o && JSON.stringify(o[k]) !== JSON.stringify(now[k]))
    const nice: Record<string, string> = { panel: 'antenna panel', frames: 'frames', frame_interval_s: 'time between frames',
      pfa: 'false-alarm rate', waveform: 'signal', route_mode: 'route', n_symbols: 'observation', phase_noise: 'phase noise', movers: 'background movers',
      rcs_fluctuation: 'target RCS', extra_isolation_db: 'extra isolation', sync: 'bistatic clocks', tx_power: 'transmit power',
      noise_figure_db: 'noise figure', adc_bits: 'ADC', bistatic: 'bistatic', azimuth_deg: 'antenna direction' }
    if (changed.length) why.push('settings changed (' + changed.map((k) => nice[k] ?? k).join(', ') + ')')
    return why.length ? why.join('; ') : null
  }, [result, savedJson, opts, signal])

  // What this configuration can resolve, before running anything - from the gNB's own cell.
  const g = cfg?.gnb ?? null
  const fc = g?.freq_hz ?? NaN
  const bw = g ? g.prb * 12 * g.scs_khz * 1e3 : NaN
  const tSym = g ? 1e-3 / (14 * g.scs_khz / 15) : 1e-3 / 28
  const lam = C / fc
  const res = {
    range: C / (2 * bw),
    vel: lam / (2 * opts.n_symbols * tSym),
    cpiMs: opts.n_symbols * tSym * 1e3,
  }
  const nGnb = scene?.nof_gnb ?? 0

  const summaryStyle: React.CSSProperties = { fontSize: 12.5, fontWeight: 750, color: T.ink, cursor: 'pointer' }
  const design0 = cfg?.design?.[0] ?? null
  const azOf = (d: { name: string; azimuth_deg: number | null }) => opts.azimuth_deg[d.name] ?? d.azimuth_deg ?? 0
  const ready = !!scene && !!g && mapTargets.length > 0
  const facing = design0 ? compass(azOf(design0)) : null
  const madeAt = (() => {
    const t = result?.provenance?.time_utc
    const d = t ? new Date(t) : null
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null
  })()
  // What would spoil the run, from the targets and the gNB alone (before anything is traced):
  // a short title, one line on why, and what fixes it (the Builder, or a setting right here).
  type Check = { title: string; detail: string; fix: 'builder' | 'pfa' }
  const preflight = useMemo(() => {
    const out: Check[] = []
    const gnb = mapGnbs[0]
    const d0 = cfg?.design?.find((x) => x.name === gnb?.name) ?? cfg?.design?.[0]
    if (!gnb || !d0) return out
    const az = azOf(d0)
    const k = Math.cos((gnb.lonlat[1] * Math.PI) / 180)
    const enu = (ll: number[]) => [(ll[0] - gnb.lonlat[0]) * 111320 * k, (ll[1] - gnb.lonlat[1]) * 111320]
    const hG = Number.isFinite(gnb.heightAGL) && gnb.heightAGL > 0 ? gnb.heightAGL : 25
    mapTargets.forEach((t) => {
      // Points along the path (every ~10 m), or the target where it stands.
      const r = t.target.route && t.target.route.length > 1 ? t.target.route : [[...t.lonlat, +t.heightAGL || 0]]
      const pts: number[][] = []
      for (let i = 0; i < r.length; i++) {
        if (i === 0) { pts.push(r[0] as number[]); continue }
        const a = enu(r[i - 1] as number[]), b = enu(r[i] as number[])
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10))
        for (let j = 1; j <= n; j++) {
          const f = j / n
          pts.push([r[i - 1][0] + f * (r[i][0] - r[i - 1][0]), r[i - 1][1] + f * (r[i][1] - r[i - 1][1]), r[i - 1][2] + f * (r[i][2] - r[i - 1][2])])
        }
      }
      const geo = pts.map((q) => {
        const [x, y] = enu(q)
        const brg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360
        const off = Math.abs(((brg - az + 540) % 360) - 180)
        const dist = Math.hypot(x, y)
        const el = (Math.atan2((q[2] ?? 0) - hG, dist) * 180) / Math.PI
        return { off, dist, el }
      })
      const outside = geo.filter((g_) => g_.off > 50).length / geo.length
      if (outside > 0.1)
        out.push({ title: `${Math.round(100 * outside)}% of ${t.name}${t.target.route ? '\u2019s route' : ''} is outside the antenna\u2019s view`,
                   detail: `Keep it ${compass(az)} of the gNB, or turn the antenna.`, fix: 'builder' })
      if (opts.panel === '4x4') {
        const low = geo.filter((g_) => g_.el < 10)
        if (low.length / geo.length > 0.1) {
          const h = (r[0][2] as number) - hG
          const dMax = h > 0 ? h / Math.tan((10 * Math.PI) / 180) : 0
          out.push({ title: `${Math.round((100 * low.length) / geo.length)}% of ${t.name}${t.target.route ? '\u2019s route' : ''} is under 10° elevation`,
                     detail: `Position less accurate${dMax > 0 ? ` beyond ${Math.round(dMax)} m` : ''}. Keep it closer, or fly higher.`, fix: 'builder' })
        }
      }
      if (t.target.route && !t.target.route_loop)
        out.push({ title: `${t.name}\u2019s route does not loop`,
                   detail: 'A stopped target is filtered out. Tick \u201cloop\u201d.', fix: 'builder' })
      if (t.target.cls === 'uav-small')
        out.push({ title: `${t.name} is a small drone`,
                   detail: 'Often missed beyond ~150 m.', fix: 'builder' })
    })
    if (opts.pfa > 1e-5)
      out.push({ title: 'False-alarm rate is high', detail: 'Expect false alarms every frame.', fix: 'pfa' })
    else if (opts.panel !== 'own' && opts.pfa > 1e-9)
      out.push({ title: `Expect false alarms with the ${opts.panel} panel`, detail: 'Lower the false-alarm rate.', fix: 'pfa' })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapTargets, mapGnbs, cfg, opts.panel, opts.pfa, opts.azimuth_deg])

  const summary = useMemo(() => {
    if (!result || !pair) return null
    const names = Array.from(new Set(pair.frames.flatMap((f) => f.truth.filter((t) => !t.mover).map((t) => t.target))))
    let below = 0, total = 0
    const rows = names.map((name) => {
      const sts = pair.frames.map((f) => f.truth.find((t) => t.target === name)?.status).filter(Boolean) as string[]
      const counts: Record<string, number> = {}
      sts.forEach((x) => { if (x !== 'detected') counts[x] = (counts[x] || 0) + 1 })
      below += counts['below threshold'] || 0
      total += sts.length
      const pd = pair.pd.find((r) => r.target === name)
      return {
        name, frames: sts.length, found: sts.filter((x) => x === 'detected').length, tracked: !!pd?.tracks,
        misses: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ n, why: MISS_PLAIN[k] ?? k })),
      }
    })
    const falseAlarms = pair.frames.reduce((s, f) => s + (f.metrics.false_alarms || 0), 0)
    const tip = total && below > 0.3 * total
      ? `most misses were weak echoes: move the target ${facing ? `${facing} of the gNB` : 'in front of the gNB'} or closer.`
      : null
    // Position error, split: across the map (bearing) and height (elevation), from each detection against the truth.
    let pos: { horiz: number; vert: number } | null = null
    const he: number[] = [], ve: number[] = []
    pair.frames.forEach((f) => f.truth.filter((t) => !t.mover).forEach((t) => {
      const d = f.detections.find((x: any) => x.target === t.target && x.enu_m) as any
      const T = (t as any).enu_m as number[] | undefined
      if (d && T) { he.push(Math.hypot(d.enu_m[0] - T[0], d.enu_m[1] - T[1])); ve.push(Math.abs(d.enu_m[2] - T[2])) }
    }))
    if (he.length >= 3) {
      const p90 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(0.9 * (a.length - 1))]
      pos = { horiz: p90(he), vert: p90(ve) }
    }
    return { rows, falseAlarms, frames: pair.frames.length, tip, pos }
  }, [result, pair, facing])

  const panelStyle: React.CSSProperties = {
    position: 'absolute', top: PANEL_INSET, right: PANEL_INSET, bottom: PANEL_INSET,
    width: PANEL_W, overflowY: 'auto', overflowX: 'hidden', borderRadius: 14,
    transform: panelFolded ? `translateX(calc(100% + ${PANEL_INSET * 2}px))` : 'none',
    transition: 'transform .22s ease', pointerEvents: panelFolded ? 'none' : 'auto',
    background: T.panel, backdropFilter: 'blur(16px) saturate(160%)',
    WebkitBackdropFilter: 'blur(16px) saturate(160%)', border: '1px solid rgba(255,255,255,.65)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 12px 34px rgba(24,52,66,.18)', padding: 0, zIndex: 2,
  }
  const section: React.CSSProperties = { marginBottom: S.lg }
  const btn = (primary: boolean, disabled?: boolean): React.CSSProperties => ({
    padding: '8px 12px', borderRadius: 9, fontSize: 12.5, fontWeight: 750, fontFamily: 'inherit',
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
    border: primary ? 'none' : '1px solid ' + T.bd,
    background: primary ? T.brandFill : '#fff', color: primary ? '#fff' : T.ink,
  })

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', color: T.ink }}>
      <PageHeader section="Sensing" title="Sionna Simulation" scene={scene ? (scene.name || scene.city || scene.scene_id) : null}
        tabs={SENSE_TABS} tab={tab} onTab={setTab} tabAttr="data-tab"
        status={busy || sensBusy || commBusy ? { label: 'Computing', tone: 'busy' } : null}
        right={<button className="sk-btn-ghost"
            onClick={() => nav(scene?.scene_id ? `/builder?scene=${encodeURIComponent(scene.scene_id)}` : '/builder')}>
            <Icon.builder size={16} stroke="#3B4C54" /> Edit in Scenario Builder
          </button>} />

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <div style={{ position: 'absolute', inset: 0, background: '#0E1A20', visibility: tab === 'map' ? 'visible' : 'hidden' }}>
          <iframe ref={iframeRef} src={MAP_URL} title="scene-map" allow="geolocation"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }} />
        </div>

        {tab !== 'map' && busy && !keepView && (
          <div data-tab-page={tab} data-sensing-wait style={{ position: 'absolute', inset: 0, zIndex: 4, overflowY: 'auto', padding: '16px 22px 28px' }}>
            <div style={{ maxWidth: 1600, margin: '0 auto' }}><Hint>Sensing…</Hint></div>
          </div>
        )}
        {tab !== 'map' && (!busy || keepView) && (
          <div data-tab-page={tab} style={{ position: 'absolute', inset: 0, zIndex: 4, overflowY: 'auto', padding: '16px 22px 28px' }}>
          <div style={{ maxWidth: 1600, margin: '0 auto' }}>
          {/* every job message as it came (Highlights show them short), then the job's own log */}
          {tab === 'logs' && (
            <div data-logs-messages style={{ ...CARD, marginBottom: 14 }}>
              <CardHead title="Job messages" right={rawMsgs.length ? <span style={{ fontSize: 12, fontWeight: 650, color: T.mut }}>{rawMsgs.length}</span> : undefined} />
              {rawMsgs.length === 0 ? <Hint>No job in this session yet.</Hint> : (
                <div style={{ maxHeight: 360, overflow: 'auto', background: '#0E1A20', borderRadius: 10, padding: '10px 14px',
                              fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, lineHeight: 1.55 }}>
                  {rawMsgs.map((m, i) => (
                    <div key={i} style={{ display: 'flex', gap: 12, color: m.bad ? '#FF9A9A' : '#CFE3E8' }}>
                      <span style={{ flex: '0 0 auto', color: '#7E9AA3' }}>{new Date(m.t).toLocaleTimeString()}</span>
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{m.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {tab === 'logs' && (
            <div data-logs-process style={{ ...CARD, marginBottom: 14 }}>
              <CardHead title="Process log" right={jobLog.length ? <span style={{ fontSize: 12, fontWeight: 650, color: T.mut }}>{jobLog.length} lines{busy || commBusy || sensBusy ? ' · running' : ''}</span> : undefined} />
              {jobLog.length === 0 ? <Hint>No job in this session yet.</Hint> : (
                <pre style={{ margin: 0, maxHeight: 520, overflow: 'auto', background: '#0E1A20', color: '#CFE3E8', borderRadius: 10,
                              padding: '12px 14px', fontSize: 12, lineHeight: 1.5, fontFamily: "'IBM Plex Mono', monospace", whiteSpace: 'pre-wrap' }}>
                  {jobLog.join(String.fromCharCode(10))}
                </pre>
              )}
            </div>
          )}
          {tab !== 'charts' && tab !== 'comm' && tab !== 'logs' && !(result && pair && frame) && (
            <Hint>No run yet.</Hint>
          )}
          {result && pair && frame && (
            <div ref={resultRef} data-result>
          <div style={GRID}>
            <div data-run-bar style={{ ...CARD, gridColumn: '1 / -1', padding: '9px 14px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: '#14232B' }}>{runSel ? 'Earlier run' : 'Run'}{madeAt ? ` of ${madeAt}` : ''}</span>
              <Chip fg={T.ink} bg="#EEF3F4">{pair.mode === 'monostatic' ? `${pair.tx} alone` : `${pair.tx} → ${pair.rx}`}</Chip>
              <Chip fg={T.ink} bg="#EEF3F4">{result.config.panel}{pair.beams > 1 ? ` · ${pair.beams} beams` : ''}</Chip>
              <Chip fg={T.ink} bg="#EEF3F4">{result.config.frames} frames · {result.config.frame_interval_s} s apart</Chip>
              {(() => {
                const t = (result.inputs?.options as any)?.azimuth_deg as Record<string, number> | undefined
                return t && Object.keys(t).length > 0
                  ? <Chip fg="#8A5B0B" bg="#FDF1DC">antenna {Object.entries(t).map(([n, v]) => `${n} ${compass(v)}`).join(', ')}</Chip> : null
              })()}
              {staleWhy && !runSel && <Chip fg="#B3272C" bg="#FBE7E7" title={`Changed since this run: ${staleWhy}. Press Sense to recompute.`}>out of date: {staleWhy}</Chip>}
              {result.pairs.length > 1 && <span style={{ flex: 1 }} />}
              {result.pairs.length > 1 && result.pairs.map((p, i) => (
                <button key={i} onClick={() => setPairIdx(i)} style={{ ...btn(i === pairIdx), padding: '4px 9px', fontSize: 11.5 }}>
                  {p.mode === 'monostatic' ? `${p.tx} alone` : `${p.tx} → ${p.rx}`}
                </button>
              ))}
            </div>
          </div>
          {tab === 'charts' && <div style={{ marginTop: 16, display: 'grid', gap: 16 }}>
            {/* The frame player (was in Targets & Tracks, removed 2026-11-05): steps the run the charts show. */}
            <div data-player style={{ ...CARD }}>
              <CardHead title={pair.frames.length > 1 ? `Frame ${frameIdx + 1} of ${pair.frames.length}` : 'Frame 1'}
                sub={`t = ${fmt(frame.t_s, 1)} s${pair.frames.length > 1 ? ` · one frame every ${result.config.frame_interval_s} s` : ''}`}
                right={pair.frames.length > 1 ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button aria-label="Previous frame" style={{ ...btn(false), padding: '6px 11px' }}
                      onClick={() => { setPlaying(false); setFrameIdx(Math.max(0, frameIdx - 1)) }}>‹</button>
                    <button aria-label={playing ? 'Pause' : 'Play'} style={{ ...btn(true), padding: '6px 16px', minWidth: 86 }}
                      onClick={() => { if (!playing && frameIdx >= pair.frames.length - 1) setFrameIdx(0); setPlaying(!playing) }}>
                      {playing ? '❚❚ Pause' : '▶ Play'}</button>
                    <button aria-label="Next frame" style={{ ...btn(false), padding: '6px 11px' }}
                      onClick={() => { setPlaying(false); setFrameIdx(Math.min(pair.frames.length - 1, frameIdx + 1)) }}>›</button>
                  </div>) : undefined} />
              {pair.frames.length > 1 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  <input type="range" min={0} max={pair.frames.length - 1} value={Math.min(frameIdx, pair.frames.length - 1)}
                    onChange={(e) => { setPlaying(false); setFrameIdx(parseInt(e.target.value, 10)) }} style={{ width: '100%', accentColor: '#0E7C86' }} aria-label="Frame" />
                  <FrameStrip frames={pair.frames as any} idx={frameIdx} onPick={(i) => { setPlaying(false); setFrameIdx(i) }} />
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0 0' }}>
                <Chip fg="#0B6B4A" bg="#E2F4EC">{frame.metrics.detected} of {frame.metrics.targets} detected</Chip>
                {Object.entries(frame.metrics).filter(([k, v]) => v && !['detected', 'targets', 'false_alarms', 'mover_detections'].includes(k))
                  .map(([k, v]) => <Chip key={k} fg={T.mut} bg="#EEF3F4">{v} {k.replace(/_/g, ' ')}</Chip>)}
                <Chip fg={frame.metrics.false_alarms ? '#A56C08' : T.mut} bg={frame.metrics.false_alarms ? '#FBF1D6' : '#EEF3F4'}>
                  {frame.metrics.false_alarms} false alarm{frame.metrics.false_alarms === 1 ? '' : 's'}
                </Chip>
                {frame.metrics.mover_detections > 0 && <Chip fg={T.mut} bg="#EEF3F4">
                  {frame.metrics.mover_detections} background mover{frame.metrics.mover_detections === 1 ? '' : 's'}</Chip>}
              </div>
              {result.movers_placed && result.movers.length > 0 && (
                <Hint>{result.movers.length} background movers: {Object.entries(result.movers_placed.on).map(([k, n]) => `${n} ${k}`).join(', ')}.</Hint>
              )}
              <div style={{ ...CHART_GRID, marginTop: 12 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#14232B', marginBottom: 6 }}>Scene from above</div>
                  <Enlargeable title={`Scene from above · frame ${frameIdx + 1}`} aspect={1.6}>
                    {(big) => <FramePlan frames={pair.frames as any} tracks={pair.tracks as any} origin={(result as any).origin_lonlat ?? null} idx={frameIdx} mono={pair.mode === 'monostatic'} big={big} />}
                  </Enlargeable>
                </div>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#14232B', marginBottom: 6 }}>{pair.mode === 'monostatic' ? 'Range' : 'Path length'} over time</div>
                  <Enlargeable title={`${pair.mode === 'monostatic' ? 'Range' : 'Path length'} over time`} aspect={1.7}>
                    {(big) => <RangeTime frames={pair.frames as any} tracks={pair.tracks as any} idx={frameIdx} mono={pair.mode === 'monostatic'} big={big}
                      onPick={(i) => { setPlaying(false); setFrameIdx(i) }} />}
                  </Enlargeable>
                </div>
              </div>
              <div style={{ marginTop: 10 }}><PlayerLegend mono={pair.mode === 'monostatic'} /></div>
            </div>
          <div style={{ ...CHART_GRID, alignItems: 'stretch' }}>
            <div style={{ ...CARD }}>
              <CardHead title="Range–Doppler map" sub={`Frame 1 · ${pair.mode === 'monostatic' ? 'range' : 'path length'} against speed`}
                right={(pair.image_r4 || pair.rd) ? (
                  <label title="Display only: each range multiplied by (R / 100 m)⁴" style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 11.5, fontWeight: 700,
                         color: T.mut, border: '1px solid ' + T.bd, borderRadius: 999, padding: '3px 9px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={rdR4} onChange={(e) => setRdR4(e.target.checked)} style={{ margin: 0 }} /> × R⁴
                  </label>) : undefined} />
              {(
                <>
                  {pair.rd && (
                    <RdPlot rd={pair.rd} truths={pair.frames[0].truth} dets={pair.frames[0].detections} mono={pair.mode === 'monostatic'}
                      selected={selTarget} onSelect={setSelTarget} r4={rdR4} sweep={pair.sweep} />
                  )}
                  {pair.rd ? (
                    <details style={{ marginTop: 8 }}>
                      <summary style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, cursor: 'pointer' }}>Picture for reports</summary>
                      <button onClick={() => setBigImage(rdR4 && pair.image_r4 ? pair.image_r4 : pair.image)} title="Open larger"
                        style={{ padding: 0, border: '1px solid ' + T.bd, borderRadius: 10, background: '#fff', cursor: 'zoom-in', width: '100%', marginTop: 4 }}>
                        <img src={rdR4 && pair.image_r4 ? pair.image_r4 : pair.image} alt="Range-Doppler map, raw and after static clutter removal; circles mark the truth, crosses the detections"
                          style={{ display: 'block', width: '100%', borderRadius: 10 }} />
                      </button>
                    </details>
                  ) : (
                    <button onClick={() => setBigImage(rdR4 && pair.image_r4 ? pair.image_r4 : pair.image)} title="Open larger"
                      style={{ padding: 0, border: '1px solid ' + T.bd, borderRadius: 10, background: '#fff', cursor: 'zoom-in', width: '100%' }}>
                      <img src={rdR4 && pair.image_r4 ? pair.image_r4 : pair.image} alt="Range-Doppler map, raw and after static clutter removal; circles mark the truth, crosses the detections"
                        style={{ display: 'block', width: '100%', borderRadius: 10 }} />
                    </button>
                  )}
                </>
              )}
            </div>
            <div data-angular-scan style={{ ...CARD }}>
              <CardHead title="Angular scan" sub={`Frame ${frameIdx + 1} · ${result.config.panel} receive array`} />
              {(() => {
                const list = frame.detections.map((d, i) => ({ d, i })).filter((x) => x.d.angle)
                if (!list.length)
                  return <Hint>{pair.beams > 1 ? 'No detection with a direction in this frame.'
                    : 'One antenna: no direction.'}</Hint>
                const cur = list.find((x) => x.i === angleIdx) ?? list.find((x) => x.d.target) ?? list[0]
                return <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 650, marginBottom: 8 }}>
                    <span style={{ color: T.mut }}>Detection</span>
                    <select aria-label="Detection for the angular scan" value={cur.i} onChange={(e) => setAngleIdx(Number(e.target.value))}
                      style={{ flex: 1, padding: '5px 8px', borderRadius: 8, border: '1px solid ' + T.bd, fontSize: 12.5, fontWeight: 650, background: '#fff' }}>
                      {list.map((x) => <option key={x.i} value={x.i}>
                        {x.d.target ? x.d.target : x.d.mover ? `${x.d.mover} (background)` : 'false alarm'} · {fmt(x.d.range_m)} m · {fmt(x.d.velocity_mps)} m/s
                      </option>)}
                    </select>
                  </label>
                  <AngleView a={cur.d.angle!} />
                </>
              })()}
              <div data-array-switch style={{ borderTop: '1px solid ' + T.bd, marginTop: 12, paddingTop: 12 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, fontWeight: 650 }}>
                  <span style={{ fontWeight: 800, color: '#14232B' }}>Antenna array</span>
                  <span style={{ color: T.mut }}>this run {result.config.panel} · next</span>
                  <select aria-label="Antenna array for the next run" value={opts.panel}
                    onChange={(e) => { const v = e.target.value as SensePanel; setOpts({ ...opts, panel: v, ...(pfaSetByUser ? {} : { pfa: v === 'own' ? 1e-6 : 1e-10 }) }) }}
                    style={{ flex: '1 1 160px', padding: '5px 8px', borderRadius: 8, border: '1px solid ' + T.bd, fontSize: 12.5, fontWeight: 650, background: '#fff' }}>
                    <option value="own">{`the gNB's own (${g?.antennas_dl ?? 1} antenna${(g?.antennas_dl ?? 1) > 1 ? 's' : ''}) · no direction`}</option>
                    {(['1x4', '1x8', '4x4'] as const).map((k) => <option key={k} value={k}>{PANEL_LABEL[k]}</option>)}
                  </select>
                  <button style={{ ...btn(true, !scene || !g || !mapTargets.length || !!busy), padding: '6px 14px' }}
                    disabled={!ready || !!busy} onClick={() => void run(undefined, true)}>
                    {busy ? `Sensing… ${jobPct != null ? Math.round(jobPct) + ' %' : ''}` : 'Sense with it'}</button>
                  {busy && jobId && <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, padding: '6px 14px' }} onClick={() => void cancel()}>Stop</button>}
                </div>
              </div>
            </div>
          </div>
          <div style={{ ...CHART_GRID, alignItems: 'stretch' }}>
            <div data-charts-truth style={{ ...CARD }}>
              <CardHead title="Ground truth and estimate" />
              <EstimateTable truths={pair.frames[0].truth} dets={pair.frames[0].detections} mono={pair.mode === 'monostatic'} />
            </div>
            <div style={{ ...CARD }}>
              <CardHead title="Tracks over time" />
              {pair.track_image && (
                <button onClick={() => setBigImage(pair.track_image)} title="Open larger"
                  style={{ padding: 0, border: '1px solid ' + T.bd, borderRadius: 10, background: '#fff', cursor: 'zoom-in', width: '100%' }}>
                  <img src={pair.track_image} alt="Range over time: truth lines, detections, confirmed tracks"
                    style={{ display: 'block', width: '100%', borderRadius: 10 }} />
                </button>
              )}
            </div>
          </div>
          {runs.length > 0 && (
            <div data-charts-runs data-array-compare style={{ ...CARD }}>
              <CardHead title="Runs compared" />
              <RunsCompare runs={runs} pairKey={`${pair.tx}->${pair.rx}`} current={runSel} onOpen={(r) => void openRun(r)} />
            </div>
          )}
          </div>}
          {tab === 'logs' && <div style={{ marginTop: 14 }}>
          </div>}
            </div>
          )}
          {tab === 'charts' && !(result && pair && frame) && (
            <Hint>No run yet.</Hint>
          )}
          {tab === 'comm' && (
            <div data-comm-page style={{ display: 'grid', gap: 16, marginTop: 14 }}>
              <div style={{ ...CARD }}>
                <CardHead title="Communication"
                  right={<button data-comm-run-btn style={{ ...btn(true, !scene || !g || commBusy || !!busy), padding: '7px 16px' }}
                    disabled={!scene || !g || commBusy || !!busy} onClick={() => void runComm()}>{commBusy ? 'Running…' : comm ? 'Run communication again' : 'Run communication'}</button>} />
                {commBusy && jobId && <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -4, marginBottom: 8 }}>
                  <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, padding: '6px 16px' }} onClick={() => void cancel()}>Stop</button></div>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, maxWidth: 820 }}>
                  <Pick label="Positions along each route" value={commOpts.steps} onChange={(v) => setCommOpts({ ...commOpts, steps: v })}
                    options={[50, 100, 200].map((v) => ({ v, label: `${v}` }))} />
                  <Pick label="UE noise figure" value={commOpts.noise_figure_db} onChange={(v) => setCommOpts({ ...commOpts, noise_figure_db: v })}
                    options={[{ v: 7, label: '7 dB' }, { v: 9, label: '9 dB (TR 38.901 UE)' }, { v: 12, label: '12 dB' }]} />
                  <Pick label="Transmit power" value={commOpts.tx_power} onChange={(v) => setCommOpts({ ...commOpts, tx_power: v })}
                    options={[{ v: 'ran', label: "the gNB's broadcast SSB power" }, { v: '3gpp', label: 'TR 38.901 calibration' }]} />
                </div>
                <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 600, marginTop: 8 }}>
                  {comm && commShown && `${comm.steps} positions per UE · ${(comm.config.carrier_hz / 1e9).toFixed(3)} GHz · ${(comm.config.bandwidth_hz / 1e6).toFixed(0)} MHz · ${comm.config.panel} panel · ${comm.config.mcs_table}.`}
                  {commSel ? ` Showing an earlier run (${commSel}).` : ''}
                </div>
                {error && tab === 'comm' && <Hint tone="warn">{error}</Hint>}
                {comm && commShown && <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid ' + T.bd }}><CommKpis r={comm} /></div>}
              </div>
              {comm && commShown && <>
                <CommUeCharts r={comm} />
                <div style={{ ...CARD }}>
                  <CardHead title="Per UE" />
                  <CommUeTable r={comm} />
                </div>
                {commRuns.length > 0 && (
                  <div style={{ ...CARD }}>
                    <CardHead title="Communication runs compared" />
                    <CommRunsCompare runs={commRuns} current={commSel} onOpen={(r) => void openCommRun(r)} />
                  </div>
                )}
              </>}
            </div>
          )}
          {tab === 'charts' && <div style={{ marginTop: 14 }}>
          <div style={GRID}>
            <div data-scatter-card style={{ ...CARD, gridColumn: '1 / -1' }}>
              <CardHead title="Wall roughness study"
                right={<button style={{ ...btn(true, !scene || !cfg?.gnb || sensBusy || !!busy), padding: '7px 14px', whiteSpace: 'nowrap' }}
                  disabled={!scene || !cfg?.gnb || sensBusy || !!busy} onClick={() => void runSensitivity()}>
                  {sensBusy ? 'Running the study…' : sens ? 'Run wall roughness study again' : 'Run wall roughness study'}</button>} />
              {sensBusy && jobId && <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -4, marginBottom: 8 }}>
                <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, padding: '6px 16px' }} onClick={() => void cancel()}>Stop</button></div>}
              <div style={{ fontSize: 12, color: T.mut, fontWeight: 600, margin: '-2px 0 8px' }}>
                4 roughness values × 6 frames, about a minute.</div>
              {sens && sensShown && sens.rows.length > 0 && <ScatterStudy sens={sens} />}
            </div>
          </div>
          </div>}
          </div>
          </div>
        )}

        {bigImage && (
          <div onClick={() => setBigImage(null)} role="dialog" aria-label="Sensing picture"
            style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(14,26,32,.35)', backdropFilter: 'blur(10px) saturate(120%)', WebkitBackdropFilter: 'blur(10px) saturate(120%)',
                     display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, cursor: 'zoom-out' }}>
            <img src={bigImage} alt="Sensing picture, enlarged"
              style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 10, background: '#fff' }} />
          </div>
        )}

        {tab === 'map' && <button onClick={() => setPanelFolded((v) => !v)}
          title={panelFolded ? 'Show the panel' : 'Hide the panel'} aria-label={panelFolded ? 'Show the panel' : 'Hide the panel'}
          style={{ position: 'absolute', zIndex: 3, top: '50%', marginTop: -PANEL_TAB_H / 2,
                   right: panelFolded ? 0 : PANEL_W + PANEL_INSET, transition: 'right .22s ease',
                   width: PANEL_TAB_W, height: PANEL_TAB_H, padding: 0, display: 'flex', alignItems: 'center',
                   justifyContent: 'center', cursor: 'pointer', borderRadius: '8px 0 0 8px',
                   border: '1px solid rgba(226,233,234,.9)', borderRight: 'none', background: 'rgba(255,255,255,.93)',
                   boxShadow: '0 4px 14px rgba(24,52,66,.12)', color: T.mut }}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" style={{ transform: panelFolded ? 'none' : 'rotate(180deg)' }}>
            <path d="M10 3 5 8l5 5" />
          </svg>
        </button>}

        {/* The map's legend: folded to a tab (like the map's NAVIGATION tab) until clicked. */}
        {tab === 'map' && result && !panelFolded && !legendOpen && (
          <button data-map-legend-tab onClick={() => setLegendOpen(true)} title="Show what the marks on the map mean" aria-label="Show the map legend"
            style={{ position: 'absolute', zIndex: 2, right: PANEL_W + PANEL_INSET * 2 + 8, top: 16, padding: '8px 12px',
                     display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
                     background: 'rgba(255,255,255,.95)', border: '1px solid rgba(226,233,234,.95)', borderRadius: 10,
                     boxShadow: '0 6px 18px rgba(24,52,66,.12)', color: T.mut }}>
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '1px' }}>ON THE MAP</span>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6l5 5 5-5" /></svg>
          </button>
        )}
        {tab === 'map' && result && !panelFolded && legendOpen && (
          <div data-map-legend style={{ position: 'absolute', zIndex: 2, right: PANEL_W + PANEL_INSET * 2 + 8, top: 16, width: 236,
                                        background: 'rgba(255,255,255,.95)', border: '1px solid rgba(226,233,234,.95)', borderRadius: 12,
                                        boxShadow: '0 6px 18px rgba(24,52,66,.12)', padding: '9px 11px', fontSize: 11.5, fontWeight: 650, color: T.ink }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '.5px', color: T.mut, flex: 1 }}>ON THE MAP</span>
              <button onClick={() => setLegendOpen(false)} aria-label="Hide the map legend" title="Hide"
                style={{ border: 'none', background: 'none', cursor: 'pointer', color: T.mut, padding: 2, display: 'flex' }}>
                <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 3l5 5-5 5" /></svg>
              </button>
            </div>
            {<>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
                <span style={{ width: 11, height: 11, borderRadius: 6, background: '#ff4d4f', border: '1.2px solid #fff', boxShadow: '0 0 0 1px #c9d6da', flex: '0 0 auto' }} />where the target really is (this frame)</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
                <span style={{ width: 14, height: 2, background: '#ff4d4f', borderRadius: 1, flex: '0 0 auto' }} />the path it flew</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
                <span style={{ width: 11, height: 11, borderRadius: 6, border: '2.5px solid #fff', boxShadow: '0 0 0 1px #5B6E77', flex: '0 0 auto' }} />target detected here</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
                <span style={{ width: 11, height: 11, borderRadius: 6, border: '2.5px solid #f59e0b', flex: '0 0 auto' }} />false alarm (noise)</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3 }}>
                <span style={{ width: 11, height: 11, borderRadius: 6, border: '1.5px dashed #5B6E77', flex: '0 0 auto' }} />detected at this distance</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ width: 14, height: 3, background: '#22d3ee', borderRadius: 2, flex: '0 0 auto' }} />confirmed track (the radar{'\u2019'}s estimate of the path)</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 3 }}>
                <span style={{ width: 14, height: 2, background: '#f59e0b', borderRadius: 2, flex: '0 0 auto' }} />false track (built from noise)</div>
            </>}
          </div>
        )}

        <div style={{ ...panelStyle, display: tab === 'map' ? undefined : 'none' }}>
          <div style={{ padding: `14px ${S.lg}px 4px` }}>
          {/* The scene, its antenna direction and its targets are set in the Scenario Builder. */}
          <button data-edit-setup style={{ ...btn(false), width: '100%', marginBottom: 10, padding: '9px 12px', fontSize: 13 }}
            onClick={() => nav(scene?.scene_id ? `/builder?scene=${encodeURIComponent(scene.scene_id)}` : '/builder')}>
            Edit the scene
          </button>
          {dirty && <Hint tone="warn">A target was moved on this map: the run uses the saved ones.</Hint>}

          </div>
          <GroupFold title="Scene" n={1} keepMounted open={sceneOpen} onToggle={() => setSceneOpen((o) => !o)}>
            <ScenePicker current={scene?.scene_id ?? null} />
            <SceneSaved sceneId={scene?.scene_id ?? null} mapReady={mapReady} post={post} />
          </GroupFold>
          <GroupFold title="Run the radar"
            n={2} open={radarOpen} onToggle={() => setRadarOpen((o) => !o)}>
            {(() => {
              const advChanged = (Object.keys(ADVANCED_DEFAULTS) as (keyof typeof ADVANCED_DEFAULTS)[])
                .filter((k) => (opts as any)[k] !== ADVANCED_DEFAULTS[k])
              const editScene = () => nav(scene?.scene_id ? `/builder?scene=${encodeURIComponent(scene.scene_id)}` : '/builder')
              const span = Math.max(0, (opts.frames - 1) * opts.frame_interval_s)
              const metres = (a: number[], b: number[]) => {
                const k = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180)
                return Math.hypot((b[0] - a[0]) * 111320 * k, (b[1] - a[1]) * 111320)
              }
              const flights = mapTargets.map((t) => {
                const fly = (+t.target.speed_mps || 0) * span
                const r = t.target.route
                const len = r && r.length > 1 ? r.slice(1).reduce((acc, q, i) => acc + metres(r[i], q), 0) : null
                return { name: t.name, fly, len, share: len ? Math.min(1, fly / len) : null }
              })
              const group = (title: string, children: React.ReactNode) => (
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: T.ink, marginBottom: 6 }}>{title}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>{children}</div>
                </div>
              )
              return <>
                <Section n={1} title="Radar" open={radarStep === 'radar'} onToggle={() => openRadarStep('radar')}
                  summary={`${opts.panel === 'own' ? 'own antenna' : opts.panel} · pfa ${opts.pfa.toExponential(0)}`}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
                  <Pick label="Antenna panel" value={opts.panel}
                    onChange={(v) => setOpts({ ...opts, panel: v, ...(pfaSetByUser ? {} : { pfa: v === 'own' ? 1e-6 : 1e-10 }) })}
                    options={[{ v: 'own' as SensePanel, label: `the gNB's own (${g?.antennas_dl ?? 1} antenna${(g?.antennas_dl ?? 1) > 1 ? 's' : ''})` },
                              ...(['1x4', '1x8', '4x4'] as const).map((k) => ({ v: k as SensePanel, label: PANEL_LABEL[k] }))]} />
                  <Pick label="False-alarm rate" value={opts.pfa} onChange={(v) => { setPfaSetByUser(true); setOpts({ ...opts, pfa: v }) }}
                    options={[{ v: 1e-10, label: '10⁻¹⁰ (fewest)' }, { v: 1e-8, label: '10⁻⁸' },
                              { v: 1e-6, label: '10⁻⁶' }, { v: 1e-4, label: '10⁻⁴ (many)' }]} />
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {nGnb >= 2
                    ? <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 650, color: T.ink }}>
                        <input type="checkbox" checked={opts.bistatic} onChange={(e) => setOpts({ ...opts, bistatic: e.target.checked })} />
                        Bistatic too
                      </label>
                    : <Chip fg={T.mut} bg="#EEF3F4" title="Bistatic needs a second gNB">Monostatic</Chip>}
                  {opts.panel === '4x4' && <Chip fg="#8A5B0B" bg="#FDF1DC">4×4: slow</Chip>}
                </div>

                </Section>
                <Section n={2} title="Timing" open={radarStep === 'timing'} onToggle={() => openRadarStep('timing')}
                  summary={`${opts.frames} frames · ${opts.frame_interval_s} s apart · ${span.toFixed(0)} s`}>
                {/* ---------------- how long it watches */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <Pick label="Frames" value={opts.frames} onChange={(v) => { setTimingSetByUser(true); setTimingFitted(null); setOpts({ ...opts, frames: v }) }}
                    options={[1, 4, 8, 16, 30].map((n) => ({ v: n, label: n === 1 ? '1 (one snapshot)' : `${n}` }))} />
                  <Pick label="Time between frames" value={opts.frame_interval_s} onChange={(v) => { setTimingSetByUser(true); setTimingFitted(null); setOpts({ ...opts, frame_interval_s: v }) }}
                    options={[{ v: 0, label: '0 s (same instant)' }, { v: 0.1, label: '0.1 s' },
                              { v: 0.2, label: '0.2 s' }, { v: 0.5, label: '0.5 s' }, { v: 1, label: '1 s' }, { v: 2, label: '2 s' }, { v: 5, label: '5 s' }, { v: 10, label: '10 s' }, { v: 15, label: '15 s' }]} />
                </div>
                <div data-route-mode style={{ marginTop: 8 }}>
                  <Pick label="Targets on a route" value={opts.route_mode} onChange={(v) => setOpts({ ...opts, route_mode: v })}
                    options={[{ v: 'saved' as const, label: 'as saved in the Scenario Builder' },
                              { v: 'once' as const, label: 'once: fly it one time, then stop' },
                              { v: 'loop' as const, label: 'loop: round and round' }]} />
                </div>
                <div data-run-length style={{ marginTop: 8, borderRadius: 10, padding: '8px 10px', background: '#F4F8F9' }}>
                  <div style={{ fontSize: 12, fontWeight: 650, color: T.ink }}>
                    The run watches for <b>{span.toFixed(0)} s</b>
                  </div>
                  {flights.map((f) => {
                    const tone = f.share == null || f.share >= 0.9 ? '#0B6B4A' : f.share >= 0.25 ? T.ink : '#8A5B0B'
                    return (
                      <div key={f.name} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 650, color: T.ink, minWidth: 0, flex: '0 1 auto', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {f.name} flies {f.fly.toFixed(0)} m</span>
                        {f.share != null && <>
                          <Bar share={f.share} color={tone} />
                          <span style={{ fontSize: 11, fontWeight: 750, color: tone, whiteSpace: 'nowrap' }}>
                            {f.share >= 0.999 ? 'whole route' : `${Math.round(100 * f.share)}% of route`}</span>
                        </>}
                      </div>
                    )
                  })}
                  {flights.some((f) => f.share != null && f.share < 0.25) &&
                    <div style={{ fontSize: 11, color: '#8A5B0B', fontWeight: 650, marginTop: 4 }}>More frames, or more time between them, to fly the route.</div>}
                </div>

                </Section>
                {preflight.length > 0 && (
                  <Section n={3} title="Before you run" open={radarStep === 'checks'} onToggle={() => openRadarStep('checks')}
                    hint={`${preflight.length} to check`} summary={`${preflight.length} to check`}>
                {/* ---------------- what would spoil it */}
                {preflight.length > 0 && (
                  <div data-preflight style={{ border: '1px solid #F1D9A6', background: '#FFFBF0', borderRadius: 10, overflow: 'hidden' }}>
                    {preflight.map((w, i) => (
                      <div key={i} data-check-item style={{ padding: '8px 10px', borderTop: i ? '1px solid #F5E6C4' : 'none' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 800, color: T.ink, lineHeight: 1.35 }}>{w.title}</div>
                          {w.fix === 'pfa'
                            ? <button className="sk-btn-ghost" style={{ padding: '4px 10px', fontSize: 11.5, flex: '0 0 auto', whiteSpace: 'nowrap' }}
                                onClick={() => { setPfaSetByUser(true); setOpts({ ...opts, pfa: 1e-10 }) }}>Use 10⁻¹⁰</button>
                            : <button className="sk-btn-ghost" style={{ padding: '4px 10px', fontSize: 11.5, flex: '0 0 auto', whiteSpace: 'nowrap' }}
                                onClick={editScene}>Fix in Builder</button>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                  </Section>
                )}
                <Section n={preflight.length > 0 ? 4 : 3} title="Advanced settings" open={radarStep === 'adv'} onToggle={() => openRadarStep('adv')}
                  hint={advChanged.length ? `${advChanged.length} changed` : 'defaults'} summary={advChanged.length ? `${advChanged.length} changed` : 'defaults'}>
                  <div data-advanced>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                      {[['Range bin', `${fmt(res.range, 2)} m`],
                        ['Speed bin', `${fmt(res.vel, 2)} m/s`],
                        ['Observation', `${fmt(res.cpiMs, 1)} ms`]].map(([k, v]) => (
                        <div key={k} style={{ background: '#F4F8F9', borderRadius: 8, padding: '6px 8px' }}>
                          <div style={{ fontSize: 10, fontWeight: 750, color: T.mut }}>{k}</div>
                          <div style={{ fontSize: 13, fontWeight: 800, color: T.ink, fontVariantNumeric: 'tabular-nums' }}>{v}</div>
                        </div>
                      ))}
                    </div>
                    {group('Observation', <>
                      {<Pick label="Symbols" value={opts.n_symbols} onChange={(v) => setOpts({ ...opts, n_symbols: v })}
                            options={[128, 256, 512].map((n) => ({ v: n, label: `${n} · ${(n * tSym * 1e3).toFixed(1)} ms` }))} />}
                      <Pick label="Target RCS" value={opts.rcs_fluctuation ? 1 : 0} onChange={(v) => setOpts({ ...opts, rcs_fluctuation: v === 1 })}
                        options={[{ v: 1, label: 'fluctuating (TR 38.901)' }, { v: 0, label: 'fixed at its mean' }]} />
                    </>)}
                    {group('Realism', <>
                      <Pick label="Phase noise" value={opts.phase_noise} onChange={(v) => setOpts({ ...opts, phase_noise: v })}
                        options={[{ v: '3gpp' as const, label: '3GPP TR 38.803' }, { v: '3gpp-10' as const, label: '10 dB better' },
                                  { v: '3gpp+10' as const, label: '10 dB worse' }, { v: 'off' as const, label: 'off (ideal)' }]} />
                      <Pick label="Background movers" value={opts.movers} onChange={(v) => setOpts({ ...opts, movers: v })}
                        options={[{ v: 'none' as const, label: 'none' }, { v: 'light' as const, label: 'light (6 people, 4 cars)' },
                                  { v: 'busy' as const, label: 'busy (15 people, 10 cars)' }]} />
                      <Pick label="Extra isolation" value={opts.extra_isolation_db} onChange={(v) => setOpts({ ...opts, extra_isolation_db: v })}
                        options={[{ v: 0, label: 'none' }, { v: 20, label: '20 dB' }, { v: 40, label: '40 dB' }]} />
                      {nGnb >= 2 && <Pick label="Bistatic clocks" value={opts.sync} onChange={(v) => setOpts({ ...opts, sync: v })}
                        options={[{ v: 'spec' as const, label: 'within 3GPP limits' }, { v: 'ideal' as const, label: 'ideal' }]} />}
                    </>)}
                    {group('Transmitter and receiver', <>
                      <div style={{ gridColumn: '1 / -1' }}><Pick label="Transmit power" value={opts.tx_power} onChange={(v) => setOpts({ ...opts, tx_power: v })}
                        options={(['ran', '3gpp', 'design'] as const).map((k) => {
                          const tp = cfg?.tx_power?.[k]
                          const lv = tp?.epre_dbm != null ? ` · ${tp.epre_dbm} dBm/RE` : ''
                          return { v: k, label: (k === 'ran' ? "the gNB's broadcast SSB power" : k === '3gpp' ? 'TR 38.901 calibration' : 'scene design') + lv }
                        })} /></div>
                      <Pick label="Noise figure" value={opts.noise_figure_db} onChange={(v) => setOpts({ ...opts, noise_figure_db: v })}
                        options={[{ v: 5, label: '5 dB (TR 38.901)' }, { v: 7, label: '7 dB' }, { v: 9, label: '9 dB' }]} />
                      <Pick label="ADC" value={opts.adc_bits} onChange={(v) => setOpts({ ...opts, adc_bits: v })}
                        options={[{ v: 0, label: 'none (float samples)' }, { v: 12, label: '12-bit' }, { v: 10, label: '10-bit' }]} />
                    </>)}
                    {advChanged.length > 0 && (
                      <Actions>
                        <button data-adv-reset className="sk-btn-ghost" style={{ flex: 1, justifyContent: 'center', padding: '9px 0', fontSize: 12.5 }}
                          onClick={() => setOpts({ ...opts, ...ADVANCED_DEFAULTS })}>Reset to defaults</button>
                      </Actions>
                    )}
                  </div>
                </Section>
              </>
            })()}
          </GroupFold>
            <div style={{ padding: `0 ${S.lg}px 16px` }}>
            {(() => {
              // Only Sense here (user 2026-11-13); Communication and the study run from their own tabs. One job at
              // a time (they share the GPU): Sense waits while one of those runs.
              const any = !!busy || commBusy || sensBusy
              const off = !ready || any
              return <button data-run-step="1" disabled={off} onClick={() => void run()} className="sk-btn-primary"
                title={!ready ? 'Needs a gNB and at least one target.' : any && !busy ? 'Another run is going.' : ''}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%', padding: '10px 12px',
                         fontSize: 13.5, fontWeight: 750, fontFamily: 'inherit', borderRadius: 8,
                         cursor: off ? 'default' : 'pointer', opacity: off && !busy ? 0.5 : 1 }}>
                {busy ? 'Sensing…' : commBusy ? 'Communication running…' : sensBusy ? 'Roughness study running…' : result && !staleWhy ? 'Sense again' : 'Sense'}
              </button>
            })()}
            {(busy || commBusy || sensBusy) && jobId && (
              <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, width: '100%', marginTop: 6, padding: '9px 0', fontSize: 13 }} onClick={() => void cancel()}>Stop</button>
            )}
            {(busy || commBusy || sensBusy) && (
              <div data-run-progress style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <Bar share={(jobPct ?? 0) / 100} color="#0E7C86" />
                <span style={{ fontSize: 11.5, fontWeight: 800, minWidth: 34, textAlign: 'right' }}>{jobPct != null ? `${Math.round(jobPct)}%` : '…'}</span>
              </div>
            )}
            <div data-activity style={{ marginTop: 14, background: '#fff', border: '1px solid #E3EBED', borderRadius: 12, padding: '11px 13px' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
                <span style={{ fontSize: 13.5, fontWeight: 800, color: T.ink }}>Highlights</span>
                <span style={{ fontSize: 11.5, fontWeight: 650, color: T.mut }}>{busy ? 'running' : activity.length ? `${activity.length} step${activity.length === 1 ? '' : 's'}` : ''}</span>
              </div>
              {activity.length === 0 ? <div style={{ fontSize: 12, color: T.mut, fontWeight: 600 }}>Nothing yet.</div> : (
                <div style={{ maxHeight: 300, overflowY: 'auto', overflowX: 'hidden', display: 'grid', gap: 6 }}>
                  {activity.map((a, i) => (
                    <div key={i} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.45, minWidth: 0 }}>
                      <span style={{ flex: '0 0 auto', color: T.mut, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{new Date(a.t).toLocaleTimeString()}</span>
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere', color: a.bad ? '#B3272C' : T.ink, fontWeight: i === activity.length - 1 ? 700 : 600 }}>{a.msg}</span>
                    </div>
                  ))}
                  <div ref={activityEnd} />
                </div>
              )}
            </div>

            {error && <Hint tone="warn">{error}</Hint>}
            </div>
        </div>
      </div>
    </div>
  )
}
