// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { ScreenScenes, SkylinePage } from "@/components/tossi/skyline/Skyline";

// TOSSI RAN, Scenes: the scene library of the ISAC simulation service (skyline's Scenes)
export default function Page() {
  return (
    <SkylinePage>
      <ScreenScenes />
    </SkylinePage>
  );
}
