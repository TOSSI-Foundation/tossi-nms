"use client";
// The pages ported from skyline, client side only: they read window, localStorage and the map iframe as they render,
// and three.js and portals need the DOM. Each sits in .t-skyline (styles/_skyline.scss).
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";

const wait = <div className="t-skyline" style={{ padding: 24, color: "#5b6b72" }}>Loading…</div>;

export const ScreenScenes = dynamic(() => import("./screens/ScreenScenes").then((m) => m.ScreenScenes), { ssr: false, loading: () => wait });
export const ScreenTwin = dynamic(() => import("./screens/ScreenTwin").then((m) => m.ScreenTwin), { ssr: false, loading: () => wait });
export const ScreenLive = dynamic(() => import("./screens/ScreenLive").then((m) => m.ScreenLive), { ssr: false, loading: () => wait });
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
  if (!fill) return <div className="t-skyline">{children}</div>;
  return (
    <div ref={box} className="t-skyline t-skyline--fill" style={{ position: "relative", height: height ?? "70vh", borderRadius: 12, overflow: "hidden" }}>
      {children}
    </div>
  );
}
