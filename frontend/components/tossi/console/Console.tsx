// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/tossi/Icon";
import { clock, zoneId, zoneOf } from "@/components/tossi/ui";
import { RAN_SAMPLE, SAMPLE } from "@/utils/sample";

// A page's console, on the logo's navy: what the page is about in one line, the numbers an operator watches (large
// enough to read from across a room) and charts of the data behind them. The Overview's mission control is one, and
// every section page opens with its own. Wall mode shows the page full screen, without the sidebar and top bar, for a
// NOC display. Every number comes from data the page already reads: nothing here fetches.

export type ConTone = "ok" | "warn" | "danger" | "attn" | "none";
export type ConCounter = {
  key: string;
  label: string;
  value: number | null;
  /** digits after the point; the count-up keeps them */
  decimals?: number;
  unit?: string;
  /** words in place of the number ("Local", "OK") */
  text?: string;
  of?: number | null;
  tone?: ConTone;
  /** a last-known value: the source has stopped reporting */
  stale?: boolean;
  title?: string;
  href?: string;
};
export type ConPartTone = "ok" | "warn" | "danger" | "info" | "idle" | "teal" | "attn";
/** a share of a whole (ConShare) or one thing in a fleet (ConCells) */
export type ConPart = { key: string; label: string; value: number; tone: ConPartTone; title?: string };

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** a panel shows at most this many numbers: the page lists them most important first */
const MAX_COUNTERS = 4;
const PROBLEM: ConTone[] = ["warn", "danger", "attn"];
/** the first MAX_COUNTERS numbers; a later one that shows a problem takes the place of the last quiet one, so a problem
 *  is never cut off */
function pickCounters(counters: ConCounter[]): ConCounter[] {
  const shown = counters.slice(0, MAX_COUNTERS);
  for (const c of counters.slice(MAX_COUNTERS)) {
    if (!PROBLEM.includes(c.tone ?? "none")) continue;
    for (let i = shown.length - 1; i >= 0; i--) {
      if (!PROBLEM.includes(shown[i].tone ?? "none")) {
        shown[i] = c;
        break;
      }
    }
  }
  return shown;
}
const fmt = (v: number, decimals = 0) =>
  new Intl.NumberFormat("en-GB", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(v);

/** how many of these times fall in each of the last `n` periods of `ms`, oldest first */
export function buckets(times: (string | number | undefined | null)[], n = 24, ms = 3600e3, now = Date.now()) {
  const out = new Array<number>(n).fill(0);
  for (const t of times) {
    if (t == null) continue;
    const at = typeof t === "number" ? t : new Date(t).getTime();
    const k = Math.floor((now - at) / ms);
    if (k >= 0 && k < n) out[n - 1 - k] += 1;
  }
  return out;
}

// a number counts up to its value when the page opens and moves to each new value instead of jumping; off when the
// operator asks for reduced motion
function useCountUp(target: number | null, decimals = 0) {
  const [shown, setShown] = useState<number | null>(null);
  // what is on screen now: a new value counts on from there, not from the last target
  const cur = useRef<number | null>(null);
  useEffect(() => {
    const a = cur.current ?? 0;
    if (target === null || a === target || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cur.current = target;
      setShown(target);
      return;
    }
    const p = 10 ** decimals;
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 700);
      cur.current = Math.round((a + (target - a) * (1 - (1 - k) ** 3)) * p) / p;
      setShown(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, decimals]);
  return shown;
}

// its own one-second timer, so only the clock re-renders every second
function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="t-con__clock" aria-hidden>
      <span className="t-con__time">{now ? clock(now) : " "}</span>
      <span className="t-con__date">{now ? `${now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: zoneId() })} · ${zoneOf(now)}` : " "}</span>
    </span>
  );
}

function Counter({ c }: { c: ConCounter }) {
  const v = useCountUp(c.text ? null : c.value, c.decimals);
  const shown = c.text ?? (v === null ? null : fmt(v, c.decimals));
  const cls = `t-con__count is-${c.tone ?? "none"}${c.stale ? " is-stale" : ""}`;
  const body = (
    <>
      <span className={`t-con__num${c.text ? " is-text" : ""}`}>
        {c.tone === "attn" && !!c.value && <Icon.bell size={22} className="t-con__bell" />}
        {shown ?? "—"}
        {shown !== null && c.unit && <span className="t-con__unit">{c.unit}</span>}
        {shown !== null && c.of != null && <span className="t-con__unit">/{c.of}</span>}
      </span>
      <span className="t-con__label">
        {c.label}
        {c.stale && <span className="t-con__note"> · last known</span>}
      </span>
    </>
  );
  return c.href ? (
    <Link href={c.href} className={cls} title={c.title}>
      {body}
    </Link>
  ) : (
    <div className={cls} title={c.title}>
      {body}
    </div>
  );
}

