// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * panelKit — the vocabulary the Builder's step column speaks, in one place.
 *
 * The Builder grew this: glass over the map, numbered steps that collapse to a summary, a
 * label above every value and a muted hint beneath. Simulation had its own approximation —
 * different greys, different radii, cards where the Builder has steps — and two dialects of
 * one design read as two products. These are the shared words, so a change to the language
 * happens once.
 */
import React, { useState } from 'react'

// --------------------------------------------------------------------------- //
// Presentational pieces
// --------------------------------------------------------------------------- //
/* The design column's palette.
 *
 * Its colours are set inline on dozens of elements, so a theme lives or dies on whether
 * there is one place to change it. White, like the header above it — the column is app
 * chrome, not something floating over the map, and it reads as part of the shell rather
 * than as a panel sitting on top of it. */
/** The frosted card: translucent white, blurred and saturated, over the
 *  PageBackground App.tsx keeps behind every screen, with a highlight along the top edge. */
export const GLASS: React.CSSProperties = {
  background: 'rgba(255,255,255,.62)', backdropFilter: 'blur(18px) saturate(165%)', WebkitBackdropFilter: 'blur(18px) saturate(165%)',
  border: '1px solid rgba(255,255,255,.75)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 1px 2px rgba(16,36,48,.05), 0 8px 26px rgba(16,36,48,.09)',
}

export const T = {
  /* Liquid glass, the same the header and the map's panels use: with the steps collapsed
     the column is mostly empty, and a solid white slab over the map wastes that. */
  /* Opaque enough to read.
   *
   * At .74 falling to .52 the map came through the text: over buildings and over the wash
   * beyond the scene, a scene name and a config path washed out to nothing. Glass is meant
   * to suggest depth, not to charge for legibility — the blur still shows the map moving
   * behind it, and now the words in front of it win. */
  // solid (user 2026-11-05: the page header and the side panels must be the same colour; the glass let the map tint
  // the panels, so their colour moved with what was behind them)
  panel: '#F4F7F7',
  ink: '#0E1A20',
  mut: '#5B6E77',
  dim: '#9AAAB1',
  bd: '#E2E9EA',
  bdBrand: '#C7E6EC',
  fill: '#F3F7F8',
  fillBrand: '#F2FAFB',
  card: 'rgba(255,255,255,.86)',
  brand: '#0D7A8C',
  brandFill: '#0D7A8C',
  warn: '#A56C08',
  bad: '#B3272C',
  badLine: '#F0CFD0',
}

export const S = { xs: 6, sm: 10, md: 14, lg: 18 }

/* A step of the pipeline, open or closed.
 *
 * Every step used to be expanded at once, so the last one looked as urgent as the first
 * and the column was a long scroll. Closed steps keep a one-line summary — enough to know
 * where things stand without opening them. */
export function Section({ n, title, hint, summary, open, onToggle, children }: {
  n: number; title: string; hint?: string; summary?: string
  open: boolean; onToggle: () => void; children: React.ReactNode
}) {
  return (
    <div style={{ borderBottom: '1px solid ' + T.bd, padding: `${S.md}px ${S.lg}px` }}>
      <div onClick={onToggle} title={open ? 'Collapse' : 'Open'}
        style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
                 marginBottom: open ? S.sm : 0 }}>
        <span style={{ flex: '0 0 auto', width: 18, height: 18, borderRadius: '50%',
                       display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                       fontSize: 10.5, fontWeight: 800,
                       background: open ? T.brandFill : T.fill,
                       color: open ? '#fff' : T.mut,
                       border: '1px solid ' + (open ? T.brandFill : T.bd) }}>{n}</span>
        {/* The title takes the row and never wraps: "Sionna model" was breaking onto two
            lines because the summary beside it held a fixed 150px and would not give. When
            the two compete the title has to win - it is what the eye scans for; the summary
            is a recap and can truncate. */}
        <span style={{ flex: '1 1 auto', minWidth: 0, fontSize: 13, fontWeight: 800,
                       letterSpacing: '-.2px', whiteSpace: 'nowrap', overflow: 'hidden',
                       textOverflow: 'ellipsis' }}>{title}</span>
        <span style={{ flex: '0 1 auto', minWidth: 0, fontSize: 11.5, color: T.mut, fontWeight: 700,
                       overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                       textAlign: 'right' }}>{open ? hint : (summary || hint)}</span>
        <Caret open={open} />
      </div>
      {open && children}
    </div>
  )
}

