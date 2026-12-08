// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Topology (operator 2026-12-05): every part of the network and the links between them, live, arranged as data travels
// (plan: tossi-nms-ui-research/TOPOLOGY-DESIGN.md). The summary's counts light their parts in the drawing; a part
// selected shows its state, where it runs and each of its links in the panel beside it.
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { PageHead } from "@/components/tossi/ui";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { Diagram, Legend, LINK_WORD, serverColours, wordOf } from "@/components/tossi/topology/Diagram";
import { tally, type PartState, type TNode, type Topology } from "@/components/tossi/topology/model";
import { useTopology } from "@/components/tossi/topology/useTopology";

const TONE: Record<PartState, "ok" | "danger" | "idle"> = { up: "ok", down: "danger", absent: "idle", unknown: "idle" };
const LINK_TONE = { up: "ok", down: "danger", none: "idle" } as const;
const names = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const label = (n: TNode) => (n.kind === "ue" ? `${n.label} on ${n.id.split("-").pop() ? `PCI ${n.id.split("-").pop()}` : "a cell"}` : n.label);

/** the panel floats over the drawing, on the side that hides fewer of the part's neighbours (it covers about 340 units) */
function sideOf(t: Topology, n: TNode) {
  const near = t.nodes.filter((o) => o.id === n.id || t.links.some((l) => (l.a === n.id && l.b === o.id) || (l.b === n.id && l.a === o.id)));
  const right = near.filter((o) => o.x + o.w / 2 > t.W - 340).length, left = near.filter((o) => o.x - o.w / 2 < 340).length;
  return right === left ? (n.x > t.W / 2 ? "left" : "right") : right < left ? "right" : "left";
}

