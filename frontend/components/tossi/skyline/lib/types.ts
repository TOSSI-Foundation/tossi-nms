/**
 * API types.
 *
 * These mirror the M1 contract shapes described in doc/UI_HANDOVER.md §6.
 * When the real gateway lands, generate these from the JSON schemas
 * (scenario.schema.json / run_manifest.schema.json / the KPI schema) and
 * delete the hand-written versions — the screens read only these types.
 */

export type RouteKey =
  | 'home'
  | 'scenes'
  | 'builder'
  | 'sensing'
  | 'runs'

export type ToneKey = 'ok' | 'neutral' | 'warn' | 'danger' | 'idle'

export type RunState =
  | 'Running'
  | 'Starting'
  | 'Completed'
  | 'Failed'
  | 'Queued'

export interface UeRow {
  id: string
  state: string
  stateColor: string
  cell: string
  sinr: string
  sinrColor: string
  tput: string
  latency: string
  speed: string
  slice: string
  loc: string
}

export interface Run {
  id: string
  // Demo-RAN shape:
  name?: string
  ver?: string
  scenario?: string
  state: string
  color: string
  bg: string
  started: string
  duration?: string
  ues?: string
  cells?: string
  sinr?: string
  tput?: string
  // Present only when the run produced telemetry:
  kTput?: string
  kSinr?: string
  kBler?: string
  kUes?: string
  kSearch?: string
  caption?: string
  axis?: string[]
  rows?: UeRow[]
  // Real Sionna coverage-run shape:
  scene?: string
  city?: string
  area?: string
  coverage_pct?: number | null
  gain_db_min?: number | null
  gain_db_max?: number | null
  has_coverage?: boolean
  built?: boolean
  overlay_url?: string | null
  thumb?: string | null
}

export interface Scene {
  id: string
  name: string
  source: string
  area: string
  buildings: string
  updated: string
  badge: string
  badgeBg: string
  badgeFg: string
  slot: string
  /* Sent by scenes.py and previously undeclared, so the UI could not read them without a
     cast.  is what tells a card whether a preview exists to fetch. */
  built?: boolean
  /* Where the scene was built. The name field is what the operator saved it as; this is
     the place, shown under it so a card says both. */
  city?: string
  coverage?: boolean
  bbox?: { size_m?: [number, number]; [k: string]: unknown }
  nodes?: { gnb: number; ue: number }
}

export interface User {
  name: string
  email: string
  role: string
  color: string
  bg: string
  team: string
  last: string
  runs: string
}

export interface Quota {
  label: string
  used: string
  w: string
  c: string
}

export interface Collections {
  runs: Run[]
  scenes: Scene[]
  users: User[]
  quotas: Quota[]
}

/** A single KPI event on the wire (matches the flat KPI schema). */
export interface KpiEvent {
  run_id: string
  t_ns: number
  entity: 'cell' | 'ue' | 'link' | 'slice' | 'system'
  entity_id: string
  metric: string
  value: number
}
