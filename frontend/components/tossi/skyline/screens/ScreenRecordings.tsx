// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs: every sensing, communication, roughness study and live run, from the runs database.
 * The page header the other pages use (title, the kinds as tabs with their counts); a filter bar (scene, antenna,
 * state), the headline numbers over the runs the filter keeps, and the runs grouped by day, 25 at a time.
 * A run opens as its own view - back to the list, the newer and the older run of the same list - and the address
 * says which (?kind=&run=), so a run can be linked to and the browser's back button returns to the list.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from '../lib/router'
import { authHeader, SK } from '../lib/auth'
import { T, Empty } from './panelKit'
import { PageHeader } from '../components/PageHeader'
import { SimRunsTable, RunRecord } from './SimRuns'
import { LiveRunsTable, LiveRunRecord } from './LiveRuns'
import { TileRow, dur, timeOf, actionBtn, type Tile } from './RunViews'

type Kind = 'sensing' | 'comm' | 'study' | 'live'
const KINDS: { key: Kind; label: string; empty: string }[] = [
  { key: 'sensing', label: 'Sensing', empty: 'No sensing runs yet.' },
  { key: 'comm', label: 'Communication', empty: 'No communication runs yet.' },
  { key: 'study', label: 'Roughness study', empty: 'No studies yet.' },
  { key: 'live', label: 'Live', empty: 'No live runs yet.' },
]
const PAGE = 25

type Row = {
  id: string; scene_id?: string; scene_name?: string; started: number; ended?: number; state: string
  params?: Record<string, any>; summary?: Record<string, any>
}

const median = (v: number[]) => { const s = v.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
const n1 = (v: number | null, d = 1, u = '') => (v == null ? '—' : `${v.toFixed(d)}${u}`)
const sceneOf = (r: Row) => r.scene_name || r.scene_id || '—'
const antennaOf = (r: Row) => r.params?.radio?.panel as string | undefined

/** Headline numbers over the runs listed: only what each run kind records. */
function summaryTiles(kind: Kind, runs: Row[]): Tile[] {
  const n = runs.length
  const last = runs[0]
  const failed = runs.filter((r) => r.state !== 'done').length
  const base: Tile[] = [
    { label: 'Runs', value: String(n), sub: failed ? `${failed} not completed` : 'all completed', tone: failed ? 'warn' : undefined },
    { label: 'Latest', value: last ? timeOf(last.started) : '—', sub: last ? `${new Date(last.started * 1000).toLocaleDateString()} · ${sceneOf(last)}` : undefined },
  ]
  const over = `median over ${n} runs`
  if (kind === 'live') {
    const total = runs.reduce((a, r) => a + (Number(r.summary?.duration_s) || 0), 0)
    return [...base,
      { label: 'Recorded', value: dur(total), sub: `${runs.reduce((a, r) => a + (Number(r.summary?.maps) || 0), 0)} maps` },
      { label: 'Found the target', value: n1(median(runs.map((r) => Number(r.summary?.found_pct))), 0, ' %'), sub: over },
      { label: 'Median range error', value: n1(median(runs.map((r) => Number(r.summary?.median_range_error_m))), 1, ' m'), sub: over }]
  }
  if (kind === 'sensing') {
    const det = runs.map((r) => { const s = ((r.summary?.pairs || [])[0] || {}).scores || {}; return s.target_frames ? 100 * (s.target_frames - s.missed) / s.target_frames : NaN })
    const sc = (k: string) => runs.map((r) => Number((((r.summary?.pairs || [])[0] || {}).scores || {})[k]))
    return [...base,
      { label: 'Detected', value: n1(median(det), 0, ' %'), sub: over },
      { label: 'Range error 90%', value: n1(median(sc('range_error_p90_m')), 2, ' m'), sub: over },
      { label: 'Speed error 90%', value: n1(median(sc('velocity_error_p90_mps')), 2, ' m/s'), sub: over },
      { label: 'Runtime', value: dur(median(runs.map((r) => Number(r.summary?.runtime_s)))), sub: over }]
  }
  if (kind === 'comm') {
    const ov = (k: string) => runs.map((r) => Number((r.summary?.overall || {})[k]))
    return [...base,
      { label: 'SINR', value: n1(median(ov('sinr_eff_db_median')), 1, ' dB'), sub: over },
      { label: 'Throughput', value: n1(median(ov('throughput_mbps_mean')), 1, ' Mbit/s'), sub: over },
      { label: 'Runtime', value: dur(median(runs.map((r) => Number(r.summary?.runtime_s)))), sub: over }]
  }
  return [...base, { label: 'Runtime', value: dur(median(runs.map((r) => Number(r.summary?.runtime_s)))), sub: over }]
}

const selStyle: React.CSSProperties = { padding: '7px 30px 7px 11px', borderRadius: 9, border: '1px solid ' + T.bd, background: '#fff', fontFamily: 'inherit',
                                        fontSize: 13, fontWeight: 650, color: T.ink, cursor: 'pointer', minWidth: 0, maxWidth: 260 }

function Filter({ label, value, onChange, options, attr }: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][]; attr: string
}) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 750, color: T.mut }}>
      {label}
      <select data-runs-filter={attr} value={value} onChange={(e) => onChange(e.target.value)} style={selStyle}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )
}

