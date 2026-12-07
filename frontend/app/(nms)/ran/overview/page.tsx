// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import { RanNetTabs } from "@/components/tossi/ran/tabs/RanTab";
import Link from "next/link";
import { Card, dur, Empty, PageHead, Term } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConShare } from "@/components/tossi/console/Console";
import { State as Dot, Summary, type Tally } from "@/components/tossi/Summary";
import { CellConfig, DL, ONE, RanSeverity, UL } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { aggregate, cellTiles, ChartCard, reportSlots, Section, Tiles, UeList } from "@/components/tossi/ran/net/RanCharts";
import { alarmsOn, alarmTone, alarmWords, cqiOf, cqiParts, cqiPoor, lastKnown, ProcPill, replacementOf } from "@/components/tossi/ran/net/common";
import { ueBad, ueWeak, useRanUes } from "@/components/tossi/ran/net/UeExplorer";
import { objectHref } from "@/components/tossi/ran/ops/shared";
import { agoS, hex, mbps, pct, plmnText, useRanState, type Alarm, type Cell, type CellCfg, type Proc, type State } from "@/utils/ran/api";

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

function OverviewGlance({ s, failing }: { s: State; failing: boolean }) {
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
        .join(", ")
    : alarms.length
      ? `${plural(alarms.length, "active alarm")}${crit ? `, ${crit} critical` : major ? `, ${major} major` : ""}`
      : "No active alarm";

  const dl = sum((c) => c.dl_bps) / 1e6;
  const ul = sum((c) => c.ul_bps) / 1e6;
  const sev = [crit && `${crit} critical`, major && `${major} major`, minor && `${minor} minor`, alarms.length - crit - major - minor && `${alarms.length - crit - major - minor} warning`].filter(Boolean).join(", ");
  const tallies: Tally[] = [
    {
      k: "cells",
      label: "Cells reporting",
      n: cells.length ? live.length : null,
      tone: cells.length && live.length < cells.length ? "warn" : undefined,
      means: cells.length ? (live.length < cells.length ? `Out of ${cells.length}, ${cells.length - live.length} not reporting` : `Out of ${cells.length}`) : "No cell yet",
      href: "/ran/cells",
      title: "Cells whose scheduler reports are current",
    },
    {
      k: "ues",
      label: "UEs connected",
      n: cells.length ? ues.length : null,
      means: stale ? "Last known" : "In the latest reports",
      href: "/ran/ues",
      title:
        live.length === cells.length
          ? "UEs in the cells' latest reports"
          : live.length
            ? `UEs in the latest reports of the ${plural(live.length, "reporting cell")}; ${cells.length - live.length} not reporting`
            : "Last known: no cell is reporting",
    },
    {
      k: "dl",
      label: "Downlink",
      n: cells.length ? dl : null,
      fig: cells.length ? dl.toFixed(1) : undefined,
      unit: "Mbit/s",
      means: cells.length ? `Uplink ${ul.toFixed(1)} Mbit/s` : undefined,
      title: covers,
    },
    {
      k: "alarms",
      label: "Active alarms",
      n: alarms.length,
      // as on Alarms & events: critical or major red, minor amber; a warning is neutral
      tone: crit || major ? "danger" : minor ? "warn" : undefined,
      means: sev || "None",
      href: "/ran/alarms",
    },
    {
      k: "procs",
      // the RAN backend's own host only (RAN servers counts the RAN processes of every server)
      label: "RAN processes",
      n: running.length,
      tone: failed.length ? "danger" : undefined,
      means: `Running on the RAN host, out of ${procs.length}${failed.length ? `, ${failed.length} failed` : ""}`,
      href: "/ran/deploy",
      title: `gNB, CU, DU and other RAN processes on the RAN backend's host, of all it lists${failed.length ? `; ${failed.length} failed, still listed` : ""}${
        replaced.length ? `; ${replaced.map((p) => `#${p.id} failed and was replaced by #${replacementOf(p, procs, s.alarms)?.id}`).join(", ")}` : ""
      }. RAN servers counts every server.`,
    },
  ];

  return (
    <Summary
      id="ranov-head"
      title={lastKnown(title, failing)}
      lines={[sub]}
      source={failing ? "TOSSI RAN is not answering. These are its last answers." : `From the TOSSI RAN backend. ${newest ? `Last report ${agoS(newest)}.` : "No cell report yet."}`}
      tallies={tallies}
    >
      {ues.length > 0 && <ConShare title="UEs by CQI" parts={cqiParts(ues)} unit="UEs" />}
    </Summary>
  );
}

