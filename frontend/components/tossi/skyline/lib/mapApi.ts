// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * sionna-map pipeline client.
 *
 * One typed layer over /api/map/* — the four stages of the pipeline (build → trace →
 * coverage → live) plus the scene registry and job polling. Screens never call fetch
 * directly; when the real platform lands this is the only file that moves.
 *
 * Long stages return a job_id and are polled via `pollJob`; the backend runs them on a
 * single worker, so a queued job is normal and is surfaced rather than hidden.
 */

import { SK, authHeader } from './auth'

const BASE = `${SK}/api/map`

// --------------------------------------------------------------------------- //
// Wire shapes
// --------------------------------------------------------------------------- //
export interface MapHealth {
  available: boolean
  python: string
  module: string
  scene_builder: string
  work_dir: string
  live_channel: string | null
  live_available: boolean
  models_dir: string
  du_config_dirs: string[]
  nof_du_configs: number
  max_taps: number
  max_model_mb: number
  queue_depth: number
}

/** An O-DU config and what it expects a channel to speak. */
export interface DuConfig {
  path: string
  name: string
  srate_hz: number | null
  bw_mhz: number | null
  dl_arfcn: number | null
  dl_freq_hz: number | null
  live_bind: string | null
  sionna_driver: boolean
  readable: boolean
}

export interface ModelFile {
  name: string
  size: number
  uploaded: number
}

export interface SceneMeta {
  scene_id: string
  // What the operator called this scene. Several scenes share a city, so the city alone
  // renders them as identical rows in a picker; the name is what tells them apart.
  name?: string | null
  built: boolean
  has_coverage: boolean
  has_package: boolean
  state?: string
  city?: string | null
  created?: number
  built_at?: number
  nof_buildings?: number
  nof_gnb?: number
  nof_ue?: number
  nof_edits?: number
  nof_meshes?: number
  buildings_extruded?: number
  buildings_skipped?: number
  size_m?: [number, number] | null
  origin_lonlat?: [number, number] | null
  coverage_stats?: CoverageStats
}

export interface CoverageBand {
  threshold_db: number
  unit: string
  cells_total: number
  cells_served: number
  cells_above: number
  fraction_of_served: number
  fraction_of_area: number
}

export interface CoverageStats {
  covered_cells: number
  total_cells: number
  gain_db_min: number | null
  gain_db_max: number | null
  /** Cells a ray reached at all, at any strength. Same number as covered_cells, named for
   *  what it measures rather than for what "covered" suggests. */
  cells_reached?: number
  /** Usable area per metric, each carrying the threshold it was judged against. Absent on
   *  scenes measured before coverage was computed against one. */
  coverage?: Record<string, CoverageBand>
}

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

/* ---- Sensing (ISAC) ---------------------------------------------------- */

/** What a target is: a 3GPP TR 38.901 sensing-target model, or a fixed radar cross-section. */
export type TargetClass = 'uav-small' | 'uav-large' | 'human' | 'vehicle' | 'agv' | 'constant'

/** A target as the scene stores it (targets.json). Heading is a compass bearing. */
export interface SensingTarget {
  id: string
  name: string
  cls: TargetClass
  lonlat: [number, number]
  height_m: number
  speed_mps: number
  heading_deg: number
  climb_mps: number
  /** Turn rate, degrees per second; positive turns right (clockwise seen from above). */
  turn_dps?: number
  /** Waypoints [lon, lat, height above the ground]; the target flies them at its speed. */
  route?: [number, number, number][]
  route_loop?: boolean
  /** Roll into turns as in a coordinated turn (tan roll = v w / g). */
  bank?: boolean
  rcs_dbsm?: number
}

export type TruthStatus =
  | 'detected' | 'no echo' | 'multipath only' | 'removed by clutter filter' | 'below threshold'
  | 'unresolved' | 'masked' | 'missed (fluctuation)' | 'not detected'

