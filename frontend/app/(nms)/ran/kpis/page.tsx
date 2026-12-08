// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import KpiView from "../../kpis/KpiView";

// TOSSI RAN: the CU and DU agents' live readings and the RAN group.
export default function RanKpisPage() {
  return <KpiView scope="ran" />;
}
