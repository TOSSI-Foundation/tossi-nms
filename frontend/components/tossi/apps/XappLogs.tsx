// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// INTELLIGENT RAN APPS › xApps: the log of every xApp that runs (operator 2026-12-13: a user deploys an xApp and must be able to
// see what its pod says; several xApps will run at once, so each one has its own button, and each of its pods and containers).
// It is read through the xApp deploy agent (kubectl logs on the RIC's server); a person who is not an admin does not read it.
import { useState } from "react";
import { Card, CardHead, Field } from "@/components/tossi/ui";
import { RicTerm } from "@/components/tossi/ric/common";
import { useXappList, useXappLog } from "@/utils/xapp/api";

const TAILS = [100, 300, 1000];

export function XappLogs({ admin, agentOn }: { admin: boolean; agentOn: boolean }) {
  const list = useXappList();
  const running = (list.data?.xapps ?? []).filter((x) => x.installed);
  const [pick, setPick] = useState("");
  const [pod, setPod] = useState("");
  const [container, setContainer] = useState("");
  const [tail, setTail] = useState(300);
  const [follow, setFollow] = useState(true);
  const [previous, setPrevious] = useState(false);
  const cur = running.find((x) => x.name === pick) ?? running[0];
  const note = !agentOn
    ? "The xApp deploy agent is off: an xApp's log is read through it. Turn it on above."
    : !admin
      ? "Only admins read an xApp's log."
      : !running.length
        ? list.data ? "No xApp is deployed yet: its log shows here once it runs." : "Reading…"
        : "";
  const q = useXappLog(note ? null : cur?.name ?? null, { pod, container, previous, tail, follow });
  const d = q.data;
  const pods = d?.pods ?? [];
  const shown = pods.find((p) => p.name === d?.pod);
  const choose = (name: string) => { setPick(name); setPod(""); setContainer(""); setPrevious(false); };
  const err = q.error ? (q.error as Error).message : d && !d.ok ? d.why ?? "The log could not be read." : "";

  return (
    <Card>
      <CardHead title="xApp logs" meta={running.length ? `${running.length} running` : undefined} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {note ? <span className="t-faint">{note}</span> : (
          <>
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }} role="group" aria-label="xApp">
              {running.map((x) => (
                <button key={x.name} type="button" className={`t-btn${x.name === cur?.name ? " t-btn--primary" : ""}`} aria-pressed={x.name === cur?.name}
                  onClick={() => choose(x.name)}>
                  {x.title}{" "}<span className="t-faint">{`${x.ready}/${x.pods} ready`}</span>
                </button>
              ))}
            </div>
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
              {pods.length > 1 && (
                <Field label="Pod">
                  <select className="t-input" value={d?.pod ?? ""} onChange={(e) => { setPod(e.target.value); setContainer(""); setPrevious(false); }}>
                    {pods.map((p) => <option key={p.name} value={p.name}>{`${p.name} · ${p.state}${p.restarts ? ` · ${p.restarts} restart${p.restarts === 1 ? "" : "s"}` : ""}`}</option>)}
                  </select>
                </Field>
              )}
              {(shown?.containers.length ?? 0) > 1 && (
                <Field label="Container">
                  <select className="t-input" value={d?.container ?? ""} onChange={(e) => setContainer(e.target.value)}>
                    {shown?.containers.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Lines">
                <select className="t-input" value={tail} onChange={(e) => setTail(Number(e.target.value))}>
                  {TAILS.map((n) => <option key={n} value={n}>{`last ${n}`}</option>)}
                </select>
              </Field>
              <label className="t-row" style={{ gap: 8 }}>
                <input type="checkbox" checked={follow && !previous} disabled={previous} onChange={(e) => setFollow(e.target.checked)} />
                Follow
              </label>
              {(shown?.restarts ?? 0) > 0 && (
                <label className="t-row" style={{ gap: 8 }}>
                  <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} />
                  {`Before the last restart (${shown?.restarts})`}
                </label>
              )}
            </div>
            <RicTerm title={d?.pod ? `${d.pod}${d.container ? ` · ${d.container}` : ""}${d.previous ? " (before the last restart)" : ""}` : cur?.title ?? "…"}
              state={follow && !previous && d?.pod ? "following" : undefined} text={d?.log ?? ""} />
            {err ? <span className="t-faint">{err}</span> : d?.why ? <span className="t-faint">{d.why}</span>
              : d && d.pod && !d.log ? <span className="t-faint">This container has written no log lines yet.</span> : null}
          </>
        )}
      </div>
    </Card>
  );
}