/* Drawn rather than typed: a glyph would depend on the system font having it. */
export function Caret({ open }: { open: boolean }) {
  return (
    <span style={{ flex: '0 0 auto', width: 0, height: 0, marginLeft: 2,
                   borderLeft: '4px solid transparent', borderRight: '4px solid transparent',
                   borderTop: `5px solid ${T.dim}`,
                   transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
                   transition: 'transform .15s ease' }} />
  )
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: S.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: S.xs }}>
        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.7px',
                       textTransform: 'uppercase', color: T.dim }}>{title}</span>
        <span style={{ flex: 1, height: 1, background: T.bd }} />
      </div>
      {children}
    </div>
  )
}

export function FieldLabel({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>{children}</div>
}

/* A heading for a whole capability inside a card, as opposed to FieldLabel which names a
   field. Logs and a map preview are parts of a run; a calibration and a training set are
   things the run produced, and reading at the same weight as a log tab undersold them. The
   subtitle carries what the section is for, so the section body does not have to open with a
   sentence explaining itself. */
export function SectionHead({ title, subtitle, aside }: {
  title: string; subtitle?: string; aside?: React.ReactNode
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap',
                  paddingBottom: 7, marginBottom: 9, borderBottom: '1px solid ' + T.bd }}>
      <span style={{ fontSize: 14, fontWeight: 800, letterSpacing: '-.25px', color: T.ink }}>
        {title}
      </span>
      {subtitle && (
        <span style={{ fontSize: 11.5, color: T.mut, fontWeight: 500, flex: 1, minWidth: 0 }}>
          {subtitle}
        </span>
      )}
      {aside}
    </div>
  )
}

/* ---------------------------------------------------------------------------------------- *
 * The analysis sections share these rather than each inventing its own box.
 *
 * They were not shared to begin with, and it showed: seven corner radii, seventeen hardcoded
 * colours and ten font sizes across four sections that are meant to read as one screen. The
 * radius, the tone colours and the type scale live here now, so a fifth section inherits the
 * look instead of approximating it.
 * ---------------------------------------------------------------------------------------- */

/** The three things a panel can be saying, and what each looks like. */
export type Tone = 'neutral' | 'brand' | 'good' | 'warn' | 'bad'

export const TONES: Record<Tone, { fg: string; bg: string; bd: string }> = {
  neutral: { fg: T.ink, bg: T.fill, bd: T.bd },
  brand: { fg: T.brand, bg: T.fillBrand, bd: T.bdBrand },
  good: { fg: '#0A7A4A', bg: '#E8F6EF', bd: '#BFE3D2' },
  warn: { fg: '#8A5B0B', bg: '#FFF6E5', bd: '#F0DCB4' },
  bad: { fg: T.bad, bg: '#FDECEA', bd: T.badLine },
}

/** A bordered block. One radius, one border, optional accent rail on the left. */
export function Panel({ tone = 'neutral', rail, children, style }: {
  tone?: Tone; rail?: boolean; children: React.ReactNode; style?: React.CSSProperties
}) {
  const t = TONES[tone]
  return (
    <div style={{
      border: '1px solid ' + t.bd,
      borderLeft: rail ? '3px solid ' + t.fg : '1px solid ' + t.bd,
      background: t.bg,
      borderRadius: 10,
      padding: '11px 13px',
      ...style,
    }}>{children}</div>
  )
}

