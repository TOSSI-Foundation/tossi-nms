// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { ScreenTwin, SkylinePage } from "@/components/tossi/skyline/Skyline";

// TOSSI RAN, Scenario builder: design a scene on the map and build it in Sionna (skyline's Scenario Builder)
export default function Page() {
  return (
    <SkylinePage fill>
      <Suspense fallback={null}>
        <ScreenTwin />
      </Suspense>
    </SkylinePage>
  );
}
