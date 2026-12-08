// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { TrainingRuns } from "@/components/tossi/ml/TrainingRuns";

export default function TrainingRunsPage() {
  return (
    <Suspense fallback={null}>
      <TrainingRuns />
    </Suspense>
  );
}