/** One cell (H2): its state and alarms, the numbers that matter, its PRB load, its UEs as marks (each opens the UE),
 *  and its configuration folded. */
function CellCard({ c, cfg, alarms, failing }: { c: Cell; cfg?: CellCfg | null; alarms: Alarm[]; failing: boolean }) {
  const last = c.history[c.history.length - 1];
  const v = (k: string) => (typeof last?.[k] === "number" ? (last[k] as number) : undefined);
  const on = alarmsOn(c.pci, alarms);
  const at = alarmTone(on);
  const prbs = typeof c.metrics.nof_prbs === "number" ? c.metrics.nof_prbs : undefined;
  const bler = Math.max(v("dl_bler") ?? 0, v("ul_bler") ?? 0);
  const tone = at === "danger" ? "danger" : c.stale ? "idle" : bler > 0.1 || at === "warn" ? "warn" : failing ? "idle" : "ok";
  const meter = (label: string, x: number | undefined) => (
    <div className="t-rancell__meter">
      <span className="t-rancell__mlabel">{label}</span>
      <span className="t-rancell__bar" aria-hidden>
        <i className={x == null ? "" : x >= 95 ? "is-bad" : x >= 80 ? "is-warn" : ""} style={{ width: `${Math.min(100, x ?? 0)}%` }} />
      </span>
      <span className="t-rancell__mval">{x == null ? "—" : `${x.toFixed(0)} %`}</span>
    </div>
  );
  const q: [string, string, boolean][] = [
    ["DL BLER", pct(v("dl_bler")), (v("dl_bler") ?? 0) > 0.1],
    ["UL BLER", pct(v("ul_bler")), (v("ul_bler") ?? 0) > 0.1],
    ["Avg CQI", cqiOf(v("cqi"))?.toFixed(1) ?? "—", cqiPoor(v("cqi"))],
    ["PUSCH SNR", v("snr") == null ? "—" : `${(v("snr") as number).toFixed(1)} dB`, (v("snr") ?? 99) < 5],
  ];
  return (
    <article className={`t-rancell t-rancell--${tone}`} aria-label={`Cell PCI ${c.pci}`}>
      <header className="t-rancell__head">
        <h3 className="t-rancell__title">
          <Term t="PCI" /> {c.pci}
        </h3>
        <span className="t-rancell__band">{cfg ? `n${cfg.band}, ${cfg.bw_mhz} MHz${prbs ? `, ${prbs} PRBs` : ""}` : c.endpoint}</span>
        <span className="t-rancell__state">
          <Dot tone={c.stale ? "idle" : "ok"}>{c.stale ? `Not reporting for ${agoS(c.ts).replace(" ago", "")}` : "On air"}</Dot>
          {on.length > 0 && <Dot tone={at === "danger" ? "danger" : "warn"}>{alarmWords(on).replace(/^./, (x) => x.toUpperCase())}</Dot>}
        </span>
      </header>
      <div className="t-rancell__nums">
        <div>
          <b>{c.ues.length}</b>
          <span>UEs</span>
        </div>
        <div>
          <b>{mbps(c.dl_bps)}</b>
          <span>DL Mbit/s</span>
        </div>
        <div>
          <b>{mbps(c.ul_bps)}</b>
          <span>UL Mbit/s</span>
        </div>
      </div>
      <div className="t-rancell__meters">
        {meter("PRB DL", v("dl_prb"))}
        {meter("PRB UL", v("ul_prb"))}
      </div>
      <dl className="t-rancell__q">
        {q.map(([k, val, bad]) => (
          <div key={k} className={bad ? "is-bad" : undefined}>
            <dt>{k}</dt>
            <dd>
              {bad && <Icon.alert size={12} width={2.8} />}
              {val}
            </dd>
          </div>
        ))}
      </dl>
      <div className="t-rancell__ues" aria-label={`UEs on PCI ${c.pci}`}>
        {c.ues.length === 0 ? (
          <span className="t-faint">No UE connected</span>
        ) : (
          c.ues.map((u) => {
            const b = ueBad(u), w = !b && ueWeak(u);
            return (
              <Link key={u.rnti} href={`/ran/ues?ep=${encodeURIComponent(c.endpoint)}&rnti=${u.rnti}`} className={`t-rancell__ue${b ? " is-bad" : w ? " is-weak" : ""}`}
                title={`${hex(u.rnti)}: CQI ${cqiOf(u.cqi) ?? "—"}, DL ${mbps(u.dl_brate)} / UL ${mbps(u.ul_brate)} Mbit/s, BLER ${pct(u.dl_bler)} / ${pct(u.ul_bler)}`}>
                {hex(u.rnti)}
              </Link>
            );
          })
        )}
      </div>
      {on.length > 0 && (
        <ul className="t-rancell__alarms">
          {on.map((a) => (
            <li key={a.id}>
              <RanSeverity a={a} /> {a.text}
            </li>
          ))}
        </ul>
      )}
      <footer className="t-rancell__foot">
        <details className="t-rancell__cfg">
          <summary>Configuration</summary>
          <CellConfig cfg={cfg} prbs={prbs} />
        </details>
        <Link href={`/ran/cells?ep=${encodeURIComponent(c.endpoint)}&pci=${c.pci}`} className="t-rancell__open">
          Open in Cells <Icon.chevronRight size={14} />
        </Link>
      </footer>
    </article>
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

  // each cell's configuration: the gNB's own (from its config file), else what the backend read with the cell's metrics
  const cfgOf = (c: Cell) => gnbs.find((p) => p.endpoint === c.endpoint)?.peers?.cells.find((x) => x.pci === c.pci) ?? c.config ?? null;
  const ordered = [...cells].sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.pci - b.pci);

  return (
    <>
      <PageHead
        title="RAN overview"
        sub="Live gNB, cells and UEs."
      />
      <RanNetTabs />
      <RanStale show={failing} at={q.dataUpdatedAt} error={q.error} />
      {!failing && cells.length > 0 && !live.length && (
        <div className="t-banner t-banner--warn t-ran-stale" role="status">
          <Icon.clock size={18} />
          {`No cell has reported for ${agoS(Math.max(...cells.map((c) => c.ts))).replace(" ago", "")}. The numbers and charts below are the cells' last reports.`}
        </div>
      )}

      {/* H2 (operator 2026-12-03: "very cluttered, not enterprise grade"): the status strip, the radio quality in one
          strip, one card per cell, the trends, the UEs as a table; the gNB, alarms and processes in the right-hand pane */}
      <div className="t-ov2 t-ranov">
        <div className="t-ov2__main">
          <OverviewGlance s={s} failing={failing} />

          <section className="t-core-sec t-ranov__quality" aria-labelledby="ranov-q-h">
            <div className="t-core-sec__head">
              <h2 id="ranov-q-h">Radio quality</h2>
              <p>{live.length > 1 ? "Every reporting cell, from its latest report." : "From the latest report."}</p>
            </div>
            <Tiles items={tiles} />
          </section>

          <section aria-labelledby="ranov-cells-h">
            <div className="t-ranov__h">
              <h2 id="ranov-cells-h">Cells</h2>
              <span className="t-faint">{`${live.length} reporting${cells.length > live.length ? `, ${cells.length - live.length} not` : ""}.`}</span>
            </div>
            {cells.length ? (
              <div className="t-ranov__cells">
                {ordered.map((c) => (
                  <CellCard key={`${c.endpoint}/${c.pci}`} c={c} cfg={cfgOf(c)} alarms={alarms} failing={failing} />
                ))}
              </div>
            ) : (
              <Card>
                <Empty icon="radio" title="No cell reported yet" />
              </Card>
            )}
          </section>

          {net.length > 1 && (
            <section className="t-core-sec t-ranov__trends" aria-labelledby="ranov-t-h">
              <div className="t-core-sec__head">
                <h2 id="ranov-t-h">Trends</h2>
                <p>{`${
                  live.length > 1 ? "Every reporting cell together" : live.length === 1 ? (cells.length > 1 ? "The reporting cell" : "The cell") : cells.length > 1 ? "The cells' last reports together" : "The cell's last reports"
                }, over the last ${span}.`}</p>
              </div>
              <div className="t-core-sec__body t-ran-charts t-ran-charts--wide">
                <ChartCard title="Throughput" unit="Mbit/s" data={net} min={0} series={[{ key: "dl", label: "DL", color: DL }, { key: "ul", label: "UL", color: UL }]} />
                <ChartCard title="PRB usage" unit="%" data={net} min={0} series={[{ key: "dl_prb", label: "DL", color: DL }, { key: "ul_prb", label: "UL", color: UL }]} />
                <ChartCard title="BLER" unit="%" data={net} min={0} series={[{ key: "dl_bler", label: "DL", color: DL }, { key: "ul_bler", label: "UL", color: UL }]} />
                <ChartCard title="Connected UEs" data={net} min={0} fmt={(v) => v.toFixed(0)} series={[{ key: "ues", label: "UEs", color: ONE }]} />
              </div>
            </section>
          )}

          <OverviewUes cells={live.length ? live : cells} />
        </div>

        <aside className="t-ov2__rail t-ranov__rail" aria-label="The gNB, alarms and processes">
        {gnbs.length === 0 && (
          <Section title="gNB">
            <Empty icon="radio" title="No gNB running">
              Start one from the <Link href="/ran/deploy">RAN deploy page</Link>, or a test gNB (rfsim) from the <Link href="/ran/uesim">UE simulator</Link>.
            </Empty>
          </Section>
        )}
        {gnbs.map((p) => {
          const id = networkOf(p);
          return (
            <Section
              key={p.id}
              title={nameOf(p)}
              meta={`${p.binary.split("/").pop()}, ${plural((p.peers?.cells ?? []).length, "cell")}`}
              actions={
                <>
                  {/* the remote-control link carries the metrics: without it the cells' numbers stop */}
                  <Dot tone={p.link_up ? "ok" : "warn"}>{p.link_up ? "Remote control connected" : "Remote control down: no metrics"}</Dot>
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
            </Section>
          );
        })}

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
                        {objectHref(a.source) ? <Link href={objectHref(a.source) as string}>{a.source}</Link> : a.source}, {agoS(a.raised)}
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
          <Section title="Processes and links" actions={<Link href="/ran/deploy" className="t-btn t-btn--sm">RAN deploy</Link>}>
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
                        {p.state === "running" && p.endpoint ? `, ws://${p.endpoint}` : ""}
                      </span>
                    </span>
                    <span className="t-faint t-ran-list__end">{p.state === "running" ? `up ${agoS(p.started).replace(" ago", "")}` : `started ${agoS(p.started)}`}</span>
                  </li>
                ))}
                {s.links.map((l) => (
                  <li key={l.endpoint}>
                    <Dot tone={l.up ? "ok" : "idle"}>{l.up ? "Connected" : "Not connected"}</Dot>
                    <span className="t-ran-list__main">
                      <span className="t-ran-list__title t-mono">ws://{l.endpoint}</span>
                      <span className="t-ran-list__sub">Remote control</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </aside>
      </div>
    </>
  );
}

/** The UEs as a table (every connected UE, sortable); a row opens the UE on UEs. Those that left are counted there. */
function OverviewUes({ cells }: { cells: Cell[] }) {
  const router = useRouter();
  const all = useRanUes().data?.ues;
  const left = all ? all.filter((u) => !u.live).length : 0;
  const n = cells.reduce((t, c) => t + c.ues.length, 0);
  return (
    <section className="t-core-sec t-ranov__ues" aria-labelledby="ranov-ues-h">
      <div className="t-core-sec__head">
        <h2 id="ranov-ues-h">UEs</h2>
        <p>{`${n} connected${left ? `, ${left} left in the last 15 minutes` : ""}. Select a UE for its radio KPIs, call flow and logs.`}</p>
        <Link href="/ran/ues" className="t-btn t-btn--sm">
          All UEs
        </Link>
      </div>
      <div className="t-core-sec__body">
        <UeList cells={cells} onSel={(u, c) => router.push(`/ran/ues?ep=${encodeURIComponent(c.endpoint)}&rnti=${u.rnti}`)} />
      </div>
    </section>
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