function Head({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <figcaption className="t-con__chart-head">
      <span className="t-con__chart-title">{title}</span>
      {meta != null && <span className="t-con__legend">{meta}</span>}
    </figcaption>
  );
}

const Axis = ({ marks }: { marks: string[] }) => (
  <div className="t-con__axis" aria-hidden>
    {marks.map((m, i) => (
      <span key={i}>{m}</span>
    ))}
  </div>
);

const hoursAgo = (i: number, n: number) => (n - 1 - i === 0 ? "This hour" : `${n - 1 - i} h ago`);

/** bars per period, oldest on the left (24 hours unless `axis` and `at` say otherwise); with a second series the two
 *  sit side by side in each period */
export function ConBars({
  title,
  a,
  aName,
  b,
  bName,
  axis = ["24 h ago", "12 h", "now"],
  at = hoursAgo,
  per = "/h",
}: {
  title: string;
  a: number[];
  aName: string;
  b?: number[];
  bName?: string;
  axis?: string[];
  /** the name of period i of n, for its tooltip */
  at?: (i: number, n: number) => string;
  per?: string;
}) {
  const H = 64;
  const n = Math.max(1, a.length);
  const cw = 240 / n;
  const max = Math.max(1, ...a, ...(b ?? []));
  const w = b ? (cw - 2.8) / 2 : cw - 2.4;
  const h = (x: number) => (x / max) * (H - 2);
  const text = `${title}: ${sum(a)} ${aName}${b ? `, ${sum(b)} ${bName}` : ""}`;
  return (
    <figure className="t-con__chart">
      <Head
        title={title}
        meta={
          <>
            <span>
              <i className={b ? "is-a" : "is-b"} />
              {sum(a)} {aName}
            </span>
            {b && (
              <span>
                <i className="is-b" />
                {sum(b)} {bName}
              </span>
            )}
            <span className="t-con__max">
              max {max}
              {per}
            </span>
          </>
        }
      />
      <svg viewBox={`0 0 240 ${H}`} preserveAspectRatio="none" role="img" aria-label={text}>
        <line className="is-base" x1="0" x2="240" y1={H - 0.5} y2={H - 0.5} />
        {a.map((x, i) => {
          const y = b ? b[i] : 0;
          return (
            <g key={i}>
              <title>{`${at(i, n)}: ${x} ${aName}${b ? `, ${y} ${bName}` : ""}`}</title>
              <rect className="is-track" x={i * cw} y="0" width={cw} height={H} />
              {x > 0 && <rect className={b ? "is-a" : "is-b"} x={i * cw + 1.2} y={H - h(x)} width={w} height={h(x)} />}
              {b && y > 0 && <rect className="is-b" x={i * cw + 1.2 + w + 0.4} y={H - h(y)} width={w} height={h(y)} />}
            </g>
          );
        })}
      </svg>
      <Axis marks={axis} />
    </figure>
  );
}

