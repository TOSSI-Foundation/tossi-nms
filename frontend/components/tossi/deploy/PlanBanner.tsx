// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Q188 (operator 2026-11-30): a stack being deployed by the main Deploy page shows on its own page too: one line, its
// state, time and a link back. Read from the plan job (the core deploy agent), nothing else.
import Link from "next/link";
import { useEffect, useState } from "react";
import { usePlanJob } from "@/utils/plan";

const took = (s: number) => { const x = Math.max(0, Math.floor(s)); return x >= 60 ? `${Math.floor(x / 60)} min ${x % 60} s` : `${x} s`; };

/** `parts`: the plan's part names this page is about (prefixes, e.g. "TOSSI CORE" covers "TOSSI CORE MCX") */
export function PlanBanner({ parts, name }: { parts: string[]; name: string }) {
  const j = usePlanJob().data?.job;
  const [now, setNow] = useState(() => Date.now() / 1000);
  const live = j?.state === "running";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [live]);
  if (!j || !live || j.kind === "destroy") return null;
  const mine = j.steps.filter((s) => parts.some((p) => (s.part || "").startsWith(p)));
  if (!mine.length) return null;
  const run = mine.find((s) => s.state === "running");
  const next = mine.find((s) => s.state === "waiting");
  const i = j.steps.findIndex((s) => s === (run ?? next)) + 1;
  const what = run ? `${name}: running${run.started ? ` · ${took(now - run.started)}` : ""}` : next ? `${name}: waiting for its turn` : `${name}: done in this deploy`;
  return (
    <div className="t-banner t-jobline is-run" role="status">
      <span><b>The Deploy page is deploying the network now.</b> {what}{i ? ` · step ${i} of ${j.steps.length}` : ""}</span>
      <Link href="/deploy" className="t-jobline__time">Open Deploy ›</Link>
    </div>
  );
}
