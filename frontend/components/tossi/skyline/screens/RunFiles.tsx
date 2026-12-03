// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * A run's folder on the Runs page: every file the run kept (run.json first), what each is and its size; a log or a
 * small JSON opens in place, any file downloads, and the whole run downloads as one zip. Also the Sense set a
 * Sionna run belongs to (the radar, its communication run and its study, started by one press of Sense).
 */
import { useEffect, useState } from 'react'
import { authHeader, SK } from '../lib/auth'
import { T } from './panelKit'

type FileRow = { name: string; bytes: number; what: string }

const size = (b: number) => (b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : b >= 1024 ? `${(b / 1024).toFixed(0)} kB` : `${b} B`)
const VIEWABLE = /\.(log|json|jsonl)$/

async function saveAs(url: string, name: string) {
  const r = await fetch(url, { headers: authHeader() })
  if (!r.ok) return
  const blob = await r.blob()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

export function RunFiles({ runId }: { runId: string }) {
  const [files, setFiles] = useState<FileRow[] | null>(null)
  const [view, setView] = useState<{ name: string; text: string } | null>(null)
  const [zipping, setZipping] = useState(false)
  useEffect(() => {
    let alive = true
    fetch(`${SK}/api/recordings/${encodeURIComponent(runId)}/files`, { headers: authHeader() })
      .then((r) => r.json()).then((d) => { if (alive) setFiles(d.files || []) }).catch(() => alive && setFiles([]))
    return () => { alive = false }
  }, [runId])

  async function open(f: FileRow) {
    if (view?.name === f.name) { setView(null); return }
    const r = await fetch(`${SK}/api/recordings/${encodeURIComponent(runId)}/file/${encodeURIComponent(f.name)}`, { headers: authHeader() })
    let text = r.ok ? await r.text() : 'could not read this file'
    if (f.name.endsWith('.json')) { try { text = JSON.stringify(JSON.parse(text), null, 1) } catch { /* as it is */ } }
    const lines = text.split('\n')
    setView({ name: f.name, text: lines.length > 3000 ? `… the first ${lines.length - 3000} lines are in the file …\n` + lines.slice(-3000).join('\n') : text })
  }

  const btn: React.CSSProperties = { border: '1px solid #CFDCDF', background: '#fff', color: T.ink, fontWeight: 700, fontSize: 11.5,
                                     padding: '3px 9px', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }
  return (
    <div data-run-files>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 800, color: T.mut, letterSpacing: '.4px' }}>FILES AND LOGS</span>
        <span style={{ fontSize: 11.5, color: T.mut, fontWeight: 600 }}>{files ? `${files.length} files` : '…'}</span>
        <span style={{ flex: 1 }} />
        <button type="button" data-run-zip style={{ ...btn, background: '#0E7C86', color: '#fff', border: 'none', padding: '5px 12px' }} disabled={zipping}
          onClick={async () => { setZipping(true); await saveAs(`${SK}/api/recordings/${encodeURIComponent(runId)}/download`, `run-${runId}.zip`); setZipping(false) }}>
          {zipping ? 'Preparing…' : 'Download the run (.zip)'}</button>
      </div>
      {files && files.length === 0 && <div style={{ fontSize: 12, color: T.mut }}>No files kept for this run.</div>}
      {files && files.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, background: '#fff', border: '1px solid ' + T.bd, borderRadius: 8 }}>
          <tbody>
            {files.map((f) => (
              <tr key={f.name} style={{ borderBottom: '1px solid ' + T.bd }}>
                <td style={{ padding: '5px 9px', fontWeight: 750, fontFamily: "'IBM Plex Mono', monospace", whiteSpace: 'nowrap' }}>{f.name}</td>
                <td style={{ padding: '5px 9px', color: T.mut, fontWeight: 600 }}>{f.what}</td>
                <td style={{ padding: '5px 9px', color: T.mut, fontWeight: 600, whiteSpace: 'nowrap', textAlign: 'right' }}>{size(f.bytes)}</td>
                <td style={{ padding: '5px 9px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {VIEWABLE.test(f.name) && <button type="button" style={{ ...btn, marginRight: 6 }} onClick={() => void open(f)}>{view?.name === f.name ? 'Hide' : 'View'}</button>}
                  <button type="button" style={btn} onClick={() => void saveAs(`${SK}/api/recordings/${encodeURIComponent(runId)}/file/${encodeURIComponent(f.name)}`, `${runId}_${f.name}`)}>Download</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {view && (
        <pre data-run-file-view style={{ margin: '8px 0 0', maxHeight: 420, overflow: 'auto', background: '#0E1A20', color: '#CFE3E8', borderRadius: 8,
                      padding: '10px 12px', fontSize: 11.5, lineHeight: 1.5, fontFamily: "'IBM Plex Mono', monospace", whiteSpace: 'pre-wrap' }}>
          {view.text}
        </pre>
      )}
    </div>
  )
}

const KIND_LABEL: Record<string, string> = { sensing: 'Sensing', comm: 'Communication', study: 'Roughness study', live: 'Live' }

/** The other runs of the same Sense set (one press of Sense: the radar, then communication, then the study). */
export function RunSet({ setId, selfId }: { setId?: string | null; selfId: string }) {
  const [rows, setRows] = useState<any[] | null>(null)
  useEffect(() => {
    if (!setId) return
    let alive = true
    Promise.all(['sensing', 'comm', 'study'].map((k) =>
      fetch(`${SK}/api/recordings?limit=200&kind=${k}`, { headers: authHeader() }).then((r) => r.json()).then((d) => d.runs || []).catch(() => [])))
      .then((all) => { if (alive) setRows(all.flat().filter((r: any) => r.params?.set_id === setId).sort((a: any, b: any) => a.started - b.started)) })
    return () => { alive = false }
  }, [setId])
  if (!setId || !rows || rows.length < 2) return null
  return (
    <div data-run-set style={{ fontSize: 12, fontWeight: 650 }}>
      <span style={{ fontSize: 11, fontWeight: 800, color: T.mut, letterSpacing: '.4px', marginRight: 8 }}>SAME SENSE SET</span>
      {rows.map((r: any) => (
        <span key={r.id} style={{ display: 'inline-block', marginRight: 8, padding: '2px 9px', borderRadius: 999,
                                  background: r.id === selfId ? '#E3F3F5' : '#EEF3F4', color: r.id === selfId ? '#0E7C86' : T.ink }}>
          {KIND_LABEL[r.kind] || r.kind} · {new Date(r.started * 1000).toLocaleTimeString()} · {r.state}{r.id === selfId ? ' (this run)' : ''}
        </span>
      ))}
    </div>
  )
}
