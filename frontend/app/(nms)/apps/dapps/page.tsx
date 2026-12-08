// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense } from "react";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import { PageHead } from "@/components/tossi/ui";
import { Catalog, Onboard } from "@/components/tossi/dapps/Catalog";
import { Deploy } from "@/components/tossi/dapps/Deploy";
import { Live, Running } from "@/components/tossi/dapps/Running";

// TOSSI RAN, dApps: the dApp packages and container dApps (catalog, onboarding), the dApp stacks that load them, and what
// runs on each dApp DU now (components/tossi/dapps)
const TABS = [
  { value: "main", label: "Catalog" },
  { value: "onboard", label: "Onboard" },
  { value: "deploy", label: "Deploy" },
  { value: "running", label: "Running" },
  { value: "live", label: "Live" },
];

function View() {
  const [view, setView] = useView();
  return (
    <>
      <PageHead title="dApps" />
      <ViewSwitch value={view} onChange={setView} options={TABS} />
      {view === "onboard" ? <Onboard /> : view === "deploy" ? <Deploy /> : view === "running" ? <Running /> : view === "live" ? <Live /> : <Catalog />}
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
