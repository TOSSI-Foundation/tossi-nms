// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Field } from "@/components/tossi/ui";
import { ricApi, serverLabel, useRicAdmin, useRicRefresh, useTargets } from "@/utils/ric/api";

// what a log, a pod and a health look like is the same everywhere: the SMO pages' words and tones are the RIC's too
export { COMPONENT_TEXT, COMPONENT_TONE, HEALTH_TEXT, HEALTH_TONE, FoldCard, SourceActions, SourceChip, HealthPill, POD_TEXT, POD_TONE, SmoTerm as RicTerm } from "@/components/tossi/smo/common";

/** What a RIC page shows while the RIC agent cannot be read: it is not connected to this NMS, or it does not answer. */
export function RicProblem({ error, what }: { error: Error | null; what: string }) {
  return (
    <Card>
      <CardHead title="TOSSI NRT RIC not answering" />
      <Empty icon="coordinator" title={`Cannot read ${what}`}>
        {error?.message
          ? `${error.message} The RIC agent is set with TOSSI_RIC_URL on the NMS; check it runs and that this NMS has its token.`
          : "The RIC agent did not answer."}
      </Empty>
    </Card>
  );
}

/** The server the RIC is looked at on: the agent's choice, changed here by an admin (the Deploy page shows what each server is). */
export function TargetPick({ disabled }: { disabled?: boolean }) {
  const t = useTargets();
  const refresh = useRicRefresh();
  const { admin, why } = useRicAdmin();
  const [err, setErr] = useState("");
  if (!t.data) return <span className="t-target"><span className="t-faint">Server</span><span className="t-mono">{t.isPending ? "…" : serverLabel("host")}</span></span>;
  const one = t.data.targets.length < 2;
  return (
    <span className="t-target" title={err || (admin ? undefined : why)}>
      <span className="t-faint">Server</span>
      {one ? (
        <span className="t-mono">{serverLabel(t.data.selected)}</span>
      ) : (
        <select
          className="t-input t-mono"
          value={t.data.selected}
          disabled={!admin || disabled}
          title={disabled ? "A job is running on the selected server" : admin ? undefined : why}
          onChange={async (e) => {
            setErr("");
            try {
              await ricApi("/targets", { name: e.target.value });
              refresh();
            } catch (x) {
              setErr(x instanceof Error ? x.message : String(x));
            }
          }}
        >
          {t.data.targets.map((n) => (
            <option key={n} value={n}>
              {serverLabel(n)}
            </option>
          ))}
        </select>
      )}
      {err && <span className="t-target__err">{err}</span>}
    </span>
  );
}