/** The small uppercase label that says what kind of thing a panel is. */
export function Eyebrow({ tone = 'brand', children }: { tone?: Tone; children: React.ReactNode }) {
  return (
    <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.09em',
                  textTransform: 'uppercase', color: TONES[tone].fg, marginBottom: 5 }}>
      {children}
    </div>
  )
}

/** A number that carries the point, with its unit or caption beside it. */
export function Figure({ value, caption, tone = 'brand', size = 26 }: {
  value: React.ReactNode; caption?: React.ReactNode; tone?: Tone; size?: number
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, flexWrap: 'wrap' }}>
      <span className="sk-mono" style={{ fontSize: size, fontWeight: 700, lineHeight: 1.1,
        letterSpacing: '-.4px', color: TONES[tone].fg, fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </span>
      {caption && (
        <span style={{ fontSize: 12.5, color: T.mut, fontWeight: 600 }}>{caption}</span>
      )}
    </div>
  )
}

/** Body copy inside a panel. One size, so explanations do not each pick their own. */
export function Note({ children, style }: {
  children: React.ReactNode; style?: React.CSSProperties
}) {
  return (
    <div style={{ fontSize: 12, color: T.mut, fontWeight: 500, lineHeight: 1.55,
                  marginTop: 5, ...style }}>{children}</div>
  )
}

/** A small pill for a count or a label. Used for chips, tags and legend swatches. */
export function Chip({ tone = 'neutral', children }: { tone?: Tone; children: React.ReactNode }) {
  const t = TONES[tone]
  return (
    <span style={{ border: '1px solid ' + t.bd, background: tone === 'neutral' ? '#fff' : t.bg,
                   color: tone === 'neutral' ? T.ink : t.fg, borderRadius: 8,
                   padding: '3px 9px', fontSize: 11.5, fontWeight: 600,
                   whiteSpace: 'nowrap' }}>{children}</span>
  )
}

/** A row of small controls: the policy picker, the format buttons, the toggles. */
export function Toggle({ active, onClick, children }: {
  active?: boolean; onClick: () => void; children: React.ReactNode
}) {
  return (
    <button onClick={onClick}
      style={{ border: '1px solid ' + (active ? T.bdBrand : T.bd),
               background: active ? T.fillBrand : '#fff',
               color: active ? T.brand : T.mut, borderRadius: 8, padding: '5px 11px',
               fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
      {children}
    </button>
  )
}

/** A scrollable list of rows, framed once so three of them look like three of the same thing. */
export function ListFrame({ children, maxHeight = 300 }: {
  children: React.ReactNode; maxHeight?: number
}) {
  return (
    <div style={{ border: '1px solid ' + T.bd, borderRadius: 10, overflow: 'hidden' }}>
      <div style={{ maxHeight, overflowY: 'auto' }}>{children}</div>
    </div>
  )
}

export function Actions({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: S.xs, flexWrap: 'wrap', marginTop: S.md,
                  paddingTop: S.sm, borderTop: '1px solid ' + T.bd }}>{children}</div>
  )
}

export function Readout({ label, value, mono, tone, sub }: {
  label: string; value: string; mono?: boolean; tone?: 'ok' | 'warn'
  /* A second, quieter value on the same row - for a reading that has two notations, like a
     carrier frequency and the ARFCN that names it. In one weight they read as one odd value. */
  sub?: string
}) {
  const color = tone === 'warn' ? T.warn : tone === 'ok' ? T.brand : T.ink
  return (
    /* gap 10 and a label that may shrink.
     *
     * The label was flex:'0 0 auto' and the value nowrap with no minWidth, so neither side
     * could give: overflow:hidden cannot ellipse a flex child that is never allowed to shrink
     * below its text. In a 190px column a value like "9534 ms - publisher keeping up" pushed
     * the row wider than the panel, and the whole column grew a horizontal scrollbar. */
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
                  gap: 10, padding: '3px 0', minWidth: 0 }}>
      <span style={{ fontSize: 12.5, color: T.mut, fontWeight: 600, flex: '0 1 auto',
                     minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                     whiteSpace: 'nowrap' }}>{label}</span>
      {/* Wraps rather than ellipses. These are readings, and half a number is worse than a
          second line - the row is allowed to grow downward, which the column has room for. */}
      <span className={mono ? 'sk-mono' : undefined}
        title={sub ? `${value} · ${sub}` : value}
        style={{ fontSize: 12.5, fontWeight: 700, color, textAlign: 'right',
                 flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere',
                 fontVariantNumeric: 'tabular-nums' }}>
          {value}
          {sub && <span style={{ color: T.mut, fontWeight: 600, marginLeft: 6 }}>{sub}</span>}
        </span>
    </div>
  )
}

