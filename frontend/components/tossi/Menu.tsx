// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

// One menu open at a time; a click outside, Esc or moving focus out of it closes it (Esc gives focus back to its
// button). A disclosure, not an ARIA menu: Tab moves through its items.
export function Menu({ button, title, children, width = 320, className }: { button: (open: boolean, toggle: () => void) => ReactNode; title: string; children: (close: () => void) => ReactNode; width?: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      ref.current?.querySelector<HTMLElement>("button")?.focus();
    };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [open]);
  return (
    <div
      ref={ref}
      className={className}
      style={{ position: "relative" }}
      onBlur={(e) => {
        if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {button(open, () => setOpen((o) => !o))}
      {open && (
        <div className="t-popover" style={{ width }}>
          <div className="t-popover__head">{title}</div>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
