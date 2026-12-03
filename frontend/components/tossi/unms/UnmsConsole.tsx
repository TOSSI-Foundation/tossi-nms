// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState } from "react";
import { PageHead, Seg } from "@/components/tossi/ui";
import { useStoredState } from "@/components/tossi/smo/unmsApi";
import { useUnmsSession, type Session } from "./api";
import { TABS, pickTab, type TabId } from "./logic";
import { useUnmsSite } from "./shared";
import { SignIn } from "./SignIn";
import { OverviewTab } from "./OverviewTab";
import { HealthTab } from "./HealthTab";
import { RappsTab } from "./RappsTab";
import { AgentsTab } from "./AgentsTab";
import { LogsTab } from "./LogsTab";
import { AuditTab } from "./AuditTab";

const SUB = "Watch UNMS, the SMO operations portal: health, rApps, agents, logs and audit, signed in with your UNMS account.";

function Panel({ tab, session }: { tab: TabId; session: Session }) {
  switch (tab) {
    case "health":
      return <HealthTab />;
    case "rapps":
      return <RappsTab />;
    case "agents":
      return <AgentsTab admin={session.role === "admin"} />;
    case "logs":
      return <LogsTab />;
    case "audit":
      return <AuditTab />;
    default:
      return <OverviewTab />;
  }
}

function Actions({ session, url, onSignOut }: { session: Session | null; url: string; onSignOut: () => void }) {
  return (
    <>
      {session && (
        <>
          <span className="t-faint">{`${session.user} · ${session.role === "admin" ? "admin" : "viewer"}`}</span>
          <button type="button" className="t-btn t-btn--sm" onClick={onSignOut}>Sign out</button>
        </>
      )}
      {url && (
        <a className="t-btn t-btn--primary" href={url} target="_blank" rel="noreferrer">
          Open the full website
        </a>
      )}
    </>
  );
}

export function UnmsConsole() {
  const { session, signIn, signOut } = useUnmsSession();
  const { url } = useUnmsSite();
  const [mounted, setMounted] = useState(false);
  const [stored, setTab] = useStoredState<string>("tossi.unms.tab", "overview");
  useEffect(() => setMounted(true), []);
  const tab = pickTab(stored);
  return (
    <>
      <PageHead title="UNMS console" sub={SUB} actions={<Actions session={session} url={url} onSignOut={signOut} />} />
      {mounted && !session && <SignIn onSignIn={signIn} />}
      {session && (
        <div className="t-stack" style={{ gap: 16 }}>
          <Seg label="UNMS console sections" options={TABS as unknown as { value: TabId; label: string }[]} value={tab} onChange={setTab} />
          <div role="tabpanel">
            <Panel tab={tab} session={session} />
          </div>
        </div>
      )}
    </>
  );
}
