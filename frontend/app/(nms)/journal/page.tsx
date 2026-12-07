// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

// The journal is Changes > History now: an old /journal link (with its ?find= or ?fault=) goes there.
function ToHistory() {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    const q = new URLSearchParams(params.toString());
    q.set("view", "history");
    router.replace(`/agents/changes?${q.toString()}`);
  }, [params, router]);
  return null;
}

export default function JournalPage() {
  return (
    <Suspense fallback={null}>
      <ToHistory />
    </Suspense>
  );
}
