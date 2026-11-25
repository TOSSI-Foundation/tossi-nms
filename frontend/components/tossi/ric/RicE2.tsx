"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";

// The RAN side of E2, on the Near-RT RIC's Deploy page (operator 2026-11-25: "if any RAN is running we give a button,
// this RAN is running, do you want to connect"): every RAN stack the RAN deploy agent runs or set up for E2, what it
// connects to, and Connect over E2 for one that runs without it. A stack set to any RIC (auto) connects by itself once a
// RIC runs (the RAN deploy agent redeploys it once).
type E2Ric = { name: string; context: string; addr: string; port: number; reach: string };
type E2Stack = { stack: string; want: string; deployed: boolean; ric: { name: string; addr: string; port: number } | null; connected_to: string | null; step: string };

function stateOf(s: E2Stack): [string, "ok" | "info" | "warn" | "idle"] {
  if (s.connected_to) return [`connected to ${s.connected_to}`, "ok"];
  if (s.want === "off") return [s.deployed ? "running without E2" : "E2 off", "idle"];
  if (!s.ric) return ["E2 on, waiting for a Near-RT RIC", "warn"];
  return [s.deployed ? "connecting (one redeploy)" : "connects on deploy", "info"];
}

export function RicRans() {
  const { admin, why } = useRanAdmin();
  const q = useRanPoll<{ rics: E2Ric[]; stacks: E2Stack[] }>("/api/deploy/e2", 10000);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const connect = (stack: string) => {
    setErr("");
    setBusy(stack);
    ranApi("/api/deploy/e2", { method: "POST", json: { stack, e2: "auto", apply: true } })
      .then(() => q.refetch())
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(""));
  };
  const stacks = q.data?.stacks ?? [];
  const rics = q.data?.rics ?? [];
  return (
    <Card>
      <CardHead title="RAN over E2" meta={rics.length ? `${rics.length} Near-RT RIC${rics.length > 1 ? "s" : ""} found` : "No Near-RT RIC found yet"} />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <ErrLine text={q.isError ? (q.error as Error).message : err} />
        {!q.data ? (
          <div className="t-faint">Asking the RAN deploy agent…</div>
        ) : stacks.length === 0 ? (
          <Empty icon="servers" title="No RAN stack runs">A RAN stack deployed with E2 on (Deploy › TossiRAN) connects to this RIC by itself.</Empty>
        ) : (
          stacks.map((s) => {
            const [text, tone] = stateOf(s);
            return (
              <div key={s.stack} className="t-row" style={{ justifyContent: "space-between", gap: 12 }}>
                <span>
                  <b>{s.stack}</b> <Pill tone={tone} dot={false}>{text}</Pill>
                </span>
                {s.deployed && s.want === "off" && rics.length > 0 && (
                  <button
                    type="button"
                    className="t-btn t-btn--primary t-btn--sm"
                    disabled={!admin || !!busy}
                    title={!admin ? why : `Turn E2 on for ${s.stack}: it is redeployed once (its gNB restarts) and connects`}
                    onClick={() => connect(s.stack)}
                  >
                    {busy === s.stack ? "Connecting…" : "Connect over E2"}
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
