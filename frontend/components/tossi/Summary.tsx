// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The summary card that opens every TOSSI Core page (and Subscribers): the answer in one sentence, a line or two of
// detail, where the facts are read from, and the counts under it. Counts filter the list below when `onPick` is given,
// link to another page with `href`, and are plain figures otherwise. Built on the Alarms page's parts (_alarms.scss).
import Link from "next/link";
import type { ReactNode } from "react";

export type Tally = { k: string; label: string; n: number | null; means?: ReactNode; tone?: "ok" | "warn" | "danger"; href?: string; title?: string; text?: string;
  /** after the figure, smaller ("Mbit/s"); `fig` sets the figure in place of `n` ("62.8") */
  unit?: string; fig?: string };

export function Summary({ id, title, lines = [], source, tallies, value, onPick, label, children }: {
  id: string;
  title: ReactNode;
  lines?: ReactNode[];
  source?: ReactNode;
  tallies?: Tally[];
  value?: string;
  onPick?: (k: string) => void;
  label?: string;
  /** under the counts: a share bar (the RAN pages' UEs by CQI) */
  children?: ReactNode;
}) {
  const shown = lines.filter(Boolean);
  return (
    <section className="t-alm-status is-steel" aria-labelledby={id}>
      <div className="t-alm-status__top">
        <div className="t-alm-status__say">
          <h2 id={id}>{title}</h2>
          {shown.length > 0 && (
            <p>
              {shown.map((l, i) => (
                <span key={i}>{l}</span>
              ))}
            </p>
          )}
        </div>
        {source && <p className="t-sub-source">{source}</p>}
      </div>
      {tallies && tallies.length > 0 && (
        <div className="t-alm-tallies t-core-tallies" style={{ gridTemplateColumns: `repeat(${tallies.length}, minmax(0, 1fr))` }} role={onPick ? "group" : undefined} aria-label={label}>
          {tallies.map((t) => {
            const cls = `t-alm-tally${t.text ? " is-text" : ""}${t.tone ? ` is-tone-${t.tone}` : ""}${!t.n && !t.text ? " is-zero" : ""}${onPick && value === t.k ? " is-on" : ""}`;
            const body = (
              <>
                <span className="t-alm-tally__k">{t.label}</span>
                <b>
                  {t.text ?? t.fig ?? t.n ?? "—"}
                  {t.unit && !t.text && (t.fig ?? t.n) != null && <small className="t-alm-tally__u">{` ${t.unit}`}</small>}
                </b>
                {t.means && <span className="t-alm-tally__m">{t.means}</span>}
              </>
            );
            if (onPick)
              return (
                <button key={t.k} type="button" className={cls} aria-pressed={value === t.k} disabled={t.n === null} title={t.title} onClick={() => onPick(t.k)}>
                  {body}
                </button>
              );
            if (t.href)
              return (
                <Link key={t.k} href={t.href} className={`${cls} is-link`} title={t.title}>
                  {body}
                </Link>
              );
            return (
              <div key={t.k} className={`${cls} is-static`} title={t.title}>
                {body}
              </div>
            );
          })}
        </div>
      )}
      {children && <div className="t-sum-more">{children}</div>}
    </section>
  );
}

/** a state as a dot and a word: Running, Answers, Not answering */
export function State({ tone, children, title }: { tone: "ok" | "warn" | "danger" | "idle"; children: ReactNode; title?: string }) {
  return (
    <span className={`t-state is-${tone}`} title={title}>
      <i aria-hidden />
      {children}
    </span>
  );
}
