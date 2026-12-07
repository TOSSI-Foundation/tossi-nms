// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

'use client'
/**
 * react-router's hooks as the ported skyline screens use them, on Next's router, with skyline's routes mapped to the
 * NMS pages (TOSSI RAN > Scenes, Scenario builder; ISAC > Simulation, RT simulation).
 */
import { usePathname, useRouter, useSearchParams as useNextSearchParams } from 'next/navigation'
import { useCallback, useMemo } from 'react'

const ROUTES: [RegExp, string][] = [
  [/^\/builder(?=$|[?#])/, '/ran/scenario-builder'],
  [/^\/sensing\/sionna(?=$|[?#])/, '/ran/isac?view=rt'],
  [/^\/sensing\/live(?=$|[?#])/, '/ran/isac?view=sim'],
  [/^\/scenes(?=$|[?#])/, '/ran/scenes'],
]

/** A skyline path ("/builder?scene=x") as the NMS page it is ("/ran/scenario-builder?scene=x"); others unchanged. */
export function nmsPath(to: string): string {
  for (const [re, page] of ROUTES) {
    if (!re.test(to)) continue
    // the page's own query (view=rt), then the caller's (scene=x)
    const q = new URLSearchParams(page.split('?')[1])
    new URLSearchParams(to.split('?')[1]).forEach((v, k) => q.set(k, v))
    const path = page.split('?')[0]
    const s = q.toString()
    return s ? `${path}?${s}` : path
  }
  return to
}

export function useNavigate(): (to: string) => void {
  const router = useRouter()
  return useCallback((to: string) => router.push(nmsPath(to)), [router])
}

type Params = URLSearchParams | Record<string, string>

/** [the query, set it]: as react-router's, on this page (a set replaces the whole query, as there). */
export function useSearchParams(): [URLSearchParams, (next: Params, opts?: { replace?: boolean }) => void] {
  const router = useRouter()
  const pathname = usePathname()
  const raw = useNextSearchParams()
  const params = useMemo(() => new URLSearchParams(raw?.toString() ?? ''), [raw])
  const set = useCallback(
    (next: Params, opts?: { replace?: boolean }) => {
      const q = (next instanceof URLSearchParams ? next : new URLSearchParams(next)).toString()
      const url = q ? `${pathname}?${q}` : pathname
      if (opts?.replace) router.replace(url)
      else router.push(url)
    },
    [router, pathname],
  )
  return [params, set]
}
