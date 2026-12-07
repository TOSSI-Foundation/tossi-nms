// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import KpiView from "./KpiView";

// Every KPI group, kept for old links; the sidebar points to /core/kpis and /ran-kpis.
export default function KpisPage() {
  return <KpiView scope="all" />;
}
