// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client"

// gNB inventory (redesign 2026-12-05, tossi-nms-ui-research/CORE-DESIGN.md): the gNBs connected to the core over N2 now,
// read on the AMF itself by the NMS (its /metrics: no TOSSI Agents needed, operator 2026-11-28), the tracking areas the
// core serves (from its slices, the TAC editable here), and what the RAN agents report about the radios. Nothing else is
// configured here: a gNB connects with one of those TACs and shows up on its own.
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useAgents } from "@/utils/agents/hooks";
import { useCoreStatus, useDomainsStatus } from "@/utils/coreStatus";
import { useAuth } from "@/utils/auth";
import { apiPostNetworkSlice, getNetworkSlice, getNetworkSlices } from "@/utils/networkSliceOperations";
import { useState } from "react";
import { queryKeys } from "@/utils/queryKeys";
import type { NetworkSlice } from "@/components/types";
import { Empty, PageHead, Term, ago, stampZ, useNow } from "@/components/tossi/ui";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";

type Gnb = { name: string; addr?: string; tac?: string; since?: number };

/** the gNBs with NG Setup on the AMF now, from the AMF's own KPIs; the agents add only when each link came up, when
 * they report it. null: the AMF does not answer the NMS */
function useAmfGnbs(): { list: Gnb[]; count: number } | null {
  const cs = useCoreStatus();
  const ag = useAgents();
  const amf = cs.data?.nfs.find((x) => x.nf === "amf");
  if (!amf?.answers) return null;
  const k = (amf.kpis ?? {}) as Record<string, unknown>;
  const since = new Map((ag.data?.gnb?.list ?? []).map((x) => [x.name, x.since]));
  const list = (Array.isArray(k.gnbs) ? (k.gnbs as Record<string, string>[]) : []).map((x) => ({
    name: String(x.id ?? "?"), addr: x.address, tac: x.tac, since: since.get(String(x.id)) ?? undefined,
  }));
  return { list, count: typeof k.gnbs_connected === "number" ? (k.gnbs_connected as number) : list.length };
}

