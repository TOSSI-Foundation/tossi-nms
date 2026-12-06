// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ALL_SITES, SiteContext } from "@/utils/agents/hooks";
import Sidebar, { pageName } from "./Sidebar";
import TopBar from "./TopBar";
import { AgentsLastKnown } from "./AgentsLastKnown";
import { RunningBar } from "./skyline/RunningBar";

const BARE = ["/login", "/initialize"];

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [site, setSite] = useState(ALL_SITES);
  // the browser tab names the page ("Subscribers · TOSSI NMS"), and keeps it when Next puts the site's title back
  useEffect(() => {
    const name = pageName(pathname);
    const want = name ? `${name} · TOSSI NMS` : "TOSSI NMS";
    const apply = () => {
      if (document.title !== want) document.title = want;
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [pathname]);

  if (BARE.includes(pathname)) {
    return <div className="t-skin">{children}</div>;
  }
  return (
    <SiteContext.Provider value={{ site, setSite }}>
      <div className="t-app t-skin">
        <a className="t-skip" href="#t-main">
          Skip to content
        </a>
        <Sidebar />
        <main className="t-main" id="t-main" tabIndex={-1}>
          <div className="t-page">
            <TopBar />
            {/* what runs on the ISAC simulation service, on every page: open it, see its log, cancel it */}
            <RunningBar />
            <AgentsLastKnown />
            {children}
          </div>
        </main>
      </div>
    </SiteContext.Provider>
  );
}
