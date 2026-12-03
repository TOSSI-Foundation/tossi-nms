// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Scenario Builder — where an ISAC scene is made.
 *
 * Embeds the self-contained sionna-map module (served at /sionna-map) as the design
 * canvas and drives the real Sionna pipeline through the backend, stage by stage:
 *
 *   design  →  Build the scene  →  Sionna model and O-DU cell  →  Sensing setup
 *
 * Sensing reads what is made here: the built scene and its nodes, the Sionna settings, the
 * gNB's O-DU config (the radar's real carrier and bandwidth), and the sensing setup - antenna
 * direction, targets and the sensing coverage map (sensingSetup.tsx). The Sensing pages only run
 * the radar, on the scene open here.
 *
 * Everything the module can do is reachable from here: the map is talked to over
 * window.postMessage (same origin only) both ways, so nodes can be placed and edited
 * from this panel as well as on the canvas. Sionna work stays server-side: the browser
 * receives build stats, a link budget, a coverage overlay and live telemetry — never
 * the ray tracer's native scene files.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SK, getToken } from '../lib/auth'
import { useSearchParams } from '../lib/router'
import {
  mapApi, pollJob, isError, fmtWhen, GROUND_MATERIALS, GROUND_MATERIAL_LABELS,
  type MapHealth, type SceneMeta, type Job, type DuConfig,
} from '../lib/mapApi'
import {
  T, S, Section, GroupFold, FieldLabel, Actions, Readout, SelectField,
  Hint, Tag, Dot, Banner,
} from './panelKit'
import { SensingSetupSections, ScenePicker } from './sensingSetup'
import { PageHeader } from '../components/PageHeader'
import { Icon } from '../components/Icon'

/* Cache-busted once per page load. The map module is plain index.html + src/*.js with no
 * content hashing, so a browser can pair a stale index.html with a freshly-fetched
 * main.js — the scripts then reference markup that isn't there and controls silently go
 * missing, with nothing in the network tab to explain it. A per-load token guarantees the
 * iframe document and its scripts always come from the same generation. Computed at module
 * scope, not per render, so React never remounts the iframe mid-session. */
/* draft=1: the Builder is where a design is made, so work in progress is kept across a
   reload. Simulation embeds the same map to look at a built scene and does not ask. */
const MAP_URL = `${SK}/sionna-map/index.html?v=${Date.now()}&draft=1`
const LAST_SCENE_KEY = 'skyline.twin.lastScene'

type Pkg = { manifest: any; buildings: any }

interface MapNode {
  id: string
  name: string
  type: 'gnb' | 'tower' | 'ue'
  lonlat: [number, number]
  heightAGL: number
  on: string
  hasRoute: boolean
  rf: { freq_hz: number; tx_power_dbm: number; azimuth_deg: number; downtilt_deg: number; cols: number } | null
}

interface MapModel { id: string; model: string; scale: number; rotation_deg: number; material: string }

/** What the embedded map reports about the current design. */
interface DesignState {
  hasArea: boolean
  areaSizeM: [number, number] | null
  nodes: { gnb: number; tower: number; ue: number }
  nodeList: MapNode[]
  models: MapModel[]
  pendingModel: string | null
  hasRoute: boolean
  edits: number
  addedBuildings: number
  mode: string | null
  rf: { freq_hz: number; cols: number; tx_power_dbm: number }
  city: string
  /** Map type, as in Google Maps: street / imagery / imagery+labels / shaded relief. */
  view: MapView
  /** Opacity of the 3D buildings over imagery, 0..1 (satellite/hybrid only). */
  buildingOpacity: number
}

const MAP_VIEWS = ['roadmap', 'satellite', 'hybrid', 'terrain'] as const
type MapView = (typeof MAP_VIEWS)[number]

const EMPTY_DESIGN: DesignState = {
  hasArea: false, areaSizeM: null, nodes: { gnb: 0, tower: 0, ue: 0 }, nodeList: [], models: [],
  pendingModel: null, hasRoute: false, edits: 0, addedBuildings: 0, mode: null,
  rf: { freq_hz: 3.48942e9, cols: 4, tx_power_dbm: 43 }, city: '', view: 'roadmap',
  buildingOpacity: 0.96,
}


