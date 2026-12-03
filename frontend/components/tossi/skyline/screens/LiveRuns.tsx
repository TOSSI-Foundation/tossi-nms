// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Runs > Live: every Live Simulation run, its charts from the recording, what it found and the settings it ran with. */
import { useNavigate } from '../lib/router'
import { T } from './panelKit'
import { RunFiles } from './RunFiles'
import { RecordShell, LiveCharts, Card, DetailGrid, DetailCard, Row2, SoftwareCard, actionBtn, RunList, PctBar, dur, whenCell, sceneCell, type Tile, type ListCol, type ListRow } from './RunViews'

type Row = {
  id: string; scene_id?: string; scene_name?: string; started: number; ended?: number; state: string
  params?: Record<string, any>; summary?: Record<string, any>
}
const fmt = (v: any, d = 1, u = '') => (v == null || !Number.isFinite(+v) ? '—' : `${(+v).toFixed(d)}${u}`)
const when = (t: number) => new Date(t * 1000).toLocaleString()

export function LiveRunsTable({ runs, onDelete, onOpen }: { runs: Row[]; onDelete: (id: string) => void; onOpen?: (id: string) => void }) {
  const R = 'right' as const
  const cols: ListCol[] = [{ label: 'Started' }, { label: 'Scene' }, { label: 'Length', align: R }, { label: 'Maps', align: R }, { label: 'Found the target' },
                           { label: 'Median range error', align: R }, { label: 'Speed in one cell', align: R }]
  const rows: ListRow[] = runs.map((r) => {
    const s = r.summary || {}
    return { id: r.id, started: r.started, cells: [whenCell(r.started), sceneCell(r.scene_name || r.scene_id), dur(s.duration_s), s.maps ?? '—',
      <PctBar key="found" v={s.found_pct} />, fmt(s.median_range_error_m, 1, ' m'), fmt(s.velocity_in_one_cell_pct, 0, ' %')] }
  })
  const byId = new Map(runs.map((r) => [r.id, r]))
  return <RunList cols={cols} rows={rows} attr={(id) => ({ 'data-live-run': id })} onOpen={onOpen}
    renderOpen={(id) => { const r = byId.get(id); return r ? <LiveRunRecord r={r} onDelete={() => onDelete(r.id)} /> : null }} />
}

