// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The Topology page's drawing (plan: tossi-nms-ui-research/TOPOLOGY-DESIGN.md): the model's frames, parts and links as
// SVG. Each part a card in its server's colour, with a soft glow while it runs; the links smooth curves between small
// ports. A part selected lights its links and dims the rest.
import type { CSSProperties, KeyboardEvent } from "react";
import { CHIP, PAD, TYPE, fitText, type LinkState, type PartState, type TLink, type TNode, type Topology } from "./model";

const STATE_WORD: Record<PartState, string> = { up: "Running", down: "Not running", absent: "Not deployed", unknown: "Not read" };
export const LINK_WORD: Record<LinkState, string> = { up: "Up", down: "Down", none: "Not connected" };
export const wordOf = (n: TNode) => n.word ?? STATE_WORD[n.state];

type P = [number, number];
const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
/** a smooth curve through a link: it leaves along its first piece and arrives along its last; straight when it is one */
function curveOf(pts: P[]): { d: string; mid: P } {
  const a = pts[0], b = pts[pts.length - 1];
  if (pts.length < 3) return { d: `M${a[0]},${a[1]} L${b[0]},${b[1]}`, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  const s = pts[1], e = pts[pts.length - 2];
  const d0: P = [sign(s[0] - a[0]), sign(s[1] - a[1])], d1: P = [sign(b[0] - e[0]), sign(b[1] - e[1])];
  const k = Math.max(18, (d0[0] ? Math.abs(b[0] - a[0]) : Math.abs(b[1] - a[1])) / 2);
  const c1: P = [a[0] + d0[0] * k, a[1] + d0[1] * k], c2: P = [b[0] - d1[0] * k, b[1] - d1[1] * k];
  const mid: P = [(a[0] + 3 * c1[0] + 3 * c2[0] + b[0]) / 8, (a[1] + 3 * c1[1] + 3 * c2[1] + b[1]) / 8];
  return { d: `M${a[0]},${a[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${b[0]},${b[1]}`, mid };
}

/** each server's colour: its parts filled with `box` and edged with `edge`, glowing `glow`; its frame `frame` */
export type Pastel = { box: string; frame: string; line: string; edge: string; glow: string };
const PASTELS: Pastel[] = [
  { box: "#eaf2fb", frame: "#f4f8fd", line: "#b9d0e8", edge: "#6f9fd3", glow: "rgba(111, 159, 211, 0.5)" }, // blue
  { box: "#f1ecf9", frame: "#f8f5fc", line: "#cfc1ea", edge: "#9c84d1", glow: "rgba(156, 132, 209, 0.5)" }, // lavender
  { box: "#fcefe3", frame: "#fdf7f1", line: "#ecccad", edge: "#d99a62", glow: "rgba(217, 154, 98, 0.5)" }, // peach
  { box: "#e4f4f1", frame: "#f1f9f7", line: "#acd7cf", edge: "#5fb0a4", glow: "rgba(95, 176, 164, 0.5)" }, // aqua
  { box: "#f9f3dc", frame: "#fcf9ec", line: "#e2d49c", edge: "#c4ab4a", glow: "rgba(196, 171, 74, 0.5)" }, // butter
  { box: "#f9e8ef", frame: "#fcf2f6", line: "#e7bfcf", edge: "#cf7fa0", glow: "rgba(207, 127, 160, 0.5)" }, // rose
];
/** a colour for each server, in the order the drawing meets them (the RAN servers first, then the core's) */
export function serverColours(t: Topology) {
  const m = new Map<string, Pastel>();
  const add = (s?: string) => s && !m.has(s) && m.set(s, PASTELS[m.size % PASTELS.length]);
  t.frames.forEach((f) => add(f.where));
  t.nodes.forEach((n) => add(n.server));
  return m;
}
const paint = (c: Pastel | undefined, frame = false) =>
  c ? ({ "--fill": frame ? c.frame : c.box, "--line": c.line, "--edge": c.edge, "--glow": c.glow, "--chip": "#fff" } as CSSProperties) : undefined;

function Part({ n, on, dim, pick, colour }: { n: TNode; on: boolean; dim: boolean; pick: (id: string) => void; colour?: Pastel }) {
  const x = n.x - n.w / 2, y = n.y - n.h / 2;
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") (e.preventDefault(), pick(n.id));
  };
  const cls = `t-nmap-part is-${n.kind} is-${n.state}${on ? " is-on" : ""}${dim ? " is-dim" : ""}`;
  const word = wordOf(n);
  const common = { className: cls, style: paint(colour, n.kind === "frame"), role: "button", tabIndex: 0, "aria-pressed": on, "aria-label": `${n.label}${n.sub ? `, ${n.sub}` : ""}: ${word}`, onClick: () => pick(n.id), onKeyDown: key };
  if (n.kind === "chip")
    return (
      <g {...common}>
        <rect x={x} y={y} width={n.w} height={n.h} rx={4} />
        <circle className="t-nmap-dot" cx={x + 7} cy={n.y} r={2.3} />
        <text x={x + 12} y={n.y + 3} className="t-nmap-chip">{fitText(n.label, n.w - 15, TYPE.chip)}</text>
      </g>
    );
  if (n.kind === "ue")
    return (
      <g {...common}>
        <rect x={x} y={y} width={n.w} height={n.h} rx={n.h / 2} />
        <text x={n.x} y={n.y + 3.4} textAnchor="middle" className="t-nmap-name">{fitText(n.label, n.w - 10, TYPE.name)}</text>
      </g>
    );
  if (n.kind === "frame") {
    // the RIC's xApps, the SMO's functions: a column of chips per group, side by side
    let gx = x + 12;
    return (
      <g {...common}>
        <rect x={x} y={y} width={n.w} height={n.h} rx={7} />
        <text x={x + 12} y={y + 18} className="t-nmap-title">{n.label}</text>
        {n.sub && <text x={x + n.w - 12} y={y + 19} textAnchor="end" className={`t-nmap-sub${/^[\d.:]+$/.test(n.sub) ? " is-mono" : ""}`}>{n.sub}</text>}
        <circle className="t-nmap-dot" cx={x + 15} cy={y + 28} r={2.6} />
        <text x={x + 21} y={y + 31} className={`t-nmap-word${n.state === "down" ? " is-bad" : ""}`}>{n.state === "absent" ? "Not deployed. Select to deploy it." : word}</text>
        {(n.groups ?? []).map((g) => {
          const at = gx;
          gx += g.cols * (CHIP.w + CHIP.gap) + 8;
          // three rows at most: what does not fit is counted in the last chip
          const max = g.cols * CHIP.rows;
          const rest = g.chips.slice(max - 1);
          const shown = g.chips.length > max ? [...g.chips.slice(0, max - 1), { label: `${rest.length} more`, up: rest.every((c) => c.up) }] : g.chips;
          return (
            <g key={g.title}>
              <text x={at} y={y + 49} className="t-nmap-group">{g.title}</text>
              {shown.map((c, i) => {
                const cx = at + (i % g.cols) * (CHIP.w + CHIP.gap), cy = y + 55 + Math.floor(i / g.cols) * CHIP.row;
                return (
                  <g key={c.label} className={`t-nmap-xapp${c.up ? "" : " is-down"}`}>
                    <rect x={cx} y={cy} width={CHIP.w} height={CHIP.h} rx={3.5} />
                    <circle className="t-nmap-dot" cx={cx + 6} cy={cy + 7.5} r={2} />
                    <text x={cx + 11} y={cy + 10.3}>{fitText(c.label, CHIP.w - 14, TYPE.xapp)}</text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </g>
    );
  }
  // a card: its state's dot and its name, then one line: what it is, or what is wrong with it
  const second = n.state === "down" || (!n.sub && n.state !== "up") ? word : n.sub;
  return (
    <g {...common}>
      <rect x={x} y={y} width={n.w} height={n.h} rx={6} />
      <circle className="t-nmap-dot" cx={x + 10} cy={y + 11} r={2.6} />
      <text x={x + PAD.left} y={y + 14.5} className="t-nmap-name">{fitText(n.label, n.w - PAD.left - PAD.right, TYPE.name, true)}</text>
      {second && <text x={x + PAD.left} y={y + 25.5} className={`t-nmap-sub${n.mono && second === n.sub ? " is-mono" : ""}${n.state === "down" ? " is-bad" : ""}`}>{fitText(second, n.w - PAD.left - PAD.right, TYPE.sub)}</text>}
    </g>
  );
}

export function Diagram({ t, sel, lit, pick }: { t: Topology; sel: string | null; lit: Set<string> | null; pick: (id: string) => void }) {
  // what is lit: the part selected and its links' other ends (a bus stub lights only itself), or what a count picked
  const near = new Set<string>();
  if (sel) {
    near.add(sel);
    for (const l of t.links) if (l.a === sel || l.b === sel) (near.add(l.a), near.add(l.b), near.add(l.id));
  }
  const on = sel ? near : lit;
  const colours = serverColours(t);
  const dimPart = (id: string) => !!on && !on.has(id);
  const dimLink = (l: TLink) => !!on && !on.has(l.id) && !(sel && (l.a === sel || l.b === sel));
  const curves = new Map(t.links.map((l) => [l.id, curveOf(l.points)]));
  return (
    <svg className="t-nmap-svg" viewBox={`0 0 ${t.W} ${t.H}`} role="group" aria-label="Network topology">
      <defs>
        <pattern id="nmap-grid" width="16" height="16" patternUnits="userSpaceOnUse">
          <path d="M16 0H0V16" className="t-nmap-gridline" />
        </pattern>
        <pattern id="nmap-grid-major" width="80" height="80" patternUnits="userSpaceOnUse">
          <rect width="80" height="80" fill="url(#nmap-grid)" />
          <path d="M80 0H0V80" className="t-nmap-gridline is-major" />
        </pattern>
      </defs>
      <rect x="0" y="0" width={t.W} height={t.H} fill="url(#nmap-grid-major)" />
      {t.frames.map((f) => (
        <g key={f.id} className={`t-nmap-frame is-${f.state}`} style={paint(colours.get(f.where), true)}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} rx={8} />
          <text x={f.x + 10} y={f.y + f.h - 7} className="t-nmap-frame__name">{f.label}</text>
          {f.where && <text x={f.x + f.w - 10} y={f.y + f.h - 7} textAnchor="end" className="t-nmap-frame__where">{f.where}</text>}
          {f.note && <text x={f.x + 12} y={f.y + 34} className="t-nmap-frame__note">{f.note}</text>}
        </g>
      ))}
      {t.bus && (
        <g className={`t-nmap-bus${on ? " is-dim" : ""}`}>
          <line x1={t.bus.x1} y1={t.bus.y} x2={t.bus.x2} y2={t.bus.y} />
          <text x={t.bus.x2} y={t.bus.y - 4} textAnchor="end" className="t-nmap-iface">SBI</text>
        </g>
      )}
      {t.links.map((l) => (
        <path key={l.id} d={curves.get(l.id)!.d} className={`t-nmap-link is-${l.state}${l.bus ? " is-bus" : ""}${dimLink(l) ? " is-dim" : ""}`}>
          <title>{`${l.iface || "Service bus"}: ${LINK_WORD[l.state]}. ${l.how}`}</title>
        </path>
      ))}
      {t.nodes.map((n) => <Part key={n.id} n={n} on={sel === n.id} dim={dimPart(n.id)} pick={pick} colour={n.server ? colours.get(n.server) : undefined} />)}
      {/* the ports where each link meets its parts, over the cards' edges */}
      {t.links
        .filter((l) => !l.bus)
        .map((l) => (
          <g key={`p-${l.id}`} className={`t-nmap-port is-${l.state}${dimLink(l) ? " is-dim" : ""}`} aria-hidden>
            <circle cx={l.points[0][0]} cy={l.points[0][1]} r={2.2} />
            <circle cx={l.points[l.points.length - 1][0]} cy={l.points[l.points.length - 1][1]} r={2.2} />
          </g>
        ))}
      {t.links
        .filter((l) => l.iface)
        .map((l) => {
          const w = l.iface.length * 4.6 + 10;
          const [ax, ay] = l.at ?? curves.get(l.id)!.mid;
          return (
            <g key={`n-${l.id}`} className={`t-nmap-tag is-${l.state}${dimLink(l) ? " is-dim" : ""}`} aria-hidden>
              <rect x={ax - w / 2} y={ay - 6} width={w} height={12} rx={6} />
              <text x={ax} y={ay + 2.7} textAnchor="middle">{l.iface}</text>
            </g>
          );
        })}
    </svg>
  );
}

/** the drawing's key: the link styles, the part states, each server's colour */
export function Legend({ servers = [] }: { servers?: [string, Pastel][] }) {
  const line = (cls: string) => (
    <svg width="34" height="10" aria-hidden>
      <path d="M1,5 L33,5" className={`t-nmap-link ${cls}`} />
    </svg>
  );
  return (
    <ul className="t-nmap-legend">
      <li>{line("is-up")} Link up</li>
      <li>{line("is-down")} Link down</li>
      <li>{line("is-none")} Not connected</li>
      <li>
        <svg width="22" height="14" aria-hidden>
          <rect x="1" y="1" width="20" height="12" rx="3" className="t-nmap-legbox is-absent" />
        </svg>
        Not deployed
      </li>
      {servers.map(([s, c]) => (
        <li key={s}>
          <svg width="22" height="14" aria-hidden>
            <rect x="1" y="1" width="20" height="12" rx="3" fill={c.box} stroke={c.edge} />
          </svg>
          {/^[\d.:]+$/.test(s) ? `Server ${s}` : s.charAt(0).toUpperCase() + s.slice(1)}
        </li>
      ))}
    </ul>
  );
}