export function ScreenTwin() {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const pkgWaiters = useRef(new Map<number, (p: Pkg) => void>())
  const reqId = useRef(0)
  const restoredRef = useRef<string | null>(null)
  /* A scene asked for explicitly with ?scene=. The map's restored draft arrives later
     (it is an iframe load, not an effect) and must not overwrite a deliberate pick. */
  const explicitRef = useRef<string | null>(null)
  // Held in a ref so the message listener (mounted once) can reach the latest callback.
  const refreshModelsRef = useRef<(() => void) | null>(null)

  const [health, setHealth] = useState<MapHealth | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [design, setDesign] = useState<DesignState>(EMPTY_DESIGN)

  const [scenes, setScenes] = useState<SceneMeta[]>([])
  const [sceneId, setSceneId] = useState<string | null>(() => localStorage.getItem(LAST_SCENE_KEY))
  const [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatusRaw] = useState('Draw an area, drop a gNB and a UE, then Build the scene.')
  /* A failure used to arrive in the same grey, at the same weight, as a success, so
     'Failed.' looked exactly like 'Saved.' - and a failure is the one message on this
     bar you must not miss. setStatus clears the flag, so only the calls that mean it
     raise it. */
  const [statusBad, setStatusBad] = useState(false)
  const setStatus = useCallback((t: string) => { setStatusRaw(t); setStatusBad(false) }, [])
  const failStatus = useCallback((t: string) => { setStatusRaw(t); setStatusBad(true) }, [])
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  /* Whether the step column is folded away. The width below is what the panel, the map's inset
     and the console all measure against, so they cannot disagree. */
  /* Closed to begin with, as the map's own panels are: the map is what this page is for, and
     the steps are a thing you reach for. */
  const [panelFolded, setPanelFolded] = useState(true)
  const panelW = panelFolded ? PANEL_HANDLE_W : PANEL_W
  const [showConsole, setShowConsole] = useState(false)
  /* The running bar's View log lands here: open the job console on that job and follow it (it may have been
     started on an earlier visit, so this page has not been polling it). */
  /* A build already running (started on an earlier visit, or in another tab) is followed the same way, so its
     console, Stop and the scene it makes come back: the page never offers a second build while one runs. */
  useEffect(() => {
    let followed: string | null = null
    const follow = (id: string) => {
      if (followed === id) return
      followed = id
      setShowConsole(true); setBusy(true)
      void pollJob(id, (j) => setJob(j)).then(async (final) => {
        if (isError(final) || final.state !== 'done' || final.kind !== 'build') return
        const sid = final.result?.scene_id ?? final.scene_id
        if (!sid) return
        restoredRef.current = null
        setSceneId(sid)
        await refreshScenes()
      }).finally(() => { if (followed === id) { followed = null; setBusy(false) } })
    }
    const id = new URLSearchParams(window.location.search).get('job')
    if (id) follow(id)
    void mapApi.jobs().then((js) => {
      if (isError(js)) return
      const j = js.find((x) => x.kind === 'build' && (x.state === 'running' || x.state === 'queued'))
      if (j) follow(j.job_id)
    })
    const on = (e: Event) => { const d = (e as CustomEvent).detail || {}; if (!d.live && d.jobId) follow(d.jobId) }
    window.addEventListener('sk-open-logs', on)
    return () => window.removeEventListener('sk-open-logs', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* Which step is open. One at a time: the panel is a pipeline, and all six expanded at
   * once is what made it a scroll rather than a sequence. */
  /* What the design covers, short enough to sit on the section's head. "map view will be
   * used" was a sentence in the slot where a value goes. */
  const areaLabel = design.areaSizeM
    ? `${Math.round(design.areaSizeM[0])} × ${Math.round(design.areaSizeM[1])} m`
    : 'map view'

  /* The map opens the footprint editor as a window of its own. The design column floats
   * over the map, so it would sit on top of that window and cut it in half — it steps
   * back while the editor is up. */
  const [mapModal, setMapModal] = useState(false)

  /* What the operator calls each built scene. Kept beside the scene list rather than in
   * it: the scene id addresses the folder, the name is for reading. */
  const [sceneNames, setSceneNames] = useState<Record<string, string>>({})
  const saveTargetsRef = useRef<(() => Promise<string | null>) | null>(null)
  /* Which config file the window is showing. Each gNB has its own, so this is a path and
   * a label rather than a boolean. */
  const [cfg, setCfg] = useState<{ path: string; name: string } | null>(null)
  const [ask, setAsk] = useState<{ kind: 'save' | 'delete'; sceneId?: string } | null>(null)
  // Renaming in place from the header chip. Null when not editing.
  const [nameEdit, setNameEdit] = useState<string | null>(null)

  /* The scene's Sionna settings. They live with the scene and nowhere else, so reopening
   * it reproduces the run that made it. */
  const [sio, setSio] = useState<Record<string, unknown> | null>(null)
  const [sioAdv, setSioAdv] = useState(false)

  useEffect(() => {
    if (!sceneId) { setSio(null); return }
    let live = true
    mapApi.sceneSionna(sceneId).then((r) => (isError(r) ? null : r))
      .then((d) => { if (live && d?.params) setSio(d.params) }).catch(() => {})
    return () => { live = false }
  }, [sceneId])

  const setSionna = useCallback(async (patch: Record<string, unknown>) => {
    if (!sceneId) return
    const prev = sio                                        // to put back if the save fails
    setSio((cur) => (cur ? { ...cur, ...patch } : cur))     // answer the click at once
    const d = await mapApi.setSceneSionna(sceneId, patch)
    // An optimistic update that is never reconciled is worse than a slow one: the panel goes
    // on showing a value the server rejected. On failure the old value goes back and the
    // error is shown, so what is on screen is always what was saved.
    if (isError(d)) { setSio(prev); setError(d.error || 'Could not save that setting.'); return }
    if ((d as any)?.params) setSio((d as any).params)
  }, [sceneId])

  /* Nothing open to begin with. This used to be 'design', which meant revealing the Design
     group also sprang its first section - two things happening for one click. */
  const [step, setStep] = useState<string>('')
  /* Bumped whenever the map has just been given a scene (opened, or restored from its draft), so
     the scene's saved targets are put back on it after the scene itself. */
  const [targetsKey, setTargetsKey] = useState(0)
  // Counts the existing scenes opened; the Sensing setup is remounted on each, so nothing of the last one stays.
  const [sceneEpoch, setSceneEpoch] = useState(0)
  /* Which group is unfolded; one at a time, like the sections inside it. */
  const [group, setGroup] = useState<string>('')
  const openStep = (k: string) => setStep((cur) => (cur === k ? '' : k))
  /* Folding a group shut also shuts whatever section was open inside it - otherwise
     reopening the group brings back a section the user had left behind. */
  const openGroup = (k: string) => setGroup((cur) => {
    if (cur === k) { setStep(''); return '' }
    return k
  })

  const [duConfigs, setDuConfigs] = useState<DuConfig[]>([])
  const [duPath, setDuPath] = useState('')

  // Stage options
  const [minArea, setMinArea] = useState(8)
  const [ground, setGround] = useState<string>('very_dry_ground')
  /* Both on by default. DEM terrain costs 576 tile fetches and is worth ~0 dB on flat
     ground, but it is the honest model where there is relief. Fetch Overture only fires
     when the browser exported no buildings (build_scene.py:305), so on a normal build it
     is inert - on, it rescues the empty-area case without changing anything else. */
  const [terrain, setTerrain] = useState(true)
  const [fetchOverture, setFetchOverture] = useState(true)
  /* Trees, ray traced as foliage (ITU-R P.833) and wood. On by default. On a measured site model its surveyed
     trees; anywhere else the trees found in the Meta / WRI canopy height map (canopy_trees.py). */
  const vegetation = true                              // always: every scene is built with its trees

  const scene = useMemo(() => scenes.find((s) => s.scene_id === sceneId) ?? null, [scenes, sceneId])

  // Names travel with the scene (meta.json), so they survive a reload and reach Simulation.
  useEffect(() => {
    let live = true
    Promise.all(scenes.slice(0, 24).map((s) =>
      mapApi.sceneConfig(s.scene_id).then((r) => (isError(r) ? null : r))
        .then((c) => [s.scene_id, c?.name ?? null] as const)
        .catch(() => [s.scene_id, null] as const)))
      .then((pairs) => {
        if (!live) return
        const m: Record<string, string> = {}
        pairs.forEach(([id, n]) => { if (n) m[id] = n })
        setSceneNames(m)
      })
    return () => { live = false }
  }, [scenes])


  /* One config per gNB. The first open copies the scene's base config into the scene's
   * own folder as this node's file, so editing one gNB cannot change another. */
  async function openNodeConfig(nodeId: string) {
    if (!sceneId) return
    try {
      const d: any = await mapApi.setSceneGnbConfig(sceneId, { node_id: nodeId, base: duPath || undefined })
      if (isError(d) || !d?.ok) {
        setError((isError(d) && d.error) || d?.error || 'Could not open that config.'); return
      }
      setCfg({ path: d.path, name: `${nodeId} · ${d.name}` })
      if (d.created) setStatus(`Made ${d.name} for ${nodeId} from ${d.copied_from.split('/').pop()}.`)
    } catch { setError('Could not open that config — is the backend running?') }
  }
  const du = useMemo(() => duConfigs.find((d) => d.path === duPath) ?? null, [duConfigs, duPath])

  // The DU config is tied to the scene: save it so the Simulation page loads it.
  useEffect(() => {
    if (sceneId && duPath) {
      void mapApi.setSceneConfig(sceneId, { du_config: duPath }).then((r) => {
        // Not fatal - the design is still usable - but silence here meant the Simulation
        // page later could not find the DU config and nobody knew why.
        if (isError(r)) setError(r.error || 'Could not attach the DU config to this scene.')
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId, duPath])

  // A selected DU config is the authority on sampling rate and endpoint.

  // ------------------------------------------------------------------ //
  // Map bridge
  // ------------------------------------------------------------------ //
  const post = useCallback((msg: unknown) => {
    iframeRef.current?.contentWindow?.postMessage(msg, window.location.origin)
  }, [])

  /* The inset is sent once when the map reports ready, so folding the column after that would
     leave the map holding room for a panel that is no longer there. Re-sent on every change. */
  useEffect(() => {
    post({ type: 'sk-inset', right: panelW + PANEL_INSET * 2 })
  }, [panelW, post])

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin) return
      const d = e.data || {}
      switch (d.type) {
        case 'sk-ready':
          /* The map restored a design it had saved. It is at least as current as anything
             stored on the server — it is that scene plus whatever was changed since — so the
             scene must not be re-opened over it. */
          if (d.restored) {
            restoredRef.current = d.restoredScene ?? '__draft__'
            /* Only when nothing was asked for by name. Edit navigates with ?scene=, whose
               effect has already run by the time this message arrives - taking the draft here
               would silently reopen the previously-open scene instead of the chosen one. */
            if (d.restoredScene && !explicitRef.current) setSceneId(String(d.restoredScene))
          }
          setMapReady(true)
          /* The design column floats over the map now, so the map's own controls have to
           * step out from under it. It is told how much room to leave rather than guessing. */
          post({ type: 'sk-inset', right: panelW + PANEL_INSET * 2 })
          /* The map document cannot read our token, and it calls /api/map itself. */
          post({ type: 'sk-auth', token: getToken() ?? '' })
          break
        // The map can upload meshes itself now — keep this panel's list in step.
        case 'sk-modal': setMapModal(!!d.open); break
        case 'sk-models-changed': refreshModelsRef.current?.(); break
        case 'sk-state': setDesign({ ...EMPTY_DESIGN, ...d }); break
        case 'sk-package': {
          const resolve = pkgWaiters.current.get(d.requestId)
          if (resolve) { pkgWaiters.current.delete(d.requestId); resolve(d.package as Pkg) }
          break
        }
        case 'sk-error': setError(String(d.error)); break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const getPackage = useCallback(
    (timeoutMs = 8000) =>
      new Promise<Pkg>((resolve, reject) => {
        if (!mapReady) { reject(new Error('The map is still loading — try again in a moment.')); return }
        const id = ++reqId.current
        pkgWaiters.current.set(id, resolve)
        post({ type: 'sk-request-package', requestId: id })
        setTimeout(() => { if (pkgWaiters.current.delete(id)) reject(new Error('the map did not respond')) }, timeoutMs)
      }),
    [mapReady, post],
  )

  // ------------------------------------------------------------------ //
  // Data loading
  // ------------------------------------------------------------------ //
  const refreshScenes = useCallback(async () => {
    const s = await mapApi.scenes()
    if (!isError(s)) setScenes(s)
  }, [])

  const refreshModels = useCallback(async () => {
    const m = await mapApi.models()
    if (!isError(m)) {
      post({ type: 'sk-models', models: m.map((x) => x.name) })
    }
  }, [post])

  useEffect(() => {
    mapApi.health().then((h) => !isError(h) && setHealth(h))
    mapApi.duConfigs().then((d) => {
      if (isError(d)) return
      setDuConfigs(d)
      // Default to a config that actually uses the sionna driver, if there is one.
      const pick = d.find((x) => x.sionna_driver) ?? d[0]
      if (pick) setDuPath(pick.path)
    })
    refreshScenes()
  }, [refreshScenes])

  /* Another scene opened: nothing of the previous one carries over (user rule 2026-11-03). Its own O-DU config, or
     the default when it has none; the build options at their defaults; no notes left from the other scene. The
     Sensing setup is remounted per scene (key below), so its targets, antenna direction, coverage form and result
     are that scene's or the defaults, and coverage is only computed when asked. */
  const defaultDu = useMemo(() => (duConfigs.find((x) => x.sionna_driver) ?? duConfigs[0])?.path ?? '', [duConfigs])
  // Only when an existing scene is opened (sceneEpoch, from openScene): a Build turning the design into a scene
  // keeps what was set for it, the targets placed for it included.
  useEffect(() => {
    if (!sceneEpoch) return
    setMinArea(8); setGround('very_dry_ground'); setTerrain(true); setFetchOverture(true)
    setNotes([]); setCfg(null); setStep('')
  }, [sceneEpoch])
  useEffect(() => {
    if (!sceneEpoch || !sceneId || !duConfigs.length) return
    let live = true
    void mapApi.sceneConfig(sceneId).then((c) => {
      if (!live) return
      const own = !isError(c) && c?.du_config && duConfigs.some((x) => x.path === c.du_config) ? c.du_config : ''
      setDuPath(own || defaultDu)
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneEpoch, duConfigs, defaultDu])

  // Push the model list once the map is listening.
  useEffect(() => { if (mapReady) refreshModels() }, [mapReady, refreshModels])
  useEffect(() => { refreshModelsRef.current = refreshModels }, [refreshModels])

  useEffect(() => { if (sceneId) localStorage.setItem(LAST_SCENE_KEY, sceneId) }, [sceneId])

  // ------------------------------------------------------------------ //
  // Stage actions
  // ------------------------------------------------------------------ //
  const runJob = useCallback(
    async (start: Promise<any>, onDone: (j: Job) => void | Promise<void>) => {
      setBusy(true); setError(null); setNotes([])
      try {
        const started = await start
        if (isError(started)) { setError(started.error); failStatus('Stage refused — see the message above.'); return }
        setShowConsole(true)
        const final = await pollJob(started.job_id, setJob)
        if (isError(final)) { setError(final.error); return }
        if (final.state === 'cancelled') { setStatus('Cancelled.'); return }
        if (final.state === 'failed') { setError(final.error || 'the stage failed — see the console'); failStatus('Failed.'); return }
        await onDone(final)
      } finally { setBusy(false) }
    }, [])

  /* Start again, here.
   *
   * Building always makes a new scene — the id comes back from the server — but the map does
   * not empty itself, so the next scene began as the last one's area, nodes and path, and the
   * column stayed pointed at the scene that was open. That is not designing a second scene,
   * it is editing the first one and saving it twice.
   *
   * The place is left alone. Wanting another scene in New Delhi is the ordinary case, and
   * throwing the map back to a default city would mean finding the city again every time.
   */
  function onNewScene() {
    const unbuilt = !sceneId && (design.hasArea || design.nodes.gnb + design.nodes.tower + design.nodes.ue > 0)
    if (unbuilt && !window.confirm(
      'Clear the map and start a new scene? What is on it now has not been built, so it '
      + 'will be lost.')) return
    post({ type: 'sk-clear' })
    post({ type: 'sk-hide-coverage', forget: true })
    // Rays drawn by an earlier version of this page are a separate layer from the scene.
    post({ type: 'sk-hide-rays' })
    restoredRef.current = null
    setSceneId(null)
    localStorage.removeItem(LAST_SCENE_KEY)
    setError(null)
    // Starting a new scene points at the first thing to do. The group has to open
    // with it now, or the step unfolds inside a fold that is still shut.
    setGroup('design')
    setStep('design')
    setStatus('New scene — draw an area, drop a gNB and a UE, then Build the scene.')
  }

  async function onBuild() {
    setStatus('Reading the scene from the map…')
    let pkg: Pkg
    try { pkg = await getPackage() } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      failStatus('Could not read the map — draw an area, then retry.')
      return
    }
    const n = pkg?.buildings?.features?.length ?? 0
    setStatus(fetchOverture ? 'Fetching footprints from Overture…' : `Building a Sionna scene from ${n} buildings…`)
    await runJob(
      mapApi.build(pkg, { min_area: minArea, ground_material: ground, terrain, fetch_overture: fetchOverture,
                          vegetation }),
      async (j) => {
        const id = j.result?.scene_id ?? j.scene_id
        restoredRef.current = id
        setSceneId(id)
        await refreshScenes()
        /* The scene's card picture: the map holds the whole design now. Delayed a beat so the
           frame that comes back is the one with the built scene drawn. */
        setTimeout(() => captureSceneSnapshot(id), 1500)
        setStatus(`Scene built — ${j.result?.buildings_extruded ?? n} buildings, ${j.result?.nof_meshes ?? '?'} meshes${j.result?.trees ? `, ${j.result.trees} trees` : ''}.`)
      })
  }


  /* Photograph the map for this scene's card.
   *
   * The map draws the scenario - place, buildings, the gNBs and UEs where they were put, and
   * the coverage on top - so the map is what can photograph it. main.js's `sk-capture` reads
   * the canvas inside a render pass; read at any other moment MapLibre returns blank pixels,
   * because it does not preserve its drawing buffer.
   *
   * Silent on failure by design: this runs after a solve that already worked, and a card
   * falling back to the bare overlay is exactly the previous behaviour. */
  const captureSceneSnapshot = useCallback((id: string) => {
    const reqId = Date.now()
    let done = false
    const onFrame = (e: MessageEvent) => {
      const d = e.data || {}
      if (e.origin !== window.location.origin || d.type !== 'sk-frame' || d.requestId !== reqId) return
      done = true
      window.removeEventListener('message', onFrame)
      if (d.image) void mapApi.sceneSnapshot(id, d.image)
    }
    window.addEventListener('message', onFrame)
    // frame: the scene card is a photograph meant to sit beside eight others, so it is shot
    // from a levelled camera fitted to the scene's area rather than from the live view.
    post({ type: 'sk-capture', requestId: reqId, quality: 0.8, frame: true })
    // If the map never answers, drop the listener rather than leaving it for the page's life.
    // 15 s, not 4: a map still drawing a big scene (or software-rendered) answered too late and the card stayed grey
    setTimeout(() => { if (!done) window.removeEventListener('message', onFrame) }, 15000)
  }, [post])

  const openScene = useCallback(
    async (id: string, opts: { silent?: boolean } = {}) => {
      restoredRef.current = id
      setError(null); setSceneId(id)
      const pkg = await mapApi.scenePackage(id)
      if (isError(pkg)) {
        if (opts.silent) { localStorage.removeItem(LAST_SCENE_KEY); setSceneId(null) } else setError(pkg.error)
        return
      }
      // The id travels with it so the map's draft knows which scene the design came from,
      // and a reload can say "this is that scene" instead of loading it a second time.
      post({ type: 'sk-load-manifest', manifest: pkg.manifest ?? pkg, sceneId: id })
      setSceneEpoch((n) => n + 1)
      setTargetsKey((n) => n + 1)
      setStatus(`Opened ${id}.`)
      // An overlay left by the scene being replaced is not about this one (this scene's own, if its page sent it
      // already, stays: except)
      post({ type: 'sk-hide-coverage', forget: true, except: id })
      // A scene with no card picture (made outside the Builder, or the capture after its build missed): take it now,
      // once the map has drawn it, so the Dashboard and Scenes cards are never a grey box.
      void mapApi.scenes().then((all) => {
        const row = isError(all) ? null : (all as any[]).find((x) => x.scene_id === id)
        if (row && !row.snapshot_at) setTimeout(() => captureSceneSnapshot(id), 8000)
      })
    }, [post, captureSceneSnapshot])

  useEffect(() => {
    if (!mapReady || !sceneId || restoredRef.current === sceneId) return
    openScene(sceneId, { silent: true })
  }, [mapReady, sceneId, openScene])

  /* A scene the map restored from its own draft: the effect above deliberately does not reopen
   * it (the draft is that scene plus unsaved changes), and the draft carries no targets - so the
   * saved targets are put back on it here. */
  const targetsForRestored = useRef<string | null>(null)
  useEffect(() => {
    if (!mapReady || !sceneId) return
    if (restoredRef.current !== sceneId) return      // openScene above is handling this one
    if (targetsForRestored.current === sceneId) return
    targetsForRestored.current = sceneId
    setTargetsKey((n) => n + 1)
  }, [mapReady, sceneId])

  /* Simulation sends "edit this one" as ?scene=… . It has to beat the restored draft: if the
   * draft is a different scene, that scene is what the map is showing and it is not the one
   * asked for. When the draft *is* this scene it stays — it is that scene plus whatever was
   * changed since, which is more current than the built copy on the server. The parameter is
   * consumed once so a later reload does not re-open over new work. */
  const [params, setParams] = useSearchParams()

  /* ?new=1 - "start a new scenario", from the home page's button.
   *
   * Without it /builder means "open the Builder", which resumes: the scene id comes from
   * localStorage and the map restores its own draft, so the button that offers a new scenario
   * put you back in the last one. onNewScene is the Builder's own reset, including its guard
   * against discarding work that was never built, so this runs that rather than keeping a second
   * copy of the clearing at the call site. Consumed at once, so a reload does not wipe whatever
   * has been started since. */
  const newRef = useRef(false)
  useEffect(() => {
    if (!params.get('new') || newRef.current) return
    newRef.current = true
    setParams({}, { replace: true })
    /* Claimed here, before sk-ready can arrive: that handler adopts the restored draft and
       sets mapReady in one go, so without a claim the draft's setSceneId and this effect land
       in the same batch and the draft can win - which is the one outcome this button must not
       produce. explicitRef is the same guard ?scene= uses, and '__new__' is not a scene id, so
       nothing matches it and nothing is reopened. */
    explicitRef.current = '__new__'
  }, [params, setParams])

  /* ?place=<text> - from the top bar, when no built scene matched: run the map's world search
     with the text once the map can hear it, and consume the parameter. */
  useEffect(() => {
    const place = params.get('place')
    if (!mapReady || !place) return
    post({ type: 'sk-place-search', q: place })
    const next = new URLSearchParams(params)
    next.delete('place')
    setParams(next, { replace: true })
  }, [mapReady, params, setParams, post])

  /* Run once the map can hear it. sk-clear posted before the map is ready has nothing to
     clear, and onNewScene is mostly messages to the map. */
  useEffect(() => {
    if (!mapReady || explicitRef.current !== '__new__') return
    explicitRef.current = null
    onNewScene()
  }, [mapReady])

  useEffect(() => {
    const want = params.get('scene')
    if (!want) return
    // Claimed before anything async: sk-ready may land in the same commit as this effect.
    explicitRef.current = want
    setParams({}, { replace: true })
    // Clear the guard only when what is on the map is not already this scene.
    if (restoredRef.current !== want) restoredRef.current = null
    setSceneId(want)
  }, [params, setParams])

  async function removeScene(id: string) {
    const r = await mapApi.deleteScene(id)
    if (isError(r)) { setError(r.error); return }
    if (sceneId === id) { setSceneId(null); localStorage.removeItem(LAST_SCENE_KEY) }
    await refreshScenes()
  }

  /* Delete the scene that is open, from the header.
   *
   * removeScene already does the work and the clearing up; this is the confirmation, because the
   * built scene, its meshes and its coverage go with it and there is no undo. */
  /* Delete and save, asked for in the page rather than by the browser.
   *
   * window.prompt and window.confirm put the origin in the title bar - "192.168.1.11:8000 says" -
   * in a chrome-styled box that belongs to nothing on screen. These open the same window material
   * the gNB config editor uses, over the same map. */
  function deleteOpenScene() { if (sceneId) setAsk({ kind: 'delete' }) }

  /* Save. Asks for a name the first time only.
   *
   * A scene that already has one does not need to be asked again - pressing Save then means
   * "write what is on screen", so it writes straight through. The Sionna and UE parameters
   * already save on every change, but those requests swallow their errors, so this is also the
   * one place that writes the scene's settings and says whether it worked. */
  /* Enter, or clicking away, commits the rename. Empty means "leave it as it was" rather than
   * clearing the name - a blank chip is not something anyone types on purpose. */
  function commitRename() {
    if (!sceneId || nameEdit === null) return
    const next = nameEdit.trim()
    setNameEdit(null)
    if (next && next !== (sceneNames[sceneId] ?? '')) void persistScene(next)
  }

  function saveOpenScene() {
    if (!sceneId) return
    // A rename still open in the chip is what the user means by "save".
    if (nameEdit !== null) { commitRename(); return }
    setAsk({ kind: 'save' })
  }

  async function persistScene(name: string) {
    if (!sceneId) return
    const d = await mapApi.setSceneConfig(sceneId, duPath ? { name, du_config: duPath } : { name })
    if (isError(d)) { setError(d.error || 'Could not save the scene.'); return }
    setSceneNames((m) => ({ ...m, [sceneId]: name }))
    // The targets and their routes go with it (antenna direction and sensing coverage are kept as they are set).
    const te = await saveTargetsRef.current?.()
    if (te) { setError(`Saved “${name}”, but not its targets: ${te}`); return }
    setStatus(`Saved “${name}”.`)
  }

  async function confirmDelete() {
    // ask.sceneId is set when the row X asked; falling back to the open scene keeps the
    // header button working unchanged.
    const target = ask?.sceneId ?? sceneId
    if (!target) return
    setAsk(null)
    await removeScene(target)
    setStatus('Scene deleted.')
  }

  async function confirmSave(name: string) {
    if (!sceneId || !name.trim()) return
    setAsk(null)
    await persistScene(name.trim())
  }

  async function cancelJob() {
    if (job) await mapApi.cancelJob(job.job_id)
  }

  // ------------------------------------------------------------------ //
  // Gating — every disabled control says why
  // ------------------------------------------------------------------ //
  const envDown = health?.available === false
  const nofTx = design.nodes.gnb + design.nodes.tower
  const buildWhy = !mapReady ? 'the map is still loading'
    : envDown ? 'the Sionna environment is unavailable'
    : busy ? 'a stage is running' : null

  /* The Advanced section's one-line summary, and which of its numeric settings differ from
     the defaults. Derived from `sio` itself so the line can never disagree with the stored
     values - and so a scene opened with something unusual set announces it without a click. */
  const ADV_DEFAULTS: Record<string, number | null> = {
    samples_per_src: 1000000, seed: 42, freq_hz: null, rr_depth: -1,
  }
  const advChanged = useMemo(() => {
    if (!sio) return [] as string[]
    return Object.keys(ADV_DEFAULTS).filter((k) => {
      const now = (sio as Record<string, unknown>)[k]
      const def = ADV_DEFAULTS[k]
      if (def === null) return now !== null && now !== undefined && now !== 0
      return now !== undefined && now !== null && Number(now) !== def
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sio])
  const advSummary = useMemo(() => {
    if (!sio) return ''
    const n = Number(sio.samples_per_src) || 1000000
    const samples = n >= 1e6 ? `${+(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n.toLocaleString()
    const carrier = sio.freq_hz ? `carrier ${+(Number(sio.freq_hz) / 1e9).toFixed(3)} GHz`
                                : 'carrier from config'
    const rr = Number(sio.rr_depth ?? -1)
    return [`${samples} samples`, `seed ${Number(sio.seed) || 42}`, carrier,
            rr === -1 ? null : `RR ${rr}`].filter(Boolean).join(', ')
  }, [sio])

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: '#EEF3F4', color: '#0E1A20' }}>
      {/* Action bar
        *
        * Liquid glass, the same the dashboard's own panels use, so the bar reads as a layer
        * over the map rather than a flat strip stuck above it.
        *
        * Three zones, hairline separated: what the open scene IS, how the last thing you
        * asked for is going, and what you can do next. It used to be one undifferentiated
        * run of eight items, in which a static engine label carried the same weight as the
        * scene's own name, and a destructive action looked like a routine one.
        *
        * It wraps. Five actions, three chips and a status line do not fit a 1366px laptop
        * on one row, and nothing in here was allowed to hold its width, so the labels broke
        * in half instead. A second row is the better failure. */}
      <PageHeader section="Design" title="Scenario Builder"
        icon={<Icon.builder size={24} stroke="#fff" />}
        scene={sceneId ? (sceneId && (nameEdit === null ? (
          <span onDoubleClick={() => setNameEdit(sceneNames[sceneId] ?? '')}
            title="Double-click to rename this scene"
            style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 7,
                     background: '#fff', border: '1px solid ' + T.bd, borderRadius: 7,
                     padding: '3px 9px', fontSize: 12, fontWeight: 800,
                     color: sceneNames[sceneId] ? T.ink : T.dim,
                     cursor: 'text', userSelect: 'none', whiteSpace: 'nowrap' }}>
            {sceneNames[sceneId] || 'unnamed'}
            <Pencil />
          </span>
        ) : (
          <input autoFocus value={nameEdit} maxLength={80}
            onChange={(e) => setNameEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setNameEdit(null)
            }}
            onBlur={commitRename}
            style={{ flex: '0 0 auto', background: '#fff', border: '1px solid ' + T.brand,
                     boxShadow: '0 0 0 3px rgba(13,122,140,.13)', borderRadius: 7,
                     padding: '3px 8px', fontSize: 12, fontWeight: 800, color: T.ink,
                     fontFamily: 'inherit', width: 182, outline: 'none' }} />
        ))) : null}
        status={status && (busy || statusBad) ? { label: status, tone: statusBad ? 'bad' : 'busy' } : null}
        right={<>
          <span title="the Sionna environment on the box" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', flex: '0 0 auto',
            color: health === null ? '#5E727B' : health.available ? '#0B6B4A' : '#8A5B0B' }}>
            <span style={{ width: 7, height: 7, borderRadius: 4, background: health === null ? '#AEBCC2' : health.available ? '#12A36B' : '#D59B2B' }} />
            {health === null ? 'checking Sionna…' : health.available ? 'Sionna env ready' : 'Sionna env unavailable'}
          </span>
          <button className="sk-btn-ghost" style={btn(busy)} disabled={busy}
            title="Empty the map and begin another scene here, without leaving this place"
            onClick={onNewScene}>Create a new scene</button>
                    <button className="sk-btn-ghost"
            style={{ ...btn(busy || !sceneId),
                     color: sceneId && !busy ? T.bad : undefined,
                     borderColor: sceneId && !busy ? T.badLine : undefined,
                     background: sceneId && !busy ? '#FFF4F4' : undefined }}
            disabled={busy || !sceneId}
            title={sceneId ? 'Delete the scene you have open' : 'Disabled: no scene is open'}
            onClick={deleteOpenScene}>Delete scene</button>
          <button className="sk-btn-ghost" style={btn(busy || !sceneId)} disabled={busy || !sceneId}
            title={sceneId ? 'Save the open scene under a name' : 'Disabled: no scene is open'}
            onClick={saveOpenScene}>Save the scene</button>
        </>} />

      {envDown && (
        <Banner>
          The Sionna environment isn’t reachable from the backend. Set <code>SKYLINE_SIONNA_PYTHON</code> to your{' '}
          <code>~/sionna-rt-env/bin/python3</code> and restart. You can still design scenes on the map below.
        </Banner>
      )}
      {error && <Banner tone="error" onClose={() => setError(null)}>{error}</Banner>}
      {notes.map((n, i) => <Banner key={i} onClose={() => setNotes([])}>{n}</Banner>)}

      {/* One canvas, with the panel floating on it.
        *
        * The column used to sit beside the map as a flex sibling. backdrop-filter blurs
        * what is *behind* an element, and beside is not behind — so the glass had nothing
        * to work on and came out as flat white. Over the map it has the map to refract. */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <iframe ref={iframeRef} title="sionna-map" src={MAP_URL} allow="geolocation"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }} />
        {showConsole && <JobConsole job={job} onClose={() => setShowConsole(false)}
          onCancel={cancelJob} rightInset={panelW + PANEL_INSET * 2} />}
        {cfg && <ConfigEditor path={cfg.path} name={cfg.name} onClose={() => setCfg(null)} />}
        {ask && (ask.sceneId ?? sceneId) && (() => {
          const target = (ask.sceneId ?? sceneId) as string
          return (
            <AskDialog kind={ask.kind} sceneName={sceneNames[target] || target}
              initial={sceneNames[target] ?? ''} onCancel={() => setAsk(null)}
              onConfirm={(v) => (ask.kind === 'save' ? confirmSave(v) : confirmDelete())} />
          )
        })()}

        {/* Same liquid glass the dashboard's own panels use, so the design column and the
            controls inside the map read as one surface rather than two. */}
        {/* Narrower than it was: the column holds labelled fields, not tables, and every
            pixel it takes is one the map does not get. */}
        {/* As tall as what is in it. Pinned floor to ceiling, a column of collapsed steps
            was mostly empty glass laid over the map. That held while eleven section headers
            were always on screen - there was always something to fill it. Folded into four
            groups the panel collapses to a stub, which reads as broken rather than as tidy,
            so it takes the full height and the console button is pushed to the bottom: the
            empty middle is then deliberate space, not a column that stopped early. */}
          {/* The fold handle. A SIBLING of the column, not a child of it: the column sets
            overflowY, which clips on both axes, so a button positioned outside its left edge
            was invisible - rendered, and cut off at the panel's border.

            Held against that edge by the same panelW everything else reads, so it follows
            whether the column is 320px wide or folded to its tab. The arrow points where the
            panel will go: left to hide it, right to bring it back. */}
        <button type="button"
          onClick={() => setPanelFolded((v) => !v)}
          title={panelFolded ? 'Show the steps' : 'Hide the steps'}
          aria-expanded={!panelFolded}
          /* Against the column when there is one; against the map's own edge when there is
             not, since a folded column is not drawn. */
          style={{ position: 'absolute',
                   right: panelFolded ? PANEL_INSET : panelW + PANEL_INSET,
                   /* Level with the map's DESIGN tab on the opposite edge. That tab is 99px
                      tall at top:14 (12px padding, a vertical label, an 8px gap, a 16px
                      chevron), so its centre is 64px down; this is 54px tall, hence 64-27. */
                   top: HANDLE_TOP,
                   width: 22, height: 54, padding: 0, cursor: 'pointer',
                   display: 'flex', alignItems: 'center', justifyContent: 'center',
                   border: '1px solid ' + T.bd, borderRight: 0,
                   borderRadius: '10px 0 0 10px', background: '#fff', color: T.mut,
                   boxShadow: '-4px 0 10px rgba(14,26,32,.06)',
                   opacity: mapModal ? 0 : 1,
                   pointerEvents: mapModal ? 'none' : 'auto',
                   zIndex: 3 }}>
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden
            style={{ transform: panelFolded ? 'rotate(180deg)' : 'none' }}>
            <path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {/* Hidden while folded, not unmounted: the steps do work while folded away (the saved targets are put
            on the map, Save the scene saves them), and the handle beside it is the whole control. */}
        {(
        <div style={{ position: 'absolute', top: PANEL_INSET, right: PANEL_INSET, ...(panelFolded ? { visibility: 'hidden', pointerEvents: 'none' } : {}),
                      bottom: PANEL_INSET,
                      display: 'flex', flexDirection: 'column',
                      width: panelW, overflowY: 'auto',
                      color: T.ink, borderRadius: 16,
                      opacity: mapModal ? 0 : 1,
                      pointerEvents: mapModal ? 'none' : 'auto',
                      transition: 'opacity .18s ease',
                      background: T.panel,
                      backdropFilter: 'blur(16px) saturate(160%)',
                      WebkitBackdropFilter: 'blur(16px) saturate(160%)',
                      border: '1px solid rgba(255,255,255,.65)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 12px 34px rgba(24,52,66,.18)' }}>
          {/* 1 — which scene */}
          <GroupFold title="Scene" subtitle="choose any built scene" n={1}
            open={group === 'scene'} onToggle={() => openGroup('scene')}>
            <ScenePicker current={sceneId} onPick={(id) => setParams({ scene: id })} />
          </GroupFold>
          {/* 2 — design */}
          <GroupFold title="Design" subtitle="draw the area, place the nodes, build" n={2}
            open={group === 'design'} onToggle={() => openGroup('design')}>

            <Section n={1} title="Design" open={step === 'design'} onToggle={() => openStep('design')}
              hint={design.mode ? `placing ${MODE_LABEL[design.mode] ?? design.mode}` : areaLabel}
              summary={nofTx || design.nodes.ue
                ? `${nofTx} tx · ${design.nodes.ue} UE` : 'nothing placed'}>
              <Stats items={[
                { n: design.nodes.gnb, label: 'gNB', color: NODE_COLOR.gnb },
                { n: design.nodes.tower, label: 'tower', color: NODE_COLOR.tower },
                { n: design.nodes.ue, label: 'UE', color: NODE_COLOR.ue },
              ]} />
              {/* Equal cells: the “+” slot is reserved on every tool, so a row of four lines
                  up with the row above it whether or not each one can drop a node. */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: S.xs,
                            margin: `${S.sm}px 0 ${S.xs}px` }}>
                <MiniBtn on={design.mode === 'area'} onClick={() => post({ type: 'sk-set-mode', mode: 'area' })}>Area</MiniBtn>
                {/* Two gNBs, the map module's own MAX_GNB: a two-station
                    (bistatic) sensing setup needs a pair. */}
                <MiniBtn on={design.mode === 'gnb'} dot={NODE_COLOR.gnb}
                  disabled={(design.nodes?.gnb ?? 0) >= MAX_GNB}
                  title={(design.nodes?.gnb ?? 0) >= MAX_GNB
                    ? `${MAX_GNB} gNBs at most — remove one to place it somewhere else`
                    : 'Place a gNB'}
                  onClick={() => post({ type: 'sk-set-mode', mode: 'gnb' })}
                  onPlus={() => post({ type: 'sk-add-node', nodeType: 'gnb' })} plusTitle="Drop a gNB at the area centre">gNB</MiniBtn>
                <MiniBtn on={design.mode === 'tower'} dot={NODE_COLOR.tower} onClick={() => post({ type: 'sk-set-mode', mode: 'tower' })}
                  onPlus={() => post({ type: 'sk-add-node', nodeType: 'tower' })} plusTitle="Drop a tower at the area centre">Tower</MiniBtn>
                <MiniBtn on={design.mode === 'ue'} dot={NODE_COLOR.ue} onClick={() => post({ type: 'sk-set-mode', mode: 'ue' })}
                  onPlus={() => post({ type: 'sk-add-node', nodeType: 'ue' })} plusTitle="Drop a UE at the area centre">UE</MiniBtn>
                <MiniBtn on={design.mode === 'route'} dot={ROUTE_COLOR} onClick={() => post({ type: 'sk-set-mode', mode: 'route' })}>Route</MiniBtn>
                <MiniBtn on={design.mode === 'edit'} onClick={() => post({ type: 'sk-set-mode', mode: 'edit' })}>Buildings</MiniBtn>
                <MiniBtn on={design.mode === 'model'} onClick={() => post({ type: 'sk-set-mode', mode: 'model' })}>Model</MiniBtn>
              </div>
              {/* Clear empties the design. It does not belong shoulder to shoulder with the
                  tools that fill it, so it stands apart and reads as the exception. */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
                <MiniBtn danger onClick={() => post({ type: 'sk-clear' })}>Clear all</MiniBtn>
              </div>
              <Hint>{design.mode === 'route'
                ? 'Click each corner of the path the UE walks — click the last corner again, or press Esc, to finish.'
                : 'Pick a tool, then click the map — or “+” to drop one at the centre.'}</Hint>

              {/* Editable node list, driven from here as well as the canvas */}
              {design.nodeList.some((n) => (n.type as string) !== 'target') && (
                <div style={{ marginTop: S.md }}><FieldLabel>Nodes ({design.nodeList.filter((n) => (n.type as string) !== 'target').length})</FieldLabel></div>
              )}
              {design.nodeList.filter((n) => (n.type as string) !== 'target').map((n) => (
                <div key={n.id} style={{ border: '1px solid ' + T.bd, borderRadius: 9, padding: '8px 10px', marginTop: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ width: 9, height: 9, borderRadius: '50%', background: NODE_COLOR[n.type] }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 700 }}>{n.name}</span>
                    {/* Height keeps the first line: every node has one and it is the field that
                        gets edited. What the node stands on moves below, where it was reading as
                        part of the number beside it ("building 6 m"). */}
                    <NumInline value={n.heightAGL} suffix="m" title="height above ground"
                      onChange={(v) => post({ type: 'sk-set-node-height', id: n.id, value: v })} />
                    <button type="button" title="remove" aria-label={`Remove ${n.name}`}
                      onClick={() => post({ type: 'sk-remove-node', id: n.id })}
                      style={{ cursor: 'pointer', color: T.dim, background: 'none', border: 'none',
                               width: 22, height: 22, borderRadius: 6, padding: 0, flex: '0 0 auto',
                               display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none"
                        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 4.5h10" /><path d="M6.5 4.5V3.2h3v1.3" />
                        <path d="M4.4 4.5 5 13h6l.6-8.5" /><path d="M6.8 6.8v3.9M9.2 6.8v3.9" />
                      </svg>
                    </button>
                  </div>
                  {/* Where it stands, and — for a cell — the way into its own radio config. A
                      full-width button per node was the loudest thing in the panel for an action
                      taken once; as a link it sits with the fact it belongs to. */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3,
                                paddingLeft: 17, fontSize: 11, color: T.dim }}>
                    <span>{n.hasRoute ? 'route' : n.on}</span>
                    {(n.type === 'gnb' || n.type === 'tower') && (
                      <button type="button" onClick={() => openNodeConfig(n.id)}
                        disabled={!sceneId}
                        title={sceneId ? `Open ${n.name}'s own O-DU config`
                                       : 'Build or open a scene first — a gNB config belongs to a scene'}
                        style={{ background: 'none', border: 'none', padding: 0, fontFamily: 'inherit',
                                 fontSize: 11, fontWeight: 700, color: sceneId ? T.brand : T.dim,
                                 cursor: sceneId ? 'pointer' : 'not-allowed',
                                 textDecoration: 'underline', textUnderlineOffset: 2 }}>
                        Edit config
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {(design.edits > 0 || design.addedBuildings > 0) && (
                <div style={{ marginTop: S.sm }}>
                  {!!design.edits && <Readout label="Building edits" value={String(design.edits)} />}
                  {!!design.addedBuildings && <Readout label="Added buildings" value={String(design.addedBuildings)} />}
                </div>
              )}
            </Section>


            {/* 3 — build */}
            <Section n={2} title="Build" open={step === 'build'} onToggle={() => openStep('build')}
              hint={scene?.built ? 'built' : 'not built'}
              summary={scene?.built ? `${scene.buildings_extruded ?? scene.nof_buildings ?? '—'} buildings` : 'not built'}>
              {/* Min footprint is three digits; a material is a phrase. Sharing a row, half of
                  it sat empty while the other half clipped "very_dry_ground" to
                  "very_dry_grou". The number keeps the narrow half, the name gets its own line. */}
              <div style={{ display: 'flex', gap: S.xs }}>
                <div style={{ flex: '0 0 130px' }}>
                  <NumField label="Min footprint" unit="m²" value={minArea} onChange={setMinArea} min={0} max={100000} step={1} />
                </div>
                <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                  <SelectField label="Ground" value={ground} onChange={setGround}
                    options={GROUND_MATERIALS as unknown as string[]}
                    labels={GROUND_MATERIAL_LABELS} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: S.xs, marginTop: S.sm }}>
                <FieldToggle label="DEM terrain" on={terrain} onClick={() => setTerrain(!terrain)} />
                <FieldToggle label="Fetch Overture" on={fetchOverture} onClick={() => setFetchOverture(!fetchOverture)} />
              </div>
              {/* The old wording promised a re-fetch that does not happen: the flag is read
                only when the browser exported nothing (build_scene.py:305), so on a scene
                that already has footprints it is inert. */}
              {scene && (
                /* A rule above: these are facts about what was built, and without it they read
                   as four more controls under the two that are. */
                <div style={{ marginTop: S.md, paddingTop: S.sm, borderTop: '1px solid ' + T.bd }}>
                  <Readout label="Scene id" mono value={scene.scene_id} />
                  <Readout label="Buildings" value={`${scene.buildings_extruded ?? scene.nof_buildings ?? '—'} extruded${scene.buildings_skipped ? ` · ${scene.buildings_skipped} skipped` : ''}`} />
                  <Readout label="Meshes" value={String(scene.nof_meshes ?? '—')} />
                  <Readout label="Trees" value={(scene as any).trees ? `${(scene as any).trees} (${(scene as any).trees_source || 'site model'})` : ((scene as any).trees_note || 'none')} />
                  <Readout label="Built" value={fmtWhen(scene.built_at ?? scene.created)} />
                </div>
              )}
              <Actions>
                <button className="sk-btn-primary" style={{ ...btn(busy || !!buildWhy), flex: 1, justifyContent: 'center', padding: '9px 0', fontSize: 13 }}
                  disabled={busy || !!buildWhy} title={buildWhy ? `Disabled: ${buildWhy}` : 'Build a Sionna scene from the current map design'}
                  onClick={onBuild}>{busy && job?.kind === 'build' ? 'Building…' : 'Build the scene'}</button>
                {busy && job && job.state !== 'done' && job.state !== 'failed' && job.state !== 'cancelled' && (
                  <button data-stop style={{ ...{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit' }, padding: '9px 18px', fontSize: 13 }} onClick={() => void cancelJob()}>Stop</button>)}
              </Actions>
            </Section>
          </GroupFold>          <GroupFold title="Configure" subtitle="the gNB's cell, then the Sionna model" n={3}
            open={group === 'configure'} onToggle={() => openGroup('configure')}>


            {/* 3 — the gNB's cell, first: Sensing takes the radar's carrier and bandwidth from this file,
                and the Sionna model's antenna array defaults to it. */}
            <Section n={3} title="O-DU" open={step === 'odu'} onToggle={() => openStep('odu')}
              /* No `hint`: it was the same string as `summary`, so the filename appeared twice
                 in the header and a third time inside the select below. */
              summary={du ? du.name.replace(/\.ya?ml$/, '') : 'none chosen'}>
              <SelectField label="Config file" value={duPath} onChange={setDuPath}
                options={duConfigs.map((d) => d.path)}
                labels={duConfigs.map((d) => d.name)} />
              {du ? (
                <div style={{ marginTop: 6 }}>
                  <Readout label="Sample rate" mono value={`${(du.srate_hz ?? 0) / 1e6} Msps`} tone="ok" />
                  {/* One fact in two notations: the frequency is the reading, the ARFCN is the
                      channel number that names it. In one weight they read as one odd value. */}
                  <Readout label="Carrier" mono
                    value={du.dl_freq_hz ? `${(du.dl_freq_hz / 1e9).toFixed(5)} GHz` : '—'}
                    sub={du.dl_arfcn ? `ARFCN ${du.dl_arfcn}` : undefined} />
                  {/* In every config and shown in none: bandwidth sets the cell's PRB count and
                      how much spectrum a trace covers. */}
                  {du.bw_mhz ? <Readout label="Bandwidth" mono value={`${du.bw_mhz} MHz`} /> : null}
                </div>
              ) : (
                <Hint tone="warn">No O-DU config found: sensing needs one.</Hint>
              )}
            </Section>

            {/* 4 — the Sionna model. The radio belongs to the gNB's config file; these are the
                modelling choices on top of it: how the tracer may propagate, what antenna is
                assumed, and how the channel is shaped before the DU sees it. Stored with the
                scene, so reopening one reproduces its run. */}
            <Section n={4} title="Sionna model" open={step === 'sionna'} onToggle={() => openStep('sionna')}
              hint={sio ? `depth ${sio.max_depth}` : 'per scene'}
              summary={!sceneId ? 'no scene open'
                : sio ? [
                    `depth ${sio.max_depth}`,
                    sio.diffraction ? 'diffraction' : null,
                    sio.diffuse_reflection ? 'diffuse' : null,
                  ].filter(Boolean).join(' · ') : 'defaults'}>
              {sceneId && sio && (
                <>
                  <FieldLabel>Propagation</FieldLabel>
                  <Switch label="Line of sight" hint="the direct path, when nothing blocks it"
                    on={!!sio.los} onChange={(v) => setSionna({ los: v })} />
                  <Switch label="Specular reflection" hint="mirror-like bounces off flat surfaces"
                    on={!!sio.specular_reflection} onChange={(v) => setSionna({ specular_reflection: v })} />
                  <Switch label="Diffuse reflection" hint="scattering off rough surfaces — slower, more realistic"
                    on={!!sio.diffuse_reflection} onChange={(v) => setSionna({ diffuse_reflection: v })} />
                  <Switch label="Refraction" hint="signal passing through walls"
                    on={!!sio.refraction} onChange={(v) => setSionna({ refraction: v })} />
                  <Switch label="Diffraction" hint="bending around building edges — matters in street canyons"
                    on={!!sio.diffraction} onChange={(v) => setSionna({ diffraction: v })} />

                  {/* Half width, said directly. This used to be a flex row with an empty
                      aria-hidden child beside it, left over from when Bounces shared the line
                      with Max drop - which now lives in Live channel. */}
                  <div style={{ width: '50%', paddingRight: S.xs / 2, marginTop: S.sm }}>
                    {/* max 10, not 12: every run stage clamps to 0..10, so a saved 11 or 12
                        would be shown here and silently solved at 10. */}
                    <NumField label="Bounces" value={Number(sio.max_depth) || 5} min={0} max={10} step={1}
                      onChange={(v) => setSionna({ max_depth: v })} />
                  </div>
                  {/* Share of reflected energy scattered diffusely (Sionna's S, 0..1). Unset leaves the
                      ITU materials' own 0, mirror-like walls. One value for every stage: ray trace,
                      coverage, live channel and sensing. */}
                  <div style={{ width: '50%', paddingRight: S.xs / 2, marginTop: S.sm }}>
                    <NumField label="Scattering" hint="0 = mirror walls; diffuse reflection uses it"
                      value={sio.scattering_coefficient == null ? 0 : Number(sio.scattering_coefficient)} min={0} max={1} step={0.1}
                      onChange={(v) => setSionna({ scattering_coefficient: v })} />
                  </div>

                  <div style={{ marginTop: S.md }}><FieldLabel>Antenna model</FieldLabel></div>
                  {/* Pattern's values are phrases ("half-wave dipole"); Polarisation's are a
                      letter or two. Split equally, the left clipped while the right sat empty. */}
                  <div style={{ display: 'flex', gap: S.xs }}>
                    <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                      <SelectField label="Pattern" value={String(sio.array_pattern ?? 'tr38901')}
                        onChange={(v) => setSionna({ array_pattern: v })}
                        options={['tr38901', 'iso', 'dipole', 'hw_dipole']}
                        labels={['3GPP 38.901', 'isotropic', 'dipole', 'half-wave dipole']} />
                    </div>
                    <div style={{ flex: '0 0 96px' }}>
                      <SelectField label="Polarisation" value={String(sio.array_pol ?? 'V')}
                        onChange={(v) => setSionna({ array_pol: v })}
                        options={['V', 'H', 'VH', 'cross']} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: S.xs }}>
                    <NumField label="Rows" hint="0 = from the gNB config" value={Number(sio.array_rows) || 0} min={0} max={8} step={1}
                      onChange={(v) => setSionna({ array_rows: v || null })} />
                    <NumField label="Columns" hint="0 = from the gNB config" value={Number(sio.array_cols) || 0} min={0} max={8} step={1}
                      onChange={(v) => setSionna({ array_cols: v || null })} />
                  </div>

                  {/* The summary reports what is inside, so the section does not have to be
                      opened to answer "is anything unusual set here?". Measured motivation: on
                      this box no scene has ever changed one of these four from its default, so
                      four always-visible fields were competing with the settings that do get
                      edited - while the bare word "Advanced" said nothing about their state. */}
                  <details style={{ marginTop: S.md }} open={sioAdv}
                    onToggle={(e) => setSioAdv((e.target as HTMLDetailsElement).open)}>
                    <summary style={{ cursor: 'pointer', fontSize: 11.5, fontWeight: 700,
                                      color: advChanged.length ? T.brand : T.mut }}>
                      Advanced
                      <span style={{ fontWeight: 600, color: T.mut, marginLeft: 6 }}>
                        {advChanged.length
                          ? `${advChanged.length} changed — ${advSummary}`
                          : `defaults — ${advSummary}`}
                      </span>
                    </summary>
                    <div style={{ marginTop: S.sm }}>
                      <Switch label="Edge diffraction" hint="wedge diffraction as well as edges"
                        on={!!sio.edge_diffraction} onChange={(v) => setSionna({ edge_diffraction: v })} />
                      <Switch label="Synthetic array" hint="one solve for the whole array — off is exact and slower"
                        on={!!sio.synthetic_array} onChange={(v) => setSionna({ synthetic_array: v })} />
                      <div style={{ display: 'flex', gap: S.xs, marginTop: S.sm }}>
                        {/* Ray trace only - RadioMapSolver takes samples_per_tx, which is
                            Coverage's own "Samples / tx" field. 1M is enough for strong links
                            (10M moved the answer 0.001 dB) but not for weak NLOS ones: 3.7 dB of
                            seed-to-seed spread at 1M, 0.25 dB at 20M. */}
                        <NumField label="Samples / source" hint="rays per gNB · Ray trace only"
                          value={Number(sio.samples_per_src) || 1000000}
                          min={1000} max={100000000} step={100000}
                          onChange={(v) => setSionna({ samples_per_src: v })} />
                        {/* The seed does reproduce a solve: the same seed at a weak NLOS point
                            gave -135.195296 six times out of six. Its real use is the opposite
                            one - CHANGE it and re-solve to see how much of a reading is ray
                            sampling rather than geometry. Measured on this scene: 0.005 dB of
                            movement at a strong point, 8 dB at a weak NLOS one. */}
                        <NumField label="Seed" hint="change it to test a weak reading"
                          value={Number(sio.seed) || 42} min={0} max={1000000} step={1}
                          onChange={(v) => setSionna({ seed: v })} />
                      </div>
                      <div style={{ display: 'flex', gap: S.xs, marginTop: S.sm }}>
                        {/* 10 GHz, not 90. ITU-R P2040 defines the ground materials
                            (very_dry_ground and the other two) only over 1-10 GHz, and every
                            scene built here has a ground plane - so a higher carrier used to
                            save happily and then kill the trace with "Properties of ITU
                            material ... are not defined for this frequency", naming no field.
                            The backend checks the scene's own materials too, so a scene made
                            only of concrete can still go higher through the API. */}
                        <NumField label="Carrier override" unit="GHz" hint="0 = from the gNB config"
                          value={sio.freq_hz ? +(Number(sio.freq_hz) / 1e9).toFixed(5) : 0}
                          min={0} max={10} step={0.001}
                          onChange={(v) => setSionna({ freq_hz: v ? v * 1e9 : null })} />
                        {/* max 10 to match Bounces: russian roulette starts at a given bounce
                            depth, so a value beyond the bounce limit can never be reached. */}
                        <NumField label="RR depth" hint="−1 = automatic · Coverage only"
                          value={Number(sio.rr_depth ?? -1)} min={-1} max={10} step={1}
                          onChange={(v) => setSionna({ rr_depth: v })} />
                      </div>
                      {/* Measured on 2GNBScene: the same seed reproduces a solve exactly
                          (-135.195296 six runs out of six). Changing it moves a strong link
                          ~0.005 dB but a weak NLOS point 8 dB at the default 1M samples, falling
                          to 0.25 dB at 20M - so that spread is ray sampling, not geometry. */}
                    </div>
                  </details>

                  <Actions>
                    <button className="sk-btn-ghost" onClick={() => setSionna({ reset: true } as never)}
                      style={{ flex: 1, justifyContent: 'center', padding: '9px 0', fontSize: 12.5 }}>
                      Reset to defaults
                    </button>
                  </Actions>
                </>
              )}
            </Section>


          </GroupFold>          <GroupFold title="Sensing setup" subtitle="antenna direction, targets, sensing coverage" n={4} keepMounted
            open={group === 'sensing'} onToggle={() => openGroup('sensing')}>
            <SensingSetupSections key={sceneEpoch} sceneId={sceneId} built={!!scene?.built} mapReady={mapReady}
              nodeList={design.nodeList} mode={design.mode} post={post} loadKey={targetsKey}
              step={step} openStep={openStep} first={5}
              onSenseCoverageComputed={() => { if (sceneId) setTimeout(() => captureSceneSnapshot(sceneId), 400) }}
              saveRef={saveTargetsRef} />
          </GroupFold>
          {/* Takes the slack, so the console button sits at the foot of the column rather
              than immediately under the last group. */}
          <div style={{ flex: '1 1 auto', minHeight: 8 }} />
          <div style={{ padding: '10px 18px 24px' }}>
            <button className="sk-btn-ghost" style={{ width: '100%', justifyContent: 'center', padding: '8px 0', fontSize: 13 }}
              onClick={() => setShowConsole((v) => !v)}>
              {showConsole ? 'Hide' : 'Show'} pipeline console
            </button>
          </div>
        </div>
        )}
      </div>
    </div>
  )
}

/* The floating design column, and the room the map is asked to leave for it. */
const PANEL_W = 320
const PANEL_INSET = 12
/* The fold handle's own width. Folded, the column is not drawn at all - this is what the map
   and the console then measure against, so their edges meet the handle rather than a panel
   that is no longer there. */
const PANEL_HANDLE_W = 22
/* Level with the DESIGN tab across the map: that tab's centre is 64px below the top, and this
   handle is 54px tall. Measured from the rail's own CSS rather than picked by eye. */
const HANDLE_TOP = 37

const NODE_COLOR: Record<string, string> = { gnb: '#ff4d4f', tower: '#e8b04b', ue: '#22d3ee' }
/** gNBs a scene may hold. The map module refuses a third on its own (sionna.js MAX_GNB); the
 *  Builder's button follows the same number so the two cannot disagree again. */
const MAX_GNB = 2
/* A path is not a UE: same colour for both made the route invisible among its own markers. */
const ROUTE_COLOR = '#A78BFA'
const MODE_LABEL: Record<string, string> = {
  area: 'area', gnb: 'gNB', tower: 'tower', ue: 'UE', route: 'UE route',
  edit: 'buildings', model: 'model', target: 'targets', 'target-route': 'a target route',
}

/* The console belongs to the map, not to the design column.
 *
 * It floats over the map beside the RF Design panel, so it wears that panel's tint rather
 * than the dashboard's light glass — two surfaces side by side on the same background
 * should not be two different materials. Values mirror the map module's palette. */
const MAPT = {
  panel: 'linear-gradient(135deg, rgba(34,48,63,.88) 0%, rgba(34,48,63,.80) 45%, rgba(34,48,63,.76) 100%)',
  ink: '#E9EFF6',
  mut: '#9FB2C4',
  dim: '#8195A8',
  bd: 'rgba(255,255,255,.14)',
  sunk: 'rgba(8,14,22,.42)',
  acc: '#12A0B5',
  bad: '#FF8A8F',
  warn: '#F0A83C',
}

/* The O-DU YAML, edited where it is used.
 *
 * A gNB's radio — carrier, bandwidth, power, antenna — lives in the file the DU actually
 * runs, so this opens that file rather than asking for the same numbers a second time in
 * a panel. It saves over the file itself: the backend refuses anything that is not valid
 * YAML and keeps a .bak of the original, because a live radio starts from this. */
/* An on/off physics switch. Each one is a real Sionna solver flag, so the label says what
   it does to the trace rather than naming the flag. */
function Switch({ label, hint, on, onChange, disabled, showHint }: {
  label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean
  /* A caption under the label, for the rare row that needs one on screen. Off by default: the
     Propagation group has seven switches, and a permanent line under each made fourteen lines
     of text for seven checkboxes - more height than the controls themselves. The sentence is
     still there on hover, where someone who wants it asks for it. */
  showHint?: boolean
}) {
  return (
    <label title={hint}
      style={{ display: 'flex', alignItems: showHint ? 'flex-start' : 'center', gap: 9,
               padding: showHint ? '6px 0' : '4px 0',
               cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
      <input type="checkbox" checked={on} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        style={{ marginTop: showHint ? 2 : 0, accentColor: T.brandFill, width: 15, height: 15,
                 flex: '0 0 auto' }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600 }}>{label}</span>
        {hint && showHint && (
          <span style={{ display: 'block', fontSize: 11, color: T.mut, marginTop: 1 }}>{hint}</span>
        )}
      </span>
    </label>
  )
}

/* Ask once, in the page.
 *
 * Same material as the config window above: this opens over the map, so it is the map's glass,
 * not the dashboard's. Escape cancels, Enter confirms, and the input is focused and selected on
 * open so a rename is one keystroke away. */
function AskDialog({ kind, sceneName, initial, onCancel, onConfirm }: {
  kind: 'save' | 'delete'
  sceneName: string
  initial: string
  onCancel: () => void
  onConfirm: (value: string) => void
}) {
  const [value, setValue] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)
  const danger = kind === 'delete'
  const ready = danger || value.trim().length > 0

  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  /* Through a portal, not in place: two ancestors in App.tsx set `position: relative;
     zIndex: 1`, and a fixed element is still painted inside its ancestor's stacking context.
     In place, this dialog's zIndex competes only with its siblings inside that box, and the
     TopBar - painted in the parent context - covers it however high the number goes. */
  return createPortal((
    <div onClick={onCancel} style={{
      position: 'fixed', inset: 0, zIndex: 70, display: 'flex', alignItems: 'center',
      justifyContent: 'center', background: 'rgba(6,12,20,.55)', backdropFilter: 'blur(3px)',
    }}>
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" style={{
        width: 'min(430px, 92vw)', borderRadius: 16, overflow: 'hidden', color: MAPT.ink,
        background: MAPT.panel,
        backdropFilter: 'blur(16px) saturate(150%)',
        WebkitBackdropFilter: 'blur(16px) saturate(150%)',
        border: '1px solid ' + MAPT.bd,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.10), 0 18px 44px rgba(6,14,24,.5)',
      }}>
        <div style={{ padding: `${S.md}px ${S.md}px ${S.sm}px` }}>
          <div style={{ fontSize: 14, fontWeight: 800, letterSpacing: '-.2px' }}>
            {danger ? 'Delete this scene?' : 'Save the scene'}
          </div>
          <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: MAPT.mut }}>
            {danger
              ? `Its built geometry, meshes and coverage are removed from the server. This cannot be undone.`
              : initial.trim()
                ? 'This scene is saved under the name below. Press Save to keep it, or change it first.'
                : 'The name is stored with the scene and is what Simulation shows when you open it.'}
          </div>
          {danger ? (
            <div className="sk-mono" style={{ marginTop: 10, padding: '7px 9px', borderRadius: 9,
                                              background: MAPT.sunk, fontSize: 12, color: MAPT.ink }}>
              {sceneName}
            </div>
          ) : (
            <input ref={inputRef} value={value} maxLength={80}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && ready) onConfirm(value) }}
              placeholder="e.g. Munich downtown trial"
              style={{ marginTop: 10, width: '100%', boxSizing: 'border-box', borderRadius: 9,
                       padding: '9px 10px', fontSize: 13, fontFamily: 'inherit',
                       color: MAPT.ink, background: MAPT.sunk,
                       border: '1px solid ' + MAPT.bd, outline: 'none' }} />
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: S.xs,
                      padding: `${S.sm}px ${S.md}px ${S.md}px` }}>
          <button onClick={onCancel} style={{
            padding: '8px 14px', fontSize: 12.5, fontWeight: 700, borderRadius: 9,
            cursor: 'pointer', color: MAPT.ink, background: 'transparent',
            border: '1px solid ' + MAPT.bd,
          }}>Cancel</button>
          <button onClick={() => ready && onConfirm(value)} disabled={!ready} style={{
            padding: '8px 14px', fontSize: 12.5, fontWeight: 800, borderRadius: 9,
            cursor: ready ? 'pointer' : 'not-allowed', opacity: ready ? 1 : .5,
            // white on the accent, as sk-btn-primary does; dark on the light danger pink
            color: danger ? '#2A0E10' : '#FFFFFF',
            background: danger ? MAPT.bad : MAPT.acc,
            border: '1px solid ' + (danger ? MAPT.bad : MAPT.acc),
          }}>{danger ? 'Delete scene' : 'Save'}</button>
        </div>
      </div>
    </div>
  ), document.body)
}

