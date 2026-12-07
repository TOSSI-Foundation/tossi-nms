// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI CORE › Components (operator 2026-11-28: "like the SMO components, in core too, working without agents"): every
// component of TOSSI Core on the chosen server, from the core deploy agent's read of its pods (GET /api/deploy/workloads),
// beside whether each network function answers on its own interface (the NMS's own check, /api/core/status). No TOSSI
// Agents needed. Read only. Redesign 2026-12-05 (tossi-nms-ui-research/CORE-DESIGN.md): the summary card, counts that
// filter, rows that open to their pods.
import { Fragment, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Empty, PageHead, ago, stampZ, useNow } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { getTargets, getWorkloads, type LiveNf } from "@/utils/deploy";
import { useCoreStatus, type NfView } from "@/utils/coreStatus";

type Row = { nf: string; pods: LiveNf[]; ready: number; total: number; restarts: number; version: string; since?: string | null; up: boolean; why: string };
type Show = "all" | "up" | "down" | "restarted";

const isUp = (p: LiveNf) => p.phase === "Running" && p.containers > 0 && p.ready >= p.containers;

/** one row per component: its pods together (a UPF statefulset, the NFs' deployments) */
export function rowsOf(pods: LiveNf[]): Row[] {
  const by = new Map<string, LiveNf[]>();
  for (const p of pods) by.set(p.nf, [...(by.get(p.nf) ?? []), p]);
  return Array.from(by.entries())
    .map(([nf, ps]) => {
      const bad = ps.find((p) => !isUp(p));
      const oldest = ps.map((p) => p.since).filter((x): x is string => !!x).sort()[0];
      return {
        nf, pods: ps, ready: ps.reduce((a, p) => a + p.ready, 0), total: ps.reduce((a, p) => a + p.containers, 0),
        restarts: ps.reduce((a, p) => a + p.restarts, 0), version: ps[0].version, since: oldest, up: !bad,
        why: bad ? bad.reason || bad.phase || "Not ready" : "",
      };
    })
    .sort((a, b) => Number(a.up) - Number(b.up) || a.nf.localeCompare(b.nf));
}

// what each component is, in a few words, for the people who do not read 3GPP acronyms every day
const WHAT: Record<string, [string, string]> = {
  amf: ["AMF", "Registers phones and connects gNBs"],
  smf: ["SMF", "Sets up data sessions"],
  upf: ["UPF", "Carries the phones' data"],
  eupf: ["eUPF", "Carries the phones' data"],
  nrf: ["NRF", "Directory of the network functions"],
  ausf: ["AUSF", "Authenticates SIMs"],
  udm: ["UDM", "Manages subscriber data"],
  udr: ["UDR", "Stores subscriber data"],
  pcf: ["PCF", "Applies policies and QoS"],
  nssf: ["NSSF", "Selects the network slice"],
  nwdaf: ["NWDAF", "Network analytics"],
  nef: ["NEF", "Exposes the network to applications"],
  senf: ["SenF", "Sensing with gNBs"],
  lmf: ["LMF", "Locates phones"],
  mongodb: ["MongoDB", "Database"],
  "mongodb-arbiter": ["MongoDB arbiter", "Keeps the database replicas in agreement"],
  "kafka-controller": ["Kafka", "Message bus for analytics"],
};
const nameOf = (nf: string) => WHAT[nf]?.[0] ?? nf;

