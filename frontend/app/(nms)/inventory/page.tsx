// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client"

import GnbTable from "@/app/(nms)/inventory/gnbs";
import { PageHead, Term } from "@/components/tossi/ui";

// gNB inventory: the gNBs connected to the core over N2 now, and the tracking areas the core serves. The UPF is set up
// by the deploy, not here.
export default function Inventory() {
  return (
    <>
      <PageHead
        title="gNB inventory"
        sub={
          <>
            Connected <Term t="gNB">gNBs</Term> and the core&apos;s <Term t="TAC">TACs</Term>.
          </>
        }
      />
      <GnbTable />
    </>
  );
}
