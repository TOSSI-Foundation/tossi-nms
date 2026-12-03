// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Auth, in the TOSSI NMS: the browser holds no token of the ISAC simulation service. Its calls carry the NMS sign-in
 * cookie; the NMS (dev gate, Go RAN proxy) checks it and adds the service's token. skyline's password login is gone.
 */

/** The service's routes, as the NMS reaches them (skyline served them at the root of its own origin). */
export const SK = '/api/ran/isac-sim'

/** No token in the browser: the map module's sk-auth message carries none. */
export function getToken(): string | null {
  return null
}

/** No header to add: the NMS cookie goes with every same-origin call. */
export function authHeader(): Record<string, string> {
  return {}
}