function ConfigEditor({ path, name, onClose }: { path: string; name: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setMsg('Loading…')
    mapApi.duConfigText(path)
      .then((d: any) => {
        if (d?.ok) { setText(d.text); setSaved(d.text); setMsg('') }
        else setMsg(d?.error || 'Could not read that config.')
      })
      .catch(() => setMsg('Could not read that config.'))
  }, [path])

  const dirty = text != null && text !== saved

  async function save() {
    if (text == null) return
    setBusy(true); setMsg('Saving…')
    try {
      const d: any = await mapApi.saveDuConfigText(path, text)
      if (!isError(d) && d?.ok) { setSaved(text); setMsg('Saved. The DU will start from this next time.') }
      else setMsg((isError(d) && d.error) || d?.error || 'Could not save.')
    } catch { setMsg('Could not save — is the backend running?') }
    setBusy(false)
  }

  /* Portalled for the reason above: in place it opened underneath the app header, hiding
     the first lines of the file. Also taller now - a config is read top to bottom, so the
     window uses the height it is given rather than stopping at 680px on a large screen. */
  return createPortal((
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center',
      justifyContent: 'center', background: 'rgba(6,12,20,.55)', backdropFilter: 'blur(3px)',
    }}>
      {/* The map's own tint, not the dashboard's light glass: this window opens over the
          map, beside the RF Design panel, and the two should be the same material. */}
      <div onClick={(e) => e.stopPropagation()} style={{
        width: 'min(1000px, 94vw)', height: 'min(900px, 90vh)', display: 'flex',
        flexDirection: 'column', borderRadius: 16, overflow: 'hidden', color: MAPT.ink,
        background: MAPT.panel,
        backdropFilter: 'blur(16px) saturate(150%)',
        WebkitBackdropFilter: 'blur(16px) saturate(150%)',
        border: '1px solid ' + MAPT.bd,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.10), 0 18px 44px rgba(6,14,24,.5)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: S.sm,
                      padding: `${S.sm}px ${S.md}px`, borderBottom: '1px solid ' + MAPT.bd }}>
          <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '-.2px' }}>gNB config</span>
          <span className="sk-mono" style={{ fontSize: 11.5, color: MAPT.mut }}>{name}</span>
          {dirty && <span style={{ fontSize: 11, fontWeight: 800, color: MAPT.warn }}>unsaved</span>}
          <button type="button" title="Close" aria-label="Close the config editor" onClick={onClose}
            style={{ marginLeft: 'auto', cursor: 'pointer', color: MAPT.dim, fontWeight: 700,
                     lineHeight: 1, padding: '2px 6px', borderRadius: 7, background: 'none',
                     border: 'none', fontFamily: 'inherit', fontSize: 13 }}>✕</button>
        </div>
        <textarea value={text ?? ''} onChange={(e) => setText(e.target.value)}
          spellCheck={false} disabled={text == null}
          style={{ flex: 1, margin: S.md, marginBottom: 0, padding: S.md, borderRadius: 10,
                   border: '1px solid ' + MAPT.bd, background: MAPT.sunk, color: MAPT.ink,
                   fontFamily: "'IBM Plex Mono', monospace", fontSize: 12.5, lineHeight: 1.6,
                   resize: 'none', outline: 'none' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: S.sm, padding: S.md }}>
          <span style={{ flex: 1, fontSize: 11.5, fontWeight: 600,
                         color: /could not|not valid/i.test(msg) ? MAPT.bad : MAPT.mut }}>{msg}</span>
          {/* Buttons styled here rather than by the shared light classes, which would sit
              on this panel as two white blocks. */}
          <button onClick={() => setText(saved)} disabled={!dirty}
            style={{ padding: '8px 14px', fontSize: 12.5, fontFamily: 'inherit', fontWeight: 600,
                     borderRadius: 10, cursor: dirty ? 'pointer' : 'default',
                     background: 'rgba(255,255,255,.06)', color: dirty ? MAPT.ink : MAPT.dim,
                     border: '1px solid ' + MAPT.bd, opacity: dirty ? 1 : 0.6 }}>Revert</button>
          <button onClick={save} disabled={!dirty || busy}
            style={{ padding: '8px 16px', fontSize: 12.5, fontFamily: 'inherit', fontWeight: 700,
                     borderRadius: 10, cursor: (!dirty || busy) ? 'default' : 'pointer',
                     background: (!dirty || busy) ? 'rgba(255,255,255,.06)' : MAPT.acc,
                     color: (!dirty || busy) ? MAPT.dim : '#fff',
                     border: '1px solid ' + ((!dirty || busy) ? MAPT.bd : MAPT.acc) }}>Save to the file</button>
        </div>
      </div>
    </div>
  ), document.body)
}