/** one or two lines over time, with an optional dashed mark (a target or a limit) */
export function ConLine({
  title,
  series,
  unit = "",
  decimals = 0,
  axis,
  mark,
}: {
  title: string;
  series: { name: string; values: number[] }[];
  unit?: string;
  decimals?: number;
  axis: string[];
  mark?: { value: number; label: string };
}) {
  const H = 64;
  const all = series.flatMap((s) => s.values).concat(mark ? [mark.value] : []);
  const lo0 = all.length ? Math.min(...all) : 0;
  const hi0 = all.length ? Math.max(...all) : 1;
  const pad = (hi0 - lo0) * 0.1 || 1;
  const lo = lo0 - pad;
  const hi = hi0 + pad;
  const y = (v: number) => H - 2 - ((v - lo) / (hi - lo)) * (H - 4);
  const x = (i: number, n: number) => (n < 2 ? 240 : (i / (n - 1)) * 240);
  const pts = (vs: number[]) => vs.map((v, i) => `${x(i, vs.length)},${y(v)}`).join(" ");
  // a zero-length line with round caps: a dot that keeps its shape however the chart is stretched
  const end = (vs: number[]) => `${x(vs.length - 1, vs.length)},${y(vs[vs.length - 1])} ${x(vs.length - 1, vs.length)},${y(vs[vs.length - 1])}`;
  const last = (vs: number[]) => (vs.length ? `${fmt(vs[vs.length - 1], decimals)}${unit}` : "—");
  return (
    <figure className="t-con__chart">
      <Head
        title={title}
        meta={
          <>
            {series.map((s, i) => (
              <span key={s.name}>
                <i className={series.length > 1 && i === 0 ? "is-a" : "is-b"} />
                {s.name} {last(s.values)}
              </span>
            ))}
            {mark && (
              <span className="t-con__max">
                {mark.label} {fmt(mark.value, decimals)}
                {unit}
              </span>
            )}
          </>
        }
      />
      <svg viewBox={`0 0 240 ${H}`} preserveAspectRatio="none" role="img" aria-label={`${title}: ${series.map((s) => `${s.name} ${last(s.values)}`).join(", ")}`}>
        <line className="is-base" x1="0" x2="240" y1={H - 0.5} y2={H - 0.5} />
        {mark && <line className="is-mark" x1="0" x2="240" y1={y(mark.value)} y2={y(mark.value)} />}
        {series.map((s, i) => (
          <g key={s.name} className={series.length > 1 && i === 0 ? "is-a" : "is-b"}>
            {s.values.length > 1 && <polyline points={pts(s.values)} />}
            {s.values.length > 0 && <polyline className="is-dot" points={end(s.values)} />}
          </g>
        ))}
      </svg>
      <Axis marks={axis} />
    </figure>
  );
}

/** a whole split into its parts, as one bar and a key */
export function ConShare({ title, parts, unit = "", note }: { title: string; parts: ConPart[]; unit?: string; note?: ReactNode }) {
  const total = sum(parts.map((p) => p.value));
  const shown = parts.filter((p) => p.value > 0);
  return (
    <figure className="t-con__chart">
      <Head title={title} meta={note ?? <span>{`${fmt(total)}${unit ? ` ${unit}` : ""}`}</span>} />
      <div className="t-con__share" role="img" aria-label={`${title}: ${parts.map((p) => `${p.value} ${p.label}`).join(", ")}`}>
        {total === 0 ? <span className="is-empty" /> : shown.map((p) => <span key={p.key} className={`is-${p.tone}`} style={{ flexGrow: p.value }} title={p.title ?? `${p.label}: ${p.value}`} />)}
      </div>
      <ul className="t-con__keys">
        {parts.map((p) => (
          <li key={p.key} title={p.title}>
            <i className={`is-${p.tone}`} />
            <b>{fmt(p.value)}</b> {p.label}
          </li>
        ))}
      </ul>
    </figure>
  );
}

const GLYPH: Partial<Record<ConPartTone, (p: { size?: number; width?: number }) => JSX.Element>> = { ok: Icon.check, danger: Icon.x, warn: Icon.alert };
/** a tile in one of these states needs attention; the others (ok, info, teal, idle) are shown only as a count */
const PROBLEM_TILE: ConPartTone[] = ["warn", "danger", "attn"];
const MAX_CELLS = 400;

/** every member of a fleet as a tile marked with its state (a tick, a cross, an exclamation mark, hollow for no
 *  reading), named up to 24 tiles and as squares beyond; past 400 the rest are counted, not drawn */
export function ConCells({ title, cells, meta, wide, empty = "None yet" }: { title: string; cells: ConPart[]; meta?: ReactNode; wide?: boolean; empty?: string }) {
  // only the tiles that need attention; the rest are one count (the panel summarises, the page below lists them all)
  const bad = cells.filter((c) => PROBLEM_TILE.includes(c.tone));
  const fine = cells.length - bad.length;
  const named = bad.length <= 24;
  const drawn = bad.slice(0, MAX_CELLS);
  return (
    <figure className={`t-con__chart${wide ? " is-wide" : ""}`}>
      <Head title={title} meta={meta} />
      {cells.length === 0 ? (
        <div className="t-con__none">{empty}</div>
      ) : bad.length === 0 ? (
        <div className="t-con__allok">
          <Icon.check size={13} width={3} /> No problems
        </div>
      ) : (
        <ul className={`t-con__cells${named ? "" : " is-dense"}`}>
          {drawn.map((c) => {
            const G = GLYPH[c.tone];
            return (
              <li key={c.key} className={`is-${c.tone}`} title={c.title ?? c.label}>
                <i aria-hidden>{G && <G size={named ? 11 : 10} width={3} />}</i>
                {named && <span aria-hidden={!!c.title}>{c.label}</span>}
                {(c.title || !named) && <span className="u-off-screen">{c.title ?? c.label}</span>}
              </li>
            );
          })}
          {bad.length > MAX_CELLS && <li className="t-con__more">and {fmt(bad.length - MAX_CELLS)} more</li>}
          {fine > 0 && <li className="t-con__more">+{fmt(fine)} fine</li>}
        </ul>
      )}
    </figure>
  );
}

