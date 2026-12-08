// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The Topology page's reads: each backend once, through the hooks (and query keys) the other pages use, so their caches
// are shared. What a source does not answer is drawn as not read, never as down.
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCoreStatus } from "@/utils/coreStatus";
import { getTargets, getWorkloads } from "@/utils/deploy";
import { ranApi, useRanPoll, useRanState, type State } from "@/utils/ran/api";
import { replacementOf } from "@/components/tossi/ran/net/common";
import { useAgents } from "@/utils/agents/hooks";
import { useServers as useRicServers, useRicStatus, useE2Nodes, useXapps } from "@/utils/ric/api";
import { useServers as useSmoServers, useSmoStatus } from "@/utils/smo/api";
import { useA1 } from "@/components/tossi/smo/A1";
import { useRans } from "@/utils/o1/api";
import { buildTopology, type Inputs, type PartState } from "./model";
import type { Status as SmoStatus } from "@/utils/smo/model";

const ipOf = (s?: string | null) => (s && /^\d+-\d+-\d+-\d+$/.test(s) ? s.replace(/-/g, ".") : s ?? "");
// an agent's own server has no address in its list: name it
const at = (x: { name: string; address?: string } | undefined, who: string) => (!x ? "" : x.address || (x.name === "host" ? `the ${who} agent's server` : ipOf(x.name)));
const live = (x?: { facts?: { phase?: string } }) => !!x?.facts?.phase && x.facts.phase !== "idle";
// the platform's parts, not network functions (the core's databases, its message bus)
const PLATFORM = /^(mongo|mongodb|arbiter|kafka|zookeeper|redis|webui|simapp|metricfunc)/i;

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}
type McxView = { ok: boolean; server?: string; enabled: boolean; running: boolean };

