// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A filter list (Alarms, Subscribers): a heading, then one pressed-or-not button per value with its count.
// Styles: .t-alm-facet in styles/_alarms.scss.
export type FacetOpt = { value: string; label: string; n: number };
export function Facet({ title, value, options, onPick }: { title: string; value: string; options: FacetOpt[]; onPick: (v: string) => void }) {
  return (
    <section className="t-alm-facet">
      <h3>{title}</h3>
      <ul>
        {options.map((o) => (
          <li key={o.value}>
            <button
              type="button"
              aria-pressed={value === o.value}
              className={`${value === o.value ? "is-on" : ""}${o.n ? "" : " is-zero"}`}
              onClick={() => onPick(o.value)}
            >
              <span>{o.label}</span>
              <span className="t-alm-facet__n">{o.n}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
