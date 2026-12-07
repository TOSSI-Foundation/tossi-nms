// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useEffect } from "react";
import { useRouter } from "next/navigation";

// Learned fixes are Changes > Learned fixes now: an old /learned-fixes link goes there.
function ToLearned() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/agents/changes?view=learned");
  }, [router]);
  return null;
}

export default function LearnedFixesPage() {
  return (
    <Suspense fallback={null}>
      <ToLearned />
    </Suspense>
  );
}
