"use client";

import { Suspense } from "react";
import { RanNetTabs } from "@/components/tossi/ran/tabs/RanTab";
import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import Link from "next/link";
import { Card, dur, Empty, PageHead, Pill, Term } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { Console, ConCells, ConLine, ConMeters, ConShare, type ConCounter, type ConPart } from "@/components/tossi/console/Console";
import { CellConfig, DL, ONE, RanSeverity, UL } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { aggregate, cellTiles, ChartCard, reportSlots, Section, Tiles } from "@/components/tossi/ran/net/RanCharts";
import { alarmsOn, alarmTone, alarmWords, axisOf, cqiParts, freshness, lastKnown, ProcPill, replacementOf, series } from "@/components/tossi/ran/net/common";
import { UeExplorer } from "@/components/tossi/ran/net/UeExplorer";
import { objectHref } from "@/components/tossi/ran/ops/shared";
import { agoS, plmnText, useRanState, type Cell, type Proc, type State } from "@/utils/ran/api";

const GNB = /\/(gnb|odu|odu_high|ocu)$/;
// what such a process is, by its binary: a whole gNB, or the CU or DU of a split one ("gNB #4", "CU #5")
const ROLE: Record<string, string> = { gnb: "gNB", ocu: "CU", odu: "DU", odu_high: "DU-high" };
const nameOf = (p: Proc) => `${ROLE[p.binary.split("/").pop() ?? ""] ?? "gNB"} #${p.id}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// the alarms list: the worst first, then the newest
const RANK: Record<string, number> = { critical: 0, major: 1, minor: 2, info: 3 };
const SHOWN = 8;
// a gNB fact's label, with its meaning on hover
const FACT_TERM: Record<string, string> = { PLMN: "PLMN", TAC: "TAC", "AMF (N2)": "N2", "Remote control": "Remote control" };
const uniq = <T,>(xs: T[]) => Array.from(new Set(xs));
/** The network a gNB serves, from its config's cells: its PLMNs and TACs. */
const networkOf = (p: Proc) => {
  const cells = p.peers?.cells ?? [];
  return {
    plmn: uniq(cells.map((c) => c.plmn).filter((x): x is string => !!x)).map(plmnText).join(", "),
    tac: uniq(cells.map((c) => c.tac).filter((x): x is number => x != null)).join(", "),
  };
};

function OverviewConsole({ s, failing }: { s: State; failing: boolean }) {
  const cells = s.cells;
  // the newest scheduler report of any cell: a RAN whose cells all stopped reporting reads as old, not as now
  const newest = cells.length ? Math.max(...cells.map((c) => c.ts)) : undefined;
  const live = cells.filter((c) => !c.stale);
  // with no cell reporting, the last known numbers of the stale ones, marked as such
  const shown = live.length ? live : cells;
  const stale = cells.length > 0 && (!live.length || failing);
  const procs = s.procs;
  const running = procs.filter((p) => p.state === "running");
  // a failure a running process has taken over from is history, as the backend treats it (no alarm stays active)
  const failed = procs.filter((p) => p.state === "failed" && !replacementOf(p, procs, s.alarms));
  const replaced = procs.filter((p) => p.state === "failed" && replacementOf(p, procs, s.alarms));
  const gnbs = running.filter((p) => GNB.test(p.binary));
  const alarms = s.alarms;
  const crit = alarms.filter((a) => a.severity === "critical").length;
  const major = alarms.filter((a) => a.severity === "major").length;
  const minor = alarms.filter((a) => a.severity === "minor").length;
  const ues = shown.flatMap((c) => c.ues);
  const sum = (f: (c: Cell) => number) => shown.reduce((t, c) => t + f(c), 0);
  const covers = !cells.length
    ? undefined
    : live.length === cells.length
      ? "Every cell, summed"
      : live.length
        ? `The ${plural(live.length, "reporting cell")}, summed; ${cells.length - live.length} not reporting`
        : "Last known: no cell is reporting";

  const title = !cells.length
    ? gnbs.length
      ? `${gnbs.length === 1 ? nameOf(gnbs[0]) : plural(gnbs.length, "RAN process", "RAN processes")} running, no cell metrics yet`
      : "No gNB running"
    : live.length === cells.length
      ? cells.length === 1
        ? "The cell is reporting"
        : `All ${cells.length} cells reporting`
      : `${cells.length - live.length} of ${plural(cells.length, "cell")} not reporting`;
  // what this RAN is, in one line: the running gNB, the network it serves and its core
  const g = gnbs[0];
  const net0 = g ? networkOf(g) : null;
  const sub = g
    ? [gnbs.length > 3 ? `${gnbs.slice(0, 3).map(nameOf).join(", ")} and ${gnbs.length - 3} more` : gnbs.map(nameOf).join(", "), net0?.plmn && `PLMN ${net0.plmn}`, net0?.tac && `TAC ${net0.tac}`, g.peers?.amf && `AMF ${g.peers.amf}`]
        .filter(Boolean)
        .join(" · ")
    : alarms.length
      ? `${plural(alarms.length, "active alarm")}${crit ? `, ${crit} critical` : major ? `, ${major} major` : ""}`
      : "No active alarm";

  const counters: ConCounter[] = [
    {
      key: "cells",
      label: "cells reporting",
      value: live.length,
      of: cells.length,
      tone: !cells.length ? "none" : live.length === cells.length ? "ok" : "warn",
      stale: failing,
      href: "/ran/cells",
      title: "Cells whose scheduler reports are current",
    },
    {
      key: "ues",
      label: "UEs connected",
      value: cells.length ? ues.length : null,
      stale,
      href: "/ran/ues",
      title:
        live.length === cells.length
          ? "UEs in the cells' latest reports"
          : live.length
            ? `UEs in the latest reports of the ${plural(live.length, "reporting cell")}; ${cells.length - live.length} not reporting`
            : "Last known: no cell is reporting",
    },
    { key: "dl", label: "downlink", value: cells.length ? sum((c) => c.dl_bps) / 1e6 : null, decimals: 1, unit: " Mbit/s", stale, title: covers },
    { key: "ul", label: "uplink", value: cells.length ? sum((c) => c.ul_bps) / 1e6 : null, decimals: 1, unit: " Mbit/s", stale, title: covers },
    {
      key: "alarms",
      label: "active alarms",
      value: alarms.length,
      // as on Alarms & events: critical or major red, minor amber; a warning is neutral, and only none at all is green
      tone: crit || major ? "danger" : minor ? "warn" : alarms.length ? "none" : "ok",
      stale: failing,
      href: "/ran/alarms",
      title: `${crit} critical, ${major} major, ${minor} minor, ${alarms.length - crit - major - minor} warning`,
    },
    {
      key: "procs",
      // the RAN backend's own host only (RAN servers counts the RAN processes of every server)
      label: failed.length ? `RAN processes running on the RAN host, ${failed.length} failed` : "RAN processes running on the RAN host",
      value: running.length,
      of: procs.length,
      tone: failed.length ? "danger" : running.length ? "ok" : "none",
      stale: failing,
      href: "/deploy?view=ran",
      title: `gNB, CU, DU and other RAN processes on the RAN backend's host, of all it lists${failed.length ? `; ${failed.length} failed, still listed` : ""}${
        replaced.length ? `; ${replaced.map((p) => `#${p.id} failed and was replaced by #${replacementOf(p, procs, s.alarms)?.id}`).join(", ")}` : ""
      }. RAN servers counts every server.`,
    },
  ];

  const net = aggregate(shown);
  const dl = series(net, "dl", 1e-6);
  const ul = series(net, "ul", 1e-6);
  const cellTilesParts: ConPart[] = cells.map((c) => {
    const lastS = c.history[c.history.length - 1];
    const bad = ((lastS?.dl_bler as number | null | undefined) ?? 0) > 0.1 || ((lastS?.ul_bler as number | null | undefined) ?? 0) > 0.1;
    // its active alarms and its UEs' colour it as the alarm list does: a cell with a major alarm on it is not green
    const on = alarmsOn(c.pci, alarms);
    const at = alarmTone(on);
    return {
      key: `${c.endpoint}/${c.pci}`,
      label: `PCI ${c.pci}`,
      value: 1,
      tone: at === "danger" ? "danger" : c.stale ? "idle" : bad || at === "warn" ? "warn" : failing ? "idle" : "ok",
      title: `PCI ${c.pci} on ${c.endpoint}: ${c.stale ? `not reporting, last report ${agoS(c.ts)}` : `${plural(c.ues.length, "UE")}${bad ? ", BLER over 10 %" : ""}`}${
        on.length ? `; ${alarmWords(on)}: ${on.map((a) => `${a.text} (${a.source})`).join(", ")}` : ""
      }`,
    };
  });
  const prb = live.flatMap((c) => {
    const last = c.history[c.history.length - 1];
    return (["dl_prb", "ul_prb"] as const)
      .filter((k) => typeof last?.[k] === "number")
      .map((k) => {
        const v = last[k] as number;
        return { key: `${c.endpoint}/${c.pci}/${k}`, label: `PCI ${c.pci} ${k === "dl_prb" ? "DL" : "UL"}`, value: v, unit: " %", tone: v >= 95 ? ("danger" as const) : v >= 80 ? ("warn" as const) : ("teal" as const) };
      });
  });

  return (
    <Console ran label="TOSSI RAN at a glance" title={lastKnown(title, failing)} sub={sub} side={freshness(failing, newest)} counters={counters}>
      {dl.values.length > 0 && (
        <ConLine
          title="Network throughput"
          series={[
            { name: "DL", values: dl.values },
            { name: "UL", values: ul.values },
          ]}
          unit=" Mbit/s"
          decimals={1}
          axis={axisOf(dl.times)}
        />
      )}
      {ues.length > 0 && <ConShare title="UEs by CQI" parts={cqiParts(ues)} unit="UEs" />}
      <ConCells title="Cells" cells={cellTilesParts} meta={`${live.length} reporting · ${cells.length - live.length} not`} empty="No cell reported yet" />
      {prb.length > 0 && <ConMeters title="PRB usage, latest report" rows={prb} />}
    </Console>
  );
}

function Overview() {
  const q = useRanState();
  const s = q.data;
  if (!s)
    return (
      <>
        <PageHead title="RAN overview" sub="Live from the RAN backend: the gNB, its cells and every UE." />
        <RanNetTabs />
        <div className="t-grid t-ov-metrics">
          <ServiceSwitch unit="tossi-ran-deploy" label="RAN deploy agent" what="the TOSSI RAN deploy agent" invalidate={["ran"]}
            stopDetail="Deploying and stopping RAN stacks, their checks and the agent chat stop until it is started again; running stacks keep running." />
        </div>
        {q.error ? (
          <RanProblem error={q.error} what="RAN state" />
        ) : (
          <Card>
            <Empty icon="radio" title="Reading TOSSI RAN" />
          </Card>
        )}
      </>
    );
  const failing = q.isError;
  const cells = s.cells;
  const live = cells.filter((c) => !c.stale);
  const alarms = [...s.alarms].sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) || b.raised - a.raised);
  const running = s.procs.filter((p) => p.state === "running");
  // running first, then failed (one something replaced shows as history) and stopping; a stopped one is on RAN deploy
  const listed = [...running, ...s.procs.filter((p) => p.state === "failed" || p.state === "stopping")];
  const net = aggregate(live.length ? live : cells).map((x) => ({
    ...x,
    dl: x.dl / 1e6,
    ul: x.ul / 1e6,
    dl_bler: x.dl_bler == null ? null : 100 * x.dl_bler,
    ul_bler: x.ul_bler == null ? null : 100 * x.ul_bler,
  }));
  const gnbs = running.filter((p) => GNB.test(p.binary));
  // the network's quality from its latest reports; cells, UEs, rates, processes and alarms are on the console
  const tileCells = live.length ? live : cells;
  const tiles = cellTiles(aggregate(tileCells), tileCells.length > 1, reportSlots(tileCells)).slice(3);
  const span = net.length > 1 ? dur(net[net.length - 1].t - net[0].t) : "";

  return (
    <>
      <PageHead
        title="RAN overview"
        sub="Live gNB, cells and UEs."
      />
      <RanNetTabs />
      <div className="t-grid t-ov-metrics">
        <ServiceSwitch unit="tossi-ran-deploy" label="RAN deploy agent" what="the TOSSI RAN deploy agent" invalidate={["ran"]}
          stopDetail="Deploying and stopping RAN stacks, their checks and the agent chat stop until it is started again; running stacks keep running." />
      </div>
      <OverviewConsole s={s} failing={failing} />
      <RanStale show={failing} at={q.dataUpdatedAt} error={q.error} />
      {!failing && cells.length > 0 && !live.length && (
        <div className="t-banner t-banner--warn t-ran-stale" role="status">
          <Icon.clock size={18} />
          {`No cell has reported for ${agoS(Math.max(...cells.map((c) => c.ts))).replace(" ago", "")}. The numbers and charts below are the cells' last reports.`}
        </div>
      )}

      <div className="t-stack">
        <Tiles items={tiles} />

        {net.length > 1 && (
          <p className="t-ran-hint t-ran-chartsnote">
            {`${
              live.length > 1 ? "Every reporting cell together" : live.length === 1 ? (cells.length > 1 ? "The reporting cell" : "The cell") : cells.length > 1 ? "The cells' last reports together" : "The cell's last reports"
            }, last ${span}.`}
          </p>
        )}
        <div className="t-ran-charts t-ran-charts--wide">
          <ChartCard title="Throughput" unit="Mbit/s" data={net} min={0} series={[{ key: "dl", label: "DL", color: DL }, { key: "ul", label: "UL", color: UL }]} />
          <ChartCard title="PRB usage" unit="%" data={net} min={0} series={[{ key: "dl_prb", label: "DL", color: DL }, { key: "ul_prb", label: "UL", color: UL }]} />
          <ChartCard title="BLER" unit="%" data={net} min={0} series={[{ key: "dl_bler", label: "DL", color: DL }, { key: "ul_bler", label: "UL", color: UL }]} />
          <ChartCard title="Connected UEs" data={net} min={0} fmt={(v) => v.toFixed(0)} series={[{ key: "ues", label: "UEs", color: ONE }]} />
        </div>

        {gnbs.length === 0 && (
          <Section title="gNB">
            <Empty icon="radio" title="No gNB running">
              Start one from <Link href="/deploy?view=ran">Deploy, RAN tab</Link>, or a test gNB (rfsim) from the <Link href="/ran/uesim">UE simulator</Link>.
            </Empty>
          </Section>
        )}
        {gnbs.map((p) => {
          const id = networkOf(p);
          return (
            <Section
              key={p.id}
              title={nameOf(p)}
              meta={`${p.binary.split("/").pop()} · ${plural((p.peers?.cells ?? []).length, "cell")}`}
              actions={
                <>
                  {/* the remote-control link carries the metrics: without it the cells' numbers stop */}
                  <Pill tone={p.link_up ? "ok" : "warn"}>{p.link_up ? "remote control connected" : "remote control down: no metrics"}</Pill>
                  <Link href="/ran/cells" className="t-btn t-btn--sm">
                    All cell KPIs
                  </Link>
                </>
              }
            >
              <dl className="t-ran-facts">
                {(
                  [
                    ["Running for", agoS(p.started).replace(" ago", "")],
                    ["PLMN", id.plmn || "—"],
                    ["TAC", id.tac || "—"],
                    ["AMF (N2)", p.peers?.amf ?? "from the CU"],
                    ["Radio", p.peers?.rus?.length ? `O-RU ${p.peers.rus.join(", ")}` : p.peers?.sdr ?? "—"],
                    ["Remote control", p.endpoint ?? "off"],
                    ["Config", p.config.split("/").pop() ?? p.config],
                    ["Build", p.binary.split("/apps/")[0]],
                  ] as [string, string][]
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt>{FACT_TERM[k] ? <Term t={FACT_TERM[k]}>{k}</Term> : k}</dt>
                    <dd className="t-mono" title={v}>
                      {v}
                    </dd>
                  </div>
                ))}
              </dl>
              {(p.peers?.cells ?? []).map((c) => {
                const m = cells.find((x) => x.pci === c.pci && x.endpoint === p.endpoint);
                const prbs = m && typeof m.metrics.nof_prbs === "number" ? m.metrics.nof_prbs : undefined;
                return (
                  <div key={c.pci} className="t-ran-gnbcell">
                    {/* an h2: the card titles are not headings, so an h3 would skip a level */}
                    <h2 className="t-ran-h3">
                      Cell <Term t="PCI" /> {c.pci}
                      <span className="t-muted">
                        {" "}
                        · {!m ? "no metrics" : m.stale ? `not reporting for ${agoS(m.ts).replace(" ago", "")}` : `on air, ${plural(m.ues.length, "UE")}`}
                        {alarmsOn(c.pci, alarms).length > 0 && `, ${alarmWords(alarmsOn(c.pci, alarms))}`}
                      </span>
                      {m && p.endpoint && (
                        <Link className="t-ran-h3__link" href={`/ran/cells?ep=${encodeURIComponent(p.endpoint)}&pci=${c.pci}`}>
                          Open in Cells
                        </Link>
                      )}
                    </h2>
                    <CellConfig cfg={c} prbs={prbs} />
                  </div>
                );
              })}
            </Section>
          );
        })}

        <UeExplorer />

        <div className="t-ran-pair">
          <Section
            title="Active alarms"
            meta="TOSSI RAN's own"
            actions={
              <>
                <Link href="/ran/alarms" className="t-btn t-btn--sm">
                  RAN alarms and events
                </Link>
                <Link href="/alarms" className="t-btn t-btn--sm">
                  Every domain
                </Link>
              </>
            }
          >
            {alarms.length === 0 ? (
              <Empty icon="bell" title={failing ? "No active alarm when TOSSI RAN last answered" : "No active alarm"} />
            ) : (
              <ul className="t-ran-list">
                {alarms.slice(0, SHOWN).map((a) => (
                  <li key={a.id}>
                    <RanSeverity a={a} />
                    <span className="t-ran-list__main">
                      <span className="t-ran-list__title">{a.text}</span>
                      <span className="t-ran-list__sub">
                        {objectHref(a.source) ? <Link href={objectHref(a.source) as string}>{a.source}</Link> : a.source} · {agoS(a.raised)}
                      </span>
                    </span>
                  </li>
                ))}
                {alarms.length > SHOWN && (
                  <li>
                    <Link href="/ran/alarms">{`and ${alarms.length - SHOWN} more on Alarms & events`}</Link>
                  </li>
                )}
              </ul>
            )}
          </Section>
          <Section title="Processes and links" actions={<Link href="/deploy?view=ran" className="t-btn t-btn--sm">RAN deploy</Link>}>
            {!listed.length && !s.links.length ? (
              <Empty icon="servers" title="Nothing running" />
            ) : (
              <ul className="t-ran-list">
                {listed.map((p) => (
                  <li key={p.id}>
                    <ProcPill p={p} procs={s.procs} alarms={s.alarms} />
                    <span className="t-ran-list__main">
                      <span className="t-ran-list__title">
                        {p.binary.split("/").pop()} #{p.id}
                      </span>
                      {/* a process's link is its endpoint's, shared with whatever runs there now: shown only while it runs */}
                      <span className="t-ran-list__sub t-mono" title={p.config}>
                        {p.config}
                        {p.state === "running" && p.endpoint ? ` · ws://${p.endpoint}` : ""}
                      </span>
                    </span>
                    <span className="t-faint t-ran-list__end">{p.state === "running" ? `up ${agoS(p.started).replace(" ago", "")}` : `started ${agoS(p.started)}`}</span>
                  </li>
                ))}
                {s.links.map((l) => (
                  <li key={l.endpoint}>
                    <Pill tone={l.up ? "ok" : "idle"}>{l.up ? "connected" : "not connected"}</Pill>
                    <span className="t-ran-list__main">
                      <span className="t-ran-list__title t-mono">ws://{l.endpoint}</span>
                      <span className="t-ran-list__sub">Remote control</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

// TOSSI RAN: the gNB, its cells and every UE (the RAN UI's Overview).
export default function RanOverviewPage() {
  return (
    <div className="t-ran-net">
      <Suspense fallback={null}>
        <Overview />
      </Suspense>
    </div>
  );
}
