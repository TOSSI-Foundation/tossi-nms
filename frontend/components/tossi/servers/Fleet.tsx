// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
/* eslint-disable @next/next/no-img-element -- the renders are small WebP files made for this page (public/servers), shown as they are */

// The fleet as hardware (Servers page, redesign 2026-12-06): the TOSSI Agents host on top, one switch per LAN under it,
// and each managed server under the switch of its LAN, drawn as product renders (public/servers). Everything comes from
// the live server list: which servers there are, their kind, state and stacks, and the LANs their addresses are on. The
// links are measured from where the parts land and drawn again whenever the layout or the data changes.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Site } from "@/utils/agents/types";
import { State } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";
import { ago } from "@/components/tossi/ui";
import { lanOf as lanName, netsOf } from "@/utils/servers/lan";

export type Health = "ok" | "warn" | "down" | "pending" | "available";
type Kind = "host" | "compute" | "ran" | "gpu";

const WORD: Record<Health, string> = { ok: "Up", warn: "Needs attention", down: "Down", pending: "Not connected", available: "Not managed" };
const DOT: Record<Health, "ok" | "warn" | "danger" | "idle"> = { ok: "ok", warn: "warn", down: "danger", pending: "idle", available: "idle" };

/** what the server is, from what runs on it: a RAN server, a GPU server, or a standard one */
export function kindOf(s: Site): Kind {
  if (s.host) return "host";
  const what = [s.role, ...s.stacks.map((k) => `${k.name} ${k.id ?? ""} ${k.domain ?? ""}`)].join(" ").toLowerCase();
  if (/\bgpu\b|nvidia|cuda|\bai\b|training/.test(what)) return "gpu";
  if (s.stacks.some((k) => k.domain === "ran") || /\bran\b|ocudu|oai|srsran|\bgnb\b|\bdu\b|\bcu\b|o-ru|radio/.test(what)) return "ran";
  return "compute";
}
// one render for every server, whatever it runs (user, 12-06): the kind shows in words, on the card and the hover card
const IMG = "/servers/host.webp";


