"use client";

import { Suspense } from "react";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";

// TOSSI RAN, AI studio: empty tabs for now
const TABS = [
  { value: "main", label: "Datalake" },
  { value: "training", label: "ML model training" },
  { value: "sim", label: "Simulation" },
];

function View() {
  const [view, setView] = useView();
  return (
    <>
      <PageHead title="AI studio" />
      <ViewSwitch value={view} onChange={setView} options={TABS} />
      <Card>
        <Empty icon="dataset" title={`${TABS.find((t) => t.value === view)?.label ?? TABS[0].label}: nothing here yet`} />
      </Card>
    </>
  );
}

export default function Page() {
  return (
    <div className="t-ran-tabs">
      <Suspense fallback={null}>
        <View />
      </Suspense>
    </div>
  );
}
