// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Sensing and communication runs from the runs database: one comparison table (the settings and results a reader
 * compares runs by), and each run's full record on opening it - scenario, targets, antenna and radio parameters,
 * software versions, seed and settings, ground truth, results, files, and any warnings or error.
 */
import { useState } from 'react'
import { useNavigate } from '../lib/router'
import { T } from './panelKit'
import { RunFiles, RunSet } from './RunFiles'
import { RecordShell, SenseCharts, CommCharts, StudyCharts, DetailGrid, DetailCard, Row2, KVRows, SoftwareCard, actionBtn, RunList, PctBar, StatePill, dur, whenCell, sceneCell, type Tile, type ListCol, type ListRow } from './RunViews'

type Row = {
  id: string; scene_id?: string; scene_name?: string; started: number; ended?: number; state: string
  params?: Record<string, any>; summary?: Record<string, any>
}

const f = (v: any, d = 1, u = '') => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v).toFixed(d)}${u}`)
const pct = (v: any) => (v == null ? '—' : `${(100 * Number(v)).toFixed(1)}%`)
const ber = (v: any) => (v == null ? '—' : Number(v) === 0 ? '0' : Number(v) < 1e-3 ? Number(v).toExponential(1) : Number(v).toFixed(4))
const when = (t: number) => new Date(t * 1000).toLocaleString()

export function SimRunsTable({ kind, runs, onDelete, onOpen }: { kind: 'sensing' | 'comm' | 'study'; runs: Row[]; onDelete: (id: string) => void; onOpen?: (id: string) => void }) {
  const R = 'right' as const
  const cols: ListCol[] = kind === 'sensing'
    ? [{ label: 'Started' }, { label: 'Scene' }, { label: 'Antenna' }, { label: 'Detected' }, { label: 'False alarms', align: R },
       { label: 'Range err 90%', align: R }, { label: 'Speed err 90%', align: R }, { label: 'Angle err 90%', align: R }, { label: 'Runtime', align: R }, { label: 'State' }]
    : kind === 'comm'
    ? [{ label: 'Started' }, { label: 'Scene' }, { label: 'UEs', align: R }, { label: 'SINR median', align: R }, { label: 'Throughput mean', align: R },
       { label: 'BLER', align: R }, { label: 'BER decoded', align: R }, { label: 'Runtime', align: R }, { label: 'State' }]
    : [{ label: 'Started' }, { label: 'Scene' }, { label: 'Scattering S' }, { label: 'Detected at each S' }, { label: 'False alarms / frame' }, { label: 'Runtime', align: R }, { label: 'State' }]
  const rows: ListRow[] = runs.map((r) => {
    const sc = ((r.summary?.pairs || [])[0] || {}).scores || {}
    const ov = r.summary?.overall || {}
    const head = [whenCell(r.started), sceneCell(r.scene_name || r.scene_id)]
    const tail = [dur(r.summary?.runtime_s), <StatePill key="s" state={r.state} />]
    const cells = kind === 'sensing'
      ? [...head, r.params?.radio?.panel ?? '—',
         sc.target_frames ? <PctBar v={100 * (sc.target_frames - sc.missed) / sc.target_frames} sub={`${sc.target_frames - sc.missed}/${sc.target_frames}`} /> : '—',
         sc.detections != null ? `${sc.false_alarms} / ${sc.detections}` : '—',
         f(sc.range_error_p90_m, 2, ' m'), f(sc.velocity_error_p90_mps, 2, ' m/s'), f(sc.angle_error_p90_deg, 1, '°'), ...tail]
      : kind === 'comm'
      ? [...head, String((r.summary?.ues || []).length), f(ov.sinr_eff_db_median, 1, ' dB'), f(ov.throughput_mbps_mean, 1, ' Mbit/s'),
         pct(ov.bler_achieved), ber(ov.ber_coded), ...tail]
      : [...head, ...studyCells(r), ...tail]
    return { id: r.id, started: r.started, cells }
  })
  const byId = new Map(runs.map((r) => [r.id, r]))
  return <RunList data-sim-runs={kind} cols={cols} rows={rows} attr={(id) => ({ 'data-sim-run': id })} onOpen={onOpen}
    renderOpen={(id) => { const r = byId.get(id); return r ? <RunRecord kind={kind} r={r} onDelete={() => onDelete(r.id)} /> : null }} />
}

/** A study row: the S values, and per S what the first pair detected and its false alarms per frame. */
function studyCells(r: Row): string[] {
  const rows: any[] = r.summary?.rows || []
  const det = rows.map((x) => { const t = (x.pairs?.[0]?.targets || [])[0]; return t ? `${t.detected}/${t.frames}` : '—' })
  const fa = rows.map((x) => f(x.pairs?.[0]?.false_alarms_per_frame, 2))
  return [rows.map((x) => String(x.scattering)).join(' · ') || (r.params?.values || []).join(' · '), det.join(' · ') || '—', fa.join(' · ') || '—']
}

const KIND_LABEL = { sensing: 'Sensing', comm: 'Communication', study: 'Roughness study' } as const

function tilesFor(kind: 'sensing' | 'comm' | 'study', r: Row): Tile[] {
  const s = r.summary || {}
  const rt: Tile = { label: 'Runtime', value: f(s.runtime_s, 0, ' s') }
  if (kind === 'sensing') {
    const sc = ((s.pairs || [])[0] || {}).scores || {}
    const tf = sc.target_frames, miss = sc.missed
    const det = tf ? (tf - miss) / tf : null
    return [
      { label: 'Detected', value: tf != null ? `${tf - miss}/${tf}` : '—', sub: det != null ? `${(100 * det).toFixed(0)}% of target frames` : undefined,
        tone: det == null ? undefined : det >= 0.8 ? 'good' : det >= 0.5 ? 'warn' : 'bad' },
      { label: 'False alarms', value: sc.detections != null ? String(sc.false_alarms) : '—', sub: sc.detections != null ? `of ${sc.detections} detections` : undefined,
        tone: sc.false_alarms ? 'warn' : undefined },
      { label: 'Range error 90%', value: f(sc.range_error_p90_m, 2, ' m') },
      { label: 'Speed error 90%', value: f(sc.velocity_error_p90_mps, 2, ' m/s') },
      { label: 'Angle error 90%', value: f(sc.angle_error_p90_deg, 1, '°') },
      rt,
    ]
  }
  if (kind === 'comm') {
    const ov = s.overall || {}
    return [
      { label: 'UEs', value: String((s.ues || []).length) },
      { label: 'SINR median', value: f(ov.sinr_eff_db_median, 1, ' dB') },
      { label: 'Throughput mean', value: f(ov.throughput_mbps_mean, 1, ' Mbit/s') },
      { label: 'BLER', value: pct(ov.bler_achieved) },
      { label: 'BER decoded', value: ber(ov.ber_coded) },
      rt,
    ]
  }
  const rows: any[] = s.rows || []
  return [
    { label: 'Scattering values', value: String(rows.length || (r.params?.values || []).length), sub: rows.map((x) => x.scattering).join(' · ') },
    ...(r.params?.scene_scattering != null ? [{ label: 'Scene S', value: String(r.params.scene_scattering) }] : []),
    rt,
  ]
}

export function RunRecord({ kind, r, onDelete }: { kind: 'sensing' | 'comm' | 'study'; r: Row; onDelete: () => void }) {
  const nav = useNavigate()
  const s = r.summary || {}, p = r.params || {}
  const file: string | null = s.files?.result || null
  const stem = file ? (file.split('/').pop() || '').replace(/\.json$/, '') : ''
  const sw = p.software || {}
  const actions = <>
    {r.scene_id && <button type="button" style={actionBtn} onClick={() => nav(`/sensing/sionna?scene=${encodeURIComponent(r.scene_id!)}`
      + (kind === 'sensing' && stem ? `&run=${stem}&tab=charts` : kind === 'comm' ? '&tab=comm' : '&tab=charts'))}>Open in Sionna Simulation</button>}
    <button type="button" style={{ ...actionBtn, color: '#B3272C', borderColor: '#E7B9BB' }} onClick={onDelete}>Remove</button>
  </>
  const charts = kind === 'sensing' ? <SenseCharts runId={r.id} /> : kind === 'comm' ? <CommCharts runId={r.id} /> : <StudyCharts runId={r.id} />
  const details = (
    <DetailGrid>
      <DetailCard title="SCENARIO">
        <Row2 k="scene" v={p.scenario?.scene_name || r.scene_name || '—'} />
        <Row2 k="scene id" v={p.scenario?.scene_id || r.scene_id || '—'} />
        <Row2 k="seed" v={String(p.seed ?? '—')} />
      </DetailCard>
      {kind !== 'study' && <DetailCard title="ANTENNA AND RADIO">
        <KVRows o={{ ...(p.antenna || {}), ...(kind === 'sensing' ? p.radio : { carrier_hz: p.radio?.carrier_hz, bandwidth_hz: p.radio?.bandwidth_hz, prb: p.radio?.prb,
          scs_hz: p.radio?.scs_hz, epre_dbm: p.radio?.epre_dbm, noise_figure_db: p.radio?.noise_figure_db, bler_target: p.radio?.bler_target, mcs_table: p.radio?.mcs_table }) }} />
      </DetailCard>}
      <DetailCard title="SETTINGS"><KVRows o={kind === 'comm' ? p.settings && { ...p.settings, sionna: undefined } : kind === 'study' ? { ...(p.options || {}), values: p.values } : p.options} /></DetailCard>
      {kind === 'sensing' && (p.targets || []).length > 0 && <DetailCard title="TARGETS">
        {(p.targets || []).map((t: any) => <Row2 key={t.id ?? t.name} k={t.name} v={`${t.cls} · ${t.height_m} m · ${t.speed_mps} m/s${t.route ? ` · route ${t.route.length} pts` : ''}`} />)}
      </DetailCard>}
      {kind === 'sensing' && (s.ground_truth || []).length > 0 && <DetailCard title="GROUND TRUTH (START)">
        {(s.ground_truth || []).map((t: any) => <Row2 key={t.id ?? t.name} k={t.name}
          v={`${Array.isArray(t.enu_m) ? t.enu_m.map((v: number) => v.toFixed(0)).join(', ') : '—'} m · ${Array.isArray(t.velocity_mps) ? t.velocity_mps.map((v: number) => v.toFixed(1)).join(', ') : '—'} m/s`} />)}
      </DetailCard>}
      {kind === 'sensing' && (s.pairs || []).map((x: any) => (
        <DetailCard key={x.pair} title={`RESULT · ${String(x.pair).toUpperCase()}`}>
          <Row2 k="mode" v={x.mode} />
          <Row2 k="missed" v={`${x.scores?.missed ?? '—'}/${x.scores?.target_frames ?? '—'}`} />
          <Row2 k="false alarms" v={`${x.scores?.false_alarms ?? '—'}/${x.scores?.detections ?? '—'}`} />
          <Row2 k="range error 90%" v={f(x.scores?.range_error_p90_m, 2, ' m')} />
          <Row2 k="speed error 90%" v={f(x.scores?.velocity_error_p90_mps, 2, ' m/s')} />
          <Row2 k="Doppler error 90%" v={f(x.scores?.doppler_error_p90_hz, 1, ' Hz')} />
          <Row2 k="angle error 90%" v={f(x.scores?.angle_error_p90_deg, 1, '°')} />
          <Row2 k="horizontal / vertical 90%" v={`${f(x.scores?.horizontal_error_p90_m, 1, ' m')} / ${f(x.scores?.vertical_error_p90_m, 1, ' m')}`} />
          <Row2 k="PBR median" v={f(x.scores?.pbr_median_db, 1, ' dB')} />
        </DetailCard>))}
      {kind === 'comm' && (s.ues || []).map((u: any) => (
        <DetailCard key={u.name} title={`UE · ${String(u.name).toUpperCase()}`}>
          <Row2 k="position" v={u.route ? 'route' : 'fixed'} />
          <Row2 k="SINR median" v={f(u.summary?.sinr_eff_db?.median, 1, ' dB')} />
          <Row2 k="throughput mean" v={f(u.summary?.throughput_mbps?.mean, 1, ' Mbit/s')} />
          <Row2 k="BLER" v={pct(u.summary?.bler_achieved)} />
          <Row2 k="BER decoded / raw" v={`${ber(u.summary?.ber_coded)} / ${ber(u.summary?.ber_uncoded)}`} />
          <Row2 k="no path" v={pct(u.summary?.no_path_share)} />
        </DetailCard>))}
      {kind === 'study' && <DetailCard title="EACH SCATTERING COEFFICIENT" wide>
        <table style={{ borderCollapse: 'collapse', fontSize: 12.5, width: '100%' }}>
          <thead><tr>{['S', 'pair', 'target', 'detected', 'false alarms / frame', 'noise floor'].map((h) => <th key={h} style={{ textAlign: 'left', padding: '3px 10px 5px 0', color: T.mut, fontSize: 11.5 }}>{h}</th>)}</tr></thead>
          <tbody>{(s.rows || []).flatMap((x: any) => (x.pairs || []).flatMap((pr: any) => (pr.targets || [{}]).map((t: any, i: number) => (
            <tr key={`${x.scattering}-${pr.pair}-${i}`} style={{ borderTop: '1px solid #EEF3F4' }}><td style={{ padding: '3px 10px 3px 0' }}>{x.scattering}</td><td style={{ padding: '3px 10px 3px 0' }}>{pr.pair}</td>
              <td style={{ padding: '3px 10px 3px 0' }}>{t.target ?? '—'}</td><td style={{ padding: '3px 10px 3px 0' }}>{t.detected != null ? `${t.detected}/${t.frames}` : '—'}</td>
              <td style={{ padding: '3px 10px 3px 0' }}>{f(pr.false_alarms_per_frame, 2)}</td><td>{f(pr.floor_dbm_per_re, 1, ' dBm/RE')}</td></tr>))))}</tbody>
        </table>
      </DetailCard>}
      {(sw.versions || sw.skyline_commit) && <DetailCard title="SIONNA">
        <KVRows o={sw.versions ? { ...sw.versions, skyline_commit: sw.skyline_commit, gpu: sw.gpu } : sw} />
      </DetailCard>}
      <SoftwareCard runId={r.id} />
      {(s.warnings || []).length > 0 && <DetailCard title="WARNINGS">{(s.warnings as string[]).map((w, i) => <div key={i}>{w}</div>)}</DetailCard>}
      {kind === 'comm' && p.assumptions && <DetailCard title="ASSUMPTIONS" wide>{(p.assumptions as string[]).map((a, i) => <div key={i}>{a}</div>)}</DetailCard>}
    </DetailGrid>
  )
  const files = <div style={{ display: 'grid', gap: 12 }}><RunSet setId={p.set_id} selfId={r.id} /><RunFiles runId={r.id} /></div>
  return <RecordShell kindLabel={KIND_LABEL[kind]} r={r} actions={actions} tiles={tilesFor(kind, r)} error={s.error}
                      charts={charts} details={details} files={files} />
}
