// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Scenes library — REAL scenes built by the sionna-map pipeline (backend/work).
 *
 * The backend's `scenes` collection already resolves to real built scenes (see
 * backend/app/scenes.py), falling back to the demo collection only when nothing has
 * been built yet — so this screen renders one uniform list rather than reconciling two
 * sources. A card opens a menu: edit the scene in the Scenario Builder (which restores the
 * area, nodes, edits and coverage exactly as they were), open it in Sensing,
 * rename it, or delete it.
 */
import { useEffect, useState } from 'react'
import { useNavigate } from '../lib/router'
import { PageHeader, ImageSlot } from '../components/ui'
import { Icon } from '../components/Icon'
import { useCollection } from '../lib/useData'
import type { Scene } from '../lib/types'
import { mapApi, isError } from '../lib/mapApi'
import { T, MenuItem } from './panelKit'
import { SK, authHeader } from '../lib/auth'

const FILTERS = ['All', 'Scene built', 'Package only']

/* Which scenes a filter shows.
 *
 * Cumulative, not exclusive: these are stages of one pipeline - a package is built, a built
 * scene is solved - so a scene matches every stage it has reached. Filtering on the card's
 * badge instead (a single string, "Coverage ready" winning over "Scene built") meant a solved
 * scene stopped counting as built, and with everything solved "Scene built" read 0.
 *
 * Matched on the row's own `built` / `coverage` facts rather than on the badge, which is a
 * presentation of those facts. */
function matchesFilter(s: Scene, filter: string): boolean {
  if (filter === 'All') return true
  if (filter === 'Scene built') return !!s.built
  if (filter === 'Package only') return !s.built && !s.coverage
  return true
}
// Shared with ScreenTwin: the scene it should reopen on mount.
const LAST_SCENE_KEY = 'skyline.twin.lastScene'

/* A scene's own picture as its card image: the map photographed when the scene was built (or
 * its sensing coverage computed), else an older scene's coverage overlay.
 *
 * Fetched rather than pointed at with <img src>: the endpoint wants the bearer token the
 * rest of the app sends, and an img tag cannot carry a header. The object URL is revoked on
 * unmount so a session spent on this page does not leak one per card. */
function SceneThumb({ id, built }: { id: string; built: boolean }) {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    // every scene asks: the service draws a plan from the package when there is no photograph (an unbuilt draft too)
    let live = true
    let made: string | null = null
    fetch(`${SK}/api/map/scenes/${id}/thumb`, { headers: authHeader() })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!live || !b) return
        made = URL.createObjectURL(b)
        setUrl(made)
      })
      .catch(() => {})
    return () => { live = false; if (made) URL.revokeObjectURL(made) }
  }, [id, built])

  if (!url) return <ImageSlot label={built ? 'No picture yet' : 'Not built'} kind="thumb" />
  return (
    <img src={url} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%',
                                   objectFit: 'cover', display: 'block' }} />
  )
}