export function LiveRunRecord({ r, onDelete }: { r: Row; onDelete: () => void }) {
  const nav = useNavigate()
  const s = r.summary || {}
  const p = r.params || {}
  const rx = s.receiver || {}, rd = s.radar || {}, nz = s.noise || {}, lm = s.link_metrics || {}, pg = s.ping || {}
  const fp = s.found_pct
  const tiles: Tile[] = [
    { label: 'Found the target', value: fmt(fp, 0, ' %'), sub: s.range_cell_m ? `within ${fmt(s.range_cell_m, 1, ' m')}` : undefined,
      tone: fp == null ? undefined : fp >= 70 ? 'good' : fp >= 40 ? 'warn' : 'bad' },
    { label: 'Maps', value: String(s.maps ?? '—'), sub: `over ${fmt(s.duration_s, 0, ' s')}` },
    { label: 'Median range error', value: fmt(s.median_range_error_m, 1, ' m') },
    { label: 'Median velocity error', value: fmt(s.median_velocity_error_mps, 2, ' m/s') },
    ...(s.velocity_in_one_cell_pct != null ? [{ label: 'Speed in one cell', value: fmt(s.velocity_in_one_cell_pct, 0, ' %') }] : []),
    ...(s.ping ? [{ label: 'Ping', value: fmt(pg.rtt_ms_avg, 0, ' ms'), sub: `loss ${fmt(pg.loss_pct, 1, ' %')}`, tone: (pg.loss_pct > 5 ? 'warn' : undefined) as Tile['tone'] }] : []),
  ]
  const actions = <>
    {r.scene_id && <button type="button" style={actionBtn} onClick={() => nav(`/sensing/live?scene=${encodeURIComponent(r.scene_id!)}`)}>Open in Live Simulation</button>}
    <button type="button" style={{ ...actionBtn, color: '#B3272C', borderColor: '#E7B9BB' }} onClick={onDelete}>Remove</button>
  </>
  const charts = (
    <div style={{ display: 'grid', gap: 14 }}>
      <LiveCharts runId={r.id} summary={s} />
    </div>
  )
  const bands: any[] = s.found_by_range || []
  const details = (
    <DetailGrid>
      <DetailCard title="WHAT IT FOUND">
        <Row2 k="maps" v={`${s.maps ?? '—'} over ${fmt(s.duration_s, 0, ' s')}`} />
        <Row2 k="found the target" v={fmt(s.found_pct, 1, ' %')} />
        <Row2 k="reported something" v={fmt(s.reported_pct, 1, ' %')} />
        <Row2 k="median range error" v={fmt(s.median_range_error_m, 1, ' m')} />
        <Row2 k="median velocity error" v={fmt(s.median_velocity_error_mps, 2, ' m/s')} />
        {s.found_snr_median_db != null && <Row2 k="SNR when found (median)" v={fmt(s.found_snr_median_db, 1, ' dB')} />}
        {s.detections_per_map != null && <Row2 k="detections per map" v={fmt(s.detections_per_map, 2)} />}
        {s.false_tracks_per_map != null && <Row2 k="false tracks per map" v={fmt(s.false_tracks_per_map, 2)} />}
      </DetailCard>
      {bands.length > 0 && <DetailCard title="FOUND BY TRUE RANGE">
        {bands.map((b) => <Row2 key={b.from_m} k={`${b.from_m}–${b.to_m} m`} v={`${b.found}/${b.maps} · ${fmt(b.found_pct, 0, ' %')}`} />)}
      </DetailCard>}
      <DetailCard title="SETTINGS">
        {Object.entries(p.settings || {}).filter(([k]) => ['isolation_db', 'cpi', 'speed', 'start_s', 'replay', 'unfold', 'csi_type', 'clutter_rank', 'ue_timing_fixed'].includes(k))
          .map(([k, v]) => <Row2 key={k} k={k.replace(/_/g, ' ')} v={String(v)} />)}
        <Row2 k="pair" v={p.scene?.pair ?? '—'} />
        <Row2 k="channel traced" v={p.scene?.channel_traced_at ? new Date(p.scene.channel_traced_at * 1000).toLocaleString() : '—'} />
      </DetailCard>
      {(p.targets || []).length > 0 && <DetailCard title="TARGETS">
        {(p.targets || []).map((t: any) => <Row2 key={t.name} k={t.name} v={`${t.cls} · ${t.speed_mps} m/s${t.route ? ` · route ${t.route_loop ? 'loop' : 'once'}` : ''}`} />)}
      </DetailCard>}
      {(s.receiver || s.radar) && <DetailCard title="RECEIVER AND RADAR">
        <Row2 k="snapshots" v={`${rx.snapshots ?? '—'} · ${fmt(rx.snapshots_per_s, 0, '/s')}`} />
        <Row2 k="lost / resyncs" v={`${rx.lost ?? '—'} / ${rx.resyncs ?? '—'}`} />
        <Row2 k="resource" v={`${rx.csi_type ?? '—'} · PCI ${rx.pci ?? '—'} · ${rx.n_rb ?? '—'} RB · ${rx.scs_khz ?? '—'} kHz`} />
        <Row2 k="carrier" v={rx.dl_freq_hz ? `${(rx.dl_freq_hz / 1e6).toFixed(2)} MHz` : '—'} />
        <Row2 k="CPI" v={`${rd.cpi ?? '—'} · ${fmt(rd.cpi_s, 2, ' s')} · PRF ${fmt(rd.prf_hz, 1, ' Hz')}`} />
        <Row2 k="range cell / unambiguous" v={`${fmt(rd.range_resolution_m, 2, ' m')} / ${fmt(rd.max_range_amb_m, 0, ' m')}`} />
        <Row2 k="speed cell / unambiguous" v={`${fmt(rd.velocity_resolution_mps, 3, ' m/s')} / ±${fmt(rd.v_unamb_mps, 2, ' m/s')}`} />
        <Row2 k="clutter filter rank" v={String(rd.clutter_rank ?? '—')} />
      </DetailCard>}
      {s.noise && <DetailCard title="NOISE ADDED">
        <Row2 k="below the coupling, per CSI value" v={fmt(nz.snr_per_csi_value_db, 1, ' dB')} />
        <Row2 k="per resource element" v={fmt(nz.snr_per_re_db, 1, ' dB')} />
        <Row2 k="noise floor" v={fmt(nz.floor_dbm_per_re, 1, ' dBm/RE')} />
        <Row2 k="noise figure" v={fmt(nz.noise_figure_db, 0, ' dB')} />
      </DetailCard>}
      {(s.link_metrics || s.ping) && <DetailCard title="COMMUNICATION (DU) AND PING">
        {s.link_metrics && <>
          <Row2 k="CQI (median)" v={String(lm.cqi_median ?? '—')} />
          <Row2 k="MCS DL / UL (median)" v={`${lm.dl_mcs_median ?? '—'} / ${lm.ul_mcs_median ?? '—'}`} />
          <Row2 k="throughput DL / UL (mean)" v={`${fmt((lm.dl_throughput_mean_bps ?? NaN) / 1e3, 1, ' kbit/s')} / ${fmt((lm.ul_throughput_mean_bps ?? NaN) / 1e3, 1, ' kbit/s')}`} />
          <Row2 k="block errors DL / UL" v={`${fmt(lm.dl_block_error_pct, 1, ' %')} / ${fmt(lm.ul_block_error_pct, 1, ' %')}`} />
          <Row2 k="PUSCH SNR (median)" v={fmt(lm.pusch_snr_median_db, 1, ' dB')} />
          <Row2 k="DU reports" v={String(lm.reports ?? '—')} />
        </>}
        {s.ping && <Row2 k="ping" v={`${pg.received}/${pg.sent} · avg ${fmt(pg.rtt_ms_avg, 1, ' ms')} · p95 ${fmt(pg.rtt_ms_p95, 1, ' ms')}`} />}
        {rx.ue_ip && <Row2 k="UE" v={rx.ue_ip} />}
      </DetailCard>}
      <SoftwareCard runId={r.id} />
    </DetailGrid>
  )
  return <RecordShell kindLabel="Live" r={r} actions={actions} tiles={tiles} charts={charts} details={details} files={<RunFiles runId={r.id} />} />
}