/** One target (or background mover) in one frame, against what the radar saw. */
export interface SenseTruth {
  target: string
  mover: boolean
  range_m: number
  velocity_mps: number
  enu_m: number[]
  status: TruthStatus
  echo_paths: number
  diffracted_echo_paths: number
  expected_snr_db?: number
  map_snr_db?: number
  threshold_db?: number
  applied_threshold_db?: number
  range_error_m?: number
  velocity_error_mps?: number
  position_error_m?: number
  horizontal_error_m?: number
  vertical_error_m?: number
  /** Doppler of the true speed (f_D = -2 v f_c / c monostatic, -(dL/dt) f_c / c bistatic). */
  doppler_hz?: number
  /** The matched detection against the truth (Stage 1; older results lack them). */
  detection?: number
  doppler_error_hz?: number
  detection_snr_db?: number | null
  pbr_db?: number | null
  angle_kind?: 'direction' | 'cone'
  angle_error_deg?: number
  azimuth_error_deg?: number
  elevation_error_deg?: number
  unresolved_with?: string[]
  masked_by?: string
  multipath_at?: [number, number]
  /** This frame's motion: velocity (ENU m/s), height above the ground, attitude, route progress. */
  velocity_enu_mps?: [number, number, number]
  agl_m?: number
  attitude_deg?: { heading: number; nose_up: number; roll: number }
  route?: { leg: number; finished: boolean; distance_m: number }
  /** A background mover: what it is on ('footpath', a road class, 'beside a minor road', 'open ground'). */
  on?: string | null
  inside_building?: boolean
  /** What made this target's echo (sense.py echo_summary). */
  echo?: SenseEcho | null
  /** Its SNR as independent terms, set against the run's own SNR (sense.py snr_budget). */
  budget?: SenseBudget
  /** Motion within one frame against the processing's bins (peak loss <= 1 dB while ok). */
  frame_motion?: { range_walk_m: number; range_bin_m: number; velocity_change_mps: number; velocity_bin_mps: number;
                   ok: boolean; limits?: string }
}

export interface SenseDetection {
  range_m: number
  velocity_mps: number
  snr_db: number
  false_alarm: boolean
  /** Peak over the CFAR's background estimate at its cell (dB), and its Doppler (Hz). */
  pbr_db?: number | null
  doppler_hz?: number
  target?: string
  mover?: string
  likely?: string
  bearing_deg?: number
  elevation_deg?: number
  bearing_if_level_deg?: number
  lonlat?: [number, number]
  height_m?: number
  /** A detection the radar cannot place: its range ring (or bistatic ellipse) at ground level. */
  ring_lonlat?: [number, number][]
  /** The angle spectrum at its cell (a multi-element panel). */
  angle?: SenseAngle
  /** Each component's share of the power at its cell: targets' echoes, background movers, static clutter, noise. */
  made_of?: Record<string, number>
  /** The echo paths that land in its main lobe, strongest first (none: noise or clutter alone). */
  paths?: (SenseEchoPath & { owner: string | null })[]
}

export interface SenseEchoPath {
  points: number[][]
  kinds: string[]
  kind: string
  share: number
  gain_db: number | null
  delay_s: number
  path_m: number
  doppler_hz: number
  tx: string
  mode: string
  diffracted: boolean
}
export interface SenseEcho {
  paths_total: number
  gain_db: number | null
  by_kind: Record<string, { paths: number; share: number }>
  paths: SenseEchoPath[]
}
export interface SenseBudget {
  available: boolean
  why?: string
  terms: { term: string; db: number | null; unit?: string; detail?: string }[]
  closed_form_snr_db: number
  run_snr_db: number
  difference_db: number
  threshold_db: number
  applied_threshold_db: number
  margin_db: number
  noise_parts_dbm: { thermal: number; adc: number | null; phase_noise_ici: number | null }
  rcs_dbsm: { class_mean: number | null; direct_paths: number | null; with_multipath: number }
  beams: [number, number]
  cell: [number, number]
}
export interface SenseAngle {
  u: number[]
  v: number[]
  db: (number | null)[][]
  peak_uv: [number | null, number | null]
  truth_uv?: [number, number]
  /** Cuts through the peak and the strongest peaks, panel frame (azimuth + left of boresight, elevation + up). */
  cuts?: SenseAngleCuts | null
  truth_azel?: [number, number]
  est_azel?: [number, number]
  angle_kind?: 'direction' | 'cone'
  angle_error_deg?: number
  azimuth_error_deg?: number
  elevation_error_deg?: number
  est_cone_deg?: number
  truth_cone_deg?: number
}
export interface SenseAngleCut { deg: number[]; db: number[]; width_3db_deg: number | null; at_elevation_deg?: number; at_azimuth_deg?: number }
export interface SenseAngleCuts {
  frame: string
  peak_azel: [number, number]
  level_assumed: boolean
  azimuth: SenseAngleCut | null
  elevation: SenseAngleCut | null
  peaks: { az_deg: number | null; el_deg: number | null; db: number }[]
}
/** The frame-1 range-Doppler maps as data (sensing_dsp.encode_rd_map). */
export interface SenseRd {
  shape: [number, number]
  pool: [number, number]
  range_m: number[]
  velocity_mps: number[]
  db_lo: number
  db_step: number
  maps: Record<string, string>
  masks: Record<string, string>
  threshold_over_noise_db: number
  beam_combinations: number
  mask_note: string
  n0: number
  range_max: number
  v_max: number
  /** f_D per m/s on the speed axis (older results lack it). */
  doppler_hz_per_mps?: number
  carrier_hz?: number
}

