// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import DeployPage from "@/app/(nms)/deploy/page";
import { DeployOnly } from "@/components/tossi/deploy/scope";

// TOSSI CORE › Deploy: the TOSSI Core form of the deploy page, alone
export default function CoreDeployPage() {
  return (
    <DeployOnly.Provider value="main">
      <DeployPage />
    </DeployOnly.Provider>
  );
}