function Panel({ t, id, close }: { t: Topology; id: string; close: () => void }) {
  const n = t.nodes.find((x) => x.id === id);
  if (!n) return null;
  const mine = t.links.filter((l) => (l.a === id || l.b === id) && (l.iface || l.bus));
  const other = (a: string, b: string) => {
    const o = a === id ? b : a;
    return o === "sbi" ? "Service bus" : t.nodes.find((x) => x.id === o)?.label ?? o;
  };
  return (
    <aside className={`t-nmap-panel is-${sideOf(t, n)}`} aria-labelledby="topo-panel-h">
      <div className="t-nmap-panel__head">
        <h3 id="topo-panel-h">{label(n)}</h3>
        <button type="button" className="t-btn t-btn--sm" onClick={close}>
          Close
        </button>
      </div>
      <State tone={TONE[n.state]}>{wordOf(n)}</State>
      {n.facts.length > 0 && (
        <dl className="t-nmap-facts">
          {n.facts.map(([k, v], i) => (
            <div key={`${k}-${i}`}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {mine.length > 0 && (
        <>
          <h4>Links</h4>
          <ul className="t-nmap-links">
            {mine.map((l) => (
              <li key={l.id}>
                <span className="t-nmap-links__if">{l.iface || "SBI"}</span>
                <span className="t-nmap-links__to">{`to ${other(l.a, l.b)}`}</span>
                <State tone={LINK_TONE[l.state]}>{LINK_WORD[l.state]}</State>
                <span className="t-nmap-links__how">{l.how}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {n.href && (
        <Link className="t-btn t-btn--sm" href={n.href}>
          {n.state === "absent" && (n.id === "ric" || n.id === "smo") ? `Deploy the ${n.label}` : `Open ${n.kind === "chip" ? "Components" : "its page"}`}
        </Link>
      )}
    </aside>
  );
}

/** the drawing's zoom steps: 1 fits it to the screen */
const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];

export default function TopologyPage() {
  const { topo, sources } = useTopology();
  const [sel, setSel] = useState<string | null>(null);
  const [pickK, setPickK] = useState<string>("");
  const k = tally(topo);
  // zoom, keeping the middle of what is in view where it was; full screen shows the drawing, its panel and its key
  const [zoom, setZoom] = useState(1);
  const [full, setFull] = useState(false);
  const secRef = useRef<HTMLElement>(null);
  const canRef = useRef<HTMLDivElement>(null);
  const centre = useRef<[number, number] | null>(null);
  const zoomTo = (z: number) => {
    const c = canRef.current;
    if (c) centre.current = [(c.scrollLeft + c.clientWidth / 2) / c.scrollWidth, (c.scrollTop + c.clientHeight / 2) / c.scrollHeight];
    setZoom(z);
  };
  useLayoutEffect(() => {
    const c = canRef.current, m = centre.current;
    if (!c || !m) return;
    c.scrollLeft = m[0] * c.scrollWidth - c.clientWidth / 2;
    c.scrollTop = m[1] * c.scrollHeight - c.clientHeight / 2;
    centre.current = null;
  }, [zoom]);
  useEffect(() => {
    const f = () => setFull(!!secRef.current && document.fullscreenElement === secRef.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : secRef.current?.requestFullscreen())?.catch(() => undefined);
  const zi = ZOOMS.indexOf(zoom);
  // Escape closes the panel
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setSel(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);

  const down = k.down.map(label);
  const title = down.length
    ? `${names(down.slice(0, 3))}${down.length > 3 ? ` and ${down.length - 3} more` : ""} ${down.length === 1 ? "is" : "are"} not running`
    : k.linksDown.length
      ? `${names(k.linksDown.map((l) => l.iface))} ${k.linksDown.length === 1 ? "is" : "are"} down`
      : k.up.length
        ? "All deployed components are operational"
        : "No component is running yet";
  const absent = k.absent.filter((n) => n.kind !== "chip" || n.state === "absent").map((n) => n.label);
  // only when a backend does not answer: its parts show as not read
  const quiet = sources.filter((s) => !s.ok).map((s) => s.name);
  const lines = quiet.length ? [`Not answering: ${names(quiet)}.`] : [];
  const tallies: Tally[] = [
    { k: "up", label: "Running", n: k.up.length, means: "Components" },
    { k: "down", label: "Not running", n: k.down.length, tone: k.down.length ? "danger" : undefined, means: k.down.length ? names(down.slice(0, 2)) : "None" },
    { k: "linksDown", label: "Links down", n: k.linksDown.length, tone: k.linksDown.length ? "danger" : undefined, means: k.linksDown.length ? names(k.linksDown.map((l) => l.iface)) : "None" },
    { k: "linksNone", label: "Not connected", n: k.linksNone.length, means: k.linksNone.length ? names(Array.from(new Set(k.linksNone.map((l) => l.iface)))) : "None" },
    { k: "absent", label: "Not deployed", n: k.absent.length, means: absent.length ? names(absent.slice(0, 3)) : "None" },
  ];
  const lit = pickK
    ? new Set<string>(
        pickK === "linksDown" ? k.linksDown.map((l) => l.id) : pickK === "linksNone" ? k.linksNone.map((l) => l.id) : (k[pickK as "up" | "down" | "absent"] ?? []).map((n) => n.id),
      )
    : null;

  return (
    <>
      <PageHead title="Topology" sub="Every part of the network and the links between them, live." />
      <Summary
        id="topo-head"
        title={title}
        lines={lines}
        tallies={tallies}
        value={pickK}
        onPick={(x) => {
          setSel(null);
          setPickK(x === pickK ? "" : x);
        }}
        label="Light these parts in the drawing"
      />
      <section ref={secRef} className={`t-core-sec t-nmap${full ? " is-full" : ""}`} aria-labelledby="topo-h">
        <div className="t-core-sec__head">
          <h2 id="topo-h">The network</h2>
          <p>As data travels, from the UEs to the data network. Select a part for its links and where it runs.</p>
          <div className="t-nmap-tools" role="group" aria-label="Zoom">
            <button type="button" className="t-btn" onClick={() => zoomTo(ZOOMS[zi - 1])} disabled={zi <= 0} aria-label="Zoom out" title="Zoom out">
              −
            </button>
            <span className="t-nmap-tools__zoom" aria-live="polite">{`${Math.round(zoom * 100)}%`}</span>
            <button type="button" className="t-btn" onClick={() => zoomTo(ZOOMS[zi + 1])} disabled={zi >= ZOOMS.length - 1} aria-label="Zoom in" title="Zoom in">
              +
            </button>
            <button type="button" className="t-btn" onClick={() => zoomTo(1)} disabled={zoom === 1}>
              Fit to screen
            </button>
            <button type="button" className="t-btn" onClick={toggleFull}>
              {full ? "Exit full screen" : "Full screen"}
            </button>
          </div>
        </div>
        <div className="t-nmap__body">
          <div ref={canRef} className={`t-nmap__canvas${zoom > 1 ? " is-zoomed" : ""}`} style={{ "--zoom": zoom } as CSSProperties}>
            <Diagram
              t={topo}
              sel={sel}
              lit={lit}
              pick={(id) => {
                setPickK("");
                setSel(id === sel ? null : id);
              }}
            />
          </div>
          {sel && <Panel t={topo} id={sel} close={() => setSel(null)} />}
        </div>
        <div className="t-core-sec__foot">
          <Legend servers={Array.from(serverColours(topo))} />
        </div>
      </section>
    </>
  );
}
