// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A page that moved (every section's pages went under its own address, /core/, /ran/, /apps/, /smo/, /agents/,
// /system/, 2026-12-05): an old link or bookmark goes on to the new address,
// with its query (?q=) and anchor.
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function Moved({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(`${to}${window.location.search}${window.location.hash}`);
  }, [router, to]);
  return null;
}
