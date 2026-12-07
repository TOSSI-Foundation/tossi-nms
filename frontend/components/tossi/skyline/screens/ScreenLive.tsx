// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Live Simulation - the ISAC chain running for real (backend/app/isac_live.py).
 *
 * OCUDU CU + DU with the Sionna radio driver, an OAI UE carrying the ISAC sensing tap (ported from
 * coranlabs/ISAC_node_nrUE) standing for the receiver on the gNB mast, and the fork's own receiver
 * turning the UE's CSI-RS / TRS estimates into a range-Doppler map. The channel the DU applies is the
 * page's own Sionna trace of the scene's saved targets (live_channel.json, independent of Sionna Simulation): the
 * coupling between the gNB's panels plus every
 * target's traced echoes. The truth each estimate is scored against is the strongest echo actually in
 * that channel.
 *
 * The scene, its targets and antenna direction come from the Scenario Builder, and the channel from the
 * the live channel this page traces itself when a run starts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useNavigate } from '../lib/router'
import { SK, authHeader, getToken } from '../lib/auth'
import { mapApi, isError, type SceneMeta } from '../lib/mapApi'
import { T, S, Hint, Tag, GLASS, Section, GroupFold, Actions } from './panelKit'
import { RangeDopplerMap, XYChart } from './liveCharts'
import { PageHeader } from '../components/PageHeader'
import { Label, Pick, Num, Chip, ScenePicker, SceneSaved, readAzimuths, syncAzimuths } from './sensingSetup'

const BUILDER_SCENE_KEY = 'skyline.twin.lastScene'

type Stack = { core: boolean; cu: boolean; du: boolean; ue: boolean; ue_attached: boolean; publisher: boolean; receiver: boolean; keepalive: boolean }
type Status = {
  ok: boolean; state: 'idle' | 'starting' | 'running' | 'stopping' | 'error'; error: string | null
  steps: { t: number; msg: string; ok: boolean }[]; params: Record<string, any>; scene: Record<string, any>
  started_at: number | null; ue_ip: string | null; stack: Stack; tracing?: string | null
  noise?: null | { snr_re_db: number; snr_value_db: number; nf_db: number | null; coupling_dbm_per_re: number; floor_dbm_per_re: number }
  link: null | { snapshots: number; rate: number | null; lost: number; h_median: number | null; csi_type: string | null
                 kept: number; ready: number; updates: number; resyncs: number; error: string | null
                 first: null | { range_res_m: number; max_range_amb_m: number; min_range_m: number; dl_freq_hz: number
                                 n_rb: number; scs_khz: number; pci: number; num_rx: number; wire_version: number } }
}
type Score = {
  t: number; truth_range_m: number | null; truth_velocity_mps: number | null; truth_velocity_folded_mps: number | null
  est_range_m: number | null; est_velocity_mps: number | null; est_snr_db: number | null; source: string | null
  range_error_m: number | null; velocity_error_mps: number | null; tracks: number; detections: number
  truth_name?: string | null; truth_enu_m?: number[] | null; truth_agl_m?: number | null
}
type Frame = {
  t: number
  map: { db: number[][]; ranges_m: number[]; velocities_mps: number[]; noise_ceiling_db: number }
  detections: { range_m: number; velocity_mps: number; snr_db: number }[]
  tracks: { id: number; range_m: number; velocity_mps: number; snr_db: number; hits: number; of: number }[]
  radar: { prf_hz: number; v_unamb_mps: number; cpi_s: number; cpi: number; velocity_resolution_mps: number
           range_resolution_m: number; max_range_amb_m: number; min_range_m: number; cancel_db: number | null
           on_grid: number | null; unfold: boolean; clutter_rank: number }
  truth: null | { timeline_s: number; duration_s: number; frame: number; frames: number; coupling_db: number; isolation_db: number
                  targets: { name: string; channel_range_m: number | null; channel_velocity_mps: number | null
                             range_m: number | null; velocity_mps: number | null; echo_rel_db: number | null }[]
                  taps: number; nonzero_taps: number; dropped_paths: unknown[]
                  static_paths?: number; static_strongest_rel_db?: number | null }
  score: Score
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { headers: authHeader() })
    return r.ok ? ((await r.json()) as T) : null
  } catch { return null }
}
async function postJson(url: string, body: unknown): Promise<any> {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeader() }, body: JSON.stringify(body) })
    return await r.json()
  } catch (e) { return { ok: false, error: String(e) } }
}
/** A range-Doppler frame cut at `maxR` metres (0 = whole): the map's range cells and the tracks beyond it dropped. */
function cropFrame<F extends { map: { db: number[][]; ranges_m: number[] }; tracks: { range_m: number }[] }>(f: F, maxR: number): F {
  if (!maxR || !f.map.ranges_m.length || f.map.ranges_m[f.map.ranges_m.length - 1] <= maxR) return f
  let n = f.map.ranges_m.findIndex((r) => r > maxR)
  if (n < 2) n = 2
  return { ...f, map: { ...f.map, ranges_m: f.map.ranges_m.slice(0, n), db: f.map.db.map((col) => col.slice(0, n)) },
           tracks: f.tracks.filter((t) => t.range_m <= maxR) }
}
const rangeChip = (on: boolean): CSSProperties => ({
  padding: '3px 9px', borderRadius: 999, border: '1px solid ' + (on ? '#0E7C86' : T.bd), cursor: 'pointer',
  background: on ? '#E3F3F4' : '#fff', color: on ? '#0E7C86' : T.ink, fontSize: 11.5, fontWeight: 750, fontFamily: 'inherit' })
const f1 = (v: number | null | undefined, d = 1, u = '') => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${u}`)
const signed = (v: number | null | undefined, d = 1, u = '') => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}${u}`)
const CARD: React.CSSProperties = { ...GLASS, borderRadius: 3, padding: '12px 14px', minWidth: 0 }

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

function StackRow({ ok, label, detail, busy }: { ok: boolean; label: string; detail?: React.ReactNode; busy?: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 12.5 }}>
      <span style={{ width: 8, height: 8, borderRadius: 4, flex: '0 0 auto',
                     background: ok ? '#0B6B4A' : busy ? '#D59B2B' : '#C3CFD4' }} />
      <span style={{ fontWeight: 700, color: T.ink }}>{label}</span>
      <span style={{ marginLeft: 'auto', color: T.mut, fontWeight: 600, fontSize: 11.5, textAlign: 'right' }}>{detail}</span>
    </div>
  )
}