export interface SenseFrame {
  t_s: number
  detections: SenseDetection[]
  truth: SenseTruth[]
  metrics: Record<string, number>
  floor_dbm_per_re: number
  floor_parts_dbm: { thermal: number; adc: number | null; phase_noise_ici: number | null }
  phase_noise_floor_from?: { range_m: number; return_dbm_per_re: number; ici_dbm_per_re: number }[]
  sync?: { time_error_true_us: number; freq_error_true_hz: number; time_estimate_us: number; range_bias_m: number;
           reference_excess_m: number; direct_path_traced: boolean | null }
  echo_paths: { rcs_solver: number; diffracted: number; left_out: number; left_out_worst_cell_snr: number;
                diffuse_pairs: number; diffuse_drawn: number }
}

/** Detection rate of one target over the frames, with its 95 % (Wilson) interval. */
export interface SensePd {
  target: string
  frames: number
  detected: number
  frames_with_echo: number
  pd: number
  ci95: [number, number]
  expected_snr_db_median: number | null
  statuses: Record<string, number>
  tracks?: number
  tracked_from_s?: number | null
}

export interface SenseTrack {
  id: number
  confirmed_at_s: number
  label: string | null
  false_track: boolean
  purity: number
  updates: number
  t_s: number[]
  range_m: number[]
  lonlat: [number, number][] | null
  range_rmse_m?: number
  velocity_rmse_mps?: number
  position_rmse_m?: number
}

export interface SensePair {
  mode: 'monostatic' | 'bistatic'
  tx: string
  rx: string
  beams: number
  frames: SenseFrame[]
  image: string
  /** The same picture x (R / 100 m)^4, for display only (older results lack it). */
  image_r4?: string | null
  track_image: string | null
  detections: SenseDetection[]
  truth: SenseTruth[]
  metrics: Record<string, number>
  floor_dbm_per_re: number
  pd: SensePd[]
  tracks: SenseTrack[]
  tracking: string | null
  /** Over every frame, in the terms of the 3GPP sensing metrics, with the plan's reference values. */
  scores?: {
    target_frames: number; missed: number; missed_detection_rate: number | null; missed_ci95: [number, number] | null
    missed_with_an_echo: number; detections: number; false_alarms: number; false_alarm_share: number | null
    false_alarms_per_frame: number; range_error_p90_m: number | null; velocity_error_p90_mps: number | null
    position_error_p90_m: number | null
    horizontal_error_p90_m?: number | null; vertical_error_p90_m?: number | null
    /** Stage 1 estimation errors (older results lack them). */
    doppler_error_p90_hz?: number | null; angle_error_p90_deg?: number | null; azimuth_error_p90_deg?: number | null
    elevation_error_p90_deg?: number | null; pbr_median_db?: number | null; pbr_min_db?: number | null
    reference: { missed_detection_rate: number; false_alarm_share: number; position_error_p90_m: number; velocity_error_p90_mps: number }
  }
  main_lobe: { range_m: number; velocity_mps: number }
  leakage: { coupling_db: number; extra_isolation_db: number } | null
  /** The static clutter this pair receives: every static path but the direct one (older results lack it). */
  clutter?: SenseClutter
  /** The frame-1 maps as data, for the interactive plot (older results lack it). */
  rd?: SenseRd | null
  /** The run re-thresholded at other false-alarm rates (older results lack it). */
  sweep?: SenseSweep | null
}