function JobConsole({ job, onClose, onCancel, rightInset }: {
  job: Job | null; onClose: () => void; onCancel: () => void;
  /* Where the design column's edge is. Passed in rather than read from PANEL_W: the column
     folds now, and a constant cannot follow it. */
  rightInset: number
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => { ref.current?.scrollTo(0, ref.current.scrollHeight) }, [job?.log?.length, job?.message])
  const active = job && (job.state === 'running' || job.state === 'queued')
  const tone = job?.state === 'failed' ? { fg: MAPT.bad, bg: 'rgba(255,138,143,.14)', bd: 'rgba(255,138,143,.4)' }
    : job?.state === 'done' ? { fg: MAPT.acc, bg: 'rgba(18,160,181,.16)', bd: 'rgba(18,160,181,.45)' }
    : job?.state === 'cancelled' ? { fg: MAPT.mut, bg: 'rgba(255,255,255,.06)', bd: MAPT.bd }
    : { fg: MAPT.warn, bg: 'rgba(240,168,60,.16)', bd: 'rgba(240,168,60,.42)' }
  return (
    /* Stops where the design column starts — it used to run the full width of the map and
       disappear underneath it. */
    <div style={{
      position: 'absolute', left: PANEL_INSET, right: rightInset,
      bottom: PANEL_INSET, maxHeight: 240, borderRadius: 16, color: MAPT.ink,
      background: MAPT.panel,
      backdropFilter: 'blur(16px) saturate(150%)',
      WebkitBackdropFilter: 'blur(16px) saturate(150%)',
      border: '1px solid ' + MAPT.bd,
      boxShadow: 'inset 0 1px 0 rgba(255,255,255,.10), 0 14px 38px rgba(6,14,24,.45)',
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: S.sm,
                    padding: `${S.sm}px ${S.md}px`, borderBottom: '1px solid ' + MAPT.bd }}>
        <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '-.2px' }}>
          {job ? job.label : 'Pipeline console'}
        </span>
        {job && (
          <span style={{ fontSize: 11, fontWeight: 800, borderRadius: 999, padding: '3px 9px',
                         background: tone.bg, color: tone.fg, border: '1px solid ' + tone.bd }}>
            {job.state} · {job.elapsed_s.toFixed(1)}s
          </span>
        )}
        {active && (
          <button type="button" onClick={onCancel} style={{ cursor: 'pointer', fontSize: 11.5,
                 fontWeight: 700, fontFamily: 'inherit', background: 'none',
                 color: MAPT.bad, border: '1px solid rgba(255,138,143,.4)', borderRadius: 8, padding: '3px 9px' }}>
            Cancel
          </button>
        )}
        <button type="button" title="Hide" aria-label="Hide the job console" onClick={onClose}
          style={{ marginLeft: 'auto', cursor: 'pointer', color: MAPT.dim, fontWeight: 700,
                   lineHeight: 1, padding: '2px 6px', borderRadius: 7, background: 'none',
                   border: 'none', fontFamily: 'inherit', fontSize: 13 }}>✕</button>
      </div>
      {/* Monospace output on a sunken well, the same one the map's fields sit in. */}
      <div ref={ref} style={{ overflowY: 'auto', margin: S.sm, padding: `${S.sm}px ${S.md}px`,
                              borderRadius: 10, background: MAPT.sunk,
                              border: '1px solid ' + MAPT.bd,
                              fontFamily: "'IBM Plex Mono', monospace", fontSize: 11.5, lineHeight: 1.7 }}>
        {(job?.log ?? ['Nothing has run yet.']).map((l, i) => (
          <div key={i} style={{ color: /error|Error|Traceback|WARNING|warning/.test(l) ? MAPT.bad : MAPT.mut,
                                whiteSpace: 'pre-wrap' }}>{l}</div>
        ))}
      </div>
    </div>
  )
}

