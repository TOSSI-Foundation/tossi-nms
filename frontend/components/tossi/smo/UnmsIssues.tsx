// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import type { Act } from "./UnmsParts";
import { useAttempt } from "./unmsApi";
import { issueChip, type Issue } from "./unmsLogic";

export function IssueChip({ n, onClick }: { n: number; onClick: () => void }) {
  if (n <= 0) return null;
  return (
    <button type="button" className="t-unms-chip" onClick={onClick} aria-haspopup="dialog">
      <Icon.alert size={15} /> {issueChip(n)}
    </button>
  );
}

function IssueItem({ it, act, onFix }: { it: Issue; act: Act; onFix: (id: string) => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const at = useAttempt();
  const go = async () => { if (!(await at.go(() => onFix(it.id)))) setAsking(false); };
  return (
    <li className="t-unms-issue">
      <b>{it.title}</b>
      {it.detail && <pre className="t-unms-issue__detail t-mono">{it.detail}</pre>}
      <div>{it.solution}</div>
      <ErrLine text={at.err} />
      {it.fixable && !asking && (
        <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={act.gate.off || at.busy} title={act.gate.why || undefined}
          onClick={() => (it.confirm ? setAsking(true) : go())}>
          Fix issue
        </button>
      )}
      {asking && (
        <div className="t-stack" style={{ gap: 8 }}>
          <span>{it.confirm}</span>
          <div className="t-row" style={{ gap: 8 }}>
            <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={act.gate.off || at.busy} onClick={go}>Yes, fix it</button>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setAsking(false)}>Keep it</button>
          </div>
        </div>
      )}
    </li>
  );
}

export function IssuesDialog({ issues, act, onFix, onClose }: { issues: Issue[]; act: Act; onFix: (id: string) => Promise<void>; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    close.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="t-unms-float" role="dialog" aria-labelledby="unms-issues-title">
      <div className="t-row" style={{ justifyContent: "space-between" }}>
        <b id="unms-issues-title">{issueChip(issues.length) || "Nothing needs attention"}</b>
        <button ref={close} type="button" className="t-btn t-btn--sm" onClick={onClose} aria-label="Close">Close</button>
      </div>
      <ul className="t-unms-issues">
        {issues.map((it) => <IssueItem key={it.id} it={it} act={act} onFix={onFix} />)}
      </ul>
    </div>
  );
}
