// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// The servers the NMS keeps, when TOSSI Agents do not answer (operator 2026-12-06: "adding servers works without the
// agents"): listed from the NMS, and added, connected (its SSH password once: the deploy agent puts TOSSI's key there)
// and removed through it. Live health comes back with the agents.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead } from "@/components/tossi/ui";
import { getNmsServers, serverOp } from "@/utils/agents/live";

export function NmsServers({ isAdmin, why }: { isAdmin: boolean; why: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["nms", "servers"], queryFn: getNmsServers, retry: false, refetchInterval: 15000 });
  const [addr, setAddr] = useState("");
  const [user, setUser] = useState("");
  const [port, setPort] = useState("22");
  const [pw, setPw] = useState("");
  const [connecting, setConnecting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (body: Record<string, unknown>, after?: () => void) => {
    setBusy(true);
    setMsg(null);
    const r = await serverOp(body);
    setBusy(false);
    setMsg(r);
    setPw("");
    if (r.ok) after?.();
    qc.invalidateQueries({ queryKey: ["nms", "servers"] });
  };
  const list = q.data ?? [];
  return (
    <>
      <div className="t-banner" role="status" style={{ marginBottom: 16 }}>
        <span>
          TOSSI Agents are not answering ({why || "no answer"}). The servers are the NMS&apos;s own: adding, connecting and
          removing work now; live health and LAN search come back when the agents answer.
        </span>
      </div>
      <Card bar="steel" style={{ marginBottom: 16 }}>
        <CardHead title={`${list.length} server${list.length === 1 ? "" : "s"}`} meta="kept by the NMS" />
        <div className="t-card__body" style={{ overflowX: "auto" }}>
          {q.isError ? (
            <div className="t-banner t-banner--down">The NMS did not give its servers ({(q.error as Error).message}).</div>
          ) : list.length === 0 ? (
            <div className="t-muted">No server added yet.</div>
          ) : (
            <table className="t-table">
              <thead>
                <tr><th>Server</th><th>SSH login</th><th>Connected</th><th /></tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.name}>
                    <td><b className="t-mono">{s.address}</b>{s.site ? <span className="t-faint">, {s.site}</span> : null}</td>
                    <td className="t-mono">{s.user}@{s.address}:{s.port}</td>
                    <td>{s.connected ? "yes" : <span title={s.problem || ""}>{s.problem ? `no: ${s.problem}` : "not yet"}</span>}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {isAdmin && connecting === s.name ? (
                        <span style={{ display: "inline-flex", gap: 6 }}>
                          <input className="t-input" type="password" placeholder={`${s.user}'s SSH password`} value={pw}
                            onChange={(e) => setPw(e.target.value)} autoComplete="off" />
                          <button className="t-btn t-btn--primary t-btn--sm" disabled={busy || !pw}
                            onClick={() => run({ op: "connect", name: s.name, password: pw }, () => setConnecting(null))}>Connect</button>
                          <button className="t-btn t-btn--sm" onClick={() => { setConnecting(null); setPw(""); }}>Cancel</button>
                        </span>
                      ) : isAdmin ? (
                        <span style={{ display: "inline-flex", gap: 6 }}>
                          {!s.connected && <button className="t-btn t-btn--sm" onClick={() => { setConnecting(s.name); setPw(""); }}>Connect</button>}
                          <button className="t-btn t-btn--sm" disabled={busy} onClick={() => run({ op: "remove", name: s.name })}>Remove</button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
      {isAdmin && (
        <Card bar="steel">
          <CardHead title="Add a server" meta="its SSH password is used once, to put TOSSI's key there, and never kept" />
          <div className="t-card__body" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <input className="t-input" placeholder="address (e.g. 192.168.1.114)" value={addr} onChange={(e) => setAddr(e.target.value)} />
            <input className="t-input" placeholder="SSH user" value={user} onChange={(e) => setUser(e.target.value)} />
            <input className="t-input" style={{ width: 90 }} placeholder="port" value={port} onChange={(e) => setPort(e.target.value)} />
            <input className="t-input" type="password" placeholder="SSH password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" />
            <button className="t-btn t-btn--primary" disabled={busy || !addr.trim() || !user.trim()}
              onClick={() => run({ op: "add", address: addr.trim(), user: user.trim(), port: Number(port) || 22, ...(pw ? { password: pw } : {}) },
                () => { setAddr(""); setUser(""); setPort("22"); })}>
              {busy ? "Adding…" : "Add server"}
            </button>
          </div>
        </Card>
      )}
      {msg && <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--down"}`} style={{ marginTop: 16 }}>{msg.text}</div>}
    </>
  );
}
