// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client"

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useAgents } from "@/utils/agents/hooks";
import { useCoreStatus, useDomainsStatus } from "@/utils/coreStatus";
import { useAuth } from "@/utils/auth";
import { apiPostNetworkSlice, getNetworkSlice, getNetworkSlices } from "@/utils/networkSliceOperations";
import { useState } from "react";
import { queryKeys } from "@/utils/queryKeys";
import type { KpiReading } from "@/utils/agents/types";
import type { NetworkSlice } from "@/components/types";
import { Card, CardHead, Empty, Term, ago, stampZ, useNow } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConCells, ConMeters, Console, type ConCounter, type ConPart } from "@/components/tossi/console/Console";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";

type Gnb = { name: string; addr?: string; tac?: string; since?: number };

/** the gNBs with NG Setup on the AMF now, from the AMF's own KPIs (the NMS reads its /metrics: no TOSSI Agents needed,
 * operator 2026-11-28); the agents add only when each link came up, when they report it */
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

// the radios at a glance: the gNBs on the AMF, and what the RAN agents read on their CUs and DUs
function GnbConsole() {
  const q = useAgents();
  const now = useNow(5000);
  const amfG = useAmfGnbs();
  const dq = useDomainsStatus();
  const data = q.data ?? { agents: [], kpiGroups: [], gnb: null };
  const live = q.status === "success";
  // the AMF's own connections, read by the NMS itself: current whether the agents run or not
  const g = amfG ? { count: amfG.count, list: amfG.list } : null;
  const gnbStale = false;
  const ranLive = (dq.data?.ran?.data ?? {}) as Record<string, unknown>;
  const ranAgents = data.agents.filter((a) => a.domain === "ran");
  // with TOSSI Agents not answering, no agent's report reaches the NMS: none counts as reporting (the KPI pages' rule)
  const ranUp = live ? ranAgents.filter((a) => a.state !== "unreachable").length : 0;
  const stale = !live || (ranAgents.length > 0 && ranUp === 0);
  const ran = (data.kpiGroups ?? []).filter((k) => k.domain === "ran");
  // a reading is as current as its own agent: the DU agent silent while the CU agent reports leaves the DU's last known
  const silent = (id: string) => !live || data.agents.find((a) => a.id === id)?.state === "unreachable";
  const readings = ran.flatMap((k) => k.readings.map((r) => ({ r, from: k.title, old: silent(k.agent) })));
  const find = (name: string) => readings.find((x) => x.r.name.toLowerCase() === name.toLowerCase());
  const cellsX = find("Cells on air");
  const uesX = find("UEs connected");
  const amfX = find("AMF connected");
  const cells: KpiReading | undefined = cellsX?.r;
  const ues: KpiReading | undefined = uesX?.r;
  // cells and UEs: the RAN live backend's count (no agents needed) when no agent reports them now
  const cellsNow = cells && !cellsX?.old ? cells.value : typeof ranLive.cells === "number" ? (ranLive.cells as number) : cells?.value ?? null;
  const uesNow = ues && !uesX?.old ? ues.value : typeof ranLive.ues === "number" ? (ranLive.ues as number) : ues?.value ?? null;
  const amf: KpiReading | undefined = amfX?.r;
  const amfText = amf ? formatReading(amf) : null;
  const longest = g?.list.map((x: Gnb) => x.since).filter((x): x is number => typeof x === "number").sort((a, b) => a - b)[0];

  const counters: ConCounter[] = [
    { key: "gnb", label: g?.count === 1 ? "gNB on N2" : "gNBs on N2", value: g ? g.count : null, tone: g && g.count === 0 ? "warn" : "none", title: g ? "NG Setup with the AMF, read on the AMF itself by the NMS" : "The AMF does not answer the NMS" },
    { key: "cells", label: "cells on air", value: cellsNow, tone: cells?.healthy === false && !cellsX?.old ? "danger" : "none", title: "The RAN's own count (RAN live backend), or the DU agent's reading", href: "/ran/cells" },
    { key: "ues", label: "UEs connected", value: uesNow, title: "The RAN's own count (RAN live backend), or the DU agent's reading", href: "/ran/ues" },
    {
      key: "amf",
      label: "CU to the AMF",
      value: null,
      text: amfText && !amfText.none ? amfText.text : undefined,
      tone: amfX?.old ? "none" : amfText?.check === "failing" ? "danger" : amfText?.check === "ok" ? "ok" : "none",
      stale: amfX?.old ?? stale,
      title: amf?.detail,
    },
    { key: "agents", label: "RAN agents reporting", value: ranUp, of: ranAgents.length, tone: ranUp < ranAgents.length ? "warn" : "none", href: "/agents", title: live ? undefined : "TOSSI Agents are not answering this NMS" },
  ];

  // the CU's own view of its AMF link and the RAN agents' count: shown only while those agents report
  const shown = counters.filter((c) => (c.key !== "amf" || (!!amf && !amfX?.old)) && (c.key !== "agents" || live));
  const radios: ConPart[] = (g?.list ?? []).map((x: Gnb) => ({
    key: `${x.name}-${x.addr ?? ""}`,
    label: x.name,
    value: 1,
    tone: gnbStale ? "idle" : "ok",
    title: [x.name, x.addr, x.since ? `since ${ago(new Date(x.since * 1000).toISOString(), now)}` : ""].filter(Boolean).join(" · "),
  }));
  const checks: ConPart[] = readings
    .filter(({ r }) => r.healthy !== null)
    .map(({ r, from, old }) => ({
      key: `${from}-${r.name}`,
      label: readingLabel(r.name),
      value: 1,
      // a verdict its agent no longer reports is not the state now: a hollow tile, never a green tick or a red cross
      tone: old ? "idle" : r.healthy ? "ok" : "danger",
      title: `${from} · ${readingLabel(r.name)}: ${r.healthy ? "OK" : "failing"}${old ? " at last report" : ""}${r.detail ? ` · ${r.detail}` : ""}`,
    }));
  const atLast = checks.filter((c) => c.tone === "idle").length;
  const verdicts = [`${checks.filter((c) => c.tone === "ok").length} OK`, `${checks.filter((c) => c.tone === "danger").length} failing`, ...(atLast ? [`${atLast} at last report`] : [])].join(" · ");
  const cpuOf = readings.filter(({ r }) => /cpu percent$/i.test(r.name));
  // a load its agent no longer reports is the last one it sent: the chart says so when every load is, a row when some are
  const cpuOld = cpuOf.length > 0 && cpuOf.every((x) => x.old);
  const cpu = cpuOf
    .map(({ r, from, old }) => ({ key: `${from}-${r.name}`, label: `${r.name.split(" ")[0]} CPU${old && !cpuOld ? ", last known" : ""}`, value: r.value, decimals: 1, unit: "%", tone: (r.value ?? 0) >= 90 ? "danger" : (r.value ?? 0) >= 75 ? "warn" : "teal", title: r.detail }) as const);

  const title = !g ? "gNB connections not measured yet" : `${g.count === 0 ? "No gNB" : `${g.count} ${g.count === 1 ? "gNB" : "gNBs"}`} on N2 with the AMF${gnbStale ? " at last report" : ""}`;
  const sub = g?.list.length ? g.list.map((x: Gnb) => (x.addr ? `${x.name} at ${x.addr.replace(/:\d+$/, "")}` : x.name)).join(" · ") : undefined;
  return (
    <Console
      label="gNBs at a glance"
      title={title}
      sub={sub}
      side={longest ? `Longest link up ${ago(new Date(longest * 1000).toISOString(), now).replace(/ ago$/, "")}` : "Read on the AMF by the NMS"}
      counters={shown}
    >
      <ConCells title="gNBs on the AMF" cells={radios} meta={g ? `${g.count} by NG Setup` : undefined} empty={g ? "No gNB has completed NG Setup" : "Not measured yet"} />
      {cpu.length > 0 && <ConMeters title="RAN processing load" rows={cpu} meta={cpuOld ? "last known" : undefined} />}
      {checks.length > 0 && <ConCells title="RAN agents' verdicts" cells={checks} meta={verdicts} wide />}
    </Console>
  );
}