/** Communication metrics of the scene's UEs (comm_channel.py + comm_link.py: ray traced channel, Sionna SYS, Sionna PHY). */
export interface CommStat { mean: number; median: number; p10: number; p90: number }
export interface CommUe {
  name: string; route: boolean; route_length_m: number; lonlat: [number, number][]; serving: string[]
  series: { sinr_eff_db: number[]; sinr_mean_db: number[]; mcs: number[]; se: number[]; shannon: number[]; tbler: number[];
            tbler_achieved: number[]; nack: number[]; throughput_mbps: number[]; ber_uncoded: number[]; ber_coded: number[]; no_path: number[] }
  summary: { sinr_eff_db: CommStat; throughput_mbps: CommStat; bler_achieved: number; ber_uncoded: number; ber_coded: number;
             spectral_efficiency: CommStat; shannon: CommStat; no_path_share: number }
}
export interface CommResult {
  ok: boolean; ues: CommUe[]; steps: number; slot_s: number
  config: { carrier_hz: number; prb: number; scs_hz: number; bandwidth_hz: number; panel: string; gnbs: { name: string; power_dbm: number }[];
            epre_dbm: number; epre_source: string; noise_figure_db: number; noise_dbm_per_re: number; bler_target: number; seed: number;
            data_symbols_per_slot: number; mcs_table: string; ber_codewords_per_slot: number; ber_codeword_bits: number }
  assumptions: string[]; versions: Record<string, string>; timing_s: Record<string, number>
  summary: { sinr_eff_db_median: number; throughput_mbps_mean: number; bler_achieved: number; ber_coded: number; ber_uncoded: number }
  inputs?: Record<string, any>; at?: number
}
export interface CommRunSummary {
  run: string; summary: CommResult['summary'] | null; inputs: Record<string, any>; runtime_s: number | null
  ues: { name: string; summary: CommUe['summary'] }[]
}

export interface SenseSweep {
  pfa: number[]
  alpha_db: number[]
  run_pfa: number
  target_frames: number
  missed: number[]
  false_alarms: number[]
  detections: number[]
  frame1: { range_m: number; velocity_mps: number; doppler_hz: number; snr_db: number; cfar_db: number;
            target: string | null; mover: boolean }[][] | null
  method: string
}

export interface SenseClutter {
  paths: number
  diffuse_paths: number
  power_dbm_per_re: number | null
  /** Share of the clutter power from diffuse scattering (0 when the scattering coefficient is 0). */
  diffuse_share: number | null
  direct_dbm_per_re: number | null
  nearest_m: number | null
  scattering_coefficient: number | null
}

/** The same run at several building scattering coefficients S (a study; the scene's S is unchanged). */
export interface SenseSensitivity {
  rows: {
    scattering: number
    pairs: { pair: string; mode: 'monostatic' | 'bistatic'; clutter: SenseClutter | null; false_alarms_per_frame: number
             floor_dbm_per_re: number | null; targets: { target: string; detected: number; frames: number }[] }[]
  }[]
  request: Record<string, any> & { values: number[]; scene_scattering: number | null }
  at: number
}

export interface SenseResult {
  ok: boolean
  config: Record<string, any>
  notes: string[]
  targets: { id: string; name: string; cls: string; enu_m: number[]; velocity_mps: number[]; rcs_dbsm_nominal: number; ground_m: number }[]
  movers: { name: string; cls: string; on?: string | null; lonlat: [number, number]; speed_mps: number }[]
  /** Where the background movers were put: the roads' source, and how many on each kind of way. */
  movers_placed?: { source: string | null; on: Record<string, number> }
  pairs: SensePair[]
  rays: any[]
  origin_lonlat: [number, number]
  timing_s: Record<string, number>
  provenance?: Record<string, any>
  /** What the run was computed from (targets, options, the scene's Sionna settings). */
  inputs?: { targets: SensingTarget[]; options: Record<string, any>; sionna: Record<string, any> }
}

