// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { IsacMapPage } from "@/components/tossi/isac/Isac";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";
import { ScreenLive, ScreenRecordings, ScreenSensing, SkylinePage } from "@/components/tossi/skyline/Skyline";

// TOSSI RAN, ISAC: the live stack (the ISAC node's range-Doppler map), the Sionna RT simulation and the live simulation
const TABS = [
  { value: "main", label: "Live stack" },
  { value: "sim", label: "Simulation" },
  { value: "rt", label: "RT simulation" },
  { value: "runs", label: "Runs" },
];

function Isac() {
  const [view, setView] = useView();
  const tabs = <ViewSwitch value={view} onChange={setView} options={TABS} />;
  if (view === "main") return <IsacMapPage tabs={tabs} />;
  // Simulation: the ISAC chain running live, the RAN from the TOSSI images (Helm) with a Sionna channel (skyline's Live
  // Simulation)
  if (view === "sim")
    return (
      <>
        <PageHead title="ISAC" />
        {tabs}
        <SkylinePage fill>
          <ScreenLive />
        </SkylinePage>
      </>
    );
  // RT simulation: sensing and communication ray traced in Sionna on a built scene (skyline's Sionna Simulation)
  if (view === "rt")
    return (
      <>
        <PageHead title="ISAC" />
        {tabs}
        <SkylinePage fill>
          <ScreenSensing />
        </SkylinePage>
      </>
    );
  // Runs: every live and RT simulation run kept, with its KPIs, charts, settings and files (skyline's Runs)
  if (view === "runs")
    return (
      <>
        <PageHead title="ISAC" />
        {tabs}
        <SkylinePage fill>
          <ScreenRecordings />
        </SkylinePage>
      </>
    );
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
