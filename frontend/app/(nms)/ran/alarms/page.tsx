// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { RanAlarms } from "@/components/tossi/ran/ops/Alarms";

// TOSSI RAN, Alarms & events: the RAN backend's active alarms and its history.
export default function RanAlarmsPage() {
  return (
    <div className="t-ran-ops">
      <RanAlarms />
    </div>
  );
}