export interface SenseRunSummary {
  run: string
  waveform: string
  frames: number
  panel: string
  targets: number
  pfa?: number
  noise_figure_db?: number
  frame_interval_s?: number
  runtime_s?: number | null
  /** Median -3 dB main-lobe widths of the angle scans at the targets' detections (one antenna / older runs: none). */
  azimuth_width_deg?: number | null
  elevation_width_deg?: number | null
  detected: { pair: string; rates: Record<string, number>; scores?: Record<string, number | null> }[]
}

export interface RcsView {
  ok: boolean
  cls: string
  image: string
  sigma_m_dbsm: number
  sigma_s_std_db: number
  azimuth_deg: number[]
  cuts_dbsm: Record<string, number[]>
}

/** What a sensing run on a scene will use, by source: the gNB's DU config (real), the scene as
 *  drawn (design), and settings a software RAN has no hardware for (model). */
export interface SenseConfig {
  ok: boolean
  gnb: { config: string; chosen_path: string; freq_hz: number; bw_mhz: number; scs_khz: number; prb: number;
         srate_hz: number; antennas_dl: number; band?: number; pci?: number } | null
  gnb_error: string | null
  design: { name: string; tx_power_dbm: number; azimuth_deg: number; downtilt_deg: number; height_m: number }[]
  model: Record<string, number | string | boolean>
  /** Whether the gNB's real downlink can be captured now (needs this scene's DU running). */
  real_waveform: { available: boolean; why?: string; pid?: number; du_config?: string }
  /** Each transmit-power source: energy per resource element (null: the scene design's total) and where from. */
  tx_power: Record<'ran' | '3gpp' | 'design', { epre_dbm: number | null; source: string }> | null
}

export type SensePanel = 'own' | '1x4' | '1x8' | '4x4'

/** Where a target of one class, height and speed would be detected (sense_coverage.py). */
export interface SenseCoverage {
  type: 'coverage_overlay'
  mode?: 'fast' | 'exact'
  metric: 'pd' | 'snr'
  images: { pd: string; snr: string }
  image: string
  scales: Record<string, [number, number]>
  units: Record<string, string>
  coordinates: number[][]
  stats: { cells: number; cells_inside_buildings: number; cells_reached: number; area_pd_90: number; area_pd_50: number
           /** The fast map's part past the scene's box (no buildings there), counted apart. */
           beyond_box?: { margin_m: number; cells: number; cells_reached: number; area_pd_90: number; area_pd_50: number; cells_pd_50: number } }
  pairs: { pair: string; mode: 'monostatic' | 'bistatic'; area_pd_90: number; area_pd_50: number; cells_beyond_cp: number }[]
  inputs: Record<string, any>
  not_included: string[]
  request?: Record<string, any>
  at?: number
}

export interface SenseCoverageOptions {
  /** As SenseOptions.azimuth_deg: the antenna turned for this map only. */
  azimuth_deg?: Record<string, number>
  cls?: Exclude<TargetClass, 'constant'>
  height_m?: number
  speed_mps?: number
  pfa?: number
  re_share?: number
  n_symbols?: number
  noise_figure_db?: number
  tx_power?: 'ran' | '3gpp'
  cell_m?: number
  /** A hypothetical panel (the gNB's own is 'own'); the coverage map affords up to 16x16. */
  panel?: SensePanel | '8x8' | '16x16'
  /** 'own' (the gNB's DU config) or a hypothetical cell, e.g. NVIDIA's tutorial FR2 setup. */
  cell?: 'own' | 'fr2-28ghz'
  /** 'fast': Sionna's radio map (path powers added); 'exact': the run's own echo physics at grid points. */
  mode?: 'fast' | 'exact'
  exact_cell_m?: number
}