export function ScreenRecordings() {
  const [q, setQ] = useSearchParams()
  const kind = (KINDS.some((k) => k.key === q.get('kind')) ? q.get('kind') : 'sensing') as Kind
  const openId = q.get('run')
  const [runs, setRuns] = useState<Row[]>([])
  const [loaded, setLoaded] = useState(false)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [scene, setScene] = useState('')
  const [antenna, setAntenna] = useState('')
  const [state, setState] = useState('')
  const [shown, setShown] = useState(PAGE)

  const setParams = (k: Kind, run: string | null, replace = false) => {
    const n = new URLSearchParams()
    if (q.get('view')) n.set('view', q.get('view')!)          // the NMS page's own tab (ISAC > Runs) stays
    n.set('kind', k)
    if (run) n.set('run', run)
    setQ(n, { replace })
  }

  const load = useCallback(async () => {
    try {
      const d = await (await fetch(`${SK}/api/recordings?limit=2000&kind=${kind}`, { headers: authHeader() })).json()
      setRuns(d.runs ?? [])
      setCounts(d.counts ?? {})
      setLoaded(true)
    } catch { /* the page shows what it has */ }
  }, [kind])

  useEffect(() => {
    setLoaded(false)
    setRuns([])
    setScene(''); setAntenna(''); setState(''); setShown(PAGE)
    void load()
    const iv = setInterval(load, 5000)
    return () => clearInterval(iv)
  }, [load])
  useEffect(() => { setShown(PAGE) }, [scene, antenna, state])
  useEffect(() => { document.querySelector('[data-runs-scroll]')?.scrollTo({ top: 0 }) }, [openId])

  const scenes = useMemo(() => Array.from(new Set(runs.map(sceneOf))).sort(), [runs])
  const antennas = useMemo(() => Array.from(new Set(runs.map(antennaOf).filter(Boolean) as string[])).sort(), [runs])
  const list = useMemo(() => runs.filter((r) => (!scene || sceneOf(r) === scene) && (!antenna || antennaOf(r) === antenna)
    && (!state || (state === 'done' ? r.state === 'done' : r.state !== 'done'))), [runs, scene, antenna, state])

  const tab = KINDS.find((k) => k.key === kind) || KINDS[0]
  const remove = async (id: string) => {
    if (openId === id) {                          // the run on screen: show the next one of the list, else the list
      const i = list.findIndex((r) => r.id === id)
      const next = list[i + 1] || list[i - 1]
      setParams(kind, next ? next.id : null, true)
    }
    await fetch(`${SK}/api/recordings/${id}`, { headers: authHeader(), method: 'DELETE' }).catch(() => {})
    void load()
  }

  const open = openId ? runs.find((r) => r.id === openId) : null
  const idx = open ? list.findIndex((r) => r.id === open.id) : -1
  const newer = idx > 0 ? list[idx - 1] : null
  const older = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null
  const filtered = !!(scene || antenna || state)

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', color: T.ink }}>
      <PageHeader title="Runs" tabs={KINDS.map((k) => [k.key, `${k.label} · ${counts[k.key] ?? 0}`] as [Kind, string])}
        tab={kind} onTab={(k) => setParams(k, null)} tabAttr="data-runs-kind" />
      <div data-runs-scroll style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: '#F2F6F7' }}>
        <div style={{ padding: '22px 32px 40px', display: 'grid', gap: 18, maxWidth: 1680 }}>
          {openId ? (
            <>
              <div data-run-nav style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" data-run-back style={{ ...actionBtn, fontSize: 13, padding: '7px 14px' }} onClick={() => setParams(kind, null)}>← All runs</button>
                {idx >= 0 && <span style={{ fontSize: 12.5, fontWeight: 700, color: T.mut }}>{idx + 1} of {list.length}{filtered ? ' (filtered)' : ''}</span>}
                <span style={{ flex: 1 }} />
                <button type="button" data-run-newer disabled={!newer} onClick={() => newer && setParams(kind, newer.id, true)}
                  style={{ ...actionBtn, fontSize: 13, padding: '7px 14px', opacity: newer ? 1 : 0.45, cursor: newer ? 'pointer' : 'default' }}>‹ Newer</button>
                <button type="button" data-run-older disabled={!older} onClick={() => older && setParams(kind, older.id, true)}
                  style={{ ...actionBtn, fontSize: 13, padding: '7px 14px', opacity: older ? 1 : 0.45, cursor: older ? 'pointer' : 'default' }}>Older ›</button>
              </div>
              {!open ? (loaded ? <Empty>This run is no longer in the list.</Empty> : <div style={{ color: T.mut, fontSize: 13, fontWeight: 650 }}>Loading…</div>) : (
                <div style={{ background: '#fff', border: '1px solid ' + T.bd, borderRadius: 14, overflow: 'hidden', boxShadow: '0 1px 3px rgba(16,36,48,.05)' }}>
                  {kind === 'live'
                    ? <LiveRunRecord key={open.id} r={open} onDelete={() => void remove(open.id)} />
                    : <RunRecord key={open.id} kind={kind} r={open} onDelete={() => void remove(open.id)} />}
                </div>
              )}
            </>
          ) : (
            <>
              {/* no filter bar (user 2026-11-13) */}
              {list.length > 0 && <TileRow tiles={summaryTiles(kind, list)} min={170} />}
              {runs.length === 0
                ? (loaded ? <Empty>{tab.empty}</Empty> : <div style={{ color: T.mut, fontSize: 13, fontWeight: 650 }}>Loading…</div>)
                : list.length === 0 ? <Empty>No run matches these filters.</Empty>
                : kind === 'live'
                  ? <LiveRunsTable runs={list.slice(0, shown)} onDelete={(id) => void remove(id)} onOpen={(id) => setParams(kind, id)} />
                  : <SimRunsTable kind={kind} runs={list.slice(0, shown)} onDelete={(id) => void remove(id)} onOpen={(id) => setParams(kind, id)} />}
              {list.length > shown && (
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
                  <button type="button" data-runs-more style={{ ...actionBtn, fontSize: 13, padding: '8px 18px' }} onClick={() => setShown((n) => n + PAGE)}>
                    Show {Math.min(PAGE, list.length - shown)} more</button>
                  <button type="button" style={{ ...actionBtn, fontSize: 13, padding: '8px 18px' }} onClick={() => setShown(list.length)}>Show all {list.length}</button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
