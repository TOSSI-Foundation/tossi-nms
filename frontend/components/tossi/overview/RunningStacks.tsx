// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { Icon, type IconName } from "@/components/tossi/Icon";
import { useRanPoll } from "@/utils/ran/api";
import { useServers as useSmoServers, useSmoStatus } from "@/utils/smo/api";
import { useServers as useRicServers, useRicStatus, useE2Nodes } from "@/utils/ric/api";
import { useA1, ricWhere } from "@/components/tossi/smo/A1";

// The Overview's main view (operator 2026-11-26): the stacks this NMS deployed and runs now - TOSSI Core, the RAN and ISAC
// stacks, the SMO, the Near-RT RIC - each where it runs and its parts. A part that is fine is a quiet chip; one that is not
// says so. Nothing running: one line pointing to Build your network above.

type Part = { name: string; state: "ok" | "warn" | "bad"; note?: string; group?: string };
type Comp = { name: string; namespace?: string; up?: number; total?: number; state?: string };

// Parts are shown grouped (operator 2026-11-27: "systematic"), under a short heading, in this order; names without the
// prefixes every part of a group repeats and without a pod's random suffix.
const GROUP: Record<string, string> = {
  nonrtric: "Non-RT RIC", onap: "ONAP", smo: "SMO", ricplt: "Platform", ricinfra: "Infrastructure", ricxapp: "xApps",
};
const GROUP_ORDER = ["Network functions", "Non-RT RIC", "SMO", "ONAP", "Platform", "Infrastructure", "xApps", "Operators"];
const groupOf = (ns?: string) => (ns ? GROUP[ns] ?? "Operators" : undefined);
const PREFIX = /^(deployment|statefulset|daemonset)-|^(ricplt|ricxapp|ricinfra)-|^r4-infrastructure-|^onap-|^oran-nonrtric-|^oran-smo-/g;
export const cleanName = (n: string) => {
  let x = n.replace(PREFIX, "").replace(PREFIX, "");
  const m = x.match(/^(.+)-([a-z0-9]{5})$/i);                       // a pod's random suffix (init-net-plnq8)
  if (m && /\d/.test(m[2]) && /[a-z]/i.test(m[2])) x = m[1];
  return x;
};
const partOf = (c: Comp): Part => ({
  name: cleanName(c.name),
  state: c.state === "failed" ? "bad" : c.state === "starting" ? "warn" : "ok",
  note: c.total && c.total > 1 ? `${c.up ?? 0}/${c.total}` : undefined,
  group: groupOf(c.namespace),
});
// the 5G core's network functions; the rest of its parts (MongoDB, Kafka, device plugins ...) are its platform
const NF = new Set(["AMF", "AUSF", "BSF", "CHF", "IMS", "LMF", "MCX", "NEF", "NRF", "NSSF", "NWDAF", "PCF", "SCP", "SENF", "SEPP", "SMF", "SMSF", "UDM", "UDR", "UDSF", "UPF"]);
const corePart = (p: Part): Part => NF.has(p.name.toUpperCase())
  ? { ...p, name: p.name.toUpperCase(), group: "Network functions" }
  : { ...p, name: cleanName(p.name).toLowerCase(), group: "Platform" };
const WIDE_AT = 14;      // a stack with more parts takes a full row, below the others: it never stretches a small one
const FINE = new Set(["healthy", "deployed", "running", "ok"]);
const TONE: Record<string, "ok" | "warn" | "danger" | "info"> = { deploying: "info", starting: "info", partial: "warn", degraded: "warn", failing: "danger", failed: "danger" };

// A link to another stack (A1 from an SMO to a RIC, E2 from gNBs to a RIC): shown under the card's title.
type Tie = { label: string; ok: boolean };

function Groups({ parts }: { parts: Part[] }) {
  // one part per name (replicas folded together: the worst state counts)
  const by = new Map<string, Part>();
  const rank = { ok: 0, warn: 1, bad: 2 } as const;
  for (const p of parts) {
    const k = `${p.group ?? ""}/${p.name}`;
    const was = by.get(k);
    if (!was || rank[p.state] > rank[was.state]) by.set(k, p);
  }
  const groups = new Map<string, Part[]>();
  for (const p of Array.from(by.values())) groups.set(p.group ?? "", [...(groups.get(p.group ?? "") ?? []), p]);
  const order = Array.from(groups.keys()).sort((a, b) => (GROUP_ORDER.indexOf(a) + 100) % 100 - (GROUP_ORDER.indexOf(b) + 100) % 100 || a.localeCompare(b));
  const chips = (list: Part[]) => list.sort((a, b) => a.name.localeCompare(b.name)).map((p) => (
    <span key={p.name} className={`t-part t-part--${p.state}`} title={p.state === "ok" ? "running" : p.state === "warn" ? "starting" : "not running"}>
      {p.name}{p.note && <span className="t-part__n">{p.note}</span>}
    </span>
  ));
  if (order.length === 1) return <span className="t-stack-run__parts">{chips(groups.get(order[0])!)}</span>;
  return (
    <span className="t-part-groups">
      {order.map((g) => (
        <span key={g} className="t-part-group">
          <span className="t-part-group__label">{g || "Other"} <span className="t-part-group__n">{groups.get(g)!.length}</span></span>
          <span className="t-stack-run__parts">{chips(groups.get(g)!)}</span>
        </span>
      ))}
    </span>
  );
}

