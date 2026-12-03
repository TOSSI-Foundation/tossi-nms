// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { PlatformView } from "@/utils/cluster/model";
import { useAgentOrCluster } from "@/utils/cluster/view";
import { useRicStatus, useTargets } from "./api";
import type { Status } from "./model";

const PHASE = { none: "idle", ok: "healthy", starting: "deploying", failing: "failing" } as const;

export const ricClusterStatus = (view: PlatformView): Status => ({ target: "host", deployed: view.total > 0, since: view.health === "ok" ? view.since : undefined, phase: PHASE[view.health], namespaces: view.namespaces, components: view.components });

export function useRicView() {
  const t = useTargets();
  const target = t.data?.selected;
  return { target, ...useAgentOrCluster(t, useRicStatus(target), "ric", ricClusterStatus) };
}
