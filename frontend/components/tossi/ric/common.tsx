"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Field } from "@/components/tossi/ui";
import { ricApi, serverLabel, useRicAdmin, useRicRefresh, useTargets } from "@/utils/ric/api";

// what a log, a pod and a health look like is the same everywhere: the SMO pages' words and tones are the RIC's too
export { COMPONENT_TEXT, COMPONENT_TONE, HEALTH_TEXT, HEALTH_TONE, HealthPill, POD_TEXT, POD_TONE, SmoTerm as RicTerm } from "@/components/tossi/smo/common";

/** What a RIC page shows while the RIC agent cannot be read: it is not connected to this NMS, or it does not answer. */
export function RicProblem({ error, what }: { error: Error | null; what: string }) {
  return (
    <Card>
      <CardHead title="TOSSI NRT RIC not answering" />
      <Empty icon="coordinator" title={`No ${what}`}>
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
  if (t.isPending) return <span className="t-faint">Reading the servers…</span>;
  if (!t.data) return <span className="t-faint">{t.error?.message ?? "No servers"}</span>;
  return (
    <Field label="Server" hint={err || (admin ? undefined : why)}>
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
    </Field>
  );
}
