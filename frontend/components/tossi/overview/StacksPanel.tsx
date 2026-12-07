// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The Overview's stacks summary (operator 2026-11-28: "always 'degraded', not useful: show our stacks"): what runs and
// whether it is healthy, from each one's own interface (the NMS backend's /api/core/status and /api/domains/status) — so
// it reads the same with or without TOSSI Agents. Their diagnoses stay on Incidents.
// H2 (2026-12-03): no panel of its own any more. The Overview shows the headline and these counters in its glance strip;
// each stack's parts are in the Domains table (Details) and under Running.
import { useCoreStatus, useDomainsStatus } from "@/utils/coreStatus";
import type { ConCounter } from "@/components/tossi/console/Console";

type Part = { name: string; ok: boolean };
type Stack = { key: string; domain: string; name: string; ok: boolean; parts: Part[] };
const num = (v: unknown) => (typeof v === "number" ? v : null);
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

/** a SMO / RIC component (the deploy service's view): up when all its pods are */
const compParts = (v: unknown): Part[] =>
  list(v).map((c) => {
    const up = num(c.up) ?? 0;
    const total = num(c.total) ?? 0;
    return { name: String(c.name ?? "?"), ok: total > 0 && up >= total };
  });

export type StacksSummary = {
  /** one line: what runs, or why it cannot be said */
  title: string;
  /** neither source answered: the headline says so, never "Reading…" for good */
  unread: boolean;
  healthy: ConCounter;
  gnbs: ConCounter;
  sessions: ConCounter;
};

export function useStacks(): StacksSummary {
  const cq = useCoreStatus();
  const dq = useDomainsStatus();
  const c = cq.data;
  const d = dq.data;
  const stacks: Stack[] = [];
  const nfs = (c?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const nfDown = nfs.filter((x) => !x.answers);
  if (c && c.summary.nfs > 0)
    stacks.push({ key: "core", domain: "Core", name: "TOSSI Core", ok: nfDown.length === 0, parts: nfs.map((x) => ({ name: x.nf.toUpperCase(), ok: x.answers })) });
  for (const s of list(d?.ran?.data?.stacks)) {
    const parts = list(s.parts).map((p) => ({ name: String(p.name), ok: p.state === "deployed" }));
    stacks.push({ key: `ran-${s.stack}`, domain: String(s.stack).endsWith("-dapp") ? "dApps" : "RAN", name: String(s.stack), ok: parts.every((p) => p.ok), parts });
  }
  for (const [k, label] of [["smo", "SMO"], ["ric", "Near-RT RIC"]] as const) {
    const v = d?.[k];
    const x = v?.data ?? {};
    if (v?.answers && x.deployed) {
      const parts = compParts(x.components);
      // healthy only when its service says so AND every component is up (a part down is never shown green)
      stacks.push({ key: k, domain: label, name: label, ok: x.phase === "healthy" && parts.every((p) => p.ok), parts });
    }
  }
  const bad = stacks.filter((s) => !s.ok);
  const ranN = stacks.filter((s) => s.domain === "RAN" || s.domain === "dApps").length;
  const parts = [
    c && c.summary.nfs > 0 ? (nfDown.length ? `TOSSI Core: ${nfDown.length} NF${nfDown.length === 1 ? "" : "s"} not answering` : "TOSSI Core running") : c ? "No TOSSI Core deployed" : null,
    d ? `${ranN} RAN stack${ranN === 1 ? "" : "s"} running` : null,
    ...stacks
      .filter((s) => s.domain === "SMO" || s.domain === "Near-RT RIC")
      .map((s) => (s.ok ? `${s.name} healthy` : `${s.name}: ${s.parts.filter((p) => p.ok).length} of ${s.parts.length} components up`)),
  ].filter(Boolean);
  const unread = cq.isError && dq.isError;
  const title = !c && !d ? (unread ? "Stack status unavailable: core and domain status not responding" : "Reading stack status…") : parts.join(" · ");
  const known = !!(c || d);
  return {
    title,
    unread,
    healthy: {
      key: "healthy",
      label: "stacks healthy",
      value: known ? stacks.length - bad.length : null,
      of: known ? stacks.length : null,
      tone: bad.length ? "danger" : "none",
      title: bad.length ? `Not healthy: ${bad.map((s) => s.name).join(", ")}` : stacks.length ? stacks.map((s) => s.name).join(", ") : undefined,
    },
    gnbs: { key: "gnbs", label: "gNBs connected", value: num(c?.summary.gnbs_connected), href: "/core/inventory", title: "gNBs connected to the core, from the core's own status" },
    sessions: { key: "sessions", label: "PDU sessions", value: num(c?.summary.pdu_sessions), href: "/core/subscribers", title: "PDU sessions, from the core's own status" },
  };
}
