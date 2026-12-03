// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// The pages ported from skyline, client side only: they read window, localStorage and the map iframe as they render,
// and three.js and portals need the DOM. Each sits in .t-skyline (styles/_skyline.scss).
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";

const wait = <div className="t-skyline" style={{ padding: 24, color: "#5b6b72" }}>Loading…</div>;

export const ScreenScenes = dynamic(() => import("./screens/ScreenScenes").then((m) => m.ScreenScenes), { ssr: false, loading: () => wait });
export const ScreenTwin = dynamic(() => import("./screens/ScreenTwin").then((m) => m.ScreenTwin), { ssr: false, loading: () => wait });
export const ScreenLive = dynamic(() => import("./screens/ScreenLive").then((m) => m.ScreenLive), { ssr: false, loading: () => wait });
export const ScreenRecordings = dynamic(() => import("./screens/ScreenRecordings").then((m) => m.ScreenRecordings), { ssr: false, loading: () => wait });
export const ScreenSensing = dynamic(() => import("./screens/ScreenSensing").then((m) => m.ScreenSensing), { ssr: false, loading: () => wait });

/** A ported page. `fill`: the screen fills its box edge to edge (skyline's map screens, position: absolute; inset: 0, as
 *  they filled skyline's window): the box then runs from where it starts to the bottom of the window, so the NMS's own
 *  header and tabs above it stay in view. */
export function SkylinePage({ children, fill = false }: { children: ReactNode; fill?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useEffect(() => {
    if (!fill) return;
    const size = () => box.current && setHeight(Math.max(520, window.innerHeight - box.current.getBoundingClientRect().top - 12));
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [fill]);
  // full page: the screen over the whole browser window (sidebar and header too), Esc or the button to shrink back
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [full]);
  if (!fill) return <div className="t-skyline">{children}</div>;
  return (
    <div ref={box} className="t-skyline t-skyline--fill"
      style={full ? { position: "fixed", inset: 0, zIndex: 1000, background: "#fff" }
                  : { position: "relative", height: height ?? "70vh", borderRadius: 12, overflow: "hidden" }}>
      {children}
      <button type="button" onClick={() => setFull((f) => !f)} title={full ? "Shrink (Esc)" : "Full page"} aria-label={full ? "Shrink" : "Full page"}
        style={{ position: "absolute", top: 5, right: 6, zIndex: 20, width: 26, height: 26, display: "grid", placeItems: "center", padding: 0,
                 border: "1px solid #CFDCDF", borderRadius: 8, background: "rgba(255,255,255,.95)", color: "#14232B", cursor: "pointer" }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {full ? <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" /> : <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />}
        </svg>
      </button>
    </div>
  );
}