/** the NMS's own check of a network function, as a state */
function check(a: NfView | undefined, known: boolean): { tone: "ok" | "warn" | "danger" | "idle"; word: string; why?: string } {
  if (!known) return { tone: "idle", word: "Unknown", why: "The NMS could not check the network functions." };
  if (!a) return { tone: "idle", word: "Not checked", why: "Not a network function the NMS checks." };
  if (!a.answers) return { tone: "danger", word: "Not answering", why: a.why };
  if (a.why) return { tone: "warn", word: "Runs, no KPIs", why: a.why };
  return { tone: "ok", word: "Answers" };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function CoreComponents() {
  const now = useNow(10_000);
  const tq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30_000 });
  const cores = (tq.data ?? []).filter((t) => t.deployed);
  const [pick, setPick] = useState("");
  const target = cores.find((t) => t.name === pick) ?? cores.find((t) => t.host) ?? cores[0];
  const tname = target?.name ?? "";
  const wq = useQuery({ queryKey: ["deploy", "workloads", tname], queryFn: () => getWorkloads(tname), enabled: !!tname, retry: false, refetchInterval: 10_000 });
  const cs = useCoreStatus();
  const known = cs.isSuccess;
  const answers = new Map((cs.data?.nfs ?? []).map((x) => [x.nf, x]));
  const rows = rowsOf(wq.data?.nfs ?? []);
  const [show, setShow] = useState<Show>("all");
  const [open, setOpen] = useState("");

  const up = rows.filter((r) => r.up).length;
  const restarted = rows.filter((r) => r.restarts > 0).length;
  const shown = rows.filter((r) => (show === "up" ? r.up : show === "down" ? !r.up : show === "restarted" ? r.restarts > 0 : true));
  const rec = (target?.record ?? {}) as Record<string, unknown>;
  const deployedAt = typeof rec.deployed_at === "number" ? new Date(rec.deployed_at * 1000).toISOString() : "";

  // the network functions the NMS checks, deployed with this core
  const nfs = (cs.data?.nfs ?? []).filter((x) => x.why !== "not deployed");
  const silent = nfs.filter((x) => !x.answers).map((x) => nameOf(x.nf));
  const noKpis = nfs.filter((x) => x.answers && x.why).map((x) => nameOf(x.nf));
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0]);

  const title = tq.isError
    ? "Components unknown"
    : tq.data && !cores.length
      ? "No TOSSI Core deployed"
      : wq.data && !wq.data.ok
        ? `The components on ${tname} could not be read`
        : rows.length
          ? `${up} of ${plural(rows.length, "component")} running on ${tname}`
          : "Reading the components…";
  const lines = [
    tq.isError && `The core deploy agent is not responding (${(tq.error as Error).message}).`,
    wq.data && !wq.data.ok && wq.data.why,
    rows.length > 0 && !known && "Whether the network functions answer is unknown. The NMS could not reach them.",
    rows.length > 0 && known && (silent.length ? `${list(silent)} ${silent.length === 1 ? "does" : "do"} not answer.` : `All ${plural(nfs.length, "network function")} answer.`),
    rows.length > 0 && known && noKpis.length > 0 && `${list(noKpis)} ${noKpis.length === 1 ? "runs" : "run"} without publishing KPIs.`,
    rows.length > 0 && (rec.release || deployedAt) && `Release ${String(rec.release ?? "unknown")}${deployedAt ? `, deployed ${ago(deployedAt, now)}` : ""}, in namespace ${wq.data?.namespace ?? "tossi-core"}.`,
  ];
  const tallies: Tally[] = [
    { k: "all", label: "All components", n: rows.length },
    { k: "up", label: "Running", n: up, tone: "ok", means: "All their pods ready" },
    { k: "down", label: "Not running", n: rows.length - up, tone: "danger", means: "A pod not ready" },
    { k: "restarted", label: "Restarted", n: restarted, tone: "warn", means: "Since they were deployed" },
  ];

  const COLS = 6;
  return (
    <>
      <PageHead
        title="Components"
        sub="The parts of TOSSI Core and whether each one is running. Click a component to see its pods."
        actions={
          <>
            {cores.length > 1 && (
              <label className="t-core-server">
                Server
                <select className="t-input" value={tname} onChange={(e) => setPick(e.target.value)}>
                  {cores.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.host ? `${t.name} (this server)` : t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="t-btn" onClick={() => { wq.refetch(); cs.refetch(); }} title="Read the components again">
              Refresh
            </button>
          </>
        }
      />

      <Summary
        id="cc-head"
        title={title}
        lines={lines}
        source="Pods from the core deploy agent, updated every 10 seconds. The NMS checks each network function on its own port."
        tallies={rows.length ? tallies : undefined}
        value={show}
        onPick={(k) => setShow(k as Show)}
        label="Show components"
      />

      {tq.data && !cores.length ? (
        <section className="t-core-sec">
          <Empty icon="servers" title="No TOSSI Core deployed" action={<Link className="t-btn" href="/core/deploy">Go to Deploy</Link>}>
            Deploy TOSSI Core and its components show here.
          </Empty>
        </section>
      ) : rows.length > 0 ? (
        <section className="t-alm-list t-core-sec" aria-label="Components">
          {shown.length === 0 ? (
            <Empty icon="check" title="None" action={<button type="button" className="t-btn" onClick={() => setShow("all")}>Show all components</button>}>
              No component matches this count.
            </Empty>
          ) : (
            <div className="t-alm-scroll">
              <table className="t-alm-table">
                <thead>
                  <tr>
                    <th scope="col">Component</th>
                    <th scope="col">State</th>
                    <th scope="col" title="The NMS checks each network function on its KPI endpoint, or else its service port">Network function</th>
                    <th scope="col">Restarts</th>
                    <th scope="col">Version</th>
                    <th scope="col">Running for</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const isOpen = open === r.nf;
                    const c = check(answers.get(r.nf), known);
                    const a = answers.get(r.nf);
                    const id = `cc-${r.nf}`;
                    return (
                      <Fragment key={r.nf}>
                        <tr className={`t-alm-row${isOpen ? " is-open" : ""}`} onClick={(e) => !(e.target as HTMLElement).closest("button") && setOpen(isOpen ? "" : r.nf)}>
                          <td className="t-alm-what">
                            <button type="button" className="t-alm-what__btn" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? "" : r.nf)}>
                              <Icon.chevronDown size={14} className="t-alm-what__chev" />
                              <span>{nameOf(r.nf)}</span>
                            </button>
                            <div className="t-alm-what__sub">
                              <span>{WHAT[r.nf]?.[1] ?? "Part of TOSSI Core"}</span>
                              {r.pods.length > 1 && <span>{r.pods.length} pods</span>}
                            </div>
                          </td>
                          <td>
                            <State tone={r.up ? "ok" : "danger"}>{r.up ? "Running" : r.why}</State>
                          </td>
                          <td>
                            <State tone={c.tone} title={c.why}>
                              {c.word}
                            </State>
                          </td>
                          <td className={`t-num${r.restarts ? " t-warn-text" : ""}`}>{r.restarts}</td>
                          <td className="t-mono">{r.version || <span className="t-faint">Unknown</span>}</td>
                          <td className="t-num">{r.since ? <span title={stampZ(r.since)}>{ago(r.since, now).replace(/ ago$/, "")}</span> : <span className="t-faint">Unknown</span>}</td>
                        </tr>
                        {isOpen && (
                          <tr className="t-alm-more" id={id}>
                            <td colSpan={COLS}>
                              <div className="t-core-more">
                                <section>
                                  <h3>{r.pods.length === 1 ? "Pod" : `${r.pods.length} pods`}</h3>
                                  <table className="t-core-mini">
                                    <thead>
                                      <tr>
                                        <th scope="col">Name</th>
                                        <th scope="col">Ready</th>
                                        <th scope="col">State</th>
                                        <th scope="col">Restarts</th>
                                        <th scope="col">Started</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {r.pods.map((p) => (
                                        <tr key={p.pod}>
                                          <td className="t-mono">{p.pod}</td>
                                          <td className="t-mono">{p.ready} of {p.containers}</td>
                                          <td>{isUp(p) ? "Running" : p.reason || p.phase || "Not ready"}</td>
                                          <td className="t-mono">{p.restarts}</td>
                                          <td>{p.since ? stampZ(p.since) : "Unknown"}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </section>
                                <section>
                                  <h3>Check by the NMS</h3>
                                  <dl>
                                    <div>
                                      <dt>Checked on</dt>
                                      <dd>{!a ? "Not checked. The NMS checks only the network functions." : a.kind === "metrics" ? "Its KPI endpoint (/metrics)" : "Its service port"}</dd>
                                    </div>
                                    <div>
                                      <dt>Result</dt>
                                      <dd>{c.why ? `${c.word}. ${c.why.charAt(0).toUpperCase()}${c.why.slice(1)}${/[.)]$/.test(c.why) ? "" : "."}` : c.word}</dd>
                                    </div>
                                    <div>
                                      <dt>Image</dt>
                                      <dd className="t-mono">{r.pods[0].image}{r.version ? `:${r.version}` : ""}</dd>
                                    </div>
                                  </dl>
                                </section>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : wq.isPending && tname ? (
        <section className="t-core-sec">
          <p className="t-core-sec__foot">Reading the pods on {tname}…</p>
        </section>
      ) : null}
    </>
  );
}