function StackCard({ icon, name, kind, where, state, parts, href, loading, ties }: {
  icon: IconName; name: string; kind: string; where: string; state?: string; parts: Part[] | null; href: string; loading?: boolean; ties?: Tie[];
}) {
  const I = Icon[icon];
  const bad = (parts ?? []).filter((p) => p.state !== "ok").length;
  const wide = (parts?.length ?? 0) > WIDE_AT;
  return (
    <Link href={href} className={`t-stack-run${wide ? " t-stack-run--wide" : ""}`}>
      <span className="t-stack-run__head">
        <span className="t-stack-run__icon"><I size={18} /></span>
        <span className="t-stack-run__title">
          <b>{name}</b>
          <span className="t-faint">{kind} · on <b className="t-mono">{where}</b></span>
        </span>
        {state && !FINE.has(state) && <Pill tone={TONE[state] ?? "info"} dot={false}>{state}</Pill>}
        <Icon.chevronRight size={15} />
      </span>
      {ties && ties.length > 0 && (
        <span className="t-stack-run__ties">
          {ties.map((t) => <span key={t.label} className={t.ok ? "" : "is-warn"}>{t.label}</span>)}
        </span>
      )}
      {loading || parts === null ? (
        <span className="t-faint">Reading its parts…</span>
      ) : parts.length === 0 ? (
        <span className="t-faint">No parts reported.</span>
      ) : (
        <Groups parts={parts} />
      )}
      {bad > 0 && <span className="t-stack-run__foot">{bad} part{bad > 1 ? "s" : ""} not running</span>}
    </Link>
  );
}

function SmoCard({ name, address }: { name: string; address: string }) {
  const st = useSmoStatus(name, 10_000);
  const a1 = useA1(name);
  const comps = (st.data as { components?: Comp[]; phase?: string } | undefined);
  // A1: the Near-RT RICs this SMO controls (the operator's choice on the Deploy page)
  const ties: Tie[] = (a1.data?.rics ?? []).filter((r) => r.chosen).map((r) => ({ label: `A1 → RIC on ${ricWhere(r) || r.name}`, ok: r.available && !r.gone }));
  return <StackCard icon="coordinator" name="TOSSI SMO" kind="SMO" where={address || name} state={comps?.phase}
    parts={comps ? (comps.components ?? []).map(partOf) : null} href="/smo/overview" loading={st.isLoading} ties={ties} />;
}

function RicCard({ name, address, only }: { name: string; address: string; only: boolean }) {
  const st = useRicStatus(name, 10_000);
  const a1 = useA1("");
  const e2 = useE2Nodes(15_000);
  const comps = (st.data as { components?: Comp[]; phase?: string } | undefined);
  const ties: Tie[] = [];
  const mine = a1.data?.rics.find((r) => r.server === name);
  const holder = mine ? (mine.chosen ? a1.data!.smo : mine.held_by[0] || "") : "";
  if (holder) ties.push({ label: `A1 ← SMO on ${a1.data!.smos.find((x) => x.name === holder)?.address || holder}`, ok: true });
  // E2: the RIC agent lists the nodes of one RIC (the selected server's): shown only when this is the only RIC
  const nodes = only && e2.data?.ok ? e2.data.nodes : null;
  if (nodes) {
    const up = nodes.filter((n) => /connected/i.test(n.status) && !/dis/i.test(n.status)).length;
    ties.push({ label: nodes.length ? `E2: ${up}/${nodes.length} node${nodes.length > 1 ? "s" : ""} connected` : "E2: no gNB connected", ok: nodes.length > 0 && up === nodes.length });
  }
  return <StackCard icon="servers" name="TOSSI NRT RIC" kind="Near-RT RIC" where={address || name} state={comps?.phase}
    parts={comps ? (comps.components ?? []).map(partOf) : null} href="/ric/overview" loading={st.isLoading} ties={ties} />;
}

