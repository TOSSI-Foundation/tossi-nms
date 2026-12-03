// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/** The header of a work page (Live Simulation, Sionna Simulation, Scenario Builder).
 *
 *  One row, in the Dashboard's type (user 2026-11-05): the heading and the scene on the left, the tabs and
 *  the status right after them, and the page's actions at the far right. Earlier wording: the page heading on top in the Dashboard's heading style with the scene under it, the status and the page's actions on the right; the tabs on the row below as
 *  underlined labels. A flat side-panel-coloured surface with a hairline under it. */
import type { ReactNode } from 'react'
import { T } from '../screens/panelKit'

const LINE = '#DFE7EA'
const HEAD = '#0B1E26'          // the Dashboard heading's ink
const MUTED = '#5B6E77'         // the Dashboard's secondary text
const TEAL = '#0E7C86'
// The heading's face: Sora, a geometric sans with a technical cut (loaded in index.html); the rest stays in the
// app's Plus Jakarta Sans.
const DISPLAY = "'Sora', 'Plus Jakarta Sans', system-ui, sans-serif"
// hover for the tabs (inline styles have no :hover)
const CSS = `.pg-tab{transition:color .15s} .pg-tab:hover{color:${'#0B1E26'}} .pg-tab[aria-selected="true"]:hover{color:${'#0B1E26'}}`

export type HeaderStatus = { label: string; tone: 'ok' | 'busy' | 'idle' | 'bad' }

export function PageHeader<K extends string>({ title, scene, tabs, tab, onTab, tabAttr, status, right }: {
  /** kept for the callers; not drawn */
  section?: string
  icon?: ReactNode
  title: string
  /** kept for the callers; not drawn (no explanations in the header, user 2026-11-05) */
  kind?: ReactNode
  /** the scene: its name, or a node of the page's own (the Builder's rename chip) */
  scene?: string | ReactNode | null
  tabs?: [K, string][]
  tab?: K
  onTab?: (k: K) => void
  /** the data attribute each tab button carries (the pages' tests find tabs by it) */
  tabAttr?: string
  status?: HeaderStatus | null
  right?: ReactNode
}) {
  const tone = status?.tone ?? 'idle'
  const dot = tone === 'ok' ? '#1E9E63' : tone === 'busy' ? '#C98A1B' : tone === 'bad' ? '#C83A3A' : '#A7B5BB'
  const fg = tone === 'bad' ? '#A33131' : tone === 'busy' ? '#7A5410' : tone === 'ok' ? '#17603F' : MUTED
  const hasTabs = !!(tabs && tab != null && onTab)
  return (
    <div data-page-header style={{ flex: '0 0 auto',
                                   // the side panels' colour: T.panel, one solid value both use, so they always match
                                   background: T.panel,
                                   borderBottom: '1px solid #E2E8EA',
                                   boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 6px 18px rgba(24,52,66,.08)',
                                   padding: '16px 32px', position: 'relative', zIndex: 4 }}>
      <style>{CSS}</style>
      {/* the heading, and on the right the status and the page's actions */}
      {/* wraps on a narrow window (or a zoomed browser): the actions go to a second line, never over the tabs */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 24, rowGap: 10, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontFamily: DISPLAY, fontSize: 27, fontWeight: 650, letterSpacing: '-.7px', color: HEAD, lineHeight: 1.15, whiteSpace: 'nowrap' }}>{title}</h1>
          {scene && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginTop: 6, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '1.1px', textTransform: 'uppercase', color: '#7D8F96' }}>Scene</span>
              {typeof scene === 'string' ? <span style={{ fontSize: 14, fontWeight: 600, color: '#24363E' }}>{scene}</span> : scene}
            </div>
          )}
        </div>
        <div style={{ marginLeft: 'clamp(0px, 4vw, 72px)', display: 'flex', alignItems: 'center', gap: 14, minWidth: 0, alignSelf: 'flex-end' }}>
          {hasTabs && (
            <nav role="tablist" style={{ display: 'flex', gap: 'clamp(16px, 2vw, 28px)', marginRight: 24, flexWrap: 'wrap', rowGap: 6 }}>
              {tabs!.map(([k, label]) => {
                const on = tab === k
                return (
                  <button key={k} role="tab" className="pg-tab" aria-selected={on} {...(tabAttr ? { [tabAttr]: k } : {})} onClick={() => onTab!(k)}
                    style={{ position: 'relative', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
                             padding: '0 0 6px', fontSize: 14.5, fontWeight: on ? 700 : 560, letterSpacing: '.1px', color: on ? HEAD : MUTED }}>
                    {label}
                    {on && <span aria-hidden style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2.5, borderRadius: 2, background: TEAL }} />}
                  </button>
                )
              })}
            </nav>
          )}
          {status && (
            <span data-header-status title={status.label}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 9, paddingBottom: 6, fontSize: 13.5, fontWeight: 600, color: fg, minWidth: 0, maxWidth: 460 }}>
              <span style={{ width: 8, height: 8, borderRadius: 4, background: dot, flex: '0 0 auto', boxShadow: `0 0 0 3px ${dot}26` }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{status.label}</span>
            </span>
          )}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 14, flex: '0 0 auto' }}>{right}</div>
      </div>

    </div>
  )
}
