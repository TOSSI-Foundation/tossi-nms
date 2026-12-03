// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * The Scenes page's list, in the TOSSI NMS: the scenes the ISAC simulation service has built, read from it (skyline
 * loaded every collection once in its App, with demo scenes when none were built; the NMS shows only real ones).
 */
import { useEffect, useState } from 'react'
import { SK } from './auth'
import type { Collections } from './types'

export function useCollection<K extends keyof Collections>(key: K): Collections[K] {
  const [rows, setRows] = useState<Collections[K]>([] as unknown as Collections[K])
  useEffect(() => {
    let live = true
    fetch(`${SK}/api/collection/${String(key)}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => live && setRows((Array.isArray(d) ? d : []) as Collections[K]))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [key])
  return rows
}