/* One rhythm for the whole column. Spacing that varies section by section is what makes
   a panel look assembled rather than designed. */

/* Counts, read across rather than down.
 *
 * Three label/value rows spent three lines saying what one line says, and repeated the
 * same zero twice. Nothing placed shows an em dash, because a column of zeros reads as
 * data when it means "not yet". */
function Stats({ items }: { items: { n: number; label: string; color: string }[] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: S.xs,
                  paddingBottom: S.sm, borderBottom: '1px solid ' + T.bd }}>
      {items.map((it) => (
        <div key={it.label} style={{ textAlign: 'center' }}>
          {/* A zero, not an em dash: three dashes in a heavy face read as a broken panel
              rather than an empty one, and a count of none is still a count. */}
          <div style={{ fontSize: 17, letterSpacing: '-.4px',
                        fontWeight: it.n ? 800 : 600,
                        color: it.n ? T.ink : T.dim }}>{it.n}</div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 2,
                        fontSize: 11, color: T.mut, fontWeight: 700 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: it.color,
                           opacity: it.n ? 1 : .45 }} />
            {it.label}
          </div>
        </div>
      ))}
    </div>
  )
}

/** A field's name. One label style, so the column does not carry three. */
/* A named block of settings. A bare label above three fields let the groups run together
   into one column of boxes; a rule carries the eye to where the next one starts. */