export function useTopology() {
  // TOSSI Core: where it runs (the deploy agent), its functions (the NMS's own read, and the pods for the UPF)
  const coreQ = useCoreStatus();
  const targetsQ = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30000 });
  const core = (targetsQ.data ?? []).filter((t) => t.deployed).sort((a, b) => Number(b.host) - Number(a.host))[0];
  const workQ = useQuery({ queryKey: ["deploy", "workloads", core?.name], queryFn: () => getWorkloads(core!.name), enabled: !!core, retry: false, refetchInterval: 15000 });
  const mcxQ = useQuery<McxView>({
    queryKey: ["deploy", "mcx"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/mcx", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`The core deploy agent answered ${r.status}.`);
      return r.json();
    },
    retry: false,
    refetchInterval: 20000,
  });

  // TOSSI RAN: its processes and cells (the RAN backend), where it runs (its agents, else its deploy agent)
  const ranQ = useRanState();
  const runQ = useRanPoll<{ running: { stack: string; group?: string; address: string; server: string; state?: string }[] }>("/api/deploy/running", 30000);
  const agents = useAgents().data?.agents ?? [];

  // the Near-RT RIC and the SMO: the first server where each runs
  const ricServers = useRicServers();
  const ricOn = (ricServers.data?.servers ?? []).find(live);
  const ricQ = useRicStatus(ricOn?.name, 10000);
  const e2Q = useE2Nodes(15000, !!ricOn);
  const xappQ = useXapps(15000);
  const smoServers = useSmoServers();
  const smoOn = (smoServers.data?.servers ?? []).find(live);
  const smoQ = useSmoStatus(smoOn?.name, 10000);
  const a1Q = useA1(smoOn?.name ?? "");
  const o1Q = useRans(10000);

  // ---- into the model's inputs ----
  const nfs: { nf: string; state: PartState }[] = (coreQ.data?.nfs ?? []).map((n) => ({ nf: n.nf, state: n.why === "not deployed" ? "absent" : n.answers ? "up" : "down" }));
  for (const w of workQ.data?.nfs ?? []) {
    if (PLATFORM.test(w.nf) || nfs.some((n) => n.nf.toLowerCase() === w.nf.toLowerCase())) continue;
    nfs.push({ nf: w.nf, state: w.phase === "Running" && w.ready >= w.containers ? "up" : "down" });
  }
  const amfKpis = coreQ.data?.nfs.find((n) => n.nf === "amf")?.kpis as { gnbs_connected?: number; gnbs?: { address?: string }[] } | undefined;
  const rec = (core?.record ?? {}) as Record<string, unknown>;
  const procs = ranQ.data?.procs ?? [];
  const alarms = ranQ.data?.alarms ?? [];
  const ranAgent = agents.find((a) => a.domain === "ran" && a.server);
  // the RAN the live backend reads: the one beside the RAN deploy agent ("host"), else its agents' server, else the first running
  const running = runQ.data?.running ?? [];
  const ranServer = running.find((r) => r.server === "host")?.address || ipOf(ranAgent?.server) || running[0]?.address || "";
  // the RANs on other servers, each from its own RAN backend: the route the NMS backend answers once it reads one per
  // RAN server (only the sample answers it today); a RAN whose backend does not answer is drawn from the deploy agent
  const otherRuns = running.filter((r) => r.address && r.address !== ranServer);
  const otherQs = useQueries({
    queries: otherRuns.map((r) => ({
      queryKey: ["ran", "at", r.address, "state"],
      queryFn: () => ranApi<State>(`/api/at/${encodeURIComponent(r.address)}/state`),
      retry: false,
      refetchInterval: (q: { state: { status: string } }) => (q.state.status === "error" ? 60_000 : 5000),
    })),
  });
  const ricRead = ricServers.isSuccess;
  const smoRead = smoServers.isSuccess;
  const a1 = a1Q.data?.rics?.filter((r) => r.chosen);
  const inputs: Inputs = {
    core: {
      read: coreQ.isSuccess || targetsQ.isSuccess,
      deployed: !!core || !!coreQ.data?.nfs.some((n) => n.answers),
      server: ipOf(core?.address || core?.name),
      nfs,
      gnbsAtAmf: typeof amfKpis?.gnbs_connected === "number" ? amfKpis.gnbs_connected : coreQ.data?.summary.gnbs_connected ?? null,
      sessions: coreQ.data?.summary.pdu_sessions ?? null,
      dnn: typeof rec.dnn === "string" ? rec.dnn : undefined,
      pool: typeof rec.ue_pool === "string" ? rec.ue_pool : undefined,
      upf: rec.upf_type === "eupf" ? "eUPF" : rec.upf_type === "bess" ? "BESS UPF" : undefined,
      // the address each gNB's N2 comes from, without its port
      gnbAt: Array.isArray(amfKpis?.gnbs) ? amfKpis.gnbs.map((g) => (g.address ?? "").replace(/:\d+$/, "")).filter(Boolean) : null,
    },
    ran: {
      read: ranQ.isSuccess || !!ranQ.data,
      server: ranServer,
      // a failure another process took over from is history, as the RAN pages treat it
      procs: procs.filter((p) => !(p.state === "failed" && replacementOf(p, procs, alarms))),
      cells: ranQ.data?.cells ?? [],
      // the RANs the deploy agent runs on other servers
      stack: running.filter((r) => r.address === ranServer).map((r) => r.stack).join(", ") || undefined,
      others: otherRuns.map((r, i) => {
        const d = otherQs[i]?.data;
        const ps = d?.procs ?? [];
        return { stack: r.stack, group: r.group, server: r.server, address: r.address, state: r.state ?? "running",
          detail: d ? { procs: ps.filter((p) => !(p.state === "failed" && replacementOf(p, ps, d.alarms ?? []))), cells: d.cells ?? [] } : null };
      }),
    },
    ric: {
      read: ricRead,
      deployed: !!ricOn,
      server: at(ricOn, "RIC"),
      phase: (ricQ.data as { phase?: string } | undefined)?.phase ?? ricOn?.facts?.phase ?? "",
      e2: e2Q.data?.ok ? e2Q.data.nodes.map((n) => ({ part: n.part, up: /connected/i.test(n.status) && !/dis/i.test(n.status) })) : null,
      xapps: (xappQ.data?.ok ? xappQ.data.xapps : []).filter((x) => x.installed).map((x) => ({ name: x.name, up: x.pods > 0 && x.ready >= x.pods })),
    },
    smo: {
      read: smoRead,
      deployed: !!smoOn,
      server: at(smoOn, "SMO"),
      phase: (smoQ.data as { phase?: string } | undefined)?.phase ?? smoOn?.facts?.phase ?? "",
      a1: a1 == null ? null : a1.length ? a1.some((r) => r.available && !r.gone) : null,
      o1: o1Q.data ? o1Q.data.filter((r) => r.phase && r.phase !== "idle").length : null,
      parts: ((smoQ.data as SmoStatus | undefined)?.components ?? []).map((c) => ({ name: c.name, up: c.state === "running" && c.up >= c.total })),
    },
    mcx: { read: mcxQ.isSuccess, deployed: !!mcxQ.data?.enabled, running: !!mcxQ.data?.running, server: ipOf(mcxQ.data?.server) },
  };
  // which sources answered, for the summary's source line
  const sources = [
    { name: "TOSSI Core", ok: inputs.core.read },
    { name: "TOSSI RAN", ok: inputs.ran.read },
    { name: "the Near-RT RIC agent", ok: ricRead },
    { name: "the SMO agent", ok: smoRead },
  ];
  return { topo: buildTopology(inputs), inputs, sources, at: Math.max(coreQ.dataUpdatedAt, ranQ.dataUpdatedAt) };
}
