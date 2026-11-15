"use client";

import { Suspense } from "react";
import { IsacMapPage } from "@/components/tossi/isac/Isac";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";

// TOSSI RAN, ISAC: the live stack (the ISAC node's range-Doppler map) and, still empty, its simulations
const TABS = [
  { value: "main", label: "Live stack" },
  { value: "sim", label: "Simulation" },
  { value: "rt", label: "RT simulation" },
];

function Isac() {
  const [view, setView] = useView();
  const tabs = <ViewSwitch value={view} onChange={setView} options={TABS} />;
  if (view === "main") return <IsacMapPage tabs={tabs} />;
  return (
    <>
      <PageHead title="ISAC" />
      {tabs}
      <Card>
        <Empty icon="radio" title={`${TABS.find((t) => t.value === view)?.label ?? "This tab"}: nothing here yet`} />
      </Card>
    </>
  );
}

export default function IsacPage() {
  return (
    <div className="t-ran-tabs">
      <Suspense fallback={null}>
        <Isac />
      </Suspense>
    </div>
  );
}
