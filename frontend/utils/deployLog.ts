// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The deploy agent's run log, parsed into numbered steps for the Deploy page (operator 2026-11-27).
export type TermLine = { t: string; text: string; indent: number };
export type TermStep = { n: number; title: string; at: string; end?: string; lines: TermLine[]; result?: "ok" | "kept" | "later" | "bad"; words?: string };

const NOISE = /^(Gathering Facts|show it|show .* registration|remove the script copy)$/i;
const secs = (t: string) => {
  const [h, m, x] = t.split(":").map(Number);
  return h * 3600 + m * 60 + x;
};
export const took = (a: string, b?: string) => {
  if (!b) return "";
  const d = (secs(b) - secs(a) + 86400) % 86400;
  return d < 60 ? `${d} s` : `${Math.floor(d / 60)} min ${d % 60} s`;
};

export function parseRun(lines: string[]) {
  const steps: TermStep[] = [];
  const loose: TermLine[] = [];
  let cur: TermStep | null = null;
  let first = "";
  let last = "";
  let end: "done" | "stopped" | null = null;
  const parsed = lines.map((l) => {
    const m = l.match(/^(\d\d:\d\d:\d\d)\s?(.*)$/);
    const body = m ? m[2] : l;
    return { t: m ? m[1] : "", text: body.trim(), indent: body.length - body.trimStart().length };
  });
  parsed.forEach((l, i) => {
    if (!l.text) return;
    if (l.t) {
      first = first || l.t;
      last = l.t;
    }
    if (/^(done|finished)$/i.test(l.text) && l.indent < 2) return void (end = "done");
    if (/^(stopped|failed)\b/i.test(l.text) && l.indent < 2) return void (end = "stopped");
    if (l.indent <= 3 && /…\s*$/.test(l.text)) {
      cur = { n: steps.length + 1, title: l.text.replace(/\s*…\s*$/, ""), at: l.t, lines: [] };
      steps.push(cur);
      return;
    }
    if (l.indent <= 3) {
      // a step's own end, or a one-line step ("<name>: already in place", "network-config   already as …")
      const close = cur && l.text.startsWith(cur.title);
      const words = close ? l.text.slice(cur!.title.length).replace(/^[:\s]+/, "") : l.text;
      // "not up yet": a core add-on (IMS, MCX) still starting while TossiCore runs: said, never FAILED (live 2026-12-05)
      const result: TermStep["result"] = /^not up yet/i.test(words) ? "later"
        : /fail|error|stopp|cannot|not ready/i.test(words) ? "bad" : /already/i.test(words) ? "kept" : "ok";
      if (close && cur) {
        Object.assign(cur, { end: l.t, result, words });
        cur = null;
      } else {
        const one = l.text.match(/^(.*?)(?::\s+|\s{2,})(already.*|done.*)$/i);
        steps.push({ n: steps.length + 1, title: one ? one[1] : l.text, at: l.t, end: l.t, lines: [], result, words: one ? one[2] : "" });
      }
      return;
    }
    if (NOISE.test(l.text)) return;
    // a loop's title before its items ("its data folder", then "its data folder: /var/lib/…"): only the items
    const next = parsed[i + 1];
    if (next && next.text.startsWith(`${l.text}: `)) return;
    (cur ? cur.lines : loose).push(l);
  });
  return { steps, loose, first, last, end };
}