export interface SenseOptions {
  /** Turn a gNB's antenna for this run only: {gNB name: degrees clockwise from north}. The scene is not changed. */
  azimuth_deg?: Record<string, number>
  n_symbols?: number
  /** Isolation on top of the computed panel-to-panel coupling (shielding, cancellation). */
  extra_isolation_db?: number
  noise_figure_db?: number
  /** 0 = no quantisation (rfsimulator carries floating-point samples). */
  adc_bits?: number
  pfa?: number
  /** Where the transmit power comes from: the gNB's broadcast SSB power, TR 38.901's calibration, or the scene design. */
  tx_power?: 'ran' | '3gpp' | 'design'
  /** 'own' is the gNB's own antennas (from its DU config); the others are hypothetical. */
  panel?: SensePanel
  bistatic?: boolean
  max_depth?: number
  /** 'captured': sense on the gNB's real downlink, captured from the running DU now. */
  waveform?: 'modelled' | 'captured'
  capture_ms?: number
  frames?: number
  /** Seconds between frames; 0 repeats one instant (Monte Carlo over RCS and noise). */
  frame_interval_s?: number
  phase_noise?: 'off' | '3gpp-10' | '3gpp' | '3gpp+10'
  sync?: 'spec' | 'ideal'
  movers?: 'none' | 'light' | 'busy'
  rcs_fluctuation?: boolean
  /** A target on a route: fly it once (stop at the last waypoint) or round and round. 'saved' keeps each target's own. */
  route_mode?: 'saved' | 'once' | 'loop'
}

export interface Job {
  job_id: string
  kind: 'build' | 'trace' | 'coverage' | 'sense' | 'sense-coverage' | 'comm' | 'channel-export'
  scene_id: string | null
  created?: number
  label: string
  state: JobState
  pct: number
  message: string
  error: string | null
  result: any
  elapsed_s: number
  log?: string[]
}

/** Anything the backend refused, surfaced with its reason instead of a bare throw. */
export interface ApiError {
  ok: false
  error: string
  status?: number
}

export type Result<T> = T | ApiError

export function isError<T>(r: Result<T>): r is ApiError {
  return !!r && typeof r === 'object' && (r as ApiError).ok === false && 'error' in r
}

// --------------------------------------------------------------------------- //
// Transport
// --------------------------------------------------------------------------- //
async function req<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  try {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      // Spread init first, then merge headers explicitly — a caller passing its own
      // headers (the multipart upload does) must not drop the auth header, and
      // `...init` last would silently overwrite this whole object.
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeader(), ...(init?.headers as Record<string, string>) },
    })
    const text = await res.text()
    const body = text ? JSON.parse(text) : {}
    if (!res.ok) {
      return { ok: false, error: body?.error ?? `HTTP ${res.status}`, status: res.status }
    }
    return body as T
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'network error' }
  }
}

const get = <T,>(p: string) => req<T>(p)
const post = <T,>(p: string, body?: unknown) =>
  req<T>(p, { method: 'POST', body: JSON.stringify(body ?? {}) })

// --------------------------------------------------------------------------- //
// Pipeline
// --------------------------------------------------------------------------- //
export interface BuildOptions {
  min_area?: number
  ground_material?: string
  terrain?: boolean
  fetch_overture?: boolean
  /* Put a site model's trees into the scene as foliage and trunks. Ignored (nothing to add)
     for a scene drawn on Overture. */
  vegetation?: boolean
}

/** Ground materials build_scene.py accepts (mirrors the backend's allow-list). */
export const GROUND_MATERIALS = [
  'very_dry_ground', 'medium_dry_ground', 'wet_ground', 'concrete', 'marble',
] as const

/* What each material is called on screen, in the order GROUND_MATERIALS lists them -
   SelectField takes its labels positionally. The values are ITU-R P.2040 identifiers and reach
   the solver unchanged; these are only for reading, because "very_dry_ground" clipped to
   "very_dry_grou" in the panel's select, which is neither the name nor a word. */
export const GROUND_MATERIAL_LABELS = [
  'Very dry ground', 'Medium dry ground', 'Wet ground', 'Concrete', 'Marble',
]

