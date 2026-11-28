"use client";

// The Overview's top panel, built on the stacks (operator 2026-11-28: "always 'degraded', not useful: show our stacks"):
// what runs and whether it is healthy, from each one's own interface (the NMS backend's /api/core/status and
// /api/domains/status) — so it reads the same with or without TOSSI Agents. Their diagnoses stay on Incidents.
import { Console, type ConCounter } from "@/components/tossi/console/Console";
import { useCoreStatus, useDomainsStatus } from "@/utils/coreStatus";

type Stack = { key: string; domain: string; name: string; where: string; ok: boolean; note: string };
const num = (v: unknown) => (typeof v === "number" ? v : null);
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

export function StacksPanel({ alarms, ues, side }: { alarms: ConCounter; ues: number | null; side?: React.ReactNode }) {
  const cq = useCoreStatus();
  const dq = useDomainsStatus();
  const c = cq.data;
  const d = dq.data;
  const stacks: Stack[] = [];
  const nfs = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const nfDown = nfs.filter((x) => !x.answers);
  if (c && c.summary.nfs > 0)
    stacks.push({
      key: "core", domain: "Core", name: "TossiCore", where: c.namespace, ok: nfDown.length === 0,
      note: nfDown.length ? `${nfDown.map((x) => x.nf.toUpperCase()).join(", ")} not answering` : `${c.summary.answering}/${c.summary.nfs} NFs`,
    });
  for (const s of list(d?.ran?.data?.stacks))
    stacks.push({ key: `ran-${s.stack}`, domain: String(s.stack).endsWith("-dapp") ? "dApps" : "RAN", name: String(s.stack), where: String(s.address || s.server || ""), ok: true, note: String(s.group ?? "") });
  for (const [k, label] of [["smo", "SMO"], ["ric", "Near-RT RIC"]] as const) {
    const v = d?.[k];
    const x = v?.data ?? {};
    if (v?.answers && x.deployed)
      stacks.push({ key: k, domain: label, name: label, where: String(x.target ?? ""), ok: x.phase === "healthy",
        note: `${x.phase} · ${num(x.pods_up) ?? "—"}/${num(x.pods_total) ?? "—"} pods` });
  }
  const bad = stacks.filter((s) => !s.ok);
  const ranN = stacks.filter((s) => s.domain === "RAN" || s.domain === "dApps").length;
  const parts = [
    c && c.summary.nfs > 0 ? (nfDown.length ? `TossiCore: ${nfDown.length} NF${nfDown.length === 1 ? "" : "s"} not answering` : "TossiCore running") : c ? "No TossiCore deployed" : null,
    d ? `${ranN} RAN stack${ranN === 1 ? "" : "s"} running` : null,
    ...stacks.filter((s) => s.domain === "SMO" || s.domain === "Near-RT RIC").map((s) => `${s.name} ${s.ok ? "healthy" : String(d?.[s.key as "smo" | "ric"]?.data?.phase ?? "not healthy")}`),
  ].filter(Boolean);
  const title = !c && !d ? "Reading the stacks…" : parts.join(" · ");
  const counters: ConCounter[] = [
    { key: "stacks", label: "stacks running", value: c || d ? stacks.length : null, tone: bad.length ? "warn" : "none" },
    { key: "nfs", label: "NFs answering", value: c ? c.summary.answering : null, of: c ? c.summary.nfs : null, tone: nfDown.length ? "danger" : "none" },
    { key: "gnbs", label: "gNBs connected", value: num(c?.summary.gnbs_connected) },
    { key: "sessions", label: "PDU sessions", value: num(c?.summary.pdu_sessions) },
    { key: "ues", label: "UEs connected", value: ues },
    alarms,
  ];
  return (
    <Console label="Network at a glance" title={title} side={side} counters={counters} className="t-ov-mc">
      <div className="t-stackrow" role="list" aria-label="Running stacks">
        {stacks.length === 0 && <span className="t-stackrow__none">{c || d ? "No stack running" : "Reading…"}</span>}
        {stacks.map((s) => (
          <span key={s.key} role="listitem" className={`t-stackrow__item${s.ok ? "" : " is-bad"}`} title={`${s.domain} · ${s.where}`}>
            <b>{s.name}</b>
            <span>{s.domain}{s.where ? ` · ${s.where}` : ""}</span>
            <span>{s.note}</span>
          </span>
        ))}
      </div>
    </Console>
  );
}
