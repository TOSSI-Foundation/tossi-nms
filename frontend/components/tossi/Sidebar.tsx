// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "@/utils/auth";
import { ALL_SITES, useAgents, useSite } from "@/utils/agents/hooks";
import { RanUnauthorized, useRanPoll } from "@/utils/ran/api";
import { SEVERITIES, SEVERITY_LABEL, useAlarms } from "@/utils/alarms";
import { Icon, type IconName } from "./Icon";
import TossiLogo from "./Logo";
import { useUnmsSite } from "./unms/shared";

// Every item shows its icon, open or collapsed, so the labels line up.
// badgeText says what the badge counts, for screen readers and the folded header ("1 open").
// badgeTone colours the badge by what it counts (the worst alarm's severity); without it the badge is neutral.
// A badge is a count, or "?" when what it counts cannot be read.
// every item has an icon for the collapsed bar; open, only the showIcon ones show it (Overview, Deploy)
// sep: a divider above the item; also: other pages that light it (the tabs of its page)
type Item = { href: string; label: string; icon: IconName; sep?: boolean; also?: string[]; showIcon?: boolean; badge?: number | string; badgeText?: string; badgeTone?: string; adminOnly?: boolean; nested?: boolean };
// A labelled section folds; the unlabelled first one (Overview, Deploy) always shows.
type Group = { id: string; label: string; items: Item[] };
// groupsFirst: the section's groups come before its own items (Intelligent RAN Apps: rApps, then xApps and dApps)
type Section = { id: string; label?: string; items: Item[]; groups?: Group[]; groupsFirst?: boolean };
const allItems = (s: Section) => [...s.items, ...(s.groups ?? []).flatMap((g) => g.items)];

// Which labelled sections are open, as { [section id]: boolean }; a missing id is CLOSED (operator 2026-11-26: every
// section starts closed, one click opens it). Kept for this browser tab only (sessionStorage), so a new tab or sign-in starts
// with every section closed again (operator 2026-11-30: "my headers should be closed by default"); the old saved key is dropped.
const SECTIONS_KEY = "tossi-nav-open";
const OLD_SECTIONS_KEY = "tossi-nav-sections";
// "collapsed" when the sidebar is icon-only.
const COLLAPSED_KEY = "tossi-sidebar";

// The server cannot read localStorage, so the page arrives with every section open. This
// runs as the sidebar's HTML is parsed, before the first paint: it puts the saved folds
// (data-nav-folded="agents ml") and icon-only mode (data-nav-collapsed) on <html>, and
// tossi.scss shows them from there until React has read the same state (.is-ready).
// (built after NAV below: it needs every section's id)

// before paint in the browser; the server has no layout to wait for
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

