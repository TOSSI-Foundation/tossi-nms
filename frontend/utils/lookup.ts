// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// A value an agent sends (a job's action, an alarm's state, a run's status...) looked up in a page's own table. A value
// the table does not know (an agent newer than the page) is shown as itself, never a crash (operator 2026-12-09: the SMO
// Deploy page stopped with "ACTION_TEXT[running.action] is undefined" while a "unms-deploy" job ran).
export function known<T>(table: { readonly [k: string]: T }, key: string | null | undefined, fallback: (key: string) => T): T {
  const k = key == null ? "" : String(key);
  return Object.prototype.hasOwnProperty.call(table, k) ? table[k] : fallback(k);
}

/** "unms-deploy" -> "Unms deploy": a key as words, for a value a page has no label for. */
export const asWords = (key: string): string => {
  const w = String(key ?? "").replace(/[-_]+/g, " ").trim();
  return w ? w[0].toUpperCase() + w.slice(1) : "Unknown";
};
