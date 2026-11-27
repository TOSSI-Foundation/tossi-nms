"use client";

import Link from "next/link";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { Icon, type IconName } from "@/components/tossi/Icon";
import { useRanPoll } from "@/utils/ran/api";
import { useServers as useSmoServers, useSmoStatus } from "@/utils/smo/api";
import { useServers as useRicServers, useRicStatus } from "@/utils/ric/api";

// The Overview's main view (operator 2026-11-26): the stacks this NMS deployed and runs now - TossiCore, the RAN and ISAC
// stacks, the SMO, the Near-RT RIC - each where it runs and its parts. A part that is fine is a quiet chip; one that is not
// says so. Nothing running: one line pointing to Build your network above.

type Part = { name: string; state: "ok" | "warn" | "bad"; note?: string };
type Comp = { name: string; namespace?: string; up?: number; total?: number; state?: string };
const partOf = (c: Comp): Part => ({
  name: c.name,
  state: c.state === "failed" ? "bad" : c.state === "starting" ? "warn" : "ok",
  note: c.total && c.total > 1 ? `${c.up ?? 0}/${c.total}` : undefined,
});
const FINE = new Set(["healthy", "deployed", "running", "ok"]);
const TONE: Record<string, "ok" | "warn" | "danger" | "info"> = { deploying: "info", starting: "info", partial: "warn", degraded: "warn", failing: "danger", failed: "danger" };

function StackCard({ icon, name, kind, where, state, parts, href, loading }: {
  icon: IconName; name: string; kind: string; where: string; state?: string; parts: Part[] | null; href: string; loading?: boolean;
}) {
  const I = Icon[icon];
  const bad = (parts ?? []).filter((p) => p.state !== "ok").length;
  return (
    <Link href={href} className="t-stack-run">
      <span className="t-stack-run__head">
        <span className="t-stack-run__icon"><I size={18} /></span>
        <span className="t-stack-run__title">
          <b>{name}</b>
          <span className="t-faint">{kind} · on <b className="t-mono">{where}</b></span>
        </span>
        {state && !FINE.has(state) && <Pill tone={TONE[state] ?? "info"} dot={false}>{state}</Pill>}
        <Icon.chevronRight size={15} />
      </span>
      <span className="t-stack-run__parts">
        {loading || parts === null ? (
          <span className="t-faint">Reading its parts…</span>
        ) : parts.length === 0 ? (
          <span className="t-faint">No parts reported.</span>
        ) : (
          parts.map((p) => (
            <span key={p.name} className={`t-part t-part--${p.state}`} title={p.state === "ok" ? "running" : p.state === "warn" ? "starting" : "not running"}>
              {p.name}{p.note && <span className="t-part__n">{p.note}</span>}
            </span>
          ))
        )}
      </span>
      {bad > 0 && <span className="t-stack-run__foot">{bad} part{bad > 1 ? "s" : ""} not running</span>}
    </Link>
  );
}

function SmoCard({ name, address }: { name: string; address: string }) {
  const st = useSmoStatus(name, 10_000);
  const comps = (st.data as { components?: Comp[]; phase?: string } | undefined);
  return <StackCard icon="coordinator" name="TOSSI SMO" kind="SMO" where={address || name} state={comps?.phase}
    parts={comps ? (comps.components ?? []).map(partOf) : null} href="/smo/overview" loading={st.isLoading} />;
}

function RicCard({ name, address }: { name: string; address: string }) {
  const st = useRicStatus(name, 10_000);
  const comps = (st.data as { components?: Comp[]; phase?: string } | undefined);
  return <StackCard icon="servers" name="TOSSI NRT RIC" kind="Near-RT RIC" where={address || name} state={comps?.phase}
    parts={comps ? (comps.components ?? []).map(partOf) : null} href="/ric/overview" loading={st.isLoading} />;
}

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
  return (
    <Card className="t-boxcard t-ov-running">
      <CardHead title={<span role="heading" aria-level={2}>Running</span>} meta="deployed by this NMS, watched by the TOSSI agents" />
      <div className="t-card__body">
        {none ? (
          <Empty icon="servers" title="Nothing deployed yet">Deploy a stack from Build your network above.</Empty>
        ) : (
          <div className="t-stack-runs">
            {core && <StackCard icon="core" name="TossiCore" kind="5G core" where={core.server || "this server"} parts={core.parts} href="/deploy" />}
            {rans.map((r) => (
              <StackCard key={`${r.server}/${r.stack}`} icon={r.group === "ISAC" ? "signal" : "tower"} name={r.stack}
                kind={r.group === "ISAC" ? "ISAC" : "TossiRAN"} where={r.address || ipOf(r.server)} state={r.state}
                parts={(r.parts ?? []).map(helmPart)} href={r.group === "ISAC" ? "/isac" : "/ran/overview"} />
            ))}
            {smos.map((s) => <SmoCard key={s.name} name={s.name} address={s.address ?? ""} />)}
            {rics.map((s) => <RicCard key={s.name} name={s.name} address={s.address ?? ""} />)}
          </div>
        )}
      </div>
    </Card>
  );
}