// a TAC as the AMF reports it, 3 bytes in hexadecimal ("000064"), in the decimal numbering the slices and Deploy use (100)
const tacDec = (t?: string) => (t && /^[0-9a-f]{6}$/i.test(t) ? String(parseInt(t, 16)) : t);
const host = (addr?: string) => (addr ? addr.replace(/:\d+$/, "") : "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sinceText = (s: number, now: number) => ago(new Date(s * 1000).toISOString(), now).replace(/ ago$/, "");

// what the RAN agents report about the radios: the CU and DU readings, each as current as its own agent
function useRan() {
  const q = useAgents();
  const dq = useDomainsStatus();
  const data = q.data ?? { agents: [], kpiGroups: [], gnb: null };
  const live = q.status === "success";
  const ranLive = (dq.data?.ran?.data ?? {}) as Record<string, unknown>;
  const agents = data.agents.filter((a) => a.domain === "ran");
  // with TOSSI Agents not answering, no agent's report reaches the NMS: none counts as reporting (the KPI pages' rule)
  const reporting = live ? agents.filter((a) => a.state !== "unreachable").length : 0;
  // a reading is as current as its own agent: the DU agent silent while the CU agent reports leaves the DU's last known
  const silent = (id: string) => !live || data.agents.find((a) => a.id === id)?.state === "unreachable";
  const readings = (data.kpiGroups ?? []).filter((k) => k.domain === "ran").flatMap((k) => k.readings.map((r) => ({ r, from: k.title, old: silent(k.agent) })));
  const find = (name: string) => readings.find((x) => x.r.name.toLowerCase() === name.toLowerCase());
  const cellsX = find("Cells on air"), uesX = find("UEs connected"), amfX = find("AMF connected");
  // cells and UEs: the RAN live backend's count (no agents needed) when no agent reports them now
  const cells = cellsX && !cellsX.old ? cellsX.r.value : typeof ranLive.cells === "number" ? (ranLive.cells as number) : cellsX?.r.value ?? null;
  const ues = uesX && !uesX.old ? uesX.r.value : typeof ranLive.ues === "number" ? (ranLive.ues as number) : uesX?.r.value ?? null;
  const amfText = amfX && !amfX.old ? formatReading(amfX.r) : null;
  const checks = readings.filter(({ r }) => r.healthy !== null).map(({ r, from, old }) => ({ key: `${from}-${r.name}`, label: readingLabel(r.name), from, ok: !!r.healthy, old, detail: r.detail }));
  const loads = readings.filter(({ r }) => /cpu percent$/i.test(r.name)).map(({ r, from, old }) => ({ key: `${from}-${r.name}`, label: `${r.name.split(" ")[0]} CPU`, value: r.value, old, detail: r.detail }));
  return { live, agents: agents.length, reporting, cells, ues, cellsBad: cellsX?.r.healthy === false && !cellsX.old, amfText, checks, loads };
}

// the tracking areas the core serves, from its slices: a gNB completes NG Setup only with one of these TACs and the
// slice's PLMN. The gNB names in a slice are labels; the AMF matches on TAC and PLMN.
function TrackingAreas() {
  const auth = useAuth();
  const token = auth.user?.authToken ?? "";
  const admin = auth.user?.role === 1;
  const q = useQuery<NetworkSlice[], Error>({ queryKey: [queryKeys.networkSlices, token], queryFn: () => getNetworkSlices(token), enabled: !!token });
  const slices = q.data ?? [];
  // the TAC changed here, through the NMS's own slice API (the core reads its slices from the NMS): no agent, no
  // redeploy (operator 2026-11-28). Only the TAC of the slice's gNB entries changes; the slice is written back as read.
  const [edit, setEdit] = useState<{ slice: string; tac: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const saveTac = async () => {
    if (!edit) return;
    const tac = Number(edit.tac);
    if (!Number.isInteger(tac) || tac < 1 || tac > 16777215) {
      setMsg({ ok: false, text: "A TAC is a whole number from 1 to 16777215." });
      return;
    }
    try {
      const cur = (await getNetworkSlice(edit.slice, token)) as unknown as Record<string, unknown>;
      const site = { ...((cur["site-info"] ?? {}) as Record<string, unknown>) };
      const gnbs = (site.gNodeBs ?? []) as { name: string; tac: number }[];
      site.gNodeBs = gnbs.length ? gnbs.map((g) => ({ ...g, tac })) : [{ name: "gnb1", tac }];
      await apiPostNetworkSlice(edit.slice, { ...cur, "site-info": site }, token);
      setMsg({ ok: true, text: `Slice ${edit.slice} now serves TAC ${tac}. Set the same TAC on the gNB so it can connect. It is in the gNB's stack settings under TOSSI RAN.` });
      setEdit(null);
      q.refetch();
    } catch (e) {
      setMsg({ ok: false, text: `The TAC was not saved: ${(e as Error).message}` });
    }
  };
  return (
    <section className="t-alm-list t-core-sec" aria-labelledby="ta-head">
      <div className="t-core-sec__head">
        <h2 id="ta-head">Tracking areas</h2>
        <p>A gNB can connect only with a TAC and PLMN listed here. They come from the network slices.</p>
        <Link href="/core/deploy" className="t-btn t-btn--sm">Go to Deploy</Link>
      </div>
      {msg && <div className={msg.ok ? "t-banner" : "t-banner t-banner--warn"} role="status">{msg.text}</div>}
      {q.isPending ? (
        <p className="t-core-sec__foot">Loading the network slices…</p>
      ) : q.isError ? (
        <p className="t-core-sec__foot">Could not load the network slices from the NMS.</p>
      ) : slices.length === 0 ? (
        <Empty icon="slices" title="No network slice yet" action={<Link className="t-btn" href="/core/deploy">Go to Deploy</Link>}>
          Deploying TOSSI Core creates the network slice with its PLMN and TAC.
        </Empty>
      ) : (
        <div className="t-alm-scroll">
          <table className="t-alm-table">
            <thead>
              <tr>
                <th scope="col">Network slice</th>
                <th scope="col"><Term t="S-NSSAI" /></th>
                <th scope="col"><Term t="PLMN" /></th>
                <th scope="col"><Term t="TAC" /></th>
                <th scope="col" title="The gNB names in the slice's settings. The AMF matches on TAC and PLMN, not on these names.">gNB names in the slice</th>
              </tr>
            </thead>
            <tbody>
              {slices.map((s) => {
                const name = s["slice-name"] || s.name;
                const gnbs = s["site-info"]?.gNodeBs ?? [];
                const tacs = Array.from(new Set(gnbs.map((x) => String(x.tac))));
                const plmn = s["site-info"]?.plmn ? `${s["site-info"].plmn.mcc}-${s["site-info"].plmn.mnc}` : "";
                const snssai = s["slice-id"] ? `${s["slice-id"].sst}${s["slice-id"].sd ? `/${s["slice-id"].sd}` : ""}` : "";
                return (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className="t-mono">{snssai || <span className="t-faint">None</span>}</td>
                    <td className="t-mono">{plmn || <span className="t-faint">None</span>}</td>
                    <td>
                      {edit?.slice === name ? (
                        <span className="t-core-tac">
                          <input className="t-input" inputMode="numeric" value={edit.tac} onChange={(e) => setEdit({ ...edit, tac: e.target.value })} aria-label={`TAC for ${name}`}
                            onKeyDown={(e) => { if (e.key === "Enter") saveTac(); if (e.key === "Escape") setEdit(null); }} autoFocus />
                          <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={saveTac}>Save</button>
                          <button type="button" className="t-btn t-btn--sm" onClick={() => setEdit(null)}>Cancel</button>
                        </span>
                      ) : (
                        <span className="t-core-tac">
                          {tacs.length ? <span className="t-mono">{tacs.join(", ")}</span> : <span className="t-sub-warn">None, so no gNB can connect</span>}
                          {admin && (
                            <button type="button" className="t-btn t-btn--sm" title="Change the TAC this slice serves"
                              onClick={() => { setMsg(null); setEdit({ slice: name, tac: tacs[0] ?? "" }); }}>
                              Change
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="t-mono">{gnbs.length ? gnbs.map((x) => x.name).join(", ") : <span className="t-faint">None</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function GnbTable() {
  const now = useNow(5000);
  const cs = useCoreStatus();
  const g = useAmfGnbs();
  const ran = useRan();
  const longest = g?.list.map((x) => x.since).filter((x): x is number => typeof x === "number").sort((a, b) => a - b)[0];

  const title = !g ? (cs.isPending ? "Reading the gNB connections…" : "gNB connections unknown") : g.count === 0 ? "No gNB connected to the AMF" : `${plural(g.count, "gNB")} connected to the AMF`;
  const named = (g?.list ?? []).map((x) => `${x.name}${x.addr ? ` at ${host(x.addr)}` : ""}${x.tac ? `, TAC ${tacDec(x.tac)}` : ""}`);
  const lines = [
    named.length > 0 && `${named.slice(0, 3).join("; ")}${named.length > 3 ? `; and ${named.length - 3} more` : ""}.`,
    longest && `Connected for ${sinceText(longest, now)}.`,
    !g && !cs.isPending && <>The AMF is not answering the NMS. Check that TOSSI Core is running on the <Link href="/core/components">Components</Link> page.</>,
    g?.count === 0 && "A gNB appears here once it connects to the AMF over N2 (SCTP port 38412) with a TAC and PLMN listed under Tracking areas.",
  ];
  const tallies: Tally[] = [
    { k: "gnb", label: "gNBs connected", n: g ? g.count : null, tone: g && g.count > 0 ? "ok" : undefined, means: "NG Setup with the AMF" },
    { k: "cells", label: "Cells on air", n: ran.cells, tone: ran.cellsBad ? "danger" : undefined, means: "From TOSSI RAN", href: "/ran/cells" },
    { k: "ues", label: "UEs connected", n: ran.ues, means: "From TOSSI RAN", href: "/ran/ues" },
    ...(ran.amfText && !ran.amfText.none
      ? [{ k: "amf", label: "CU link to the AMF", n: null, text: ran.amfText.check === "ok" ? "Up" : ran.amfText.check === "failing" ? "Down" : ran.amfText.text, tone: ran.amfText.check === "failing" ? "danger" : "ok", means: "As the CU reports it" } as Tally]
      : []),
  ];
  const failing = ran.checks.filter((c) => !c.ok && !c.old);
  const atLast = ran.checks.filter((c) => c.old).length;

  return (
    <>
      <PageHead
        title="gNB inventory"
        sub="The gNBs connected to TOSSI Core and the tracking areas it serves."
        actions={<button type="button" className="t-btn" onClick={() => cs.refetch()}>Refresh</button>}
      />
      <Summary id="gnb-head" title={title} lines={lines} source="Connections read from the AMF by the NMS, every 10 seconds. Cells and UEs from TOSSI RAN." tallies={tallies} />

      <section className="t-alm-list t-core-sec" aria-labelledby="gnb-list">
        <div className="t-core-sec__head">
          <h2 id="gnb-list">Connected gNBs</h2>
          <p>Each gNB with an N2 connection to the AMF.</p>
        </div>
        {!g ? (
          <p className="t-core-sec__foot">{cs.isPending ? "Reading the AMF's connections…" : "Unknown. The AMF is not answering the NMS."}</p>
        ) : g.list.length === 0 ? (
          <Empty icon="radio" title="No gNB connected">
            Check the gNB&apos;s AMF address, and that its TAC and PLMN are listed under Tracking areas.
          </Empty>
        ) : (
          <div className="t-alm-scroll">
            <table className="t-alm-table">
              <thead>
                <tr>
                  <th scope="col"><Term t="gNB" /></th>
                  <th scope="col" title="The gNB's end of its SCTP connection to the AMF"><Term t="N2" /> address</th>
                  <th scope="col" title="The tracking area the gNB announced when it connected"><Term t="TAC" /></th>
                  <th scope="col">State</th>
                  <th scope="col">Connected for</th>
                </tr>
              </thead>
              <tbody>
                {g.list.map((x) => (
                  <tr key={`${x.name}-${x.addr ?? ""}`}>
                    <td className="t-mono">{x.name}</td>
                    <td className="t-mono">{x.addr ?? <span className="t-faint">Unknown</span>}</td>
                    <td className="t-mono" title={x.tac && tacDec(x.tac) !== x.tac ? `${x.tac} as the AMF reports it (hexadecimal)` : undefined}>
                      {tacDec(x.tac) ?? <span className="t-faint">Unknown</span>}
                    </td>
                    <td><State tone="ok">Connected</State></td>
                    <td className="t-num">
                      {x.since ? <span title={stampZ(x.since * 1000)}>{sinceText(x.since, now)}</span> : <span className="t-faint" title="The AMF does not report when the connection came up">Unknown</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <TrackingAreas />

      {(ran.loads.length > 0 || ran.checks.length > 0) && (
        <section className="t-core-sec" aria-labelledby="ran-head">
          <div className="t-core-sec__head">
            <h2 id="ran-head">What the RAN agents report</h2>
            <p>
              {ran.live ? `${ran.reporting} of ${plural(ran.agents, "RAN agent")} reporting.` : "TOSSI Agents are not responding. These are their last reports."}
            </p>
            <Link href="/ran/overview" className="t-btn t-btn--sm">Go to RAN KPIs</Link>
          </div>
          <div className="t-core-sec__body t-core-ran">
            {ran.loads.length > 0 && (
              <div>
                <h3>Processing load</h3>
                <ul className="t-core-loads">
                  {ran.loads.map((l) => {
                    const v = l.value ?? 0;
                    return (
                      <li key={l.key} title={l.detail}>
                        <span>{l.label}{l.old ? ", last known" : ""}</span>
                        <b>{l.value === null ? "Unknown" : `${v.toFixed(1)}%`}</b>
                        <i className={v >= 90 ? "is-danger" : v >= 75 ? "is-warn" : ""} style={{ width: `${Math.min(100, v)}%` }} aria-hidden />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {ran.checks.length > 0 && (
              <div>
                <h3>
                  Checks: {failing.length ? `${failing.length} failing` : "all passing"}
                  {atLast ? `, ${atLast} from the last report` : ""}
                </h3>
                <ul className="t-core-checks">
                  {ran.checks.map((c) => (
                    <li key={c.key} title={`${c.from}: ${c.detail || (c.ok ? "OK" : "Failing")}`}>
                      <State tone={c.old ? "idle" : c.ok ? "ok" : "danger"}>{c.label}</State>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
