// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, type ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { clock } from "@/components/tossi/ui";
import { smoApi } from "@/utils/smo/api";
import { hostOf } from "./logic";
import { failed } from "@/utils/cluster/view";
import { hereLink } from "@/utils/smo/model";

const remembered = () => {
  try {
    return localStorage.getItem("tossi.aif") === "1";
  } catch {
    return false;
  }
};
const remember = (aif: boolean) => {
  try {
    localStorage.setItem("tossi.aif", aif ? "1" : "0");
  } catch {}
};

export function useUnmsSite() {
  const q = useQuery({ queryKey: ["smo", "unms-site"], queryFn: () => smoApi<{ url?: string; aif?: boolean; aif_containers?: number; host_ips?: string[] }>("/unms"), retry: false, staleTime: 60_000, refetchInterval: 60_000 });
  const here = typeof window === "undefined" ? "" : `${window.location.protocol}//${window.location.hostname}:3000`;
  const url = typeof q.data?.url === "string" && q.data.url ? hereLink(q.data.url, q.data.host_ips) : here;
  // AIF chosen with UNMS AND its containers running now (not only chosen at install): the sidebar badge says it protects
  const aif = q.data ? q.data.aif === true && (q.data.aif_containers ?? 1) > 0 : failed(q) && remembered();
  useEffect(() => {
    if (q.data) remember(aif);
  }, [q.data, aif]);
  return { url, aif, host: hostOf(url, typeof window === "undefined" ? "" : window.location.hostname) };
}

export function Err({ text }: { text: string }) {
  return text ? <div role="alert" className="t-banner t-banner--down">{text}</div> : null;
}

export function Updated({ at }: { at: number }) {
  return at > 0 ? <span className="t-faint">{`updated ${clock(at)}`}</span> : null;
}

export function Gate<T>({ q, what, children }: { q: UseQueryResult<T>; what: string; children: (data: T) => ReactNode }) {
  if (q.data === undefined) return q.error ? <Err text={q.error.message} /> : <span className="t-faint">{`Reading ${what}…`}</span>;
  return (
    <>
      {q.error && <Err text={`${q.error.message} Showing the last answer.`} />}
      {children(q.data)}
    </>
  );
}

export const asList = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