// Everyday order: see the network, its alarms, deploy it; the core and the RAN; the agents that run them; then the
// platform (System): its servers, users, and the AI model and knowledge base every agent thinks with. The gNB inventory is the core's configuration (the gNBs it accepts), so it sits
// with the core; the UE simulator is a test tool, so it comes last in TOSSI RAN. TOSSI SMO (the O-RAN SC SMO, deployed by
// its own agent) sits after the RAN it manages.
const NAV: Section[] = [
  {
    id: "start",
    items: [
      { href: "/overview", label: "Overview", icon: "overview", showIcon: true },
      { href: "/alarms", label: "Alarms", icon: "alert" },
      { href: "/deploy", label: "Deploy", icon: "play", showIcon: true },
    ],
  },
  {
    id: "core",
    label: "TOSSI Core",
    items: [
      { href: "/subscribers", label: "Subscribers", icon: "subscribers" },
      { href: "/inventory", label: "gNB inventory", icon: "inventory" },
      { href: "/core-components", label: "Components", icon: "servers" },
      { href: "/core/deploy", label: "Deploy", icon: "play" },
      { href: "/core-kpis", label: "Core KPIs", icon: "kpis" },
      { href: "/sensing", label: "Sensing (SenF)", icon: "radio" },
      { href: "/mcx", label: "MCX", icon: "phones" },
    ],
  },
  {
    id: "ran",
    label: "TOSSI RAN",
    items: [
      { href: "/ran/overview", label: "KPIs", icon: "activity", also: ["/ran-kpis", "/ran/cells", "/ran/ues"] },
      { href: "/ran/deploy", label: "Deploy", icon: "play" },
      { href: "/ran/alarms", label: "Alarms & events", icon: "bell" },
      { href: "/ran/logs", label: "Logs", icon: "logs" },
      { href: "/ran/uesim", label: "UE simulator", icon: "phones" },
      { href: "/ran/scenario-builder", label: "Scenario builder", icon: "plus", sep: true },
      { href: "/ran/scenes", label: "Scenes", icon: "journal" },
      { href: "/isac", label: "ISAC", icon: "radio", sep: true },
      { href: "/ai-studio", label: "AI studio", icon: "dataset" },
    ],
  },
  {
    id: "apps",
    label: "Intelligent RAN Apps",
    groupsFirst: true,
    items: [
      { href: "/apps/xapps", label: "xApps", icon: "bolt" },   // install, remove, settings, state, E2, A1
      { href: "/dapps", label: "dApps", icon: "bolt" },
    ],
    groups: [
      {
        id: "apps-rapps",
        label: "rApps",
        items: [
          { href: "/smo/unms", label: "UNMS overview", icon: "shield" },
          { href: "/smo/unms/console", label: "UNMS console", icon: "shield" },
        ],
      },
    ],
  },
  {
    id: "smo",
    label: "TOSSI SMO",
    items: [
      { href: "/smo/overview", label: "Overview", icon: "coordinator" },
      { href: "/smo/deploy", label: "Deploy", icon: "play" },
      { href: "/smo/components", label: "Components", icon: "servers" },
      { href: "/smo/ops", label: "Ops agent", icon: "agents" },
      // O1: how the SMO reaches each RAN (its own pages, grouped under the SMO it belongs to)
      { href: "/o1/overview", label: "O1 overview", icon: "coordinator", sep: true },
      { href: "/o1/setup", label: "O1 setup", icon: "play" },
    ],
  },
  {
    id: "ric",
    label: "TOSSI NRT RIC",
    items: [
      { href: "/ric/overview", label: "Overview", icon: "coordinator" },
      { href: "/ric/deploy", label: "Deploy", icon: "play" },
      { href: "/ric/components", label: "Components", icon: "servers" },
    ],
  },
  {
    id: "agents",
    label: "TOSSI Agents",
    items: [
      { href: "/agents", label: "Agents", icon: "agents" },
      { href: "/incidents", label: "Incidents", icon: "incidents" },
      { href: "/changes", label: "Changes", icon: "changes" },
      { href: "/intent", label: "Intent", icon: "ask" },
    ],
  },
  {
    id: "system",
    label: "System",
    items: [
      { href: "/servers", label: "Servers", icon: "servers" },
      { href: "/users", label: "Users", icon: "users", adminOnly: true },
      { href: "/models", label: "AI model", icon: "cpu" },
      { href: "/knowledge", label: "Knowledge base", icon: "docs" },
    ],
  },
];
/** every page in the menu, plus the Glossary, with its section: what Find (components/tossi/Search.tsx) offers */
export const PAGES: { href: string; label: string; section: string; adminOnly?: boolean }[] = [
  ...NAV.flatMap((s) => allItems(s).map((it) => ({ href: it.href, label: it.label, section: s.label ?? "Start", adminOnly: it.adminOnly }))),
  { href: "/ran-kpis", label: "RAN KPIs", section: "TOSSI RAN" },
  { href: "/ran/cells", label: "Cells", section: "TOSSI RAN" },
  { href: "/ran/ues", label: "UEs", section: "TOSSI RAN" },
  { href: "/ran/deploy?view=isac", label: "ISAC deploy", section: "Start" },
  { href: "/glossary", label: "Glossary", section: "Help" },
];
// the pages that are not in the menu
const OTHER_PAGES: Record<string, string> = { "/ran-kpis": "RAN KPIs", "/ran/cells": "Cells", "/ran/ues": "UEs", "/kpis": "KPIs", "/ml": "ML Training", "/glossary": "Glossary", "/login": "Sign in", "/initialize": "Set up" };

/** a page's name, for the browser tab */
export function pageName(pathname: string): string | undefined {
  return NAV.flatMap(allItems).find((it) => it.href === pathname)?.label ?? OTHER_PAGES[pathname];
}

