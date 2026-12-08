// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The Overview on Liquid Glass (/overview?v=glass, 2026-12-04): Sasivisvan/Glass-Morphism 1.0.2 (MIT, vendored in
// vendor/liquid-glass) refracts what lies behind each pane's rim. Behind the panes, a photograph of a cell tower
// (public/overview-glass/tower.jpg, chosen by the operator) stays put in the window while the panes scroll over it.
// Dark glass with white text, as in the library's demos (operator's choice; this page only, the app stays light).
// Refraction is Chromium only; other browsers get the library's frosted blur.

import { useEffect, useRef, type ReactNode } from "react";
import LiquidGlass, { type GlassOptions } from "@/vendor/liquid-glass/liquid-glass";
import "@/vendor/liquid-glass/liquid-glass.css";

// the library's "tinted" glass (its legible preset), the photograph dimmed to 75 % behind it, as its docs advise for
// white text on bright backgrounds; with the slate tint in _overview-glass.scss every text colour keeps 4.7:1 or more
const PANE: GlassOptions = { preset: "tinted", brightness: 0.75 };
const HERO: GlassOptions = { ...PANE, bezel: 26, thickness: 28 };

export function GlassPane({ hero, children }: { hero?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    LiquidGlass.attach(el, hero ? HERO : PANE);
    return () => LiquidGlass.detach(el);
  }, [hero]);
  return (
    <div ref={ref} className={`lg lg--tinted t-glass-pane${hero ? " t-glass-pane--hero" : ""}`}>
      {children}
    </div>
  );
}

/** The photograph under the panes. Decorative: hidden from assistive technology. */
export function GlassBackdrop() {
  return (
    <div className="t-glass-field" aria-hidden="true">
      <div className="t-glass-field__photo" />
    </div>
  );
}
