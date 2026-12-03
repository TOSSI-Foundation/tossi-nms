// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { RanUePods } from "@/components/tossi/ran/ops/UePods";

// TOSSI RAN, UE simulator: the simulated UE pods of the rfsim stacks, their attach state, radio KPIs and consoles.
export default function RanUeSimPage() {
  return (
    <div className="t-ran-ops t-ran-tabs">
      <RanUePods />
    </div>
  );
}
