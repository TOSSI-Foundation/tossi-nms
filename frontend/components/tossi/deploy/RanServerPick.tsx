// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// Where the TOSSI RAN tab deploys: the TOSSI RAN deploy agent deploys every stack on the server selected here (one of the
// servers it reaches: "host" is this server; the others are added from the Servers page). Its own API keeps the choice
// (/api/deploy/targets); the RAN team's tab shows and deploys on it. Only an admin changes it.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { ranApi } from "@/utils/ran/api";
import { notConnected, useDeployTargets } from "@/utils/ran/reach";

type Targets = { targets: string[]; selected: string };
const label = (t: string) => (t === "host" ? "this server" : t);

export function RanServerPick() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const q = useQuery<Targets, Error>({ queryKey: ["ran", "targets"], queryFn: () => ranApi<Targets>("/api/deploy/targets"), retry: false, refetchInterval: 30000 });
  const deploy = useDeployTargets().data;
  if (q.isError) return <div className="t-banner t-banner--warn" style={{ marginBottom: 16 }}>Where TOSSI RAN deploys could not be read ({q.error.message}).</div>;
  if (!q.data) return null;
  const { targets, selected } = q.data;
  const pick = async (name: string) => {
    setErr("");
    setBusy(true);
    try {
      await ranApi("/api/deploy/targets", { method: "POST", json: { name } });
      await qc.invalidateQueries();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="t-card" style={{ marginBottom: 16 }}>
      <div className="t-card__body t-row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <b>TOSSI RAN deploys on</b>
        {isAdmin ? (
          <select className="t-input" style={{ width: 260, maxWidth: "100%", flex: "0 0 auto" }} value={selected} disabled={busy} onChange={(e) => pick(e.target.value)} aria-label="The server TOSSI RAN deploys on">
            {targets.map((t) => (
              <option key={t} value={t} disabled={!!notConnected(t, deploy) && t !== selected}>
                {notConnected(t, deploy) ? `${label(t)} (${notConnected(t, deploy).toLowerCase()})` : label(t)}
              </option>
            ))}
          </select>
        ) : (
          <span className="t-mono">{label(selected)}</span>
        )}
        <span className="t-muted" style={{ fontSize: 14 }}>
          Every stack below is checked and deployed on this server. A server shows up here once it is connected on the Servers page and runs Kubernetes.
        </span>
        {err && <span className="t-banner t-banner--down">{err}</span>}
      </div>
    </div>
  );
}
