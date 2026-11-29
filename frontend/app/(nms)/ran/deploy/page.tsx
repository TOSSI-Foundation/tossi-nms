"use client";

import DeployPage from "@/app/(nms)/deploy/page";
import { DeployOnly } from "@/components/tossi/deploy/scope";

// TOSSI RAN › Deploy: the RAN stacks, ISAC and dApps of the deploy page, alone
export default function RanDeployPage() {
  return (
    <DeployOnly.Provider value="ran">
      <DeployPage />
    </DeployOnly.Provider>
  );
}