// a TAC as the AMF reports it, 3 bytes in hexadecimal ("000064"), in the decimal numbering the slices and Deploy use (100)
const tacDec = (t?: string) => (t && /^[0-9a-f]{6}$/i.test(t) ? String(parseInt(t, 16)) : t);

// the gNBs connected now: NG Setup with the AMF, as TOSSI Agents see it
function Connected() {
  const now = useNow(5000);
  const cs = useCoreStatus();
  // the AMF's own N2 connections (its KPIs, read by the NMS): no TOSSI Agents needed (operator 2026-11-28)
  const g = useAmfGnbs();
  const stale = false;
  return (
    <Card style={{ marginBottom: 16 }}>
      <CardHead title="Connected now" meta={g ? `${g.count} by NG Setup with the AMF, read on the AMF by the NMS` : cs.isPending ? "reading…" : "the AMF does not answer"} />
      {!g ? (
        <div className="t-card__body">
          <div className="t-muted" style={{ fontSize: 14.5 }}>
            {cs.isPending ? "Reading the AMF's connections…" : "The AMF does not answer the NMS on its KPI port: is TossiCore running (Core › Components)?"}
          </div>
        </div>
      ) : g.list.length === 0 ? (
        <Empty icon="radio" title="No gNB on N2">
          No gNB connected. Check its AMF address and TAC.
        </Empty>
      ) : (
        <table className="t-table">
          <thead>
            <tr>
              <th>
                <Term t="gNB" />
              </th>
              <th title="The gNB's end of its SCTP association to the AMF">
                <Term t="N2" /> address
              </th>
              <th title="The tracking area the gNB announced in NG Setup, numbered as the tracking areas below">
                <Term t="TAC" />
              </th>
              <th>Connected since</th>
            </tr>
          </thead>
          <tbody>
            {g.list.map((x: Gnb) => (
              <tr key={`${x.name}-${x.addr ?? ""}`}>
                <td className="t-mono">{x.name}</td>
                <td className="t-mono">{x.addr ?? <span className="t-faint">—</span>}</td>
                <td className="t-mono" title={x.tac && tacDec(x.tac) !== x.tac ? `${x.tac} as the AMF reports it (hexadecimal)` : undefined}>
                  {tacDec(x.tac) ?? <span className="t-faint">—</span>}
                </td>
                <td>
                  {x.since ? (
                    <span title={stampZ(x.since * 1000)}>{ago(new Date(x.since * 1000).toISOString(), now).replace(/ ago$/, "")}</span>
                  ) : (
                    <span className="t-faint" title="The AMF does not say when the association came up">Not known</span>
                  )}
                  {stale && <span className="t-faint"> · last known</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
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
      setMsg({ ok: true, text: `Slice ${edit.slice} now serves TAC ${tac}. A gNB connects with this TAC only: set the same TAC on the gNB (TOSSI RAN › its stack › Configs).` });
      setEdit(null);
      q.refetch();
    } catch (e) {
      setMsg({ ok: false, text: `Not saved: ${(e as Error).message}` });
    }
  };
  return (
    <Card>
      <CardHead title="Tracking areas the core serves" meta="from the network slices; the TAC can be changed here" actions={<Link href="/core/deploy" className="t-btn t-btn--sm">Open Deploy</Link>} />
      {msg && <div className="t-card__body" style={{ paddingBottom: 0 }}><div className={msg.ok ? "t-banner" : "t-banner t-banner--warn"}>{msg.text}</div></div>}
      {q.isPending ? (
        <div className="t-card__body t-muted" style={{ fontSize: 14.5 }}>
          Reading the slices from the NMS backend…
        </div>
      ) : q.isError ? (
        <div className="t-card__body t-muted" style={{ fontSize: 14.5 }}>
          Could not read the network slices from the NMS backend.
        </div>
      ) : slices.length === 0 ? (
        <Empty icon="slices" title="No slice yet">
          The deploy creates the network slice with its PLMN and TAC. Deploy TossiCore first.
        </Empty>
      ) : (
        <table className="t-table">
          <thead>
            <tr>
              <th>Slice</th>
              <th>
                <Term t="S-NSSAI" />
              </th>
              <th>
                <Term t="PLMN" />
              </th>
              <th>
                <Term t="TAC" />
              </th>
              <th title="The gNB names in the slice's configuration">gNB names in the slice</th>
            </tr>
          </thead>
          <tbody>
            {slices.flatMap((s) => {
              const gnbs = s["site-info"]?.gNodeBs ?? [];
              const tacs = Array.from(new Set(gnbs.map((x) => String(x.tac))));
              const plmn = s["site-info"]?.plmn ? `${s["site-info"].plmn.mcc}-${s["site-info"].plmn.mnc}` : "—";
              const snssai = s["slice-id"] ? `${s["slice-id"].sst}${s["slice-id"].sd ? `/${s["slice-id"].sd}` : ""}` : "—";
              return [
                <tr key={s["slice-name"] || s.name}>
                  <td>{s["slice-name"] || s.name}</td>
                  <td className="t-mono">{snssai}</td>
                  <td className="t-mono">{plmn}</td>
                  <td className="t-mono">
                    {edit?.slice === (s["slice-name"] || s.name) ? (
                      <span className="t-row" style={{ gap: 6 }}>
                        <input className="t-input" style={{ width: 110 }} inputMode="numeric" value={edit.tac} onChange={(e) => setEdit({ ...edit, tac: e.target.value })} aria-label="TAC" />
                        <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={saveTac}>Save</button>
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setEdit(null)}>Cancel</button>
                      </span>
                    ) : (
                      <>
                        {tacs.length ? tacs.join(", ") : <span className="t-faint">None: no gNB can connect</span>}{" "}
                        {admin && (
                          <button type="button" className="t-btn t-btn--sm" style={{ marginLeft: 8 }} title="Change the TAC this slice serves"
                            onClick={() => { setMsg(null); setEdit({ slice: s["slice-name"] || s.name, tac: tacs[0] ?? "" }); }}>
                            Edit
                          </button>
                        )}
                      </>
                    )}
                  </td>
                  <td className="t-mono">{gnbs.length ? gnbs.map((x) => x.name).join(", ") : <span className="t-faint">—</span>}</td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

// gNB inventory: the gNBs connected to the core over N2 now (read by TOSSI Agents) and the tracking areas the core
// serves (from its slices). Nothing is configured here: a gNB connects with one of those TACs and shows up on its own.
export default function GnbTable() {
  return (
    <>
      <GnbConsole />
      <div className="t-banner" style={{ marginBottom: 16 }}>
        <Icon.info size={18} style={{ flex: "0 0 auto" }} />
        A gNB shows here once it connects to the AMF (N2, SCTP 38412).
      </div>
      <Connected />
      <TrackingAreas />
    </>
  );
}
