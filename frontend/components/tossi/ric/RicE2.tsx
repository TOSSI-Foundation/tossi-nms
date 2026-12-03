// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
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

function stateOf(s: E2Stack): [string, "ok" | "info" | "warn" | "idle"] {
  if (s.connected_to) return [`connected to ${s.connected_to}`, "ok"];
  if (s.want === "off") return [s.deployed ? "running without E2" : "E2 off", "idle"];
  if (!s.ric) return ["E2 on, waiting for a Near-RT RIC", "warn"];
  return [s.deployed ? "connecting (one redeploy)" : "connects on deploy", "info"];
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
    <Card className="t-boxcard">
      <CardHead title="RAN over E2" meta={rics.length ? `${rics.length} Near-RT RIC${rics.length > 1 ? "s" : ""} found` : "No Near-RT RIC found yet"} />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <ErrLine text={q.isError ? (q.error as Error).message : err} />
        {!q.data ? (
          <div className="t-faint">Asking the RAN deploy agent…</div>
        ) : stacks.length === 0 ? (
          <Empty icon="servers" title="No RAN stack runs">Deploy one (Deploy › TossiRAN), then connect it here, or tick E2 on its Deploy page and choose this RIC.</Empty>
        ) : (
          stacks.map((s) => {
            const [text, tone] = stateOf(s);
            return (
              <div key={s.stack} className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
                <span>
                  <b>{s.stack}</b> <Pill tone={tone} dot={false}>{text}</Pill>
                </span>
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
              </div>
            );
          })
        )}
      </div>
    </Card>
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
    <Card className="t-boxcard">
      <CardHead title="E2 nodes" meta={ok ? `${nodes.length - down} of ${nodes.length} connected` : undefined} />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <ErrLine text={problem} />
        {ok && nodes.length === 0 ? (
          <Empty icon="servers" title="No gNB has set up E2">A RAN deployed with E2 on (Deploy › TossiRAN) appears here after its E2 Setup.</Empty>
        ) : (
          gnbs.map((g) => (
            <div key={g} className="t-row" style={{ gap: 12, flexWrap: "wrap" }}>
              <b className="t-mono">gNB {g}</b>
              {nodes.filter((n) => n.gnb === g).map((n) => (
                <Pill key={n.name} tone={n.status === "CONNECTED" ? "ok" : "danger"} dot={false}>
                  {n.part}: {n.status.toLowerCase()}
                </Pill>
              ))}
            </div>
          ))
        )}
      </div>
    </Card>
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
    <Card className="t-boxcard">
      <CardHead title="xApps" meta={q.data?.ok ? `${list.filter((x) => x.installed).length} of ${list.length} installed` : undefined} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <ErrLine text={q.isError ? (q.error as Error).message : err || (q.data && !q.data.ok ? q.data.why ?? "" : "")} />
        {list.map((x) => (
          <div key={x.name} className="t-stack" style={{ gap: 4 }}>
            <div className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>
                <b>{x.title}</b>{" "}
                {x.installed && (
                  <Pill tone={x.pods > 0 && x.ready === x.pods ? "ok" : "warn"} dot={false}>
                    {x.pods > 0 && x.ready === x.pods ? "running" : `${x.ready} of ${x.pods} ready`}
                  </Pill>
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
                        <button type="button" className="t-btn t-btn--sm" disabled={!admin || !!busy} title={!admin ? why : "Your own xApp: take it out of this list"}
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
            <div className="t-faint">{x.what}</div>
            <div className="t-faint t-mono">{x.image}{x.a1_types.length ? ` · A1 policy type ${x.a1_types.join(", ")}` : ""}</div>
            {x.installed && open === x.name && <XappSettings name={x.name} />}
          </div>
        ))}
      </div>
    </Card>
  );
}