/** one bar per row against its maximum (CPU, memory, a score) */
export function ConMeters({
  title,
  rows,
  meta,
  wide,
  empty = "None yet",
}: {
  title: string;
  rows: { key: string; label: string; value: number | null; max?: number; unit?: string; decimals?: number; tone?: ConPartTone; title?: string }[];
  meta?: ReactNode;
  /** across the whole console */
  wide?: boolean;
  empty?: string;
}) {
  return (
    <figure className={`t-con__chart${wide ? " is-wide" : ""}`}>
      <Head title={title} meta={meta} />
      {rows.length === 0 ? (
        <div className="t-con__none">{empty}</div>
      ) : (
        <ul className="t-con__meters">
          {rows.map((r) => {
            const k = r.value === null ? 0 : Math.max(0, Math.min(1, r.value / (r.max ?? 100)));
            return (
              <li key={r.key} title={r.title}>
                <span className="t-con__meter-label">{r.label}</span>
                <span className="t-con__meter-value">{r.value === null ? "—" : `${fmt(r.value, r.decimals)}${r.unit ?? ""}`}</span>
                <span className="t-con__meter">
                  <span className={`is-${r.tone ?? "teal"}`} style={{ width: `${k * 100}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </figure>
  );
}

// full screen without the sidebar and top bar; Esc (or the button) leaves it
function WallButton() {
  const [wall, setWall] = useState(false);
  useEffect(() => {
    const sync = () => setWall(!!document.fullscreenElement);
    // a page opened from a wall-mode counter is still full screen
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("t-wall", wall);
    if (!wall) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.fullscreenElement && setWall(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.classList.remove("t-wall");
    };
  }, [wall]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (wall) setWall(false);
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => setWall(true));
    else setWall(true);
  };
  const I = wall ? Icon.shrink : Icon.expand;
  return (
    <button type="button" className="t-con__wall" onClick={toggle} aria-pressed={wall} title={wall ? "Leave wall mode (Esc)" : "Full screen for a NOC display"}>
      <I size={16} />
      {wall ? "Exit wall mode" : "Wall mode"}
    </button>
  );
}

export function Console({
  label,
  title,
  sub,
  side,
  counters,
  children,
  className = "",
  ran = false,
}: {
  label: string;
  /** one line: the state of what the page is about (a heading, or the Overview's verdict) */
  title: ReactNode;
  sub?: ReactNode;
  /** under the clock: how fresh the data is */
  side?: ReactNode;
  counters: ConCounter[];
  /** the charts: ConBars, ConLine, ConShare, ConCells, ConMeters */
  children?: ReactNode;
  className?: string;
  /** a TOSSI RAN page's console: its data is sample only when TOSSI RAN is (a sample build may use a live RAN) */
  ran?: boolean;
}) {
  const shownCounters = pickCounters(counters);
  return (
    <section className={`t-con ${className}`} aria-label={label}>
      <div className="t-con__top">
        <div className="t-con__head">
          {typeof title === "string" ? <h2 className="t-con__title">{title}</h2> : title}
          {sub && <div className="t-con__sub">{sub}</div>}
        </div>
        <div className="t-con__side">
          <Clock />
          {SAMPLE && (!ran || RAN_SAMPLE) && (
            <span className="t-con__sample" title="Sample data, not a live network">
              <Icon.info size={13} />
              Sample data
            </span>
          )}
          {side && <span className="t-con__fresh">{side}</span>}
          <WallButton />
        </div>
      </div>
      {shownCounters.length > 0 && (
        <div className="t-con__counts">
          <div className={`t-con__counts-in is-n${shownCounters.length}`}>
            {shownCounters.map((c) => (
              <Counter key={c.key} c={c} />
            ))}
          </div>
        </div>
      )}
      {/* conditional charts that are all off leave no empty row */}
      {Children.toArray(children).length > 0 && <div className="t-con__charts">{children}</div>}
    </section>
  );
}
