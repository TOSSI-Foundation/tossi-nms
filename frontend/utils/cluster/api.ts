// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { token } from "@/utils/smo/api";

export class ClusterError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const behindNms = () => process.env.NODE_ENV === "production" && process.env.NEXT_PUBLIC_TOSSI_SAMPLE !== "1";

export async function clusterGet<T>(path: string): Promise<T> {
  const res = await fetch(`/api/cluster${path}`, {
    headers: behindNms() ? { Authorization: `Bearer ${token()}` } : {},
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ClusterError(typeof body?.error === "string" && body.error ? body.error : `HTTP ${res.status}`, res.status);
  return body as T;
}

export const notConnected = (e: unknown) => e instanceof ClusterError && e.status === 503;
