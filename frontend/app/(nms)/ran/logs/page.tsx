// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { RanLogs } from "@/components/tossi/ran/ops/Logs";

// TOSSI RAN, Logs: layer telemetry and the gNB / CU / DU log files.
export default function RanLogsPage() {
  return (
    <div className="t-ran-ops">
      <RanLogs />
    </div>
  );
}