/* What a section *does*, kept apart from what it is set to. Settings above, verbs below —
   they were styled alike, which made a parameter and an action look interchangeable. */

/* Text that is only worth sending once it is finished. Typing an IMSI a digit at a time
 * would POST fifteen half-written identities, so the value is local until blur or Enter. */

function NumField({ label, unit, value, onChange, min, max, step, disabled, hint, title }: {
  label: string; unit?: string; value: number; onChange: (v: number) => void
  min?: number; max?: number; step?: number; disabled?: boolean; hint?: string
  /* An explanation that costs no height. `hint` renders a visible line under the box - right
     for a field that must always explain itself, wrong for one that only sometimes does. */
  title?: string
}) {
  return (
    <label title={title} style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>{label}</div>
      {/* The unit sits inside the box, as it does in the map's panel — a label reading
          "Carrier GHz" puts the unit where the name goes. */}
      <span style={{ display: 'flex', alignItems: 'center', gap: 4,
                     border: '1px solid ' + T.bd, borderRadius: 8, padding: '6px 9px',
                     background: disabled ? T.fill : T.card }}>
        <input type="number" value={value} min={min} max={max} step={step} disabled={disabled}
          onChange={(e) => {
            // Clamp on entry so an out-of-range value can never reach the pipeline.
            const v = Number(e.target.value)
            if (!isFinite(v)) return
            onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)))
          }}
          style={{ flex: 1, width: '100%', minWidth: 0, border: 0, outline: 'none', padding: 0,
                   background: 'none', fontSize: 13, fontFamily: 'inherit', fontWeight: 600, color: T.ink }} />
        {unit && <span style={{ flex: '0 0 auto', fontSize: 11, color: T.mut, fontWeight: 700 }}>{unit}</span>}
      </span>
      {/* Under the field it belongs to, the way Switch does it. A paragraph below a row of
          four boxes makes the reader work out which sentence is about which box. */}
      {hint && <span style={{ display: 'block', fontSize: 11, color: T.mut, marginTop: 3 }}>{hint}</span>}
    </label>
  )
}

