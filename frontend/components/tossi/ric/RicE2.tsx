// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Empty } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { xappApi } from "@/utils/xapp/api";
import { ricApi, useE2Nodes, useRicAdmin, useTargets, useXapps } from "@/utils/ric/api";
import { useE2 } from "@/utils/cluster/hooks";
import { targetIsLocal, failed } from "@/utils/cluster/view";
import { XappSettings } from "./RicA1";

// The RAN side of E2, on the Near-RT RIC's Deploy page (operator 2026-11-25: "if any RAN is running we give a button,
// this RAN is running, do you want to connect"): every RAN stack the RAN deploy agent runs or set up for E2, what it
// connects to, and Connect over E2 for one that runs without it: to THIS page's RIC, by name (operator 2026-11-27: a RAN
// connected by itself to a RIC never chosen; nothing connects to "any" RIC any more).
type E2Ric = { name: string; context: string; addr: string; port: number; reach: string };
type E2Stack = { stack: string; want: string; deployed: boolean; ric: { name: string; addr: string; port: number } | null; connected_to: string | null; step: string };

function stateOf(s: E2Stack): [string, "ok" | "warn" | "idle"] {
  if (s.connected_to) return [`Connected to ${s.connected_to}`, "ok"];
  if (s.want === "off") return [s.deployed ? "Running without E2" : "E2 off", "idle"];
  if (!s.ric) return ["E2 on, waiting for a Near-RT RIC", "warn"];
  return [s.deployed ? "Connecting, with one redeploy" : "Connects when deployed", "idle"];
}

