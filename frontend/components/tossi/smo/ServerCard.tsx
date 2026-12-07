// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { State } from "@/components/tossi/Summary";
import type { BadgeTone } from "@/utils/smo/model";

// what the card reads of a server's look: the SMO's and the RIC's looks both have it
type Look = {
  name: string; address?: string; kind?: string; fits?: boolean; summary?: string; blocks: string[]; warns?: string[]; fix?: string;
  facts?: { kubernetes?: string; cpu?: string; memory?: string;
    cluster?: { exists?: boolean; nodes?: number; ready?: number; cpu?: number | string; free_cpu?: number | string; mem_gb?: number | string; free_mem_gb?: number | string } };
};

// One server on the SMO's and the RIC's Deploy pages, compact (operator 2026-11-27: "verbosity 8 -> 5"): its address, its verdict, one
// line of what it is, its size, and the FIRST reason it cannot be used. The whole look (every reason, the fix) is in the tooltip.

const kube = (v?: string) => (v && v !== "no cluster reached" ? `K8s ${v.split("+")[0]}` : "");

export function compactFacts(s: Look): string {
  const f = s.facts;
  const c = f?.cluster;
  const size = c?.exists ? `${c.free_cpu} of ${c.cpu} CPU and ${c.free_mem_gb} of ${c.mem_gb} GB free` : f?.cpu && f?.memory ? `${f.cpu} CPU, ${f.memory}` : "";
  return [kube(f?.kubernetes), c?.exists && (c.nodes ?? 0) > 1 ? `${c.ready} of ${c.nodes} nodes ready` : "", size].filter(Boolean).join(", ");
}

/** The name worth showing beside the address: none when it only repeats it ("192-168-1-117") or is the agent's own host. */
export function extraName(s: Look): string {
  if (!s.address) return s.name === "host" ? "" : s.name;
  return s.name === "host" || s.name.replace(/-/g, ".") === s.address ? "" : s.name;
}

export function ServerCard({ s, badge, on, disabled, why, never, rule, onChoose }: {
  s: Look; badge: { text: string; tone: BadgeTone }; on: boolean; disabled: boolean; why?: string; never?: boolean; rule?: string;
  onChoose: () => void;
}) {
  const first = never ? rule ?? "" : s.blocks[0] ?? "";
  const more = never ? s.blocks.length : Math.max(0, s.blocks.length - 1);
  // nothing refuses it: its first condition, in yellow (it can run)
  const cond = !first && (s.warns ?? []).length ? s.warns![0] : "";
  const full = [s.summary, ...(never && rule ? [rule] : []), ...s.blocks, ...(s.warns ?? []), s.fix ?? ""].filter(Boolean).join("\n");
  const facts = compactFacts(s);
  const name = extraName(s);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      aria-disabled={never || undefined}
      className={`t-smo-server t-smo-server--compact${on ? " is-selected" : ""}${s.fits || s.kind === "ours" ? "" : " is-bad"}`}
      disabled={disabled}
      title={[why, full].filter(Boolean).join("\n\n")}
      onClick={() => !on && onChoose()}
    >
      <span className="t-smo-server__head">
        <span className="t-mono t-smo-server__name">{s.address || s.name}</span>
        {name && <span className="t-faint t-mono">{name}</span>}
        {on && <span className="t-smo-server__on">Selected</span>}
      </span>
      <span>
        <State tone={badge.tone === "ok" ? "ok" : badge.tone === "danger" ? "danger" : badge.tone === "warn" ? "warn" : "idle"}>{badge.text}</State>
      </span>
      {s.summary && <span className="t-smo-server__text">{s.summary}</span>}
      {facts && <span className="t-smo-server__facts">{facts}</span>}
      {cond && (
        <span className="t-smo-server__cond">
          {cond}
          {(s.warns ?? []).length > 1 && <span className="t-smo-server__more">{` And ${(s.warns ?? []).length - 1} more.`}</span>}
        </span>
      )}
      {first && (
        <span className="t-smo-server__why">
          {first}
          {more > 0 && <span className="t-smo-server__more">{` And ${more} more.`}</span>}
        </span>
      )}
    </button>
  );
}
