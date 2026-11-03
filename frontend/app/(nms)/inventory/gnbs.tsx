"use client"

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useAgents } from "@/utils/agents/hooks";
import { useAuth } from "@/utils/auth";
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { queryKeys } from "@/utils/queryKeys";
import type { KpiReading } from "@/utils/agents/types";
import type { NetworkSlice } from "@/components/types";
import { Card, CardHead, Empty, Term, ago, stampZ, useNow } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConCells, ConMeters, Console, type ConCounter, type ConPart } from "@/components/tossi/console/Console";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";

// the radios at a glance: the gNBs on the AMF, and what the RAN agents read on their CUs and DUs
function GnbConsole() {
  const q = useAgents();
  const now = useNow(5000);
  const { data } = q;
  if (!data) return null;
  const live = q.status === "success";
  const g = data.gnb?.source === "amf-kernel-sctp" ? data.gnb : null;
  // the AMF's connections are read by a core agent, so they are as current as the core agents (the Overview's rule)
  const gnbStale = !live || !data.agents.some((a) => a.domain === "core" && a.state !== "unreachable");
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
  const amf: KpiReading | undefined = amfX?.r;
  const amfText = amf ? formatReading(amf) : null;
  const longest = g?.list.map((x) => x.since).filter((x): x is number => typeof x === "number").sort((a, b) => a - b)[0];

  const counters: ConCounter[] = [
    { key: "gnb", label: g?.count === 1 ? "gNB on N2" : "gNBs on N2", value: g ? g.count : null, tone: g && g.count === 0 ? "warn" : "none", stale: gnbStale, title: g ? (gnbStale ? "Last known: the core agents are not reporting" : "NG Setup with the AMF, read on the AMF itself") : "Not measured yet" },
    { key: "cells", label: "cells on air", value: cells?.value ?? null, tone: cells?.healthy === false ? "danger" : "none", stale: cellsX?.old ?? stale, title: cells ? `The DU agent's reading: ${cells.detail}` : undefined, href: "/ran/cells" },
    { key: "ues", label: "UEs connected", value: ues?.value ?? null, stale: uesX?.old ?? stale, title: ues ? `The DU agent's reading: ${ues.detail}` : undefined, href: "/ran/ues" },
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

  const radios: ConPart[] = (g?.list ?? []).map((x) => ({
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
  const sub = g?.list.length ? g.list.map((x) => (x.addr ? `${x.name} at ${x.addr.replace(/:\d+$/, "")}` : x.name)).join(" · ") : undefined;
  return (
    <Console
      label="gNBs at a glance"
      title={title}
      sub={sub}
      side={!live ? "TOSSI Agents not answering" : gnbStale ? "The core agents are not reporting" : longest ? `Longest link up ${ago(new Date(longest * 1000).toISOString(), now).replace(/ ago$/, "")}` : "Read on the AMF"}
      counters={counters}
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
  const q = useAgents();
  const now = useNow(5000);
  const { data } = q;
  // only what is measured on the AMF itself (its N2 connections); a guess from logs is not a count
  const g = data?.gnb?.source === "amf-kernel-sctp" ? data.gnb : null;
  const stale = q.status !== "success" || !(data?.agents ?? []).some((a) => a.domain === "core" && a.state !== "unreachable");
  return (
    <Card style={{ marginBottom: 16 }}>
      <CardHead
        title="Connected now"
        meta={g ? `${g.count} by NG Setup with the AMF${stale ? ", at the core agents' last report" : ""}` : data ? "not measured yet" : q.isPending ? "reading…" : "TOSSI Agents not reachable"}
      />
      {!g ? (
        <div className="t-card__body">
          <div className="t-muted" style={{ fontSize: 14.5 }}>
            {data ? "TOSSI Agents have not read the AMF's connections yet." : q.isPending ? "Reading the AMF's connections from TOSSI Agents…" : "Shown once TOSSI Agents answer this NMS."}
          </div>
        </div>
      ) : g.list.length === 0 ? (
        <Empty icon="radio" title="No gNB on N2">
          No gNB has completed NG Setup with the AMF. Check the gNB&apos;s AMF address and its TAC against the tracking areas below.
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
            {g.list.map((x) => (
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
  const q = useQuery<NetworkSlice[], Error>({ queryKey: [queryKeys.networkSlices, token], queryFn: () => getNetworkSlices(token), enabled: !!token });
  const slices = q.data ?? [];
  return (
    <Card>
      <CardHead title="Tracking areas the core serves" meta="from the network slices, set by the deploy" actions={<Link href="/deploy" className="t-btn t-btn--sm">Open Deploy</Link>} />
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
                  <td className="t-mono">{tacs.length ? tacs.join(", ") : <span className="t-faint">None: no gNB can connect</span>}</td>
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
        A gNB shows here after NG Setup with the AMF (N2, SCTP port 38412, with a TAC and PLMN from the table below).
      </div>
      <Connected />
      <TrackingAreas />
    </>
  );
}
