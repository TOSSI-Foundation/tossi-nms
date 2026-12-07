// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

'use client'
/** What is running, on every NMS page (skyline's running bar, user 2026-11-17): one slim row per run of the ISAC
 *  simulation service - its jobs (build, trace, coverage, sensing coverage, sensing, the scattering study,
 *  communication, a channel export), the Live Simulation run and AI studio's simulation run - with its scene,
 *  progress, elapsed time, View log and Cancel. A click on the row opens the page the run belongs to, following it.
 *  Polls every 3 s while something runs, every 15 s otherwise, every 60 s while the service is not connected. */
import { useEffect, useMemo, useState } from 'react'
import { SK } from './lib/auth'
import { mapApi, isError, type Job } from './lib/mapApi'
import { useNavigate } from './lib/router'

type Item = {
  key: string
  title: string
  scene: string | null
  message: string
  started: number          // epoch s
  pct: number | null
  go: string               // the page it runs on, following it (skyline paths: lib/router maps them to the NMS)
  logs: string             // that page, on its log
  stop: () => Promise<unknown>
  jobId?: string
  live?: boolean
}

const ACTIVE = new Set(['queued', 'running'])
const RUNNING = new Set(['starting', 'running', 'stopping'])
const TEAL = '#0E7C86'
const KIND_TITLE: Record<string, string> = {
  build: 'Building the scene', trace: 'Ray tracing', coverage: 'Coverage map', 'sense-coverage': 'Sensing coverage',
  sense: 'Sensing', comm: 'Communication', 'channel-export': 'Keeping the channel',
}

const q = (o: Record<string, string | null | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString()
  return s ? `?${s}` : ''
}

/** Where a job runs, following it (job=), and that page on its log. */
function pages(j: Job): { go: string; logs: string } {
  const scene = j.scene_id
  if (j.kind === 'sense' || j.kind === 'comm') {
    const tab = j.kind === 'comm' ? 'comm' : null
    return { go: `/sensing/sionna${q({ scene, job: j.job_id, tab })}`, logs: `/sensing/sionna${q({ scene, job: j.job_id, tab: 'logs' })}` }
  }
  if (j.kind === 'channel-export') return { go: '/ran/ai-studio?view=sim', logs: '/ran/ai-studio?view=sim' }
  return { go: `/builder${q({ scene, job: j.job_id })}`, logs: `/builder${q({ scene, job: j.job_id })}` }
}

