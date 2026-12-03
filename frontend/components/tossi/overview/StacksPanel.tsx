// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The Overview's top panel, built on the stacks (operator 2026-11-28: "always 'degraded', not useful: show our stacks"):
// what runs and whether it is healthy, from each one's own interface (the NMS backend's /api/core/status and
// /api/domains/status) — so it reads the same with or without TOSSI Agents. Their diagnoses stay on Incidents.
import { useState } from "react";
import { Console, type ConCounter } from "@/components/tossi/console/Console";
import { useCoreStatus, useDomainsStatus } from "@/utils/coreStatus";

type Part = { name: string; ok: boolean; note: string };
// state / what / count: the box's three plain lines (operator 2026-11-29: clean, real wording, one count)
type Stack = { key: string; domain: string; name: string; where: string; ok: boolean; note: string; parts: Part[]; state: string; what: string; count: string };
const word = (s: unknown) => { const t = String(s ?? ""); return t ? t[0].toUpperCase() + t.slice(1) : ""; };
const place = (w: string) => (!w || w === "host" ? "this server" : w);
const num = (v: unknown) => (typeof v === "number" ? v : null);
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

/** a SMO / RIC component (the deploy service's view): up when all its pods are */
const compParts = (v: unknown): Part[] =>
  list(v).map((c) => {
    const up = num(c.up) ?? 0;
    const total = num(c.total) ?? 0;
    return { name: String(c.name ?? "?") + (c.namespace ? ` (${c.namespace})` : ""), ok: total > 0 && up >= total, note: `${up}/${total} pods${c.state && c.state !== "running" ? ` · ${c.state}` : ""}` };
  });