// One line per stack that is not fine, above the cards (nothing when all are): the operator sees what needs them first.
type Issue = { key: string; what: string; where: string; href: string; bad: boolean };
const BAD = new Set(["failing", "failed"]);

type RanRun = { stack: string; group: string; server: string; address: string; state: string; parts?: { name: string; state: string }[] };
const helmPart = (x: { name: string; state: string }): Part => ({ name: x.name, state: x.state === "deployed" ? "ok" : x.state === "failed" ? "bad" : "warn" });
const ipOf = (s: string) => (/^\d+-\d+-\d+-\d+$/.test(s) ? s.replace(/-/g, ".") : s);

export function RunningStacks({ core }: { core: { server: string; parts: Part[] | null } | null }) {
  const ran = useRanPoll<{ running: RanRun[] }>("/api/deploy/running", 15000);
  const smo = useSmoServers();
  const ric = useRicServers();
  const up = (x?: { facts?: { phase?: string } }) => !!x?.facts?.phase && x.facts.phase !== "idle";
  const smos = (smo.data?.servers ?? []).filter(up);
  const rics = (ric.data?.servers ?? []).filter(up);
  const rans = ran.data?.running ?? [];
  const none = !core && rans.length === 0 && smos.length === 0 && rics.length === 0;
  const issues: Issue[] = [];
  const coreBad = (core?.parts ?? []).filter((p) => p.state !== "ok");
  if (core && coreBad.length) issues.push({ key: "core", what: `TOSSI Core: ${coreBad.map((p) => p.name).join(", ")} not running`, where: core.server, href: "/core/deploy", bad: coreBad.some((p) => p.state === "bad") });
  for (const r of rans) {
    const off = (r.parts ?? []).filter((x) => x.state !== "deployed");
    if (!FINE.has(r.state) || off.length)
      issues.push({ key: `ran/${r.server}/${r.stack}`, what: `${r.stack}: ${off.length ? `${off.map((x) => x.name).join(", ")} not running` : r.state}`,
        where: r.address || ipOf(r.server), href: r.group === "ISAC" ? "/ran/isac" : "/ran/overview", bad: BAD.has(r.state) || off.some((x) => x.state === "failed") });
  }
  for (const [list, label, href] of [[smos, "TOSSI SMO", "/smo/overview"], [rics, "TOSSI NRT RIC", "/ric/overview"]] as const) {
    for (const x of list) {
      const ph = x.facts?.phase ?? "";
      if (ph && !FINE.has(ph)) issues.push({ key: `${label}/${x.name}`, what: `${label}: ${ph}`, where: x.address || x.name, href, bad: BAD.has(ph) });
    }
  }
  return (
    <Card className="t-boxcard t-ov-running">
      <CardHead title={<span role="heading" aria-level={2}>Running</span>} meta="deployed by this NMS, monitored by TOSSI Agents" />
      <div className="t-card__body">
        {none ? (
          <Empty icon="servers" title="Nothing deployed yet">Deploy a stack from Network deployment below.</Empty>
        ) : (
          <>
          {issues.length > 0 && (
            <div className="t-ov-attention" role="status">
              <span className="t-ov-attention__title">Needs attention</span>
              {issues.map((i) => (
                <Link key={i.key} href={i.href} className={`t-ov-attention__item${i.bad ? " is-bad" : ""}`}>
                  {i.what} <span className="t-faint">on <span className="t-mono">{i.where}</span></span>
                </Link>
              ))}
            </div>
          )}
          <div className="t-stack-runs">
            {core && <StackCard icon="core" name="TOSSI Core" kind="5G core" where={core.server || "this server"} parts={core.parts && core.parts.map(corePart)} href="/core/deploy" />}
            {rans.map((r) => (
              <StackCard key={`${r.server}/${r.stack}`} icon={r.group === "ISAC" ? "signal" : "tower"} name={r.stack}
                kind={r.group === "ISAC" ? "ISAC" : "TOSSI RAN"} where={r.address || ipOf(r.server)} state={r.state}
                parts={(r.parts ?? []).map(helmPart)} href={r.group === "ISAC" ? "/ran/isac" : "/ran/overview"} />
            ))}
            {smos.map((s) => <SmoCard key={s.name} name={s.name} address={s.address ?? ""} />)}
            {rics.map((s) => <RicCard key={s.name} name={s.name} address={s.address ?? ""} only={rics.length === 1} />)}
          </div>
          </>
        )}
      </div>
    </Card>
  );
}