/** A job message in short, as the Sionna page's Highlights show it. */
function short(m: string): string {
  const f = /^frame (\d+)\/(\d+)[^:]*:\s*(\d+) detections?,\s*(\d+)\/(\d+) targets?,\s*(\d+) false alarms?/i.exec(m)
  if (f) return `Frame ${f[1]}/${f[2]} · ${f[4]}/${f[5]} target${f[5] === '1' ? '' : 's'} · ${f[6]} false alarm${f[6] === '1' ? '' : 's'}`
  const s = m.split(/\s[(;]|;\s/)[0].trim()
  return s.length > 90 ? s.slice(0, 88).trimEnd() + '…' : s
}

const mmss = (s: number) => {
  const t = Math.max(0, Math.round(s))
  return t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
    : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

async function getJson(path: string): Promise<any | null> {
  try {
    const r = await fetch(`${SK}${path}`)
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}
const postJson = (path: string) => fetch(`${SK}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })

export function RunningBar() {
  const nav = useNavigate()
  const [jobs, setJobs] = useState<(Job & { created?: number })[]>([])
  const [live, setLive] = useState<any>(null)
  const [ai, setAi] = useState<any>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [now, setNow] = useState(Date.now() / 1000)
  const [stopping, setStopping] = useState<Record<string, boolean>>({})

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      const j = await mapApi.jobs()
      const off = isError(j) && (j.status === 503 || j.status === 502 || j.status === 401)
      const act = !isError(j) && Array.isArray(j) ? j.filter((x) => ACTIVE.has(x.state)) : []
      const [l, a] = off ? [null, null] : await Promise.all([getJson('/api/isac/live/status'), getJson('/api/ai/sim/status')])
      if (!alive) return
      setJobs(act); setLive(l); setAi(a); setNow(Date.now() / 1000)
      const busy = act.length > 0 || RUNNING.has(l?.state) || RUNNING.has(a?.state)
      timer = setTimeout(() => void tick(), off ? 60000 : busy ? 3000 : 15000)
    }
    void tick()
    const c = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => { alive = false; clearTimeout(timer); clearInterval(c) }
  }, [])

  // scene names, once (and again when an unknown scene shows up)
  const sceneIds = [...jobs.map((j) => j.scene_id), live?.scene?.scene_id, ai?.scene_id].filter(Boolean) as string[]
  const needNames = sceneIds.some((s) => !names[s])
  useEffect(() => {
    if (!needNames) return
    void mapApi.scenes().then((r) => {
      if (!isError(r)) setNames(Object.fromEntries(r.map((s: any) => [s.scene_id, s.name || s.city || s.scene_id])))
    })
  }, [needNames])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = jobs.map((j) => ({
      key: j.job_id, jobId: j.job_id,
      title: `Running ${j.label || KIND_TITLE[j.kind] || j.kind}`,
      scene: j.scene_id ? (names[j.scene_id] ?? null) : null,
      message: j.state === 'queued' ? 'waiting for the GPU' : short(j.message || ''),
      started: j.created ?? now - (j.elapsed_s || 0),
      pct: typeof j.pct === 'number' ? j.pct : null,
      ...pages(j),
      stop: () => mapApi.cancelJob(j.job_id),
    }))
    if (RUNNING.has(live?.state)) {
      const sc = live.scene || {}
      const last = (live.steps || [])[(live.steps?.length ?? 0) - 1]
      const st = live.state
      out.unshift({
        key: 'live', live: true,
        title: st === 'stopping' ? 'Stopping the live simulation' : st === 'starting' ? 'Starting the live simulation' : 'Live simulation',
        scene: sc.scene_name || names[sc.scene_id] || null,
        message: st === 'running' ? (live.link?.rate ? `${Math.round(live.link.rate)} snapshots/s` : 'running') : short(last?.msg || ''),
        started: live.started_at || last?.t || now, pct: null,
        go: `/sensing/live${q({ scene: sc.scene_id })}`, logs: `/sensing/live${q({ scene: sc.scene_id, tab: 'logs' })}`,
        stop: () => postJson('/api/isac/live/stop'),
      })
    }
    if (RUNNING.has(ai?.state)) {
      const last = (ai.steps || [])[(ai.steps?.length ?? 0) - 1]
      out.unshift({
        key: 'ai', live: true,
        title: ai.state === 'stopping' ? 'Stopping the AI-RAN simulation' : `AI-RAN simulation${ai.stack ? ` (${ai.stack})` : ''}`,
        scene: names[ai.scene_id] ?? null,
        message: short(last?.msg || (ai.rows ? `${ai.rows} rows recorded` : ai.state)),
        started: ai.started || now, pct: null, go: '/ran/ai-studio?view=sim', logs: '/ran/ai-studio?view=sim',
        stop: () => postJson('/api/ai/sim/stop'),
      })
    }
    return out
  }, [jobs, live, ai, names, now])

  // View log: that run's page on its log; a page already open hears the event and switches to it
  function openLogs(it: Item) {
    nav(it.logs)
    setTimeout(() => window.dispatchEvent(new CustomEvent('sk-open-logs', { detail: { jobId: it.jobId, live: it.live } })), 300)
  }

  async function cancel(it: Item) {
    setStopping((s) => ({ ...s, [it.key]: true }))
    try {
      await it.stop()
    } finally {
      setTimeout(() => setStopping((s) => { const n = { ...s }; delete n[it.key]; return n }), 4000)
    }
  }

  if (!items.length) return null
  return (
    <div data-running-bar style={{ position: 'relative', zIndex: 6, margin: '0 0 12px', borderRadius: 10, overflow: 'hidden', border: '1px solid #DCE6E8' }}>
      {items.map((it, i) => (
        <div key={it.key} data-running-item role="button" tabIndex={0} title="Open this run"
          onClick={() => nav(it.go)} onKeyDown={(e) => { if (e.key === 'Enter') nav(it.go) }}
          style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', cursor: 'pointer', flexWrap: 'wrap',
                   background: '#EEF4F5', borderTop: i ? '1px solid #DCE6E8' : undefined, fontSize: 13, color: '#14232B' }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: TEAL, flex: '0 0 auto', animation: 'pulseDot 1.4s ease-in-out infinite' }} />
          <span style={{ fontWeight: 750, whiteSpace: 'nowrap' }}>{it.title}{it.scene ? <span style={{ fontWeight: 600, color: '#3B4C54' }}> · {it.scene}</span> : null}</span>
          <span style={{ color: '#66787F', fontWeight: 550, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 160px' }}>{it.message}</span>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 650, color: '#3B4C54', whiteSpace: 'nowrap' }}>
            {it.pct != null ? `${Math.round(it.pct)}% · ` : ''}{mmss(now - it.started)}</span>
          <button type="button" onClick={(e) => { e.stopPropagation(); openLogs(it) }}
            style={{ border: '1px solid #CFDCDF', background: '#fff', color: '#14232B', fontWeight: 700, fontSize: 12, padding: '4px 11px',
                     borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>View log</button>
          <button type="button" data-running-cancel disabled={!!stopping[it.key]} onClick={(e) => { e.stopPropagation(); void cancel(it) }}
            style={{ border: '1px solid #E7B9BB', background: '#FFF6F6', color: '#B3272C', fontWeight: 750, fontSize: 12, padding: '4px 11px',
                     borderRadius: 7, cursor: stopping[it.key] ? 'default' : 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', opacity: stopping[it.key] ? 0.6 : 1 }}>
            {stopping[it.key] ? 'Cancelling…' : 'Cancel'}</button>
          {it.pct != null && (
            <span aria-hidden style={{ position: 'absolute', left: 0, bottom: 0, height: 2, width: `${Math.min(100, Math.max(0, it.pct))}%`, background: TEAL }} />
          )}
        </div>
      ))}
    </div>
  )
}