export function SelectField({ label, value, onChange, options, labels }: {
  label: string; value: string; onChange: (v: string) => void; options: string[]; labels?: string[]
}) {
  return (
    <label style={{ flex: 1, minWidth: 0, display: 'block' }}>
      <div style={{ fontSize: 11.5, color: T.mut, fontWeight: 700, marginBottom: 4 }}>{label}</div>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        /* 13px / 600 / T.bd to match NumField, which it shares a row with in the Build
           and Sionna sections - it was 12.5, unweighted, against a hardcoded #E2E9EA that
           happened to equal T.bd but would not follow it if the token changed. */
        style={{ width: '100%', border: '1px solid ' + T.bd, borderRadius: 8, padding: '6px 9px',
                 fontSize: 13, fontWeight: 600, fontFamily: 'inherit', color: T.ink, background: T.card }}>
        {options.map((o, i) => <option key={o + i} value={o}>{labels?.[i] ?? o}</option>)}
      </select>
    </label>
  )
}

export function Hint({ children, tone }: { children: React.ReactNode; tone?: 'warn' }) {
  return (
    <div style={{
      marginTop: 9, fontSize: 11.5, lineHeight: 1.5, fontWeight: 500,
      color: tone === 'warn' ? '#8A5B0B' : T.mut,
      background: tone === 'warn' ? 'rgba(240,168,60,.14)' : 'transparent',
      border: tone === 'warn' ? '1px solid #F3E2C4' : 'none',
      borderRadius: 8, padding: tone === 'warn' ? '7px 9px' : 0,
    }}>{children}</div>
  )
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12.5, color: T.dim, fontWeight: 600, padding: '4px 0' }}>{children}</div>
}

export function Tag({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return (
    <span style={{ background: T.fill, borderRadius: 6, padding: '3px 9px', fontSize: 12, fontWeight: 800, color: muted ? T.mut : T.mut, whiteSpace: 'nowrap' }}>{children}</span>
  )
}

export function Dot({ ok, label, pulse }: { ok: boolean; label: string; pulse?: boolean }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: ok ? T.brand : T.warn, whiteSpace: 'nowrap' }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: ok ? T.brand : T.warn, animation: pulse ? 'pulseDot 1.4s ease-in-out infinite' : undefined }} />
      {label}
    </span>
  )
}

export function Banner({ children, tone, onClose }: { children: React.ReactNode; tone?: 'error'; onClose?: () => void }) {
  const err = tone === 'error'
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 10, padding: '9px 22px', fontSize: 13, flex: '0 0 auto',
      background: err ? 'rgba(255,138,143,.14)' : 'rgba(240,168,60,.14)', color: err ? T.bad : T.warn,
      borderBottom: `1px solid ${err ? '#F6D4D5' : '#F3D9B8'}`,
    }}>
      <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{children}</span>
      {onClose && <span onClick={onClose} style={{ cursor: 'pointer', fontWeight: 700 }}>✕</span>}
    </div>
  )
}

/* One row of a scene's action menu.
 *
 * Here rather than in a screen so every page that lists scenes opens the
 * same menu on the same scenes; two copies would drift. `disabled` is for an action that
 * cannot apply to a scene yet - it stays visible and says why, which is more use than an
 * item that silently does the wrong thing. */
