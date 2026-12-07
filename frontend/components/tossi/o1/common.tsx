// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Card, CardHead, Empty, Pill } from "@/components/tossi/ui";
import { PHASE_TEXT, PHASE_TONE, type Phase } from "@/utils/o1/api";

// what a log looks like is the same everywhere: the SMO pages' terminal is the O1 pages' too
export { SmoTerm as O1Term } from "@/components/tossi/smo/common";

/** What an O1 page shows while the O1 agent cannot be read: it is not connected to this NMS, or it does not answer. */
export function O1Problem({ error, what }: { error: Error | null; what: string }) {
  return (
    <Card>
      <CardHead title="TOSSI O1 not answering" />
      <Empty icon="coordinator" title={`Cannot read ${what}`}>
        {error?.message
          ? `${error.message} The O1 agent is set with TOSSI_O1_URL on the NMS; check it runs and that this NMS has its token.`
          : "The O1 agent did not answer."}
      </Empty>
    </Card>
  );
}

export function PhasePill({ phase }: { phase: Phase | undefined }) {
  const p = phase ?? "idle";
  return <Pill tone={PHASE_TONE[p]}>{PHASE_TEXT[p]}</Pill>;
}
