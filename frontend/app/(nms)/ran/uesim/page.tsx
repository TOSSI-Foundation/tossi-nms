"use client";

import { RanUeSim } from "@/components/tossi/ran/ops/UeSim";

// TOSSI RAN, UE simulator: a test tool, OAI nrUEs against the rfsim gNB, their attach state, radio KPIs and logs.
export default function RanUeSimPage() {
  return (
    <div className="t-ran-ops">
      <RanUeSim />
    </div>
  );
}