export function ScreenScenes() {
  /* The collection loads once in App.tsx and the context has no refresh, so a rename or a
     delete here would leave a stale row on screen. This screen keeps its own copy and patches
     it after the server has already accepted the change. */
  const loaded = useCollection('scenes')
  const [rows, setRows] = useState(loaded)
  useEffect(() => { setRows(loaded) }, [loaded])
  const scenes = rows
  const [filter, setFilter] = useState('All')
  const [query, setQuery] = useState('')
  const nav = useNavigate()

  const shown = scenes.filter((s) => {
    const matchesQuery =
      !query ||
      s.name.toLowerCase().includes(query.toLowerCase()) ||
      s.id.toLowerCase().includes(query.toLowerCase())
    if (!matchesQuery) return false
    return matchesFilter(s, filter)
  })

  // Which card's menu is open, and which scene is one more click from being deleted.
  const [sceneMenu, setSceneMenu] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [menuErr, setMenuErr] = useState<string | null>(null)

  /* Any click outside closes the menu. Registered only while one is open, so the page is not
     carrying a window listener for its whole life. */
  useEffect(() => {
    if (!sceneMenu) return
    const close = () => { setSceneMenu(null); setConfirmDel(null); setRenaming(null) }
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [sceneMenu])

  /* Edit hands the scene over in the URL, not through storage: the Builder restores whatever
     draft it had, and an explicit pick here has to win when the two disagree. */
  function editInBuilder(id: string) {
    nav(`/builder?scene=${encodeURIComponent(id)}`)
  }

  /* Sensing takes the scene in the URL, which wins over the one it remembers. */
  function openInSensing(id: string) {
    nav(`/sensing/sionna?scene=${encodeURIComponent(id)}`)
  }

  /* Rename through the call the Builder's Save makes. The scene id is untouched - a name is
     for reading - so nothing that addresses this scene breaks. */
  async function commitRename(id: string) {
    const name = draftName.trim()
    if (!name) { setRenaming(null); return }
    const r = await mapApi.setSceneConfig(id, { name })
    if (isError(r)) { setMenuErr(r.error || 'Could not rename this scene.'); return }
    setRows((cur) => cur.map((s) => (s.id === id ? { ...s, name } : s)))
    setRenaming(null); setSceneMenu(null); setMenuErr(null)
  }

  async function removeScene(id: string) {
    const r = await mapApi.deleteScene(id)
    if (isError(r)) { setMenuErr(r.error || 'Could not delete this scene.'); return }
    // No tab should be left pointing at a scene that is gone.
    for (const k of [LAST_SCENE_KEY])
      if (localStorage.getItem(k) === id) localStorage.removeItem(k)
    setRows((cur) => cur.filter((s) => s.id !== id))
    setSceneMenu(null); setConfirmDel(null); setMenuErr(null)
  }

  return (
    <div style={{ padding: '28px 34px 34px', color: '#0E1A20' }}>
      <PageHeader title="Scenes" />

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 22 }}>
        {FILTERS.map((f) => {
          const on = f === filter
          const count = scenes.filter((s) => matchesFilter(s, f)).length
          return (
            <span
              key={f}
              onClick={() => setFilter(f)}
              style={{
                background: on ? '#0D7A8C' : '#fff',
                color: on ? '#fff' : '#3B4C54',
                border: on ? 'none' : '1px solid #E2E9EA',
                borderRadius: 999,
                padding: '8px 16px',
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {f} · {count}
            </span>
          )
        })}
        <span
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            background: '#fff',
            border: '1px solid #E2E9EA',
            borderRadius: 10,
            padding: '9px 14px',
            width: 280,
          }}
        >
          <Icon.search size={16} stroke="#8A9BA3" />
          <input
            placeholder="Search scenes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 13.5, width: '100%', fontFamily: 'inherit' }}
          />
        </span>
      </div>

      {shown.length === 0 ? (
        <div
          style={{
            marginTop: 40,
            padding: '60px 40px',
            textAlign: 'center',
            background: '#fff',
            border: '1px solid #E2E9EA',
            borderRadius: 16,
          }}
        >
          <div style={{ fontSize: 20, fontWeight: 800 }}>No scenes yet</div>
          <div style={{ fontSize: 14.5, color: '#5B6E77', marginTop: 8, maxWidth: 480, marginInline: 'auto', lineHeight: 1.55 }}>
            Build a scene in the Scenario Builder (pick an area, place cells and UEs, then Build
            scene). Built scenes appear here automatically.
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 20, marginTop: 20 }}>
          {shown.map((sc) => (
            <div key={sc.id}
              onClick={(e) => {
                e.stopPropagation()   // the outside-click listener would close it again
                setConfirmDel(null); setRenaming(null); setMenuErr(null)
                setSceneMenu((cur) => (cur === sc.id ? null : sc.id))
              }}
              title="What would you like to do with this scene?"
              style={{ background: '#fff', border: '1px solid ' + (sceneMenu === sc.id ? T.bdBrand : '#E2E9EA'), borderRadius: 16, display: 'flex', flexDirection: 'column', cursor: 'pointer', position: 'relative' }}>
              <div style={{ height: 190, position: 'relative', background: '#DDE7EA',
                            borderRadius: '16px 16px 0 0', overflow: 'hidden' }}>
                <SceneThumb id={sc.id} built={!!sc.built} />
                <span style={{ position: 'absolute', top: 12, right: 12, borderRadius: 999, padding: '5px 12px', fontSize: 11.5, fontWeight: 800, background: sc.badgeBg, color: sc.badgeFg }}>
                  {sc.badge}
                </span>
              </div>
              <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 16.5, fontWeight: 800, letterSpacing: '-.2px' }}>{sc.name}</div>
                  {/* The place, then the id. The name above is what the operator called
                      it; on its own that loses where the scene actually is. */}
                  <div style={{ fontSize: 12.5, color: '#7B8D95', marginTop: 4, fontWeight: 600 }}>
                    {sc.city && sc.city !== sc.name ? sc.city : null}
                    {sc.city && sc.city !== sc.name ? ' · ' : null}
                    <span className="sk-mono">{sc.id}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 18, fontSize: 13, color: '#3B4C54', fontWeight: 600 }}>
                  <span>{sc.area}</span>
                  <span>{sc.buildings}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, borderTop: '1px solid #F1F5F6' }}>
                  <span style={{ fontSize: 12.5, color: '#7B8D95', fontWeight: 600 }}>{sc.source}</span>
                  <span style={{ fontSize: 12.5, color: '#9AAAB1', fontWeight: 600 }}>{sc.updated}</span>
                </div>
              </div>

              {sceneMenu === sc.id && (
                /* Stops propagation: without it, a click on any item would also reach the
                   window listener that closes the menu. */
                <div onClick={(e) => e.stopPropagation()}
                  /* Over its own card, not below it. Anchored to the bottom edge, this menu
                     ran ~171px past it while the grid gap is 20px, so it covered the card on
                     the next row whatever its height. Centred here: the card is ~320px tall
                     and the menu ~177px, so it stays inside the card's own footprint. */
                  style={{ position: 'absolute', top: '50%', left: 14, right: 14, zIndex: 30,
                           transform: 'translateY(-50%)',
                           background: '#fff', border: '1px solid ' + T.bd, borderRadius: 12,
                           boxShadow: '0 16px 40px rgba(14,26,32,.22)', padding: 5 }}>

                  {renaming === sc.id ? (
                    <div style={{ padding: '6px 7px' }}>
                      <input
                        autoFocus
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitRename(sc.id)
                          if (e.key === 'Escape') { setRenaming(null); setMenuErr(null) }
                        }}
                        placeholder="Name this scene"
                        maxLength={80}
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: 12.5, fontWeight: 700,
                                 padding: '7px 9px', borderRadius: 8, border: '1px solid ' + T.bdBrand,
                                 color: T.ink, outline: 'none' }} />
                      <div style={{ display: 'flex', gap: 7, marginTop: 7 }}>
                        <button onClick={() => void commitRename(sc.id)} className="sk-btn-primary"
                          style={{ flex: 1, fontSize: 12, padding: '6px 0' }}>Save</button>
                        <button onClick={() => { setRenaming(null); setMenuErr(null) }} className="sk-btn-ghost"
                          style={{ flex: 1, fontSize: 12, padding: '6px 0' }}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <MenuItem label="Edit" onClick={() => editInBuilder(sc.id)} />
                      <MenuItem label="Open in Sensing"
                        hint={sc.built ? undefined : 'this scene has not been built yet'}
                        disabled={!sc.built}
                        onClick={() => openInSensing(sc.id)} />
                      <MenuItem label="Rename"
                        onClick={() => { setDraftName(sc.name ?? ''); setRenaming(sc.id) }} />
                      {confirmDel === sc.id ? (
                        <MenuItem label="Delete permanently" danger
                          onClick={() => void removeScene(sc.id)} />
                      ) : (
                        <MenuItem label="Delete" danger
                          onClick={() => setConfirmDel(sc.id)} />
                      )}
                    </>
                  )}

                  {menuErr && (
                    <div style={{ fontSize: 11.5, color: T.bad, fontWeight: 600, padding: '6px 10px 2px' }}>
                      {menuErr}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