type Pt = [number, number];
type Wire = { d: string; tone: "up" | "down" | "none" };
const path = (pts: Pt[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${Math.round(x)},${Math.round(y)}`).join(" ");

export function Fleet({
  host,
  servers,
  hostAgents,
  network,
  networks,
  healthOf,
  onOpen,
  onAdd,
  canAdd,
  nmsAt,
  nmsLoose,
  onAddAt,
}: {
  host?: Site;
  servers: Site[];
  hostAgents: number;
  network?: string;
  /** the TOSSI Agents host's networks from the last LAN scan (CIDRs): a server is on the one holding its address */
  networks: string[];
  healthOf: (s: Site) => Health;
  onOpen: (id: string) => void;
  onAdd: () => void;
  canAdd: boolean;
  /** the address of the machine this NMS runs on: marked on its server */
  nmsAt?: string;
  /** that machine is not a server TOSSI Agents know: drawn on its LAN as not managed, a click adds it */
  nmsLoose?: Site;
  onAddAt: (address: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const fallback = network || "LAN";
  const nets = netsOf(networks);
  const lanOf = (s: Site) => lanName(s.address, nets) ?? fallback;
  // the LANs, each with its servers: the host's own first
  const lans = Array.from(new Set([...(host ? [lanOf(host)] : []), ...servers.map((s) => lanOf(s))]));
  const all = nmsLoose ? [...servers, nmsLoose] : servers;
  const groups = Array.from(new Set([...lans, ...(nmsLoose ? [lanOf(nmsLoose)] : [])])).map((lan) => ({ lan, list: all.filter((s) => lanOf(s) === lan) }));
  const key = `${servers.map((s) => `${s.id}:${healthOf(s)}`).join(",")}|${host ? healthOf(host) : ""}|${canAdd}|${nmsAt ?? ""}|${nmsLoose ? "loose" : ""}`;

  // the links, measured from where each part landed: host to each switch, each switch to the servers of its LAN (a bus
  // above each row of servers, a spine down the left joining the rows)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const r0 = el.getBoundingClientRect();
      const at = (q: Element | null, where: "top" | "bottom"): Pt | null => {
        if (!q) return null;
        const r = q.getBoundingClientRect();
        return [r.left - r0.left + r.width / 2, (where === "top" ? r.top : r.bottom) - r0.top];
      };
      const out: Wire[] = [];
      // from below the host's card, and below each switch's LAN label: a link never runs behind a label
      const hostPt = at(el.querySelector("[data-fleet=host] .t-fleet__unit"), "bottom");
      const hostTone: Wire["tone"] = host && healthOf(host) === "down" ? "down" : "up";
      el.querySelectorAll<HTMLElement>("[data-fleet-lan]").forEach((lanEl) => {
        const sw = at(lanEl.querySelector(".t-fleet__switch .t-fleet__art"), "top");
        const swOut = at(lanEl.querySelector(".t-fleet__switch"), "bottom");
        if (hostPt && sw) {
          const mid = (hostPt[1] + sw[1]) / 2;
          out.push({ d: path([hostPt, [hostPt[0], mid], [sw[0], mid], sw]), tone: hostTone });
        }
        if (!swOut) return;
        // the servers by row, as they wrapped
        const items = Array.from(lanEl.querySelectorAll<HTMLElement>("[data-fleet-item]"));
        const rows = new Map<number, { x: number; y: number; tone: Wire["tone"] }[]>();
        for (const it of items) {
          const p = at(it.querySelector(".t-fleet__art"), "top");
          if (!p) continue;
          const tone = (it.dataset.tone as Wire["tone"]) ?? "up";
          const rowKey = Math.round(p[1] / 8);
          rows.set(rowKey, [...(rows.get(rowKey) ?? []), { x: p[0], y: p[1], tone }]);
        }
        const ordered = Array.from(rows.values()).sort((a, b) => a[0].y - b[0].y);
        // the spine runs just left of the leftmost server: the rows are on one column grid, so they start at the same edge
        const lefts = items.map((it) => it.getBoundingClientRect().left - r0.left);
        const spineX = lefts.length ? Math.min(...lefts) - 14 : swOut[0];
        ordered.forEach((row, i) => {
          const busY = Math.min(...row.map((p) => p.y)) - 22;
          const xs = row.map((p) => p.x);
          // with more than one row the first bus also reaches the spine, so the rows below hang from it
          const left = Math.min(...xs, i === 0 ? swOut[0] : spineX, ordered.length > 1 ? spineX : Infinity);
          const right = Math.max(...xs, i === 0 ? swOut[0] : spineX);
          // the first row hangs from the switch; the next ones from the spine on the left
          if (i === 0) out.push({ d: path([swOut, [swOut[0], busY]]), tone: "up" });
          else {
            const prevY = Math.min(...ordered[i - 1].map((p) => p.y)) - 22;
            out.push({ d: path([[spineX, prevY], [spineX, busY]]), tone: "up" });
          }
          out.push({ d: path([[left, busY], [right, busY]]), tone: "up" });
          for (const p of row) out.push({ d: path([[p.x, busY], [p.x, p.y + 4]]), tone: p.tone });
        });
      });
      setWires(out);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    // the images change the layout as they load
    el.querySelectorAll("img").forEach((img) => img.addEventListener("load", draw));
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lans.join(",")]);

  const hostH = host ? healthOf(host) : "ok";
  return (
    <div ref={box} className="t-fleet">
      <svg className="t-fleet__wires" aria-hidden>
        {wires.map((w, i) => (
          <path key={i} d={w.d} className={`is-${w.tone}`} />
        ))}
      </svg>

      {host && (
        <div className="t-fleet__top" data-fleet="host">
          <Unit
            kind="host"
            h={hostH}
            onOpen={() => onOpen(host.id)}
            name="TOSSI Agents host"
            sub={host.address || host.name}
            extra={`${hostAgents} agents run here${host.platform ? `. ${host.platform}` : ""}`}
            cause={(host.causes ?? [])[0]?.what}
            // what else runs on the host besides the agents (TOSSI Core, a RAN): the same chips as any server
            stacks={host.stacks.filter((k) => k.state !== "not-watched").map((k) => k.name)}
            nms={!!nmsAt && host.address === nmsAt}
            site={host}
            wide
          />
        </div>
      )}

      <div className="t-fleet__lans">
        {groups.map((g, gi) => (
          // each LAN as wide as its servers need: one with six gets more room than one with one
          <div key={g.lan} className="t-fleet__lan" data-fleet-lan={g.lan} style={{ flexGrow: Math.max(1, g.list.length + (canAdd && gi === groups.length - 1 ? 1 : 0)) }}>
            <div className="t-fleet__switch">
              <div className="t-fleet__art">
                <img src="/servers/switch.webp" alt="" draggable={false} />
              </div>
              <span className="t-fleet__lanname">
                <Icon.link size={13} width={2.2} />
                <span className="t-mono">{g.lan}</span>
                <span className="t-fleet__lancount">{g.list.length === 1 ? "1 server" : `${g.list.length} servers`}</span>
              </span>
            </div>
            <div className="t-fleet__row">
              {g.list.map((s) => {
                const h = healthOf(s);
                return (
                  <div key={s.id} data-fleet-item data-tone={h === "down" ? "down" : h === "pending" || h === "available" ? "none" : "up"}>
                    <Unit
                      kind={kindOf(s)}
                      h={h}
                      onOpen={() => (s === nmsLoose ? onAddAt(s.address) : onOpen(s.id))}
                      name={s.name}
                      sub={s.name !== s.address ? s.address : undefined}
                      stacks={s.stacks.filter((k) => k.state !== "not-watched").map((k) => k.name)}
                      extra={s.state === "online" && s.rttMs != null ? `SSH ${s.rttMs} ms` : undefined}
                      cause={(s.causes ?? [])[0]?.what}
                      nms={!!nmsAt && s.address === nmsAt}
                      site={s}
                    />
                  </div>
                );
              })}
              {canAdd && gi === groups.length - 1 && (
                <div data-fleet-item data-tone="none">
                  <button type="button" className="t-fleet__slot" onClick={onAdd}>
                    <span className="t-fleet__art">
                      <svg viewBox="0 0 200 120" aria-hidden>
                        <path d="M30 70 L110 40 L178 62 L98 94 Z" />
                      </svg>
                    </span>
                    <span className="t-fleet__slotword">
                      <Icon.plus size={15} /> Add server
                    </span>
                  </button>
                </div>
              )}
              {!g.list.length && !canAdd && <p className="t-fleet__none">No managed server on this LAN yet.</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** one machine: its render, a soft glow under it in its state's colour, and its label card */
function Unit({
  kind,
  h,
  onOpen,
  name,
  sub,
  stacks = [],
  extra,
  cause,
  site,
  nms,
  wide,
}: {
  kind: Kind;
  h: Health;
  onOpen: () => void;
  name: string;
  sub?: string;
  stacks?: string[];
  extra?: ReactNode;
  cause?: string;
  site?: Site;
  nms?: boolean;
  wide?: boolean;
}) {
  // the hover card opens on the side with room: to the left for a server in the right part of the fleet
  const [side, setSide] = useState<"right" | "left">("right");
  const place = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = e.currentTarget.closest(".t-fleet")?.getBoundingClientRect();
    setSide(f && r.right + 300 > f.right ? "left" : "right");
  };
  return (
    <button
      type="button"
      className={`t-fleet__unit is-${kind} is-${h}${wide ? " is-wide" : ""}`}
      onClick={onOpen}
      onMouseEnter={place}
      onFocus={place}
      aria-label={`${name}${sub ? `, ${sub}` : ""}: ${WORD[h]}`}
    >
      <span className="t-fleet__art">
        <span className="t-fleet__glow" aria-hidden />
        <img src={IMG} alt="" draggable={false} />
      </span>
      <span className="t-fleet__card">
        <span className="t-fleet__name">
          <b className={sub ? "" : "t-mono"}>{name}</b>
          <State tone={DOT[h]}>{WORD[h]}</State>
        </span>
        {sub && <span className="t-fleet__addr t-mono">{sub}</span>}
        {(stacks.length > 0 || nms) && (
          <span className="t-fleet__stacks">
            {nms && <span className="t-fleet__nms">TOSSI NMS</span>}
            {stacks.map((k) => (
              <span key={k}>{k}</span>
            ))}
          </span>
        )}
        {extra && <span className="t-fleet__extra">{extra}</span>}
        {cause && <span className={`t-fleet__cause is-${h === "down" ? "down" : "warn"}`}>{cause}</span>}
      </span>
      {site && <Tip s={site} kind={kind} h={h} side={side} nms={nms} />}
    </button>
  );
}

export const KIND_WORD: Record<Kind, string> = { host: "TOSSI Agents host", compute: "Server", ran: "RAN server", gpu: "GPU server" };

/** a server's render over its state's glow, as in the fleet: the head of its detail window */
export function ServerArt({ s, h }: { s: Site; h: Health }) {
  const found = s.state === "available";
  return (
    <span className={`t-srvart is-${found ? "found" : kindOf(s)} is-${h}`}>
      <span className="t-fleet__art">
        {!found && <span className="t-fleet__glow" aria-hidden />}
        <img src={IMG} alt="" draggable={false} />
      </span>
    </span>
  );
}

/** the hover card: a few facts about the server from the live list, the full details are a click away */
function Tip({ s, kind, h, side, nms }: { s: Site; kind: Kind; h: Health; side: "right" | "left"; nms?: boolean }) {
  const rows: [string, string][] = [];
  if (nms) rows.push(["NMS", h === "available" ? "This TOSSI NMS runs here. Select to add the server." : "This TOSSI NMS runs here"]);
  if (s.name !== s.address && s.address) rows.push(["Address", s.address]);
  const sys = (s.os || s.platform)?.replace(/ · /g, ", ");
  if (sys) rows.push(["System", sys]);
  const hw = [s.cpu != null && `${s.cpu} CPUs`, s.memory != null && `${Math.round(s.memory)} GB memory`].filter(Boolean).join(", ");
  if (hw) rows.push(["Hardware", hw]);
  if (s.kubernetes != null || s.k8s) rows.push(["Kubernetes", s.k8sFlavour || s.k8s || (s.kubernetes ? "Yes" : "No")]);
  if (s.uptime) rows.push(["Uptime", s.uptime]);
  if (s.agents?.length) rows.push(["Agents", s.agents.map((a) => a.name).join(", ")]);
  const checks = s.checks ?? [];
  if (checks.length) {
    const bad = checks.filter((r) => r.healthy === false);
    rows.push(["Server checks", bad.length ? `${bad.length} failing: ${bad.map((r) => r.name).join(", ")}` : `All ${checks.length} pass`]);
  }
  const stackBad = (s.stackChecks ?? []).filter((r) => r.healthy === false).length;
  if (stackBad) rows.push(["Stack checks", `${stackBad} failing`]);
  if (s.openIncidents) rows.push(["Open incidents", String(s.openIncidents)]);
  if (h === "down" && s.downSince) rows.push(["Down since", ago(s.downSince)]);
  else if (s.checkedAt) rows.push(["Last checked", ago(s.checkedAt)]);
  return (
    <span className={`t-fleet__tip is-${side}`} role="tooltip">
      <span className="t-fleet__tiphead">
        <b>{KIND_WORD[kind]}</b>
        <State tone={DOT[h]}>{WORD[h]}</State>
      </span>
      {rows.map(([k, v]) => (
        <span key={k} className="t-fleet__tiprow">
          <span>{k}</span>
          <span className={k === "Address" ? "t-mono" : undefined}>{v}</span>
        </span>
      ))}
      {!rows.length && <span className="t-fleet__tipnone">No details reported yet.</span>}
      <span className="t-fleet__tipfoot">Select for its checks, stacks and connection.</span>
    </span>
  );
}

/** a server found on the LAN and not managed: the ghost render, its address, and Add */
export function Found({ s, onOpen, nms }: { s: Site; onOpen: () => void; nms?: boolean }) {
  return (
    <button type="button" className="t-fleet-found" onClick={onOpen} aria-label={`${s.address || s.name}: not managed. Add it`}>
      <img src={IMG} alt="" draggable={false} />
      <span className="t-fleet-found__text">
        <b className="t-mono">{s.address || s.name}</b>
        <span>{s.role ? s.role.replace(/^./, (x) => x.toUpperCase()) : "A server on the LAN"}</span>
        {nms && <span className="t-fleet__nms">This TOSSI NMS runs here</span>}
      </span>
      <span className="t-fleet-found__add">
        <Icon.plus size={14} /> Add
      </span>
    </button>
  );
}
