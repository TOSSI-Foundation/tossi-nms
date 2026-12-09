// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
// The RAN deploy agent offers every server its kubeconfig has a context for; the Servers page says which of them is
// connected now. A server that is not is shown, but cannot be picked (operator 2026-12-09: seven was offered on RAN
// Deploy while it was not connected).
import { useQuery } from "@tanstack/react-query";
import { getTargets, type DeployTarget } from "@/utils/deploy";

/** Why the RAN server `name` cannot be picked now, or "". Nothing is held back while the deploy agent has not answered. */
export function notConnected(name: string, deploy: DeployTarget[] | undefined): string {
  if (name === "host" || !deploy) return "";
  const t = deploy.find((x) => !x.host && x.name === name);
  if (!t) return "Not on the Servers page";
  return t.connected ? "" : "Not connected on the Servers page";
}

/** The deploy agent's servers (the same query RAN Deploy's server tiles read). */
export const useDeployTargets = () => useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, staleTime: 10000, refetchInterval: 30000 });