export function MenuItem({ label, hint, onClick, danger, disabled }: {
  label: string; hint?: string; onClick: () => void; danger?: boolean; disabled?: boolean
}) {
  const [hot, setHot] = useState(false)
  return (
    <div
      onClick={disabled ? undefined : onClick}
      onMouseEnter={() => setHot(true)}
      onMouseLeave={() => setHot(false)}
      /* Taller when the row is one line: the hint used to supply the height, and without it
         the original padding leaves a row too tight to comfortably hit. */
      style={{ cursor: disabled ? 'not-allowed' : 'pointer', borderRadius: 8,
               padding: hint ? '7px 11px' : '9px 11px',
               opacity: disabled ? 0.45 : 1,
               background: hot && !disabled ? (danger ? '#FDF2F2' : T.fillBrand) : 'transparent' }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: danger ? T.bad : T.ink }}>{label}</div>
      {/* Only when there is one: a label that explains itself does not need a second line,
          and the padding would otherwise hold a gap where the text used to be. */}
      {hint && <div style={{ fontSize: 11, color: T.mut, fontWeight: 500, marginTop: 1 }}>{hint}</div>}
    </div>
  )
}

/** A numbered group of steps (the Scenario Builder's Design / Configure / Sensing setup, and Sensing's
 *  Run the radar): the same row shape as Section, holding Sections indented under it. */
export function GroupFold({ title, subtitle, n, open, onToggle, children, keepMounted }: {
  title: string; subtitle?: string; n: number; open: boolean
  onToggle: () => void; children: React.ReactNode
  /** Keep the body mounted while closed (hidden): for a body that does work while folded away. */
  keepMounted?: boolean
}) {
  return (
    <div style={{ borderBottom: '1px solid ' + T.bd }}>
      {/* Same shape as the Section row below it: an 18px marker on the left, gap 8, the
          same horizontal padding, and open-ness shown by the marker filling rather than by
          the title changing colour. They were a design apart - count on the right as plain
          text against a numbered circle on the left - which made a group and the sections
          inside it look like two unrelated kinds of row. */}
      <button type="button" onClick={onToggle} aria-expanded={open}
        title={open ? 'Collapse ' + title : 'Open ' + title}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                 padding: `12px ${S.lg}px`, cursor: 'pointer', background: 'none',
                 border: 'none', fontFamily: 'inherit', textAlign: 'left',
                 color: 'inherit' }}>
        <span style={{ flex: '0 0 auto', width: 18, height: 18, borderRadius: '50%',
                       display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                       fontSize: 10.5, fontWeight: 800,
                       background: open ? T.brandFill : T.fill,
                       color: open ? '#fff' : T.mut,
                       border: '1px solid ' + (open ? T.brandFill : T.bd) }}>{n}</span>
        <span style={{ flex: '1 1 auto', minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 11, fontWeight: 800, letterSpacing: '.9px',
                         textTransform: 'uppercase', color: T.ink }}>{title}</span>
          {subtitle && <span style={{ display: 'block', fontSize: 11, color: T.mut, marginTop: 2,
                         whiteSpace: 'nowrap', overflow: 'hidden',
                         textOverflow: 'ellipsis' }}>{subtitle}</span>}
        </span>
        <Caret open={open} />
      </button>
      {/* Indented and ruled, so an open group reads as containing its sections rather than
          as a flat list that happens to follow it.
          10px, not the marker's full 27: Section carries S.lg (18px) of its own horizontal
          padding, and the two stack - at 27 the section content would start 45px into a
          320px column. 10 reads as nesting without eating the width. */}
      {(open || keepMounted) && (
        <div className="sk-group-body" style={{ paddingBottom: 4, marginLeft: 10, display: open ? undefined : 'none',
                      borderLeft: '1px solid ' + T.bd }}>{children}</div>
      )}
    </div>
  )
}
