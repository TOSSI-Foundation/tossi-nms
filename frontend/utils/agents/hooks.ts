// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { createContext, useContext } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { AgentsSnapshot } from "./types";
import { fetchLiveSnapshot } from "./live";

// react-query puts a read that failed before it ever answered back to "pending", without its error, each time it asks
// again. With TOSSI Agents hung (every read waits its 15 s limit), each agents and ML page read "Reading TOSSI Agents…"
// for 15 s of every poll, and the alarm bar's "TOSSI Agents not answering" came and went. Until a read answers, its last
// failure stands, as for the RAN backend (utils/ran/api.ts).
const unanswered = new Map<string, Error>();
export function standing<T>(key: readonly unknown[], q: UseQueryResult<T, Error>): UseQueryResult<T, Error> {
  const k = JSON.stringify(key);
  if (q.data !== undefined) {
    unanswered.delete(k);
    return q;
  }
  if (q.error) unanswered.set(k, q.error);
  if (!q.isPending || !q.errorUpdateCount) return q;
  const error = q.failureReason ?? unanswered.get(k) ?? new Error(`${String(key[0])} ${key.slice(1).join("/")}: no answer yet`);
  return { ...q, status: "error", error, isError: true, isPending: false, isLoading: false, isLoadingError: true } as UseQueryResult<T, Error>;
}
/** the failure that stands for a read of TOSSI Agents with no answer yet, for a reader that does not observe the query */
export const unansweredError = (key: readonly unknown[]): Error | undefined => unanswered.get(JSON.stringify(key));

// TOSSI Agents are reached through the NMS backend at /api/agents/*. When the
// backend has no agents link it answers 503 and the agent pages show "not
// connected"; the NMS never shows made-up data. An admin's actions (answer or
// approve a change, send an intent) go through the same backend (live.ts).
export function useAgents() {
  return standing(
    ["agents", "snapshot"],
    useQuery<AgentsSnapshot>({
      queryKey: ["agents", "snapshot"],
      queryFn: fetchLiveSnapshot,
      // one slow answer is not an outage (live 12-11: a single 15 s timeout put every agent page on "not answering"
      // with its Reinstall button): asked once more after 3 s before the page says so
      retry: 1,
      retryDelay: 3000,
      // after a failed read it keeps asking, more slowly, so the pages come back by themselves when the agents answer
      refetchInterval: (q) => (q.state.status === "success" ? 5000 : 15000),
      refetchOnWindowFocus: false,
      // a component mounting after a failure does not ask again at once (that looped pages on "Reading"): the poll does
      retryOnMount: false,
    }),
  );
}

export const ALL_SITES = "all";
export const SiteContext = createContext<{ site: string; setSite: (s: string) => void }>({
  site: ALL_SITES,
  setSite: () => undefined,
});
export const useSite = () => useContext(SiteContext);

export const onSite = (target: string, site: string) => site === ALL_SITES || target.split(" / ")[0] === site;
