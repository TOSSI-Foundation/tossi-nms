// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// What the RAN deploy agent has deployed on its server (a strip with a Stop for each), so a second stack is not started
// on top of the first. Its running jobs are in the app bar with every other agent's (JobsBar).
import { useState } from "react";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ranApi, useRanPoll } from "@/utils/ran/api";

type StackRow = { name: string; group: string; deployed?: boolean; dapp?: boolean };

/** the stacks that run a RAN (gNB, CU/DU, ISAC): two of them on one server collide; the UE simulator does not */
export const ranStacks = (s: StackRow[]) => s.filter((x) => x.deployed && x.group !== "UE simulator");

/** What runs on the deploy agent's server now, each with a Stop. */
export function RunningStacks({ admin, why, onJob }: { admin: boolean; why: string; onJob?: () => void }) {
  const q = useRanPoll<{ stacks: StackRow[] }>("/api/deploy/stacks", 5000);
  const [err, setErr] = useState("");
  const on = (q.data?.stacks ?? []).filter((s) => s.deployed);
  if (!q.data) return null;
  return (
    <div className="t-ai-bar" style={{ paddingTop: 12 }}>
      <span className="t-faint">Running now:</span>
      {on.length === 0 && <span className="t-faint">nothing</span>}
      {on.map((s) => (
        <span key={s.name} className="t-ranrun">
          <span className="t-ranrun__dot" aria-hidden /><span className="t-mono">{s.name}</span> <span className="t-faint">· {s.group}</span>
          <ConfirmAction label="Stop" disabled={!admin} title={why || undefined} question={`Stop ${s.name}?`}
            detail="Its pods are removed; its settings stay." yes="Yes, stop it"
            onConfirm={() => ranApi(`/api/deploy/stacks/${s.name}/stop`, { method: "POST", json: {} }).then(() => { q.refetch(); onJob?.(); }).catch((e: Error) => setErr(e.message))} />
        </span>
      ))}
      {err && <span className="t-ran-err">{err}</span>}
    </div>
  );
}
