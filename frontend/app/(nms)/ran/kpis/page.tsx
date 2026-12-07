"use client";

import KpiView from "../../kpis/KpiView";

// TOSSI RAN: the CU and DU agents' live readings and the RAN group.
export default function RanKpisPage() {
  return <KpiView scope="ran" />;
}