const MAP_URL = `${SK}/sionna-map/index.html?v=${Date.now()}&chrome=operate`
const PANEL_W = 380
// the target's colour on the map (sionna-map TARGET_COLOR): the true position is drawn in it, not in the gNB's red
const TARGET_MAGENTA = '#d946ef'
const PANEL_INSET = 12
const CONTEXT_KM = 1.2
// The same pages as Sionna Simulation, filled from the live stack.
type LiveTab = 'map' | 'charts' | 'comm' | 'logs'
const LIVE_TABS: [LiveTab, string][] = [['map', 'Map View'], ['charts', 'Charts'], ['comm', 'Communication'], ['logs', 'Logs']]
type SchedRow = { t: number; cqi: number | null; dl_mcs: number | null; ul_mcs: number | null; dl_brate_bps: number | null
                  ul_brate_bps: number | null; dl_error_pct: number | null; ul_error_pct: number | null; dl_ok: number | null
                  dl_nok: number | null; ul_ok: number | null; ul_nok: number | null; pusch_snr_db: number | null
                  pusch_rsrp_db: number | null; dl_prbs: number | null; ul_prbs: number | null; ta_ns: number | null }
type Comm = { state: string; started_at: number | null; ue_ip: string | null; scheduler: SchedRow[]
              ping: null | { target: string; sent: number; received: number; loss_pct: number; rtt_ms_last: number
                             rtt_ms_avg: number; rtt_ms_p95: number; rtt_ms: number[] } }
const LOGS: [string, string][] = [['steps', 'Highlights'], ['publisher', 'Channel publisher'], ['cu', 'CU'], ['du', 'DU'],
                                  ['ue', 'UE'], ['ping', 'Ping']]
const rateTxt = (b: number | null | undefined) => (b == null ? '—' : b >= 1e6 ? `${(b / 1e6).toFixed(2)} Mbps` : `${(b / 1e3).toFixed(1)} kbps`)

function Tile({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div style={{ background: '#F4F8F9', borderRadius: 8, padding: '7px 9px' }}>
      <div style={{ fontSize: 10, fontWeight: 750, color: T.mut }}>{k}</div>
      <div style={{ fontSize: 15, fontWeight: 800, color: T.ink, fontVariantNumeric: 'tabular-nums' }}>{v}</div>
      {sub && <div style={{ fontSize: 10, fontWeight: 650, color: T.mut }}>{sub}</div>}
    </div>
  )
}

/** ENU metres (the sensing run's frame) to lon/lat, the way the Sionna page places its truth. */
function enuToLonLat(org: [number, number], e: number[]): [number, number] {
  return [org[0] + e[0] / (111320 * Math.cos((org[1] * Math.PI) / 180)), org[1] + e[1] / 111320]
}
/** A circle of `r` metres round a lon/lat, for the receiver's range: one antenna measures how far, not which way. */
function ringAround(c: [number, number], r: number): [number, number][] {
  const k = 111320 * Math.cos((c[1] * Math.PI) / 180)
  return Array.from({ length: 73 }, (_, i) => {
    const a = (i / 72) * 2 * Math.PI
    return [c[0] + (r * Math.sin(a)) / k, c[1] + (r * Math.cos(a)) / 111320] as [number, number]
  })
}