export function StacksPanel({ alarms, ues, side }: { alarms: ConCounter; ues: number | null; side?: React.ReactNode }) {
  const cq = useCoreStatus();
  const dq = useDomainsStatus();
  const [open, setOpen] = useState("");
  const c = cq.data;
  const d = dq.data;
  const stacks: Stack[] = [];
  const nfs = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const nfDown = nfs.filter((x) => !x.answers);
  const nfNoKpi = nfs.filter((x) => x.answers && x.why);
  if (c && c.summary.nfs > 0)
    stacks.push({
      key: "core", domain: "Core", name: "TossiCore", where: c.namespace, ok: nfDown.length === 0,
      note: nfDown.length ? `${nfDown.map((x) => x.nf.toUpperCase()).join(", ")} not answering`
        : nfNoKpi.length ? `${nfNoKpi.map((x) => x.nf.toUpperCase()).join(", ")} without KPIs` : `${c.summary.answering}/${c.summary.nfs} NFs`,
      parts: nfs.map((x) => ({ name: x.nf.toUpperCase(), ok: x.answers, note: x.why || (x.kind === "metrics" ? "running · KPIs read" : "running") })),
      state: nfDown.length ? "Problem" : "Running", what: "5G core",
      count: `${c.summary.answering} of ${c.summary.nfs} network functions answer`,
    });
  for (const s of list(d?.ran?.data?.stacks)) {
    const parts = list(s.parts).map((p) => ({ name: String(p.name), ok: p.state === "deployed", note: String(p.state ?? "") }));
    stacks.push({
      key: `ran-${s.stack}`, domain: String(s.stack).endsWith("-dapp") ? "dApps" : "RAN", name: String(s.stack), where: String(s.address || s.server || ""),
      ok: parts.every((p) => p.ok), note: [s.group, s.state && s.state !== "running" ? s.state : ""].filter(Boolean).join(" · "), parts,
      state: word(s.state || "running"), what: `${String(s.stack).endsWith("-dapp") ? "dApps" : "RAN"}${s.group ? ` · ${s.group}` : ""} on ${place(String(s.address || s.server || ""))}`,
      count: `${parts.filter((p) => p.ok).length} of ${parts.length} parts deployed`,
    });
  }
  for (const [k, label] of [["smo", "SMO"], ["ric", "Near-RT RIC"]] as const) {
    const v = d?.[k];
    const x = v?.data ?? {};
    if (v?.answers && x.deployed) {
      const parts = compParts(x.components);
      // healthy only when its service says so AND every component is up (a part down is never shown green)
      stacks.push({ key: k, domain: label, name: label, where: String(x.target ?? ""), ok: x.phase === "healthy" && parts.every((p) => p.ok),
        note: `${x.phase} · ${num(x.pods_up) ?? "—"}/${num(x.pods_total) ?? "—"} pods`, parts,
        state: word(x.phase), what: `${label} on ${place(String(x.target ?? ""))}`,
        count: `${num(x.pods_up) ?? "—"} of ${num(x.pods_total) ?? "—"} pods up` });
    }
  }
  // every part of every stack: core NFs, RAN releases, SMO and RIC components (operator 2026-11-28: "it should contain everyone's")
  const shown = stacks.find((s) => s.key === open);
  const bad = stacks.filter((s) => !s.ok);
  const ranN = stacks.filter((s) => s.domain === "RAN" || s.domain === "dApps").length;
  const parts = [
    c && c.summary.nfs > 0 ? (nfDown.length ? `TossiCore: ${nfDown.length} NF${nfDown.length === 1 ? "" : "s"} not answering` : "TossiCore running") : c ? "No TossiCore deployed" : null,
    d ? `${ranN} RAN stack${ranN === 1 ? "" : "s"} running` : null,
    ...stacks.filter((s) => s.domain === "SMO" || s.domain === "Near-RT RIC").map((s) =>
      s.ok ? `${s.name} healthy` : `${s.name}: ${s.parts.filter((p) => p.ok).length} of ${s.parts.length} components up`),
  ].filter(Boolean);
  const title = !c && !d ? "Reading the stacks…" : parts.join(" · ");
  const counters: ConCounter[] = [
    { key: "healthy", label: "stacks healthy", value: c || d ? stacks.length - bad.length : null, of: c || d ? stacks.length : null, tone: bad.length ? "danger" : "none" },
    { key: "gnbs", label: "gNBs connected", value: num(c?.summary.gnbs_connected) },
    { key: "sessions", label: "PDU sessions", value: num(c?.summary.pdu_sessions) },
    { key: "ues", label: "UEs connected", value: ues },
    alarms,
  ];
  return (
    <Console label="Network at a glance" title={title} side={side} counters={counters} className="t-ov-mc">
      {stacks.length > 0 && (
        <div className="t-stacksum" aria-label="Components up in each stack">
          {stacks.map((s) => {
            const up = s.parts.filter((p) => p.ok).length;
            return (
              <button key={s.key} type="button" className={`t-stacksum__item${up < s.parts.length ? " is-bad" : ""}`} onClick={() => setOpen(open === s.key ? "" : s.key)}
                title={`${s.name}: ${up} of ${s.parts.length} components up — click for which`}>
                <b>{s.name}</b> {s.parts.length ? `${up}/${s.parts.length}` : "—"}
              </button>
            );
          })}
        </div>
      )}
      <div className="t-stackrow" role="list" aria-label="Running stacks">
        {stacks.length === 0 && <span className="t-stackrow__none">{c || d ? "No stack running" : "Reading…"}</span>}
        {stacks.map((s) => (
          <button key={s.key} type="button" role="listitem" aria-expanded={open === s.key} className={`t-stackrow__item${s.ok ? "" : " is-bad"}${open === s.key ? " is-open" : ""}`}
            title={`${s.domain} · ${s.where} — click for its components`} onClick={() => setOpen(open === s.key ? "" : s.key)}>
            <span className="t-stackrow__top"><b>{s.name}</b><span className="t-stackrow__state">{s.state}</span></span>
            <span>{s.what}</span>
            <span>{s.count}</span>
          </button>
        ))}
      </div>
      {shown && (
        <div className="t-stackparts" aria-label={`${shown.name} components`}>
          <div className="t-stackparts__head">{shown.name} · {shown.domain}{shown.where ? ` · ${shown.where}` : ""}</div>
          {shown.parts.length === 0 && <span className="t-stackrow__none">Its service does not list its components.</span>}
          {shown.parts.map((p) => (
            <div key={p.name} className={`t-stackparts__row${p.ok ? "" : " is-bad"}`}>
              <b>{p.name}</b>
              <span>{p.note}</span>
            </div>
          ))}
        </div>
      )}
    </Console>
  );
}
