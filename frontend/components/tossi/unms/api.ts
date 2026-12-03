// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { token as nmsToken } from "@/utils/smo/api";
import { behindNms } from "@/utils/cluster/api";

export type Session = { token: string; user: string; role: "admin" | "viewer"; exp: number };

const KEY = "tossi.unms.session";
const SIGNED_OUT = "Signed out: sign in to UNMS again";
const READ_TIMEOUT_MS = 15_000;
const listeners = new Set<() => void>();

export function tokenClaims(token: string): { user: string; role: "admin" | "viewer"; exp: number } | null {
  try {
    const payload = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    const j = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    if (typeof j.exp !== "number") return null;
    return { user: String(j.sub ?? ""), role: j.role === "admin" ? "admin" : "viewer", exp: j.exp };
  } catch {
    return null;
  }
}

export function sessionFrom(answer: { token?: unknown; operator?: unknown; role?: unknown; expiresInMs?: unknown }, now = Date.now()): Session | null {
  if (typeof answer.token !== "string" || !answer.token) return null;
  const claims = tokenClaims(answer.token);
  const role = answer.role ?? claims?.role;
  const exp = claims?.exp ?? (typeof answer.expiresInMs === "number" ? now + answer.expiresInMs : 0);
  const user = typeof answer.operator === "string" && answer.operator ? answer.operator : claims?.user ?? "";
  if (!user || !exp) return null;
  return { token: answer.token, user, role: role === "admin" ? "admin" : "viewer", exp };
}

const changed = () => listeners.forEach((f) => f());

function clearSession() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    return;
  } finally {
    changed();
  }
}

function readSession(now = Date.now()): Session | null {
  try {
    const s = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null");
    if (!s || typeof s.token !== "string" || typeof s.user !== "string" || typeof s.exp !== "number") return null;
    return s.exp > now ? { token: s.token, user: s.user, role: s.role === "admin" ? "admin" : "viewer", exp: s.exp } : null;
  } catch {
    return null;
  }
}

function failure(status: number, j: Record<string, unknown>): string {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const head = text(j.error) || text(j.detail);
  const more = text(j.message);
  return head && more && head !== more ? `${head}: ${more}` : head || more || `UNMS answered ${status}.`;
}

async function parse(res: Response): Promise<unknown> {
  const raw = await res.text();
  try {
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    if (res.ok) throw new Error(`UNMS's answer was cut short or not JSON (${res.status}).`);
    return {};
  }
}

async function call<T>(method: string, path: string, body: unknown, token: string | null): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/unms${path}`, {
      method,
      headers: { ...(behindNms() && nmsToken() ? { Authorization: `Bearer ${nmsToken()}` } : {}), ...(token ? { "X-Operator-Session": token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: method === "GET" ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new Error("UNMS did not answer in 15 s.");
    throw new Error("UNMS cannot be reached.");
  }
  if (res.status === 401 && token) {
    clearSession();
    throw new Error(SIGNED_OUT);
  }
  const j = await parse(res);
  if (!res.ok) throw new Error(failure(res.status, j && typeof j === "object" ? (j as Record<string, unknown>) : {}));
  return j as T;
}

function bearer(): string {
  const s = readSession();
  if (!s) {
    clearSession();
    throw new Error(SIGNED_OUT);
  }
  return s.token;
}

export async function endSession(): Promise<void> {
  const s = readSession();
  clearSession();
  if (s) await call("POST", "/operator/logout", {}, s.token).catch(() => undefined);
}

export async function unmsGet<T>(path: string): Promise<T> {
  return call<T>("GET", path, undefined, bearer());
}

export async function unmsSend<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  return call<T>(method, path, body ?? {}, bearer());
}

export function useUnmsSession(): { session: Session | null; signIn(user: string, password: string): Promise<void>; signOut(): void } {
  const [session, setSession] = useState<Session | null>(null);
  const qc = useQueryClient();
  useEffect(() => {
    const sync = () => {
      const s = readSession();
      setSession(s);
      if (!s) qc.removeQueries({ queryKey: ["unms"] });
    };
    sync();
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, [qc]);
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(clearSession, Math.min(Math.max(session.exp - Date.now(), 0), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [session]);
  const signIn = useCallback(async (user: string, password: string) => {
    const s = sessionFrom(await call<Record<string, unknown>>("POST", "/operator/login", { username: user, password }, null));
    if (!s) throw new Error("UNMS's sign-in answer had no usable token.");
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      throw new Error("This browser blocks session storage, so the UNMS sign-in cannot be kept.");
    }
    changed();
  }, []);
  const signOut = useCallback(() => void endSession(), []);
  return { session, signIn, signOut };
}

export function useUnmsQuery<T>(path: string | null, ms?: number) {
  const { session } = useUnmsSession();
  return useQuery({
    queryKey: ["unms", path],
    queryFn: () => unmsGet<T>(path as string),
    enabled: !!session && !!path,
    retry: false,
    refetchInterval: ms,
  });
}