export const mapApi = {
  health: () => get<MapHealth>('/health'),

  scenes: () => get<SceneMeta[]>('/scenes'),
  scene: (id: string) => get<SceneMeta>(`/scenes/${id}`),
  scenePackage: (id: string) => get<any>(`/scenes/${id}/package`),
  deleteScene: (id: string) => req<{ ok: boolean }>(`/scenes/${id}`, { method: 'DELETE' }),
  /* A photograph of the map for this scene's card. The image is a data URL captured from
     the map canvas - the Builder is the only place that can produce one. */
  sceneSnapshot: (id: string, image: string) =>
    req<{ ok: boolean; bytes: number }>(`/scenes/${id}/snapshot`, {
      method: 'POST',
      body: JSON.stringify({ image }),
    }),

  build: (pkg: unknown, opts: BuildOptions = {}) =>
    post<{ ok: boolean; job_id: string; scene_id: string }>('/build', { package: pkg, ...opts }),

  /** The scene's targets, kept beside it in targets.json (no rebuild to move one). */
  targets: (id: string) =>
    get<{ ok: boolean; targets: SensingTarget[]; classes: TargetClass[] }>(`/scenes/${id}/targets`),
  saveTargets: (id: string, targets: SensingTarget[]) =>
    post<{ ok: boolean; targets: SensingTarget[]; error?: string }>(`/scenes/${id}/targets`, { targets }),
  /** The scene's antenna directions {gNB: degrees from north}, saved beside it (antenna.json). */
  antenna: (id: string) =>
    get<{ ok: boolean; azimuth_deg: Record<string, number>; saved: boolean }>(`/scenes/${id}/antenna`),
  saveAntenna: (id: string, azimuth_deg: Record<string, number>) =>
    post<{ ok: boolean; azimuth_deg: Record<string, number> }>(`/scenes/${id}/antenna`, { azimuth_deg }),
  /** Sense the scene's targets with its gNBs - a GPU job. */
  sense: (scene_id: string, opts: SenseOptions = {}) =>
    post<{ ok: boolean; job_id: string }>('/sense', { scene_id, ...opts }),
  sceneSense: (id: string) => get<{ ok: boolean; result: SenseResult | null }>(`/scenes/${id}/sense`),
  senseConfig: (id: string) => get<SenseConfig>(`/scenes/${id}/sense-config`),
  senseRuns: (id: string) => get<{ ok: boolean; runs: SenseRunSummary[] }>(`/scenes/${id}/sense-runs`),
  senseRun: (id: string, run: string) => get<{ ok: boolean; result: SenseResult }>(`/scenes/${id}/sense-runs/${run}`),
  rcs: (cls: string) => get<RcsView>(`/rcs?cls=${encodeURIComponent(cls)}`),
  /** Communication metrics of the scene's UEs (a GPU job: ray tracing, then Sionna SYS and PHY). */
  comm: (scene_id: string, opts: { steps?: number; noise_figure_db?: number; seed?: number; tx_power?: string; azimuth_deg?: Record<string, number> } = {}) =>
    post<{ ok: boolean; job_id: string }>('/comm', { scene_id, ...opts }),
  sceneComm: (id: string) => get<{ ok: boolean; result: CommResult | null }>(`/scenes/${id}/comm`),
  commRuns: (id: string) => get<{ ok: boolean; runs: CommRunSummary[] }>(`/scenes/${id}/comm-runs`),
  commRun: (id: string, run: string) => get<{ ok: boolean; result: CommResult }>(`/scenes/${id}/comm-runs/${run}`),
  /** Where a target would be seen: detection probability per cell for every sensing pair (a GPU job). */
  senseCoverage: (scene_id: string, opts: SenseCoverageOptions = {}) =>
    post<{ ok: boolean; job_id: string }>('/sense-coverage', { scene_id, ...opts }),
  sceneSenseCoverage: (id: string) => get<{ ok: boolean; result: SenseCoverage | null }>(`/scenes/${id}/sense-coverage`),
  /** The sensing run repeated at several scattering coefficients S (a GPU job; modelled waveform). */
  senseSensitivity: (scene_id: string, opts: SenseOptions & { values?: number[] } = {}) =>
    post<{ ok: boolean; job_id: string }>('/sense-sensitivity', { scene_id, ...opts }),
  sceneSenseSensitivity: (id: string) => get<{ ok: boolean; result: SenseSensitivity | null }>(`/scenes/${id}/sense-sensitivity`),

  job: (id: string) => get<Job>(`/jobs/${id}`),
  jobs: () => get<Job[]>('/jobs'),
  cancelJob: (id: string) => post<{ ok: boolean; cancelled: boolean }>(`/jobs/${id}/cancel`),

  /* Endpoints the Builder used to reach with a bare fetch(). A raw fetch carries no
     bearer token, so those writes only worked while the routers accepted anyone. They live
     here now so the token goes with them. */

  /** Scene settings: the operator's name for it, the DU config it runs, overrides. */
  sceneConfig: (id: string) =>
    get<{ ok?: boolean; name?: string; du_config?: string }>(`/scenes/${id}/config`),
  setSceneConfig: (id: string, body: Record<string, unknown>) =>
    post<{ ok: boolean; error?: string }>(`/scenes/${id}/config`, body),

  /** Per-scene Sionna solve parameters. */
  sceneSionna: (id: string) =>
    get<{ ok?: boolean; params?: Record<string, unknown> }>(`/scenes/${id}/sionna`),
  setSceneSionna: (id: string, patch: Record<string, unknown>) =>
    post<{ ok?: boolean; params?: Record<string, unknown>; error?: string }>(`/scenes/${id}/sionna`, patch),

  /** Write this scene its own gNB config, derived from the DU config it uses. */
  setSceneGnbConfig: (id: string, body: Record<string, unknown> = {}) =>
    post<{ ok: boolean; error?: string; path?: string }>(`/scenes/${id}/gnb-config`, body),

  /** Read and write a DU/gNB YAML. The write lands on a file a live radio starts from. */
  duConfigText: (path: string) =>
    get<{ ok: boolean; text?: string; error?: string }>(
      `/du-configs/text?path=${encodeURIComponent(path)}`),
  saveDuConfigText: (path: string, text: string) =>
    post<{ ok: boolean; error?: string; name?: string }>('/du-configs/text', { path, text }),

  duConfigs: () => get<DuConfig[]>('/du-configs'),

  models: () => get<ModelFile[]>('/models'),
  uploadModel: async (file: File): Promise<Result<{ ok: boolean; name: string }>> => {
    const fd = new FormData()
    fd.append('file', file)
    try {
      // No Content-Type header: the browser must set the multipart boundary itself.
      const res = await fetch(`${BASE}/models`, { method: 'POST', body: fd, headers: { ...authHeader() } })
      const body = await res.json()
      if (!res.ok) return { ok: false, error: body?.error ?? `HTTP ${res.status}`, status: res.status }
      return body
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'upload failed' }
    }
  },
  deleteModel: (name: string) => req<{ ok: boolean }>(`/models/${name}`, { method: 'DELETE' }),

}

