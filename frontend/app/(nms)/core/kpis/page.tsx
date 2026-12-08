// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import KpiView from "../../kpis/KpiView";

// TOSSI Core: the core agents' live readings, the control plane and the user plane.
export default function CoreKpisPage() {
  return <KpiView scope="core" />;
}
