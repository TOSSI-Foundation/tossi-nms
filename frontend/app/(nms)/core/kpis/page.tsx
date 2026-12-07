"use client";

import KpiView from "../../kpis/KpiView";

// TOSSI Core: the core agents' live readings, the control plane and the user plane.
export default function CoreKpisPage() {
  return <KpiView scope="core" />;
}