/**
 * Poll a job to completion, reporting every change.
 *
 * Resolves with the terminal job (done or failed) — callers branch on `state` rather
 * than catching, because a failed pipeline stage is an expected outcome with a message
 * worth showing, not an exception.
 */
export async function pollJob(
  jobId: string,
  onUpdate: (j: Job) => void,
  opts: { intervalMs?: number; signal?: AbortSignal } = {},
): Promise<Job | ApiError> {
  const interval = opts.intervalMs ?? 600
  for (;;) {
    if (opts.signal?.aborted) return { ok: false, error: 'cancelled' }
    const j = await mapApi.job(jobId)
    if (isError(j)) return j
    onUpdate(j)
    // 'cancelled' is a terminal state too (see Job.cancel() on the backend) — missing it
    // here left the caller polling forever after a cancel, with `busy` never clearing.
    if (j.state === 'done' || j.state === 'failed' || j.state === 'cancelled') return j
    await new Promise((r) => setTimeout(r, interval))
  }
}

/** Human-readable dB, tolerating the many places a value may legitimately be absent. */
export function fmtDb(v: number | null | undefined, digits = 1): string {
  return v == null || !isFinite(v) ? '—' : `${v.toFixed(digits)} dB`
}

export function fmtWhen(ts?: number): string {
  if (!ts) return '—'
  const d = new Date(ts * 1000)
  const now = Date.now() / 1000
  const age = now - ts
  if (age < 60) return 'just now'
  if (age < 3600) return `${Math.floor(age / 60)} min ago`
  if (age < 86400) return `${Math.floor(age / 3600)} hr ago`
  return d.toLocaleDateString()
}