function NumInline({ value, onChange, suffix, title }: {
  value: number; onChange: (v: number) => void; suffix?: string; title?: string
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <input type="number" value={value} title={title}
        onChange={(e) => { const v = Number(e.target.value); if (isFinite(v)) onChange(v) }}
        style={{ width: 48, border: '1px solid ' + T.bd, borderRadius: 6, padding: '2px 4px', fontSize: 11.5,
               fontFamily: 'inherit', color: T.ink, background: T.card }} />
      {suffix && <span style={{ fontSize: 10.5, color: T.dim }}>{suffix}</span>}
    </span>
  )
}

/* A toggle shaped like a field row, so it lines up with the NumField/SelectField above it -
 * hence the blank label line and the flex:1. Deliberately NOT panelKit's Toggle, which is an
 * inline chip sized to its text: dropped into this row it would leave two small pills in a
 * wide space. Named FieldToggle so the two no longer share a name and get confused for one
 * another.
 *
 * A <button>, not the <span onClick> this used to be: it sets what the next Build produces,
 * and a control that cannot be reached by keyboard or focused is not one everybody can use.
 * aria-pressed is the role for a two-state control that stays pressed, so it is announced as
 * "DEM terrain, toggle button, pressed" rather than as bare text. */
/* A group of sections that folds as one.
 *
 * The panel had four headings with every section under them on screen at once, which labels
 * a long list rather than shortening it. Folded, the page opens as four rows; a click shows
 * that group's sections, a second click on a section shows its content - the same one-at-a-
 * time accordion the sections already use, one level up.
 *
 * The count and the caret are on the header so a shut group still says how much is inside. */

function FieldToggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <div style={{ flex: 1 }}>
      <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>&nbsp;</div>
      {/* 13px / 600 / T.ink to match the NumField and SelectField values it shares a row
          with - it was 12.5 / 700 / T.mut, so a live control read a size and a weight apart
          from its neighbours and, when off, as though it were disabled. */}
      <button type="button" onClick={onClick} aria-pressed={on} style={{
        display: 'block', width: '100%', textAlign: 'center', borderRadius: 8, padding: '6px 0',
        fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
        background: on ? T.brandFill : T.card, color: on ? T.card : T.ink,
        border: '1px solid ' + (on ? T.brandFill : T.bd),
      }}>{label}</button>
    </div>
  )
}

/* A tool, and — where it makes sense — a way to drop one without aiming.
 *
 * "+gnb / +tower / +ue" used to be a second row using the same words as the tools for a
 * different action, which is the most confusing thing a panel can do. The plus now lives
 * on the tool it belongs to. */
function MiniBtn({ children, on, onClick, onPlus, plusTitle, dot, danger, disabled, title }: {
  children: React.ReactNode; on?: boolean; onClick: () => void
  onPlus?: () => void; plusTitle?: string; dot?: string; danger?: boolean
  disabled?: boolean; title?: string
}) {
  return (
    <button type="button" onClick={disabled ? undefined : onClick} title={title}
      disabled={disabled} aria-pressed={on} style={{
      opacity: disabled ? 0.45 : 1,
      pointerEvents: disabled ? 'none' : undefined,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
      padding: '5px 7px', minWidth: 0, fontFamily: 'inherit',
      borderRadius: 8, fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
      background: on ? T.brandFill : T.fill,
      color: on ? '#fff' : danger ? T.bad : T.mut,
      border: '1px solid ' + (on ? T.brandFill : danger ? T.badLine : T.bd),
      whiteSpace: 'nowrap', transition: 'background .12s ease, border-color .12s ease',
    }}>
      {/* The colour a node has on the map, so the tool and its markers agree. */}
      {dot && <span style={{ flex: '0 0 auto', width: 6, height: 6, borderRadius: '50%',
                             background: on ? 'rgba(255,255,255,.9)' : dot }} />}
      {children}
      {/* Reserved on every tool so a row of four lines up, live only where it means
          something — an invisible slot keeps the grid honest. */}
      {/* role=button, not a real <button>: this sits INSIDE the tool button above, and a
          button nested in a button is invalid HTML that browsers resolve unpredictably.
          The role plus tabIndex and a key handler give it the same keyboard behaviour
          without the nesting. Hidden slots stay out of the tab order. */}
      <span role={onPlus ? 'button' : undefined} tabIndex={onPlus ? 0 : undefined}
        title={plusTitle} aria-label={onPlus ? plusTitle : undefined}
        onClick={onPlus ? (e) => { e.stopPropagation(); onPlus() } : undefined}
        onKeyDown={onPlus ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onPlus() }
        } : undefined}
        style={{ flex: '0 0 auto', width: 14, height: 14, borderRadius: 4,
                 display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                 fontSize: 12, lineHeight: 1, visibility: onPlus ? 'visible' : 'hidden',
                 background: on ? 'rgba(255,255,255,.22)' : T.bd, color: on ? '#fff' : T.mut }}>+</span>
    </button>
  )
}

function btn(disabled: boolean): React.CSSProperties {
  /* flex-none and nowrap: in a wrapping bar a button that is allowed to shrink breaks
     its label across two lines long before the row runs out of room. */
  return { padding: '9px 16px', fontSize: 13.5, flex: '0 0 auto', whiteSpace: 'nowrap',
           opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }
}
/* A hairline between groups of controls, so a run of eight items reads as three groups. */
function Rule() {
  return <span aria-hidden style={{ flex: '0 0 auto', width: 1, height: 18,
                                    background: 'rgba(14,26,32,.11)' }} />
}

/* Drawn rather than typed, for the same reason the caret is: a glyph would depend on the
   system font having it. Always visible, not on hover - an affordance you can only find by
   guessing it is there is not one. */
function Pencil() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden style={{ flex: '0 0 auto' }}>
      <path d="M11.6 1.4a1.4 1.4 0 0 1 2 2L12.3 4.7 10.3 2.7z" fill={T.dim} />
      <path d="M9.2 3.8l2 2L4.4 12.6l-2.6.6.6-2.6z" fill={T.dim} />
    </svg>
  )
}

/* The bar's line of running commentary.
 *
 * Three states, because they mean three different things: a job in flight pulses in the
 * brand colour, a failure takes the destructive one, and everything else stays quiet. It
 * takes the slack in the row rather than shoving the chips left and right as its length
 * changes, and it disappears rather than holding an empty slot. */
function Status({ text, busy, bad }: { text: string; busy: boolean; bad: boolean }) {
  if (!text) return null
  const color = bad ? T.bad : busy ? T.brand : T.mut
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7,
                   flex: '1 1 auto', minWidth: 0, maxWidth: 460 }}>
      {(busy || bad) && (
        <span style={{ flex: '0 0 auto', width: 7, height: 7, borderRadius: '50%', background: color,
                       animation: busy && !bad ? 'pulseDot 1.4s ease-in-out infinite' : undefined }} />
      )}
      <span title={text}
        style={{ fontSize: 12.5, fontWeight: 600, color, overflow: 'hidden',
                 textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</span>
    </span>
  )
}
