// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ALL_SITES, SiteContext } from "@/utils/agents/hooks";
import Sidebar, { pageName } from "./Sidebar";
import { AppBar, SystemBar } from "./TopBar";
import { AgentsLastKnown } from "./AgentsLastKnown";
import { RunningBar } from "./skyline/RunningBar";
import { PageTitleContext, type PageTitle } from "./ui";
import Copilot from "./copilot/Copilot";

const BARE = ["/login", "/initialize"];

// The menu button shows and hides the sidebar; the choice is kept for this browser (shown until the operator hides it,
// operator 2026-12-05; it was hidden until first opened). React's own state (.is-nav-open) shows it; <html data-nav-open>, set before the first paint,
// only covers the paint before React has read the saved choice (.is-nav-ready), so the page never jumps.
const NAV_OPEN_KEY = "tossi-nav-shown";
const NAV_OPEN_INIT = `try{if(localStorage.getItem(${JSON.stringify(NAV_OPEN_KEY)})!=="0")document.documentElement.setAttribute("data-nav-open","")}catch(e){}`;

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [site, setSite] = useState(ALL_SITES);
  const [navOpen, setNavOpen] = useState(true);
  // the page's own title (PageHead), shown in the app bar; kept per path so a page that has none falls back to its menu name
  const [title, setTitle] = useState<PageTitle>({ path: "", title: "" });
  const [navReady, setNavReady] = useState(false);
  (typeof window === "undefined" ? useEffect : useLayoutEffect)(() => {
    try {
      setNavOpen(localStorage.getItem(NAV_OPEN_KEY) !== "0");
    } catch {}
    setNavReady(true);
  }, []);
  const toggleNav = () => {
    const open = !navOpen;
    try {
      localStorage.setItem(NAV_OPEN_KEY, open ? "1" : "0");
    } catch {}
    setNavOpen(open);
  };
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
      <PageTitleContext.Provider value={setTitle}>
        <div className={`t-app t-skin${navOpen ? " is-nav-open" : ""}${navReady ? " is-nav-ready" : ""}`}>
          <script dangerouslySetInnerHTML={{ __html: NAV_OPEN_INIT }} />
          <a className="t-skip" href="#t-main">
            Skip to content
          </a>
          <SystemBar />
          <AppBar navOpen={navOpen} onToggle={toggleNav} title={title.path === pathname ? title.title : ""} />
          <div className="t-app__body">
            <Sidebar />
            <main className="t-main" id="t-main" tabIndex={-1}>
              <div className="t-page">
                {/* what runs on the ISAC simulation service, on every page: open it, see its log, cancel it */}
                <RunningBar />
                {/* TOSSI Agents not answering: their last known state, on every page */}
                <AgentsLastKnown />
                {children}
              </div>
            </main>
          </div>
          {/* TOSSI Copilot: the "TOSSI Copilot" pill and its panel, on every page (what the page shows goes with each question) */}
          <Copilot title={title.path === pathname ? title.title : pageName(pathname) || ""} />
        </div>
      </PageTitleContext.Provider>
    </SiteContext.Provider>
  );
}
