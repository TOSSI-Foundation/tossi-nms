// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { createPortal } from "react-dom";

import { createContext, useContext, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { unansweredError } from "@/utils/agents/hooks";
import { copyText } from "@/utils/copy";
import { GLOSSARY } from "./glossary";
import { AgentsRepair } from "./agents/AgentsRepair";
import { Icon, type IconName } from "./Icon";

export type Tone = "ok" | "warn" | "danger" | "info" | "brand" | "rose" | "idle";
// The panel role a page passes; every panel looks the same, only a failed deploy card ("rose") gets a red edge.
export type Bar = "navy" | "teal" | "sea" | "sky" | "rose" | "steel" | "leaf";

// A state reads by its icon, not by a coloured dot: a tick when fine, a cross
// when broken, an alert when it needs attention, a bolt while at work, a bell
// when it waits for you.
const PILL_ICON: Partial<Record<Tone, (p: { size?: number; width?: number }) => JSX.Element>> = {
  ok: Icon.check,
  danger: Icon.x,
  warn: Icon.info,
  info: Icon.bolt,
  rose: Icon.bell,
};

export function Pill({ tone = "idle", children, dot = true, icon }: { tone?: Tone; children: ReactNode; dot?: boolean; icon?: (p: { size?: number; width?: number }) => JSX.Element }) {
  const I = dot ? icon ?? PILL_ICON[tone] : undefined;
  return (
    <span className={`t-pill t-pill--${tone}`}>
      {I && <I size={13} width={2.6} />}
      {children}
    </span>
  );
}

export function Card({ children, bar = "navy", className = "", style }: { children: ReactNode; bar?: Bar; className?: string; style?: CSSProperties }) {
  return (
    <div className={`t-card t-card--${bar} ${className}`} style={style}>
      {children}
    </div>
  );
}

export function CardHead({ title, meta, actions }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="t-card__head">
      <div className="t-row" style={{ gap: 12, minWidth: 0, flexWrap: "wrap" }}>
        <span className="t-card__title">{title}</span>
        {meta && <span className="t-card__meta">{meta}</span>}
      </div>
      {actions && <div className="t-row">{actions}</div>}
    </div>
  );
}

export function Stat({ icon, label, value, sub, bar = "navy" }: { icon: IconName; label: string; value: ReactNode; sub?: ReactNode; bar?: Bar }) {
  const I = Icon[icon];
  return (
    <Card bar={bar} className="t-stat">
      <span className="t-stat__icon">
        <I size={16} />
      </span>
      <div style={{ minWidth: 0 }}>
        <div className="t-stat__label">{label}</div>
        <div className="t-stat__value">{value}</div>
        {sub && <div className="t-stat__sub">{sub}</div>}
      </div>
    </Card>
  );
}

/** A page's title, kept with the path it belongs to (AppShell shows it in the app bar, H2). */
export type PageTitle = { path: string; title: string };
export const PageTitleContext = createContext<(t: PageTitle) => void>(() => {});

// The page's title is the app bar's (H2: the title sits in the bar, after the menu section); what the page says about
// itself (sub) and its actions stay at its top.
export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  const setTitle = useContext(PageTitleContext);
  const path = usePathname();
  useEffect(() => setTitle({ path, title }), [setTitle, path, title]);
  if (!sub && !actions) return null;
  return (
    <div className="t-pagehead">
      <div className="t-pagehead__sub">{sub}</div>
      {actions && <div className="t-pagehead__actions">{actions}</div>}
    </div>
  );
}

export function Seg<T extends string>({
  options,
  value,
  onChange,
  counts,
  label,
}: {
  options: readonly T[] | { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  counts?: Partial<Record<T, number>>;
  /** what the options choose, for screen readers ("Severity") */
  label?: string;
}) {
  const opts = (options as (T | { value: T; label: string })[]).map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const ref = useRef<HTMLDivElement>(null);
  // as in any tab list: Tab stops once (on the chosen option), the arrow keys, Home and End move between options
  const at = Math.max(0, opts.findIndex((o) => o.value === value));
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: opts.length - 1 };
    if (!(e.key in moves) || !opts.length) return;
    e.preventDefault();
    const i = (moves[e.key] + opts.length) % opts.length;
    onChange(opts[i].value);
    ref.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[i]?.focus();
  };
  return (
    <div className="t-seg" role="tablist" aria-label={label} ref={ref} onKeyDown={onKey}>
      {opts.map((o, i) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} tabIndex={i === at ? 0 : -1} className={`t-seg__opt${o.value === value ? " is-active" : ""}`} onClick={() => onChange(o.value)}>
          {o.label}
          {counts?.[o.value] !== undefined && <span className="t-count">{counts[o.value]}</span>}
        </button>
      ))}
    </div>
  );
}

