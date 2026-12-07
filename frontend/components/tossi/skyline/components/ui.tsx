// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/** Small shared UI primitives used across screens. */
import type { CSSProperties, ReactNode } from 'react'

export function StatusPill({
  label,
  fg,
  bg,
  dot = true,
}: {
  label: string
  fg: string
  bg: string
  dot?: boolean
}) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        borderRadius: 2,
        padding: '3px 9px',
        fontSize: 12,
        fontWeight: 500,
        background: bg,
        color: fg,
      }}
    >
      {dot && (
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: fg }} />
      )}
      {label}
    </span>
  )
}

export function Card({
  children,
  style,
  pad = 22,
}: {
  children: ReactNode
  style?: CSSProperties
  pad?: number | string
}) {
  return (
    <div
      style={{
        background: '#fff',
        border: '1px solid #D9D9D9',
        borderRadius: 3,
        padding: typeof pad === 'number' ? `${pad}px` : pad,
        ...style,
      }}
    >
      {children}
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string
  subtitle?: string
  actions?: ReactNode
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }}>
      <div>
        <div style={{ fontSize: 20, fontWeight: 400, letterSpacing: 0 }}>{title}</div>
        {subtitle && (
          <div style={{ fontSize: 13.5, color: '#5E5E5E', marginTop: 4, fontWeight: 400, maxWidth: 720 }}>
            {subtitle}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 11, alignItems: 'center' }}>{actions}</div>
    </div>
  )
}

/**
 * ImageSlot — placeholder for renders/photos the design references but that the
 * backend does not yet serve (hero photo, 3D twin viewport, scene thumbnails).
 * Renders a labelled dashed panel; swap for a glTF/image when M4/M5 deliver it.
 */
export function ImageSlot({
  label,
  kind = 'render',
  style,
}: {
  label: string
  kind?: 'render' | 'photo' | 'thumb'
  style?: CSSProperties
}) {
  const grad =
    kind === 'photo'
      ? 'linear-gradient(135deg,#cfe0e8,#e7eef1 55%,#dbe8ea)'
      : 'linear-gradient(135deg,#dbe7ea,#eef4f5 60%,#e2edee)'
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: grad,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          color: '#7C9099',
          fontSize: 13,
          fontWeight: 600,
          background: 'rgba(255,255,255,.6)',
          border: '1px dashed #B9CDce',
          borderRadius: 10,
          padding: '9px 16px',
          maxWidth: '80%',
          textAlign: 'center',
        }}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#8AA0A8" strokeWidth="1.7">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M3 16l5-4 4 3 4-5 5 4" />
          <circle cx="8.5" cy="9" r="1.6" />
        </svg>
        {label}
      </div>
    </div>
  )
}

export function SegTabs({
  options,
  active,
  onChange,
}: {
  options: string[]
  active: string
  onChange?: (v: string) => void
}) {
  return (
    <div
      style={{
        display: 'flex',
        background: 'none',
        border: 0,
        borderRadius: 0,
        padding: 0,
      }}
    >
      {options.map((o) => {
        const on = o === active
        return (
          <button
            key={o}
            onClick={() => onChange?.(o)}
            style={{
              padding: '5px 13px',
              fontSize: 13,
              fontWeight: on ? 500 : 400,
              color: on ? '#fff' : '#1A1A1A',
              background: on ? '#3D3D3D' : '#fff',
              borderRadius: 0,
              border: `1px solid ${on ? '#3D3D3D' : '#8C8C8C'}`,
              marginLeft: -1,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            {o}
          </button>
        )
      })}
    </div>
  )
}

export function EmptyOr({
  when,
  fallback,
  children,
}: {
  when: boolean
  fallback: ReactNode
  children: ReactNode
}) {
  return <>{when ? fallback : children}</>
}