// every labelled section is folded on the first paint unless the operator opened it (true in the saved state)
const NAV_IDS = NAV.filter((x) => x.label).flatMap((x) => [x.id, ...(x.groups ?? []).map((g) => g.id)]);
const NAV_INIT = `try{var d=document.documentElement,s=JSON.parse(sessionStorage.getItem(${JSON.stringify(SECTIONS_KEY)})||"{}"),ids=${JSON.stringify(NAV_IDS)},f=[];if(!s||typeof s!=="object")s={};for(var i=0;i<ids.length;i++)if(s[ids[i]]!==true)f.push(ids[i]);d.setAttribute("data-nav-folded",f.join(" "));if(localStorage.getItem(${JSON.stringify(COLLAPSED_KEY)})==="collapsed")d.setAttribute("data-nav-collapsed","");else d.removeAttribute("data-nav-collapsed")}catch(e){}`;

function readSections(): Record<string, boolean> {
  try {
    try { localStorage.removeItem(OLD_SECTIONS_KEY); } catch {}
    const v = JSON.parse(sessionStorage.getItem(SECTIONS_KEY) || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

type GroupProps = { g: Group; items: Item[]; open: boolean; onToggle: () => void; holdsPage: boolean; renderItem: (it: Item) => ReactNode };

function NavGroup({ g, items, open, onToggle, holdsPage, renderItem }: GroupProps) {
  const listId = `t-nav-list-${g.id}`;
  const headId = `t-nav-head-${g.id}`;
  return (
    <li className="t-nav__sub" data-nav-section={g.id} data-holds-page={holdsPage || undefined}>
      <button type="button" id={headId} className="t-nav__head t-nav__subhead" aria-expanded={open} aria-controls={listId} title={holdsPage && !open ? "The page you are on is in here" : undefined} onClick={onToggle}>
        <span className="t-nav__chev">
          <Icon.chevronDown size={12} width={2.4} />
        </span>
        <span className="t-nav__headtext">{g.label}</span>
      </button>
      <ul className="t-nav__list" id={listId} aria-labelledby={headId} hidden={!open}>
        {items.length ? items.map(renderItem) : <li className="t-nav__none">No pages yet</li>}
      </ul>
    </li>
  );
}

export default function Sidebar() {
  const pathname = usePathname();
  const { user } = useAuth();
  const { data } = useAgents();
  const { site } = useSite();
  const { aif } = useUnmsSite();
  const [collapsed, setCollapsed] = useState(false);
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const [ready, setReady] = useState(false);
  const navRef = useRef<HTMLElement>(null);

  // Read the saved state before the first paint after hydration, so the saved folds and
  // icon-only mode are what shows from the start (NAV_INIT covers the paint before it).
  useBeforePaint(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === "collapsed");
    } catch {}
    setOpenState(readSections());
    setReady(true);
  }, []);
  // In a short window the nav scrolls: bring the current page into view on load and on
  // every page change. Only the nav scrolls, never the page.
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>(".t-nav__item.is-active");
    if (!nav || !el || !ready) return;
    const n = nav.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < n.top) nav.scrollTop -= n.top - r.top + 8;
    else if (r.bottom > n.bottom) nav.scrollTop += r.bottom - n.bottom + 8;
  }, [pathname, collapsed, ready]);
  const toggle = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, c ? "open" : "collapsed");
      } catch {}
      return !c;
    });
  };
  const toggleSection = (id: string) => {
    const next = { ...openState, [id]: openState[id] !== true };
    setOpenState(next);
    try {
      sessionStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
    } catch {}
  };

  const openIncidents = data?.incidents.filter((i) => i.status !== "fixed").length ?? 0;
  // changes waiting for an admin: to approve, or paused part-way to resume or cancel
  const waitingChanges = data?.changes.filter((c) => c.status === "awaiting-approval" || c.status === "paused").length ?? 0;
  // candidate model versions waiting for an admin to promote them (as the Overview counts them)
  // every source's active alarms (utils/alarms.ts), on the top-level Alarms item only, so none is counted twice
  const alarms = useAlarms();
  const alarmCount = alarms.active.length;
  const worst = SEVERITIES.find((s) => alarms.count[s] > 0);
  const alarmText = SEVERITIES.filter((s) => alarms.count[s] > 0)
    .map((s) => `${alarms.count[s]} ${SEVERITY_LABEL[s].toLowerCase()}`)
    .join(", ");
  // the RAN agents' decisions waiting for an operator to approve or decline (Agents, RAN agents tab)
  const ranQ = useRanPoll<{ pending?: unknown[] }>("/api/agents", 5000);
  const ranWaiting = ranQ.data?.pending?.length ?? 0;

  // what each badge counts; with RAN decisions waiting, the Agents item opens them
  const badges: Record<string, Partial<Item>> = {
    "/alarms": { badge: alarmCount, badgeText: `${alarmCount} active: ${alarmText}`, badgeTone: worst },
    "/agents":
      !ranQ.data && ranQ.isError
        ? {
            badge: "?",
            badgeText: `TOSSI RAN ${ranQ.error instanceof RanUnauthorized ? "needs its access token" : "is not answering"}: the RAN agents' decisions waiting for approval are not known`,
          }
        : {
            ...(ranWaiting ? { href: "/agents?view=ran" } : {}),
            badge: ranWaiting,
            badgeText: `${ranWaiting} RAN ${ranWaiting === 1 ? "decision" : "decisions"} waiting for approval`,
          },
    "/incidents": { badge: openIncidents, badgeText: `${openIncidents} open` },
    "/changes":
      data?.changesUnread && !data.changesUnread.since
        ? { badge: "?", badgeText: "TOSSI Agents' change list cannot be read: what waits for an admin is not known" }
        : { badge: waitingChanges, badgeText: `${waitingChanges} waiting for an admin` },
  };
  // these count every site: with one picked in the top bar, what they say names that
  const every = site === ALL_SITES ? "" : " (every site)";
  const perSite = ["/alarms", "/incidents", "/changes"];
  const sections = NAV.map((s) => ({
    ...s,
    items: s.items.map((it) => {
      const b = badges[it.href];
      return { ...it, ...b, ...(b?.badgeText && perSite.includes(it.href) ? { badgeText: b.badgeText + every } : {}) };
    }),
  }));

  // a page lights its own item; a section's parent path (/isac) gives way to a menu item that matches the page more
  // closely (/isac/config)
  const under = (path: string) => pathname === path || pathname.startsWith(path + "/");
  const isActive = ({ href, also }: Item) => {
    const path = href.split("?")[0];
    if (also?.some(under)) return true;
    return under(path) && !NAV.some((sec) => allItems(sec).some((it) => { const p = it.href.split("?")[0]; return p.length > path.length && p.startsWith(path) && under(p); }));
  };

  const renderItem = (it: Item) => {
    const I = Icon[it.icon];
    const active = isActive(it);
    // the name a screen reader hears: the label, never just the badge number (icon-only mode has no text)
    const name = it.badge ? `${it.label}, ${it.badgeText ?? it.badge}` : it.label;
    return (
      <li key={it.href} className={it.sep ? "t-nav__gap" : undefined}>
        <Link
          href={it.href}
          className={`t-nav__item${active ? " is-active" : ""}${it.nested ? " is-nested" : ""}`}
          title={collapsed ? it.label : undefined}
          aria-label={collapsed || it.badge ? name : undefined}
          aria-current={active ? "page" : undefined}
        >
          {(collapsed || it.showIcon) && (
            <span className="t-nav__icon">
              <I size={16} />
            </span>
          )}
          {!collapsed && <span className="t-nav__text">{it.label}</span>}
          {/* a count it cannot read shows no badge: a bare "?" says nothing (the source that is down is on Alarms) */}
          {!!it.badge && it.badge !== "?" && <span className={`t-nav__badge${it.badgeTone ? ` is-${it.badgeTone}` : ""}`}>{it.badge}</span>}
        </Link>
      </li>
    );
  };

  return (
    <div className={`t-sidebar-wrap${collapsed ? " is-collapsed" : ""}${ready ? " is-ready" : ""}`}>
      <script dangerouslySetInnerHTML={{ __html: NAV_INIT }} />
      <nav ref={navRef} id="t-sidebar" className={`t-sidebar${collapsed ? " is-collapsed" : ""}`} aria-label="Main navigation">
        <div className="t-sidebar__top">
          <Link href="/overview" className="t-brand">
            <TossiLogo className="t-brand__logo" />
            {!collapsed && (
              <div className="t-brand__text">
                <div className="t-brand__name">TOSSI</div>
                <div className="t-brand__sub">Network Management</div>
              </div>
            )}
          </Link>
          <button
            type="button"
            className="t-collapse"
            onClick={toggle}
            title={collapsed ? "Expand menu" : "Collapse menu"}
            aria-label="Menu"
            aria-expanded={!collapsed}
            aria-controls="t-sidebar"
          >
            {collapsed ? <Icon.chevronRight size={16} /> : <Icon.chevronLeft size={16} />}
          </button>
        </div>

        {sections.map((s) => {
          const shown = (list: Item[]) => list.filter((it) => !it.adminOnly || user?.role === 1);
          const items = shown(s.items);
          const all = shown(allItems(s));
          if (!all.length && !s.groups?.length) return null;

          if (!s.label) {
            return (
              <div key={s.id} className="t-nav__group">
                <ul className="t-nav__list">{items.map(renderItem)}</ul>
              </div>
            );
          }

          const listId = `t-nav-list-${s.id}`;
          const headId = `t-nav-head-${s.id}`;

          // Icon-only: folding is ignored, a thin divider stands in for the header.
          if (collapsed) {
            return (
              <div key={s.id} className="t-nav__group">
                <div className="t-nav__sep" aria-hidden />
                <ul className="t-nav__list" id={listId} aria-label={s.label}>
                  {all.map(renderItem)}
                </ul>
              </div>
            );
          }

          // A section is open only when the operator opened it; the one holding the current page is marked, not forced open.
          const holdsPage = all.some((it) => isActive(it));
          const open = openState[s.id] === true;
          // Folded, the header carries its items' badges so alerts are never hidden.
          const badged = all.filter((it) => !!it.badge && it.badge !== "?");
          const sum = badged.reduce((n, it) => n + (typeof it.badge === "number" ? it.badge : 0), 0);
          const unknown = badged.some((it) => typeof it.badge === "string");
          const sumText = badged.map((it) => `${it.label}: ${it.badgeText ?? it.badge}`).join(", ");

          return (
            <div key={s.id} className="t-nav__group" data-nav-section={s.id} data-holds-page={holdsPage || undefined}>
              <button
                type="button"
                id={headId}
                className="t-nav__head"
                aria-expanded={open}
                aria-controls={listId}
                title={holdsPage && !open ? "The page you are on is in here" : undefined}
                onClick={() => toggleSection(s.id)}
              >
                <span className="t-nav__chev">
                  <Icon.chevronDown size={12} width={2.4} />
                </span>
                <span className="t-nav__headtext">{s.label}</span>
                {!open && (sum > 0 || unknown) && (
                  <span className="t-nav__badge" title={sumText}>
                    <span aria-hidden>{sum > 0 ? sum : "?"}</span>
                    <span className="u-off-screen">{`, ${sumText}`}</span>
                  </span>
                )}
              </button>
              <ul className="t-nav__list" id={listId} aria-labelledby={headId} hidden={!open}>
                {!s.groupsFirst && items.map(renderItem)}
                {s.groups?.map((g) => (
                  <NavGroup key={g.id} g={g} items={shown(g.items)} open={openState[g.id] === true} onToggle={() => toggleSection(g.id)} holdsPage={g.items.some(isActive)} renderItem={renderItem} />
                ))}
                {s.groupsFirst && items.map(renderItem)}
              </ul>
            </div>
          );
        })}

        <div className="t-sidebar__foot">
          <div className="t-sidebar__links">
            <a href="/api" title="API">
              <Icon.api size={16} />
              {!collapsed && "API"}
            </a>
            <Link href="/glossary" title="Glossary: the words this NMS uses">
              <Icon.info size={16} />
              {!collapsed && "Glossary"}
            </Link>
            <a href="https://tossi.org/docs" target="_blank" rel="noreferrer" title="Documentation">
              <Icon.docs size={16} />
              {!collapsed && "Docs"}
            </a>
            <a href="https://github.com/TOSSI-Foundation/TOSSI-DEPLOY/issues" target="_blank" rel="noreferrer" title="Report a bug">
              <Icon.bug size={16} />
              {!collapsed && "Report a bug"}
            </a>
            {aif && (
              <Link href="/smo/unms" className="t-sidebar__aif" title="Secured by AIF" aria-label="Secured by AIF">
                <Icon.shield size={16} />
                {!collapsed && "Secured by AIF"}
              </Link>
            )}
          </div>
          {!collapsed && (
            <a className="t-sidebar__sign" href="https://tossi.org" target="_blank" rel="noreferrer" title="TOSSI official site">
              tossi.org
            </a>
          )}
        </div>
      </nav>
    </div>
  );
}