export function ScreenLive() {
  const nav = useNavigate()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [gnbs, setGnbs] = useState<{ name: string; lonlat: [number, number]; agl: number }[]>([])
  const [scene, setScene] = useState<SceneMeta | null>(null)
  const [sceneChecked, setSceneChecked] = useState(false)
  // Live Simulation's own channel (traced when a run starts), not Sionna Simulation's runs
  const [chan, setChan] = useState<any | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [frame, setFrame] = useState<Frame | null>(null)
  const [hist, setHist] = useState<Score[]>([])
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<LiveTab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab') as LiveTab | null
    return t && LIVE_TABS.some(([k]) => k === t) ? t : 'map'
  })
  // the running bar's View log: open this page's Logs
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail?.live) setTab('logs') }
    window.addEventListener('sk-open-logs', on)
    return () => window.removeEventListener('sk-open-logs', on)
  }, [])
  const [panelFolded, setPanelFolded] = useState(false)
  const [step, setStep] = useState('')
  const [groupOpen, setGroupOpen] = useState(false)
  const [sceneOpen, setSceneOpen] = useState(false)
  // How far the range charts show (0 = the receiver's whole range), kept per browser
  const [viewR, setViewRState] = useState<number>(() => { try { return Number(localStorage.getItem('sk-live-view-range')) || 0 } catch { return 0 } })
  const setViewR = (v: number) => {
    const r = Number.isFinite(v) && v > 0 ? Math.round(v) : 0
    setViewRState(r)
    try { localStorage.setItem('sk-live-view-range', String(r)) } catch { /* private window */ }
  }
  const [opts, setOpts] = useState({ isolation_db: 0, speed: 1, start_s: 0, cpi: 32, unfold: false, replay: 'loop' as 'loop' | 'once',
    noise: true, clutter: true, clutter_rank: 2, node: '', tx_power: '3gpp' as '3gpp' | 'ran' })
  // the cluster nodes the RAN (CU, DU, ISAC UE) can run on, as the deploy agent sees them; '' lets the agent pick
  const [nodes, setNodes] = useState<{ name: string; ips?: string[]; agent?: boolean }[] | null>(null)
  useEffect(() => { void getJson<{ nodes: { name: string; ips?: string[]; agent?: boolean }[] }>(`${SK}/api/isac/live/nodes`).then((r) => setNodes(r?.nodes ?? [])) }, [])
  const openStep = (k: string) => setStep((c) => (c === k ? '' : k))

  const post = useCallback((msg: unknown) => {
    iframeRef.current?.contentWindow?.postMessage(msg, window.location.origin)
  }, [])

  // The scene open in the Scenario Builder (or a link's).
  useEffect(() => {
    let alive = true
    void (async () => {
      const list = await mapApi.scenes()
      if (!alive) return
      setSceneChecked(true)
      if (isError(list)) return
      const want = new URLSearchParams(window.location.search).get('scene') || localStorage.getItem(BUILDER_SCENE_KEY)
      const sc = (list as SceneMeta[]).find((s) => s.scene_id === want && s.state === 'built') ?? null
      setScene(sc)
    })()
    return () => { alive = false }
  }, [])

  // The map: ready, authorised, and what it holds.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin) return
      const d = e.data || {}
      if (d.type === 'sk-ready') {
        setMapReady(true)
        iframeRef.current?.contentWindow?.postMessage({ type: 'sk-auth', token: getToken() ?? '' }, window.location.origin)
      } else if (d.type === 'sk-state') {
        setGnbs((d.nodeList || []).filter((n: any) => (n.type === 'gnb' || n.type === 'tower') && n.lonlat)
          .map((n: any) => ({ name: n.name, lonlat: n.lonlat, agl: +n.heightAGL || 0 })))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  useEffect(() => {
    post({ type: 'sk-inset', right: panelFolded ? PANEL_INSET * 2 : PANEL_W + PANEL_INSET * 2 })
  }, [panelFolded, post, mapReady])
  // The scene and its saved targets on the map, once.
  const loadedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!mapReady || !scene || loadedRef.current === scene.scene_id) return
    loadedRef.current = scene.scene_id
    void (async () => {
      const pkg = await mapApi.scenePackage(scene.scene_id)
      if (isError(pkg)) return
      post({ type: 'sk-load-manifest', manifest: (pkg as any).manifest ?? pkg, padKm: CONTEXT_KM, lock: true })
      const t = await mapApi.targets(scene.scene_id)
      if (!isError(t)) post({ type: 'sk-load-targets', targets: t.targets })
    })()
  }, [mapReady, scene, post])

  const poll = useCallback(async () => {
    const st = await getJson<Status>(`${SK}/api/isac/live/status`)
    if (st) setStatus(st)
    if (st && (st.state === 'running' || st.state === 'stopping')) {
      const fr = await getJson<{ frame: Frame | null; history: Score[] }>(`${SK}/api/isac/live/frame`)
      if (fr) { setFrame(fr.frame); setHist(fr.history || []) }
    }
  }, [])
  useEffect(() => {
    void poll()
    const h = setInterval(() => void poll(), 1200)
    return () => clearInterval(h)
  }, [poll])

  // The link as the stack reports it (DU scheduler metrics, ping), and the logs: read only while their tab is open.
  const [comm, setComm] = useState<Comm | null>(null)
  const [logWhich, setLogWhich] = useState('steps')
  const [logLines, setLogLines] = useState<{ lines: string[]; path?: string; exists?: boolean } | null>(null)
  const logRef = useRef<HTMLPreElement | null>(null)
  useEffect(() => {
    if (tab !== 'comm') return
    let alive = true
    const go = async () => { const c = await getJson<Comm>(`${SK}/api/isac/live/comm`); if (alive && c) setComm(c) }
    void go()
    const h = setInterval(() => void go(), 2500)
    return () => { alive = false; clearInterval(h) }
  }, [tab])
  useEffect(() => {
    if (tab !== 'logs') return
    let alive = true
    const go = async () => {
      const r = await getJson<{ lines: string[]; path?: string; exists?: boolean }>(`${SK}/api/isac/live/logs?which=${logWhich}&n=300`)
      if (alive && r) setLogLines(r)
    }
    setLogLines(null)
    void go()
    const h = setInterval(() => void go(), 3000)
    return () => { alive = false; clearInterval(h) }
  }, [tab, logWhich])
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight }, [logLines])

  const busy = status?.state === 'starting' || status?.state === 'stopping'
  // the live channel's state: read again when a run starts or ends (a start may have traced it)
  const [az, setAz] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!scene) { setAz({}); return }
    let alive = true
    setAz(readAzimuths(scene.scene_id))
    void syncAzimuths(scene.scene_id).then((a) => { if (alive) setAz(a) })
    return () => { alive = false }
  }, [scene])
  useEffect(() => {
    if (!scene) { setChan(null); return }
    let alive = true
    void getJson<any>(`${SK}/api/isac/live/channel?scene_id=${encodeURIComponent(scene.scene_id)}&azimuth=${encodeURIComponent(JSON.stringify(az))}`)
      .then((c) => { if (alive) setChan(c) })
    return () => { alive = false }
  }, [scene, az, status?.state])
  const mono = chan?.exists ? { tx: chan.tx as string } : null
  const origin: [number, number] | null = chan?.origin_lonlat ?? null
  const running = status?.state === 'running'
  const st = status?.stack
  const ln = status?.link
  const sc = frame?.score

  // The live state on the map: where the target truly is (and has been), and the receiver's range round the gNB.
  useEffect(() => {
    if (!mapReady) return
    if (!running || !origin || !sc) { post({ type: 'sk-hide-sense-marks' }); return }
    const gnb = gnbs.find((g) => g.name === mono?.tx) ?? gnbs[0]
    const truths = sc.truth_enu_m ? [{ lonlat: enuToLonLat(origin, sc.truth_enu_m), mover: false, label: sc.truth_name ?? 'target',
                                       agl: sc.truth_agl_m, selected: true, color: TARGET_MAGENTA }] : []
    const past = hist.filter((h) => h.truth_enu_m).slice(-120)
    const every = Math.max(1, Math.ceil(past.length / 12))
    const thin = past.filter((_, i) => i % every === 0 || i === past.length - 1)
    const trails = thin.length > 1 ? [{ lonlat: thin.map((h) => enuToLonLat(origin, h.truth_enu_m!)), mover: false,
                                        label: sc.truth_name ?? 'target', agl: thin.map((h) => h.truth_agl_m), color: TARGET_MAGENTA }] : []
    const dh = gnb ? gnb.agl - (sc.truth_agl_m ?? 1.5) : 0
    const ground = sc.est_range_m != null ? Math.sqrt(Math.max(0, sc.est_range_m ** 2 - dh ** 2)) : null
    const detections = gnb && ground != null ? [{ ring: ringAround(gnb.lonlat, ground), lonlat: null, label: 'measured range', color: '#0E7C86', agl: sc.truth_agl_m ?? undefined }] : []
    post({ type: 'sk-load-sense-marks', detections, tracks: [], truths, trails })
  }, [mapReady, running, origin, sc, hist, gnbs, mono, post])

  async function start() {
    if (!scene) return
    setError(null); setFrame(null); setHist([])
    const r = await postJson(`${SK}/api/isac/live/start`, { scene_id: scene.scene_id, ...opts, azimuth_deg: az })
    if (!r.ok) setError(r.error || 'the live run did not start')
    setStep('')
    void poll()
  }
  async function stop() {
    await postJson(`${SK}/api/isac/live/stop`, {})
    void poll()
  }

  const nTargets = (chan?.saved_targets || []).length
  // targets this stack cannot see in any traced frame (Live's own channel, measured limits)
  const unseen = ((chan?.fresh && chan?.visibility) || []).filter((v: any) => !v.seen_frames)
  const ready = !!scene && nTargets > 0
  // why Start is off, said under it (a greyed button alone told nothing)
  const startWhy = !scene ? 'Choose a built scene first.'
    : chan && nTargets === 0 ? 'No saved target in this scene.' : null
  // ---------------------------------------------------------------- pieces shared by the tabs
  const scoreTable = (big: boolean) => sc ? (
    <div style={{ display: 'grid', gridTemplateColumns: 'auto repeat(3, 1fr)', gap: big ? '6px 12px' : '4px 10px', alignItems: 'baseline', fontVariantNumeric: 'tabular-nums' }}>
      <span />
      {['True', 'Estimated', 'Off by'].map((h) => <span key={h} style={{ fontSize: 10.5, fontWeight: 800, color: T.mut }}>{h}</span>)}
      <span style={{ fontSize: 12, fontWeight: 750 }}>Range</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800 }}>{f1(sc.truth_range_m, 1, ' m')}</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800 }}>{f1(sc.est_range_m, 1, ' m')}</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800, color: sc.range_error_m != null && Math.abs(sc.range_error_m) <= (frame?.radar.range_resolution_m ?? 4) ? '#0B6B4A' : '#B3272C' }}>
        {signed(sc.range_error_m, 1, ' m')}</span>
      <span style={{ fontSize: 12, fontWeight: 750 }}>Velocity</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800 }} title={`unfolded truth ${signed(sc.truth_velocity_mps, 2, ' m/s')}`}>{signed(sc.truth_velocity_folded_mps, 2, ' m/s')}</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800 }}>{signed(sc.est_velocity_mps, 2, ' m/s')}</span>
      <span style={{ fontSize: big ? 15 : 13, fontWeight: 800, color: sc.velocity_error_mps != null && Math.abs(sc.velocity_error_mps) <= 0.3 ? '#0B6B4A' : '#B3272C' }}>
        {signed(sc.velocity_error_mps, 2, ' m/s')}</span>
    </div>
  ) : <Hint>{running ? 'Waiting for the first map…' : 'No live run.'}</Hint>
  const radarTiles = (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
      {([
        ['Snapshots/s', f1(ln?.rate ?? null, 0)], ['Lost', ln ? String(ln.lost) : '—'], ['Resource', ln?.csi_type ?? '—'],
        ['Range cell', f1(frame?.radar.range_resolution_m ?? ln?.first?.range_res_m ?? null, 2, ' m')],
        ['Unambiguous range', f1(frame?.radar.max_range_amb_m ?? ln?.first?.max_range_amb_m ?? null, 0, ' m')],
        ['Unambiguous speed', frame ? `±${frame.radar.v_unamb_mps.toFixed(2)} m/s` : '—'],
        ['Speed cell', f1(frame?.radar.velocity_resolution_mps ?? null, 3, ' m/s')],
        ['Coupling removed', f1(frame?.radar.cancel_db ?? null, 1, ' dB')], ['|H| median', f1(ln?.h_median ?? null, 0)],
        ['PRF', f1(frame?.radar.prf_hz ?? null, 1, ' Hz')], ['CPI', frame ? `${frame.radar.cpi} · ${frame.radar.cpi_s.toFixed(2)} s` : '—'],
        ['Maps computed', ln ? String(ln.updates) : '—'],
      ] as [string, string][]).map(([k, v]) => (
        <div key={k} style={{ background: '#F4F8F9', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 10, fontWeight: 750, color: T.mut }}>{k}</div>
          <div style={{ fontSize: 13, fontWeight: 800, color: T.ink, fontVariantNumeric: 'tabular-nums' }}>{v}</div>
        </div>
      ))}
    </div>
  )
  const contentPad: React.CSSProperties = { position: 'absolute', inset: 0, overflowY: 'auto', zIndex: 2,
                                            padding: `16px ${panelFolded ? 18 : PANEL_W + PANEL_INSET * 2 + 6}px 24px 18px` }

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', color: T.ink }}>
      <PageHeader section="Sensing" title="Live Simulation" scene={scene ? (scene.name || scene.city || scene.scene_id) : null}
        tabs={LIVE_TABS} tab={tab} onTab={setTab} tabAttr="data-live-tab"
        status={{ label: status?.state ? status.state[0].toUpperCase() + status.state.slice(1) : '…', tone: running ? 'ok' : status?.state === 'error' ? 'bad' : busy ? 'busy' : 'idle' }} />

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {/* ---------------- the scene map, kept alive under every tab */}
        <div style={{ position: 'absolute', inset: 0, background: '#0E1A20', visibility: tab === 'map' ? 'visible' : 'hidden' }}>
          <iframe ref={iframeRef} src={MAP_URL} title="live-scene-map" allow="geolocation"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }} />
        </div>

        {tab === 'map' && (
          // Top-right of the map, beside the run panel: the map's own navigation menu opens on the left.
          <div data-live-overlay style={{ ...GLASS, position: 'absolute', zIndex: 2, top: 14, width: 330, borderRadius: 3,
                                          right: panelFolded ? 34 : PANEL_W + PANEL_INSET + 34, transition: 'right .22s ease',
                                          padding: '10px 12px', boxShadow: '0 10px 30px rgba(24,52,66,.16)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 13.5, fontWeight: 800 }}>Live</span>
              {frame?.truth && <span style={{ fontSize: 11, color: T.mut, fontWeight: 650 }}>timeline {frame.truth.timeline_s.toFixed(0)} of {frame.truth.duration_s.toFixed(0)} s</span>}
              <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 800, color: running ? '#0B6B4A' : T.mut }}>{running ? '● running' : status?.state}</span>
            </div>
            {scoreTable(false)}
            {frame && <div style={{ marginTop: 8, cursor: 'pointer' }} title="Open the Charts tab" onClick={() => setTab('charts')}>
              <RangeDopplerMap frame={cropFrame(frame, viewR)} compact truthColor={TARGET_MAGENTA} /></div>}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8, fontSize: 11, fontWeight: 650, color: T.mut }}>
              <span><span style={{ display: 'inline-block', width: 9, height: 9, background: TARGET_MAGENTA, borderRadius: 5, verticalAlign: 'middle' }} /> true position</span>
              <span><span style={{ display: 'inline-block', width: 14, height: 2, background: TARGET_MAGENTA, verticalAlign: 'middle' }} /> its path</span>
              <span><span style={{ display: 'inline-block', width: 9, height: 9, background: '#ff4d4f', borderRadius: 5, verticalAlign: 'middle' }} /> gNB</span>
              <span><span style={{ display: 'inline-block', width: 14, height: 0, borderTop: '3px dotted #0E7C86', verticalAlign: 'middle' }} /> range the receiver measured</span>
            </div>
          </div>
        )}

        {tab === 'charts' && (
          <div style={contentPad} data-tab-page="charts">
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
              <div style={CARD} data-live-map-card>
                <CardHead title="Range-Doppler, live" />
                {frame ? <RangeDopplerMap frame={cropFrame(frame, viewR)} truthColor={TARGET_MAGENTA} /> : <Hint>{running ? 'Waiting for the first map…' : 'Start a live run to see the map.'}</Hint>}
                {/* the same true / estimated / off-by table as the Map View card, for this map */}
                {frame && <div data-live-score style={{ marginTop: 12, padding: '10px 12px', background: '#F4F9FA', border: '1px solid #E3EEF0', borderRadius: 10 }}>{scoreTable(true)}</div>}
                <div data-live-radar style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #EEF3F4' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 800, marginBottom: 6 }}>The receiver and its stream</div>
                  {radarTiles}
                  {ln?.error && <Hint tone="warn">{ln.error}</Hint>}
                </div>
              </div>
              <div style={CARD} data-live-history>
                <CardHead title="Over the run" />
                <div data-live-view-range title="cuts the range charts here and the range-Doppler map beside them"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 12, fontSize: 12, fontWeight: 700, color: T.ink }}>
                  <span>Show range up to</span>
                  <Num value={viewR} unit="m" width={64} step={10} title="the range charts show 0 m up to this range; 0 shows the receiver's whole range"
                    onChange={(v) => setViewR(v)} />
                  {[100, 200, 300].map((r) => (
                    <button key={r} type="button" onClick={() => setViewR(r)} style={rangeChip(viewR === r)}>{r} m</button>
                  ))}
                  <button type="button" onClick={() => setViewR(0)} style={rangeChip(!viewR)}
                    title={`the receiver's whole range, ${Math.round(frame?.radar.max_range_amb_m ?? 416)} m`}>all</button>
                </div>
                {(() => {
                  const t0 = hist[0]?.t ?? 0
                  const vu = frame?.radar.v_unamb_mps ?? 1.1
                  // Every map in one of three kinds, so a miss shows: found (within a range cell of the truth), off (the
                  // receiver's nearest report is farther than that), missed (it reported nothing: marked at the truth).
                  const cell = frame?.radar.range_resolution_m ?? 3.93
                  const found = (h: Score) => h.range_error_m != null && Math.abs(h.range_error_m) <= cell
                  const off = (h: Score) => h.est_range_m != null && !found(h)
                  const missed = (h: Score) => h.est_range_m == null && h.truth_range_m != null
                  const pts = (keep: (h: Score) => boolean, y: (h: Score) => number | null) =>
                    hist.filter(keep).map((h) => [h.t - t0, y(h)] as [number, number | null])
                  // range points past the chosen view range are left out (a line breaks there)
                  const inView = (p: [number, number | null][]) => (viewR ? p.map(([x, y]) => [x, y != null && y <= viewR ? y : null] as [number, number | null]) : p)
                  return (
                    <div style={{ display: 'grid', gap: 18 }}>
                      <XYChart title="Range" unit="m" digits={1} minSpan={20}
                        yDomain={viewR ? [0, viewR] : undefined}
                        band={{ from: frame?.radar.max_range_amb_m ?? 416, to: 1e6, label: 'beyond the unambiguous range' }}
                        series={[{ name: 'truth', color: TARGET_MAGENTA, kind: 'line', points: inView(hist.map((h) => [h.t - t0, h.truth_range_m] as [number, number | null])) },
                                 { name: 'found', color: '#0E7C86', kind: 'dots', points: inView(pts(found, (h) => h.est_range_m)) },
                                 { name: 'off', color: '#8A97A0', kind: 'dots', points: inView(pts(off, (h) => h.est_range_m)) },
                                 { name: 'missed', color: '#D13B3B', kind: 'dots', points: inView(pts(missed, (h) => h.truth_range_m)) }]} />
                      <XYChart title={frame?.radar.unfold ? 'Velocity' : `Velocity, folded into \u00b1${vu.toFixed(2)} m/s`} unit="m/s" digits={2}
                        yDomain={frame?.radar.unfold ? undefined : [-vu * 1.05, vu * 1.05]}
                        series={[{ name: 'truth', color: TARGET_MAGENTA, kind: 'line', breakOver: vu, points: hist.map((h) => [h.t - t0, h.truth_velocity_folded_mps]) },
                                 { name: 'found', color: '#0E7C86', kind: 'dots', points: pts(found, (h) => h.est_velocity_mps) },
                                 { name: 'off', color: '#8A97A0', kind: 'dots', points: pts(off, (h) => h.est_velocity_mps) }]} />
                    </div>
                  )
                })()}
              </div>
            </div>
          </div>
        )}

        {tab === 'comm' && (() => {
          const rows = comm?.scheduler ?? []
          const t0 = comm?.started_at ?? rows[0]?.t ?? 0
          const xs = rows.map((r) => r.t - t0)
          const last = rows[rows.length - 1]
          const pg = comm?.ping
          const sum = (k: 'dl_ok' | 'dl_nok' | 'ul_ok' | 'ul_nok') => rows.reduce((a, r) => a + (r[k] ?? 0), 0)
          const dlTot = sum('dl_ok') + sum('dl_nok'), ulTot = sum('ul_ok') + sum('ul_nok')
          return (
            <div style={contentPad} data-tab-page="comm">
              <div style={{ display: 'grid', gap: 16 }}>
                <div style={CARD} data-live-comm>
                  <CardHead title="The live link, now" />
                  {!rows.length && !pg ? <Hint>{running ? 'Waiting for the DU’s first UE metrics…' : 'No live run.'}</Hint> : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                      <Tile k="CQI" v={f1(last?.cqi, 0)} />
                      <Tile k="DL MCS" v={f1(last?.dl_mcs, 0)} />
                      <Tile k="DL throughput" v={rateTxt(last?.dl_brate_bps)} />
                      <Tile k="DL block errors" v={f1(last?.dl_error_pct, 0, ' %')} sub={dlTot ? `${sum('dl_nok')} of ${dlTot} this run` : undefined} />
                      <Tile k="UL MCS" v={f1(last?.ul_mcs, 0)} />
                      <Tile k="UL throughput" v={rateTxt(last?.ul_brate_bps)} />
                      <Tile k="UL block errors" v={f1(last?.ul_error_pct, 0, ' %')} sub={ulTot ? `${sum('ul_nok')} of ${ulTot} this run` : undefined} />
                      <Tile k="PUSCH SNR" v={f1(last?.pusch_snr_db, 1, ' dB')} />
                      <Tile k="Ping round trip" v={pg ? `${pg.rtt_ms_last.toFixed(1)} ms` : '—'} sub={pg ? `avg ${pg.rtt_ms_avg} · p95 ${pg.rtt_ms_p95} ms` : undefined} />
                      <Tile k="Ping loss" v={pg ? `${pg.loss_pct.toFixed(1)} %` : '—'} sub={pg ? `${pg.received} of ${pg.sent} to ${pg.target}` : undefined} />
                    </div>
                  )}
                </div>
                <div style={CARD}>
                  <CardHead title="Over the run" />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 16 }}>
                    {(() => {
                      const pts = (f: (r: SchedRow) => number | null) => rows.map((r, i) => [xs[i], f(r)] as [number, number | null])
                      const top = Math.max(1, ...rows.flatMap((r) => [r.dl_brate_bps ?? 0, r.ul_brate_bps ?? 0])) / 1e3
                      return <>
                        <XYChart title="Throughput" unit="kbps" digits={1} yDomain={[0, top * 1.1]}
                          series={[{ name: 'downlink', color: '#0E7C86', kind: 'line', points: pts((r) => (r.dl_brate_bps == null ? null : r.dl_brate_bps / 1e3)) },
                                   { name: 'uplink', color: '#C2410C', kind: 'line', dashed: true, points: pts((r) => (r.ul_brate_bps == null ? null : r.ul_brate_bps / 1e3)) }]} />
                        <XYChart title="MCS (0-28)" unit="" digits={0} yDomain={[0, 28]}
                          series={[{ name: 'downlink', color: '#0E7C86', kind: 'line', points: pts((r) => r.dl_mcs) },
                                   { name: 'uplink', color: '#C2410C', kind: 'line', dashed: true, points: pts((r) => r.ul_mcs) }]} />
                        <XYChart title="PUSCH SNR at the DU" unit="dB" digits={1} minSpan={10}
                          series={[{ name: 'SNR', color: '#0E7C86', kind: 'line', points: pts((r) => r.pusch_snr_db) }]} />
                        <XYChart title="Block errors" unit="%" digits={0} yDomain={[0, Math.max(10, ...rows.flatMap((r) => [r.dl_error_pct ?? 0, r.ul_error_pct ?? 0]))]}
                          series={[{ name: 'downlink', color: '#0E7C86', kind: 'line', points: pts((r) => r.dl_error_pct) },
                                   { name: 'uplink', color: '#C2410C', kind: 'line', dashed: true, points: pts((r) => r.ul_error_pct) }]} />
                        <XYChart title="Ping round trip" unit="ms" digits={1} xLabel="ping (latest 300)"
                          yDomain={[0, Math.max(10, ...(pg?.rtt_ms ?? [0])) * 1.1]}
                          series={[{ name: 'round trip', color: '#0E7C86', kind: 'line', points: (pg?.rtt_ms ?? []).map((v, i) => [i, v]) }]} />
                      </>
                    })()}
                  </div>
                </div>
              </div>
            </div>
          )
        })()}

        {tab === 'logs' && (
          <div style={contentPad} data-tab-page="logs">
            <div style={CARD} data-live-logs>
              <CardHead title="Logs" />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                {LOGS.map(([k, label]) => (
                  <button key={k} data-log={k} onClick={() => setLogWhich(k)}
                    style={{ border: '1px solid ' + (logWhich === k ? '#0E7C86' : T.bd), background: logWhich === k ? 'rgba(14,124,134,.1)' : '#fff',
                             color: logWhich === k ? '#0E7C86' : T.ink, borderRadius: 999, padding: '4px 11px', fontSize: 12, fontWeight: 750, cursor: 'pointer' }}>
                    {label}
                  </button>
                ))}
              </div>
              <pre ref={logRef} style={{ margin: 0, height: 'calc(100vh - 330px)', minHeight: 260, overflow: 'auto', color: 'var(--ink, #10242B)',
                                         borderRadius: 10, padding: '10px 12px', fontSize: 11.5, lineHeight: 1.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                         whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                {!logLines ? 'Reading…' : logLines.exists === false ? 'No such log yet (it is written when that process runs).'
                  : logLines.lines.length ? logLines.lines.join('\n') : 'Empty.'}
              </pre>
            </div>
          </div>
        )}

        {/* ---------------- the run, set up like the Scenario Builder's steps, floating on every tab */}
        <button onClick={() => setPanelFolded((v) => !v)} title={panelFolded ? 'Show the panel' : 'Hide the panel'}
          aria-label={panelFolded ? 'Show the panel' : 'Hide the panel'}
          style={{ position: 'absolute', zIndex: 3, top: '50%', marginTop: -22, right: panelFolded ? 0 : PANEL_W + PANEL_INSET,
                   width: 22, height: 44, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                   borderRadius: '8px 0 0 8px', border: '1px solid rgba(226,233,234,.9)', borderRight: 'none', background: 'rgba(255,255,255,.93)',
                   boxShadow: '0 4px 14px rgba(24,52,66,.12)', color: T.mut, transition: 'right .22s ease' }}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
            strokeLinejoin="round" style={{ transform: panelFolded ? 'none' : 'rotate(180deg)' }}><path d="M10 3 5 8l5 5" /></svg>
        </button>
        <div style={{ position: 'absolute', zIndex: 3, top: PANEL_INSET, right: PANEL_INSET, bottom: PANEL_INSET, width: PANEL_W,
                      borderRadius: 3, overflowY: 'auto', overflowX: 'hidden',
                      transform: panelFolded ? `translateX(calc(100% + ${PANEL_INSET * 2}px))` : 'none', transition: 'transform .22s ease',
                      pointerEvents: panelFolded ? 'none' : 'auto',
                      background: T.panel, backdropFilter: 'blur(16px) saturate(160%)', WebkitBackdropFilter: 'blur(16px) saturate(160%)',
                      border: '1px solid rgba(255,255,255,.65)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 12px 34px rgba(24,52,66,.18)' }}>
          <div style={{ padding: `14px ${S.lg}px 4px` }}>
            <button className="sk-btn-ghost" data-edit-setup style={{ width: '100%', justifyContent: 'center', padding: '9px 0', marginBottom: 10 }}
              onClick={() => nav(scene?.scene_id ? `/builder?scene=${encodeURIComponent(scene.scene_id)}` : '/builder')}>Edit the scene</button>
          </div>
          <GroupFold title="Scene" n={1} keepMounted open={sceneOpen} onToggle={() => setSceneOpen((o) => !o)}>
            {/* locked while the stack runs one */}
            <ScenePicker current={scene?.scene_id ?? null} disabled={running || busy}
              why="Stop the live run to change the scene." />
            <SceneSaved sceneId={scene?.scene_id ?? null} mapReady={mapReady} post={post} />
          </GroupFold>
          <GroupFold title="Live run" n={2} open={groupOpen} onToggle={() => setGroupOpen((o) => !o)}>
            <Section n={1} title="Channel" open={step === 'scene'} onToggle={() => openStep('scene')}
              summary={!chan ? '…' : chan.fresh ? `traced · ${chan.tx}` : chan.exists ? 'targets changed: traced again on Start' : 'traced on Start'}>
              {!scene ? <Hint>No scene open.</Hint> : !chan ? <Hint>Reading…</Hint> : (
                <div data-live-channel style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.6 }}>
                  <div><span style={{ color: T.mut }}>Saved targets</span> {(chan.saved_targets || []).join(', ') || 'none'}</div>
                  {chan.exists ? <>
                    <div><span style={{ color: T.mut }}>Traced</span> {chan.traced_at ? new Date(chan.traced_at * 1000).toLocaleString() : '—'}
                      {chan.fresh ? ' · for these targets' : <span style={{ color: '#8A5B0B' }}> · re-traced on Start</span>}</div>
                    <div><span style={{ color: T.mut }}>Pair</span> {chan.tx} (monostatic)</div>
                    <div><span style={{ color: T.mut }}>Coupling</span> {f1(chan.coupling_db ?? null, 1, ' dB')}</div>
                    <div><span style={{ color: T.mut }}>Timeline</span> {chan.frames} frames, {chan.frame_interval_s} s apart</div>
                    {(chan.visibility || []).map((v: any) => (
                      <div key={v.name} data-live-visibility style={{ color: v.seen_frames ? '#0B6B4A' : '#B3272C' }}>
                        <span style={{ color: T.mut }}>{v.name}</span> {v.seen_frames
                          ? `seen in ${v.seen_frames} of ${v.frames} frames`
                          : 'not seen in any frame'}
                      </div>
                    ))}
                    {(chan.routed || []).length > 0 && <div data-run-route><span style={{ color: T.mut }}>Route</span>{' '}
                      {(chan.routed as any[]).map((t) => `${t.name} ${t.loop ? 'on a loop' : 'once, then stops'}`).join(', ')}
</div>}
                  </> : <div><span style={{ color: T.mut }}>Not traced yet</span> · {chan.frames_planned} frames</div>}
                </div>
              )}
            </Section>
            <Section n={2} title="Settings" open={step === 'settings'} onToggle={() => openStep('settings')}
              summary={`${opts.node || 'any node'} · ${[opts.noise && 'noise', opts.clutter && 'scene echoes'].filter(Boolean).join(' + ') || 'clean link'} · +${opts.isolation_db} dB isolation · CPI ${opts.cpi} · ${opts.replay === 'once' ? 'once' : 'loop'}${opts.unfold ? ' · unfold' : ''}`}>
              <Pick label="Run the RAN on" value={opts.node} onChange={(v) => setOpts({ ...opts, node: v })}
                options={[{ v: '', label: 'any node (selected by the deploy agent)' },
                          ...(nodes ?? []).map((n) => ({ v: n.name, label: `${n.name}${n.ips?.length ? ` · ${n.ips[0]}` : ''}${n.agent ? ' (the deploy agent’s)' : ''}` }))]} />
              <div style={{ height: 8 }} />
              <Label>Real-world channel</Label>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '4px 0', fontSize: 12, fontWeight: 650 }}>
                <input type="checkbox" checked={opts.noise} onChange={(e) => setOpts({ ...opts, noise: e.target.checked })} />
                <span>Thermal noise</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '4px 0 10px', fontSize: 12, fontWeight: 650 }}>
                <input type="checkbox" checked={opts.clutter} onChange={(e) => setOpts({ ...opts, clutter: e.target.checked })} />
                <span>Scene echoes</span>
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Pick label="Extra isolation" value={opts.isolation_db} onChange={(v) => setOpts({ ...opts, isolation_db: v })}
                  options={[0, 10, 20, 30, 40].map((v) => ({ v, label: v ? `+${v} dB` : 'none (the run’s coupling)' }))} />
                <Pick label="CPI (snapshots)" value={opts.cpi} onChange={(v) => setOpts({ ...opts, cpi: v })}
                  options={[16, 32, 64, 128].map((v) => ({ v, label: `${v}${v === 32 ? ' (README)' : ''}` }))} />
                <Pick label="When the run ends" value={opts.replay} onChange={(v) => setOpts({ ...opts, replay: v })}
                  options={[{ v: 'loop' as const, label: 'loop: play it again' }, { v: 'once' as const, label: 'once: the target stops' }]} />
                <Pick label="Timeline speed" value={opts.speed} onChange={(v) => setOpts({ ...opts, speed: v })}
                  options={[{ v: 1, label: 'real time' }, { v: 0.5, label: 'half' }, { v: 0, label: 'hold (frozen)' }]} />
                <Pick label="Transmit power" value={opts.tx_power} onChange={(v) => setOpts({ ...opts, tx_power: v })}
                  options={[{ v: '3gpp' as const, label: 'Real cell (TR 38.901)' }, { v: 'ran' as const, label: 'DU config SSB power' }]} />
                <Pick label="Clutter filter" value={opts.clutter_rank} onChange={(v) => setOpts({ ...opts, clutter_rank: v })}
                  options={[{ v: 2, label: "subspace, rank 2" }, { v: 4, label: "subspace, rank 4 (often nulls the target)" }, { v: 0, label: "subspace, adaptive (README; nulls close targets)" }, { v: -1, label: "moving mean (zero Doppler only)" }]} />
                <div>
                  <Label>Start at</Label>
                  <Num value={opts.start_s} unit="s into the run" width={70} title="timeline second to start from" onChange={(v) => setOpts({ ...opts, start_s: Math.max(0, v || 0) })} />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 12, fontWeight: 650 }}>
                <input type="checkbox" checked={opts.unfold} onChange={(e) => setOpts({ ...opts, unfold: e.target.checked })} />
                Unfold velocity (unreliable on this stack)
              </label>
              {running && <Hint>Settings apply to the next run.</Hint>}
            </Section>
          </GroupFold>
          <div style={{ padding: `0 ${S.lg}px 16px` }}>
            <Actions>
              {running || busy
                ? <button className="sk-btn-ghost" data-live-stop style={{ flex: 1, justifyContent: 'center', padding: '10px 0', fontSize: 13.5 }}
                    disabled={status?.state === 'stopping'} onClick={() => void stop()}>{status?.state === 'stopping' ? 'Stopping…' : 'Stop live run'}</button>
                : <button className="sk-btn-primary" data-live-start style={{ flex: 1, justifyContent: 'center', padding: '10px 0', fontSize: 13.5, opacity: ready ? 1 : 0.5 }}
                    disabled={!ready} title={ready ? undefined : startWhy ?? undefined} onClick={() => void start()}>Start live run</button>}
            </Actions>
            {!running && !busy && startWhy && (
              <Hint>{startWhy}{scene && <>{' '}<a href={`/ran/scenario-builder?scene=${encodeURIComponent(scene.scene_id)}`}
                style={{ color: '#0E7C86', fontWeight: 700 }}>Add one</a></>}</Hint>
            )}
            {error && <Hint tone="warn">{error}</Hint>}
          </div>
          {/* ---------------- the stack, always open: what is up and what is not, while it comes up and runs */}
          {(() => {
            const parts = [st?.core, st?.publisher, st?.cu, st?.du, st?.ue_attached, st?.receiver, st?.keepalive]
            const up = parts.filter(Boolean).length
            const lastStep = status?.steps?.[status.steps.length - 1]
            return (
              <div data-live-stack style={{ margin: `0 ${S.lg}px 16px`, padding: '10px 12px', borderRadius: 3, background: 'rgba(255,255,255,.72)',
                                            border: '1px solid rgba(226,233,234,.9)' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 800, color: T.ink }}>Stack</span>
                  <span style={{ fontSize: 11.5, fontWeight: 650, color: T.mut }}>live status</span>
                  <span data-live-stack-count style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 800,
                                                       color: up === parts.length ? '#0B6B4A' : busy ? '#8A5B0B' : T.mut }}>{up}/{parts.length} up</span>
                </div>
                <StackRow ok={!!st?.core} label="5G core" />
                <StackRow ok={!!st?.publisher} busy={busy} label="Channel publisher" detail={st?.publisher && frame?.truth ? `${frame.truth.nonzero_taps} of ${frame.truth.taps} taps` : undefined} />
                <StackRow ok={!!st?.cu} busy={busy} label="CU" />
                <StackRow ok={!!st?.du} busy={busy} label="DU" />
                <StackRow ok={!!st?.ue_attached} busy={busy && !!st?.ue} label="ISAC UE" detail={status?.ue_ip ? status.ue_ip : st?.ue ? 'attaching' : undefined} />
                <StackRow ok={!!st?.receiver} busy={busy} label="Sensing receiver" detail={st?.receiver && ln ? `${ln.snapshots} snapshots` : undefined} />
                <StackRow ok={!!st?.keepalive} busy={busy} label="Keep-alive ping" />
                {lastStep && (
                  <div data-live-last-step style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #EEF3F4', fontSize: 11.5, fontWeight: 650,
                                                    color: lastStep.ok ? T.ink : '#B3272C', lineHeight: 1.45 }}>
                    <span style={{ color: T.mut }}>{new Date(lastStep.t * 1000).toLocaleTimeString()} · </span>{lastStep.msg}
                  </div>
                )}
                {(status?.steps?.length ?? 0) > 1 && (
                  <details style={{ marginTop: 6 }}>
                    <summary style={{ fontSize: 11.5, fontWeight: 700, color: T.mut, cursor: 'pointer' }}>Highlights ({status!.steps.length})</summary>
                    <div style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.55 }}>
                      {status!.steps.map((s, i) => <div key={i} style={{ color: s.ok ? T.ink : '#B3272C', fontWeight: 600 }}>
                        {new Date(s.t * 1000).toLocaleTimeString()} · {s.msg}</div>)}
                    </div>
                  </details>
                )}
              </div>
            )
          })()}
        </div>
      </div>
    </div>
  )
}
