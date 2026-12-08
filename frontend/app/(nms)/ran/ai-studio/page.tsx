// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import { Card, Empty, PageHead } from "@/components/tossi/ui";
import { Datalake } from "@/components/tossi/ai/Datalake";
import { Training } from "@/components/tossi/ai/Training";
import { AiSim } from "@/components/tossi/ai/AiSim";
import { TrainingRuns } from "@/components/tossi/ml/TrainingRuns";

// TOSSI RAN, AI studio: the data lake of every run's datasets, training AI-RAN models on them, and simulation runs
// that feed it (components/tossi/ai)
const TABS = [
  { value: "main", label: "Datalake" },
  { value: "training", label: "ML model training" },
  { value: "runs", label: "Training runs" },
  { value: "sim", label: "Simulation" },
];

function View() {
  const [view, setView] = useView();
  return (
    <>
      <PageHead title="AI studio" />
      <ViewSwitch value={view} onChange={setView} options={TABS} />
      {view === "main" ? (
        <Datalake />
      ) : view === "training" ? (
        <Training />
      ) : view === "runs" ? (
        <TrainingRuns base="/ran/ai-studio?view=runs" heading={false} />
      ) : view === "sim" ? (
        <AiSim />
      ) : (
        <Card>
          <Empty icon="dataset" title={`${TABS.find((t) => t.value === view)?.label ?? TABS[0].label}: nothing here yet`} />
        </Card>
      )}
    </>
  );
}

export default function Page() {
  return (
    <div className="t-ran-tabs t-ai">
      <Suspense fallback={null}>
        <View />
      </Suspense>
    </div>
  );
}