export function Empty({ icon = "info", title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  const I = Icon[icon];
  return (
    <div className="t-empty">
      <div className="t-empty__icon">
        <I size={20} />
      </div>
      <div className="t-empty__title">{title}</div>
      {children && <div className="t-empty__body">{children}</div>}
      {action && <div className="t-empty__actions">{action}</div>}
    </div>
  );
}

// Shown on agent pages until TOSSI Agents report to this NMS. Not connected (the NMS backend has no link to them and
// answers 503) says where to connect them; any other failure is an outage and says so, never "no … yet".
export function AgentsOffline({ what, bar = "navy" }: { what: string; bar?: Bar }) {
  // read, not observed: the page already observes this query, and a new observer of a failed query would refetch it on
  // mount and put the page back on "Reading" in a loop
  const error = useQueryClient().getQueryState(["agents", "snapshot"])?.error ?? unansweredError(["agents", "snapshot"]);
  const why = error instanceof Error ? error.message : "";
  if (why && !/: 503$/.test(why))
    return (
      <Card bar={bar}>
        <CardHead title="TOSSI Agents not answering" />
        <Empty
          icon="agents"
          title={`No ${what} to show now`}
          action={
            <>
              <AgentsRepair />
              <Link className="t-btn" href="/alarms">
                Go to Alarms
              </Link>
            </>
          }
        >
          {`TOSSI Agents not answering (${why}). This page asks again by itself and comes back when they answer; a short outage needs nothing. Only if it lasts minutes, an admin can reinstall them from here (incidents, settings and learned fixes are kept).`}
        </Empty>
      </Card>
    );
  return (
    <Card bar={bar}>
      <CardHead title="TOSSI Agents not connected" />
      <Empty icon="agents" title={`No ${what} to show`} action={<AgentsRepair />}>
        {`TOSSI Agents are not installed, or this NMS is not linked to them yet.`}
      </Empty>
    </Card>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  head,
  children,
  foot,
  wide,
  tone,
  className,
  lead,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** before the title in the head: a picture of what the window is about */
  lead?: ReactNode;
  head?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  wide?: boolean;
  /** a state ("ok", "warn", "down"): warn and down mark the window's top edge (an agent domain, "core" or "ran", looks like any other window) */
  tone?: string;
  /** on the panel: the root class of the page part whose styles the drawer's content uses */
  className?: string;
}) {
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      // keep Tab inside the window while it is open
      if (e.key !== "Tab" || !panel.current) return;
      const items = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  // focus moves into the window when it opens and back to what opened it when it closes
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, [open]);
  if (!open || typeof document === "undefined") return null;
  // on <body>, so the backdrop covers the sidebar and top bar too
  return createPortal(
    <div className="t-skin">
      <div className="t-drawer-mask" onClick={onClose} />
      <aside className={`t-drawer${tone && ["ok", "warn", "down"].includes(tone) ? ` t-state--${tone}` : ""}${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} tabIndex={-1} style={{ outline: "none", ...(wide ? { width: "min(1080px, 96vw)" } : {}) }}>
        <div className="t-drawer__head">
          {lead}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="t-drawer__title" id={titleId}>{title}</div>
            {head && <div style={{ marginTop: 8 }}>{head}</div>}
          </div>
          <button className="t-btn t-btn--ghost t-btn--sm" onClick={onClose} aria-label="Close">
            <Icon.x size={18} />
          </button>
        </div>
        <div className="t-drawer__body">{children}</div>
        {foot && <div className="t-drawer__foot">{foot}</div>}
      </aside>
    </div>,
    document.body,
  );
}

export type StepState = "done" | "current" | "todo" | "failed";

export function Stepper({ steps }: { steps: { label: string; state: StepState }[] }) {
  return (
    <div className="t-stepper">
      {steps.map((s) => (
        <div key={s.label} className={`t-step is-${s.state}`}>
          <div className="t-step__dot">
            {s.state === "done" && <Icon.check size={14} />}
            {s.state === "current" && <Icon.dot size={16} />}
            {s.state === "failed" && <Icon.x size={13} />}
          </div>
          {s.label}
        </div>
      ))}
    </div>
  );
}

export function CopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    };
    // The NMS may be served over plain http, where navigator.clipboard is missing: copyText's fallback copies there.
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, () => copyText(text) && done());
      return;
    }
    if (copyText(text)) done();
  };
  return (
    <div className="t-code">
      <span style={{ flex: 1, minWidth: 0 }}>{text}</span>
      <button className="t-btn t-btn--ghost t-btn--sm" onClick={copy} title="Copy" style={{ padding: "3px 6px" }}>
        {copied ? <Icon.check size={15} /> : <Icon.copy size={15} />}
      </button>
    </div>
  );
}

export function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="t-kv">
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="t-field">
      <span className="t-field__label">{label}</span>
      {children}
      {hint && <span className="t-field__hint">{hint}</span>}
    </label>
  );
}

export function Toast({ text, onDone }: { text: string | null; onDone: () => void }) {
  // the latest onDone, so a page that re-renders every second (a new function each time) does not restart the timer
  // and keep the toast up for good
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!text) return;
    const t = setTimeout(() => done.current(), 3200);
    return () => clearTimeout(t);
  }, [text]);
  if (!text) return null;
  return (
    <div className="t-toast" role="status">
      <Icon.info size={16} />
      {text}
    </div>
  );
}

/** re-render every `ms` so "… ago" times stay true between data refreshes */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export const ago = (iso: string, now = Date.now()) => {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "—";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return `${s | 0} s ago`;
  if (s < 3600) return `${(s / 60) | 0} min ago`;
  if (s < 86400) return `${(s / 3600) | 0} h ago`;
  return `${(s / 86400) | 0} d ago`;
};

export const dur = (seconds: number) => {
  if (!Number.isFinite(seconds)) return "—";
  // rounded once, so no part reads 60 ("59 min 60 s")
  const t = Math.max(0, Math.round(seconds));
  if (t < 60) return `${t} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ""}`;
  const m = Math.round(t / 60);
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};

/** A 5G or NMS term with its meaning on hover. `t` is the entry in
 *  components/tossi/glossary.ts; the words shown are the children, or the entry's own name. */
export function Term({ t, children }: { t: string; children?: ReactNode }) {
  const g = GLOSSARY[t];
  if (!g) return <>{children ?? t}</>;
  return (
    <abbr className="t-abbr" title={g.name ? `${g.name}. ${g.text}` : g.text}>
      {children ?? t}
    </abbr>
  );
}

// Times read the same everywhere: 24-hour in every browser and locale, in this browser's time zone or in UTC as the
// operator chose in the account menu. A time on its own carries its zone (stampZ); a table names the zone once, in
// its column header (zoneOf), and its rows use clock or stamp.
const TZ_KEY = "tossi-tz";
let utcChoice: boolean | null = null;
/** true when the operator chose UTC */
export function isUtc(): boolean {
  if (typeof window === "undefined") return false;
  if (utcChoice === null) {
    try {
      utcChoice = localStorage.getItem(TZ_KEY) === "utc";
    } catch {
      utcChoice = false;
    }
  }
  return utcChoice;
}
/** keep the operator's choice (the account menu reloads the page so every time on it follows) */
export function setUtc(on: boolean) {
  try {
    localStorage.setItem(TZ_KEY, on ? "utc" : "local");
  } catch {}
  utcChoice = on;
}
/** the IANA zone to format in: "UTC" when the operator chose it, else this browser's own (undefined) */
export const zoneId = () => (isUtc() ? "UTC" : undefined);
const asDate = (t: number | string | Date) => (t instanceof Date ? t : new Date(t));
/** the zone times are shown in: "UTC", or this browser's ("IST", "CET", "GMT+5:30") */
export const zoneOf = (t: number | string | Date = Date.now()) =>
  isUtc() ? "UTC" : new Intl.DateTimeFormat([], { timeZoneName: "short" }).formatToParts(asDate(t)).find((p) => p.type === "timeZoneName")?.value ?? "";
/** 13:40:02, from epoch ms, ISO text or a Date */
export const clock = (t: number | string | Date) => {
  const d = asDate(t);
  return Number.isFinite(d.getTime()) ? d.toLocaleTimeString("en-GB", { hourCycle: "h23", timeZone: zoneId() }) : "—";
};
/** 1 Nov, 13:40:02: in a list whose header names the zone */
export const stamp = (t: number | string | Date) => {
  const d = asDate(t);
  return Number.isFinite(d.getTime()) ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: zoneId() })}, ${clock(d)}` : "—";
};
/** 1 Nov 2026, 13:40:02 IST: a time on its own */
export const stampZ = (t: number | string | Date) => {
  const d = asDate(t);
  return Number.isFinite(d.getTime())
    ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: zoneId() })}, ${clock(d)} ${zoneOf(d)}`
    : "—";
};