export function RicRans({ ricAddr }: { ricAddr?: string }) {
  const { admin, why } = useRanAdmin();
  const q = useRanPoll<{ rics: E2Ric[]; stacks: E2Stack[] }>("/api/deploy/e2", 10000);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const connect = (stack: string) => {
    setErr("");
    setBusy(stack);
    if (!mine) return;
    ranApi("/api/deploy/e2", { method: "POST", json: { stack, e2: mine.name, apply: true } })
      .then(() => q.refetch())
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(""));
  };
  const stacks = q.data?.stacks ?? [];
  const rics = q.data?.rics ?? [];
  // this page's RIC among those the RAN deploy agent can reach (by its server's address)
  const mine = ricAddr ? rics.find((r) => r.addr === ricAddr) : undefined;
  return (
    <section className="t-core-sec" aria-labelledby="ric-e2ran-h">
      <div className="t-core-sec__head">
        <h2 id="ric-e2ran-h">RANs over E2</h2>
        <p>{rics.length ? `The RAN deploy agent finds ${rics.length} Near-RT RIC${rics.length > 1 ? "s" : ""}. A RAN that runs without E2 can be connected to this RIC.` : "The RAN deploy agent finds no Near-RT RIC yet."}</p>
      </div>
      {(q.isError || err) && (
        <div className="t-smo-pad">
          <ErrLine text={q.isError ? (q.error as Error).message : err} />
        </div>
      )}
      {!q.data ? (
        <p className="t-smo-quiet t-smo-pad">Asking the RAN deploy agent.</p>
      ) : stacks.length === 0 ? (
        <Empty icon="servers" title="No RAN stack runs">
          Deploy one on Deploy, TOSSI RAN, then connect it here, or turn E2 on on its Deploy page and choose this RIC.
        </Empty>
      ) : (
        <table className="t-alm-table t-ric-e2">
          <tbody>
            {stacks.map((s) => {
              const [text, tone] = stateOf(s);
              return (
                <tr key={s.stack}>
                  <td className="t-mono t-ric-e2__name">{s.stack}</td>
                  <td>
                    <State tone={tone}>{text}</State>
                  </td>
                  <td className="t-ric-e2__act">
                {s.deployed && s.want === "off" && !!mine && (
                  <button
                    type="button"
                    className="t-btn t-btn--primary t-btn--sm"
                    disabled={!admin || !!busy}
                    title={!admin ? why : `Connect ${s.stack} to this RIC (${mine.addr}:${mine.port}): it is redeployed once (its gNB restarts)`}
                    onClick={() => connect(s.stack)}
                  >
                    {busy === s.stack ? "Connecting…" : "Connect to this RIC"}
                  </button>
                )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

// The E2 nodes on the RIC Overview: one row per gNB, its parts (CU-CP, DU, CU-UP) and whether each is connected, as the
// RIC's E2 Manager says. A node that is not CONNECTED is the exception the page shows.
export function RicE2Nodes() {
  const local = targetIsLocal(useTargets());
  const c = useE2(local);
  const fromCluster = local && !failed(c) && !!c.data;
  const a = useE2Nodes(10_000, !fromCluster);
  const nodes = (fromCluster ? c.data : a.data?.nodes) ?? [];
  const ok = fromCluster || !!a.data?.ok;
  const problem = fromCluster ? "" : a.isError ? (a.error as Error).message : a.data && !a.data.ok ? a.data.why ?? "" : "";
  const gnbs = Array.from(new Set(nodes.map((n) => n.gnb)));
  const down = nodes.filter((n) => n.status !== "CONNECTED").length;
  return (
    <section className="t-core-sec" aria-labelledby="ric-e2n-h">
      <div className="t-core-sec__head">
        <h2 id="ric-e2n-h">E2 nodes</h2>
        <p>{ok ? `${nodes.length - down} of ${nodes.length} connected, as the RIC's E2 Manager says.` : "As the RIC's E2 Manager says."}</p>
      </div>
      {problem && (
        <div className="t-smo-pad">
          <ErrLine text={problem} />
        </div>
      )}
      {ok && nodes.length === 0 ? (
        <Empty icon="servers" title="No gNB has set up E2">
          A RAN deployed with E2 on (Deploy, TOSSI RAN) appears here after its E2 Setup.
        </Empty>
      ) : (
        <table className="t-alm-table t-ric-e2">
          <tbody>
            {gnbs.map((g) => (
              <tr key={g}>
                <td className="t-mono t-ric-e2__name">{`gNB ${g}`}</td>
                <td>
                  <span className="t-ric-e2__parts">
                    {nodes
                      .filter((n) => n.gnb === g)
                      .map((n) => (
                        <State key={n.name} tone={n.status === "CONNECTED" ? "ok" : "danger"}>
                          {`${n.part.toLowerCase() === "gnb" ? "gNB" : n.part.toUpperCase()}: ${n.status.toLowerCase()}`}
                        </State>
                      ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// xApps on the Near-RT RIC (operator 2026-11-25: "xApp deployment will be in the Near-RT RIC also"): the RIC agent's
// catalog, each one installed with its image from Docker Hub and its A1 policy types created (and created again when
// the RIC loses them). Install and remove are admin-only; a removal is confirmed first. Progress shows in the Job card.
export function RicXapps() {
  const { admin, why } = useRicAdmin();
  const q = useXapps();
  const [busy, setBusy] = useState("");
  const [sure, setSure] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState("");
  const [forget, setForget] = useState("");        // an added xApp to take out of the list (asked once)
  const drop = (name: string) => {
    setErr("");
    setBusy(name);
    xappApi<{ ok: boolean; why?: string }>(`/xapps/${name}/forget`, { confirm: "forget" })
      .then((r) => { if (!r.ok) setErr(r.why ?? "Refused"); return q.refetch(); })
      .catch((e: Error) => setErr(e.message))
      .finally(() => { setBusy(""); setForget(""); });
  };
  const act = (name: string, what: "install" | "remove") => {
    setErr("");
    setBusy(name);
    ricApi(`/xapps/${name}/${what}`, what === "remove" ? { confirm: "remove" } : {})
      .then(() => q.refetch())
      .catch((e: Error) => setErr(e.message))
      .finally(() => { setBusy(""); setSure(""); });
  };
  const list = q.data?.xapps ?? [];
  return (
    <section className="t-core-sec" aria-labelledby="ric-xapps-h">
      <div className="t-core-sec__head">
        <h2 id="ric-xapps-h">xApps</h2>
        <p>{q.data?.ok ? `${list.filter((x) => x.installed).length} of ${list.length} installed. Each is installed from its image, with its A1 policy types created.` : "The RIC agent's catalogue."}</p>
      </div>
      <div className="t-core-sec__body t-ric-xapps">
        <ErrLine text={q.isError ? (q.error as Error).message : err || (q.data && !q.data.ok ? q.data.why ?? "" : "")} />
        {list.map((x) => (
          <div key={x.name} className="t-ric-xapp">
            <div className="t-ric-xapp__head">
              <span className="t-ric-xapp__name">
                <b>{x.title}</b>
                {x.installed ? (
                  <State tone={x.pods > 0 && x.ready === x.pods ? "ok" : "warn"}>{x.pods > 0 && x.ready === x.pods ? "Running" : `${x.ready} of ${x.pods} ready`}</State>
                ) : (
                  <State tone="idle">Not installed</State>
                )}
              </span>
              {q.data?.ok && (
                <span className="t-row" style={{ gap: 6 }}>
                  {!x.installed && forget === x.name ? (
                    <>
                      <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={!admin || !!busy} onClick={() => drop(x.name)}>
                        {busy === x.name ? "Removing…" : "Yes, remove from list"}
                      </button>
                      <button type="button" className="t-btn t-btn--sm" onClick={() => setForget("")}>Keep</button>
                    </>
                  ) : !x.installed ? (
                    <>
                      {(x as { onboarded?: boolean }).onboarded && (
                        <button type="button" className="t-btn t-btn--sm" disabled={!admin || !!busy} title={!admin ? why : "Custom xApp: remove it from this list"}
                          onClick={() => setForget(x.name)}>Remove from list</button>
                      )}
                      <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || !!busy} title={!admin ? why : `Install ${x.title}`} onClick={() => act(x.name, "install")}>
                        {busy === x.name ? "Installing…" : "Install"}
                      </button>
                    </>
                  ) : sure === x.name ? (
                    <>
                      <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={!admin || !!busy} onClick={() => act(x.name, "remove")}>
                        {busy === x.name ? "Stopping…" : "Yes, stop it"}
                      </button>
                      <button type="button" className="t-btn t-btn--sm" onClick={() => setSure("")}>Keep</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="t-btn t-btn--sm" aria-expanded={open === x.name} onClick={() => setOpen(open === x.name ? "" : x.name)}>
                        Settings
                      </button>
                      <button type="button" className="t-btn t-btn--sm" disabled={!admin || !!busy} title={!admin ? why : `Stop ${x.title}: it is deleted from the RIC (it stays in the list)`} onClick={() => setSure(x.name)}>
                        Stop
                      </button>
                    </>
                  )}
                </span>
              )}
            </div>
            <p className="t-ric-xapp__what">{x.what}</p>
            <p className="t-ric-xapp__img">
              <span className="t-mono">{x.image}</span>
              {x.a1_types.length > 0 && <span>{`A1 policy type ${x.a1_types.join(", ")}`}</span>}
            </p>
            {x.installed && open === x.name && <XappSettings name={x.name} />}
          </div>
        ))}
      </div>
    </section>
  );
}
