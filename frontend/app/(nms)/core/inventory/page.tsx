// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client"

import GnbTable from "@/app/(nms)/core/inventory/gnbs";

// gNB inventory: the gNBs connected to the core over N2 now, and the tracking areas the core serves. The UPF is set up
// by the deploy, not here.
export default function Inventory() {
  return <GnbTable />;
}
