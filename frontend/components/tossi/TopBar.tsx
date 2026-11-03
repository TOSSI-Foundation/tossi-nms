"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { ALL_SITES, useAgents, useSite } from "@/utils/agents/hooks";
import { Icon } from "./Icon";
import { FindButton } from "./Search";
import { AlarmBar } from "./Severity";
import { Toast, ago, isUtc, setUtc } from "./ui";
import { ChangePasswordModal } from "@/app/(nms)/users/modals";
import { getTargets } from "@/utils/deploy";
import { useMlEvaluations } from "@/utils/ml";
import { RanUnauthorized, useRanPoll } from "@/utils/ran/api";
import { setCoreServer } from "@/utils/core";
import { RAN_SAMPLE, SAMPLE, SAMPLE_PARTS } from "@/utils/sample";

// One menu open at a time; a click outside, Esc or moving focus out of it closes it (Esc gives focus back to its
// button). A disclosure, not an ARIA menu: Tab moves through its items.
function Menu({ button, title, children, width = 320 }: { button: (open: boolean, toggle: () => void) => ReactNode; title: string; children: (close: () => void) => ReactNode; width?: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      ref.current?.querySelector<HTMLElement>("button")?.focus();
    };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [open]);
  return (
    <div
      ref={ref}
      style={{ position: "relative" }}
      onBlur={(e) => {
        if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {button(open, () => setOpen((o) => !o))}
      {open && (
        <div className="t-popover" style={{ width }}>
          <div className="t-popover__head">{title}</div>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

// The TossiCore(s) this NMS configures, shown once one is deployed. One NMS: their subscribers, slices and gNodeBs are
// all kept here, so there is nothing to switch between.
function CoreSelect() {
  const targets = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30000 });
  const cores = (targets.data ?? []).filter((t) => t.deployed).sort((a, b) => Number(b.host) - Number(a.host));
  useEffect(() => setCoreServer(""), []);           // an earlier NMS passed calls on to the core's own NMS: never again
  if (cores.length === 0) return null;
  return (
    // a click opens Deploy, where that core's state, network functions and last deploy are
    <Link href="/deploy" className="t-topbar__meta" title="TossiCore on this NMS: open its deploy and status">
      <Icon.core size={16} />
      TossiCore · {cores.map((t) => t.name).join(", ")}
    </Link>
  );
}

function SiteSelect() {
  const { data } = useAgents();
  const { site, setSite } = useSite();
  const sites = (data?.sites ?? []).filter((s) => !s.host && (s.state === "online" || s.state === "offline"));
  return (
    <Menu
      title="Site"
      width={280}
      button={(open, toggle) => (
        <button className={`t-topbtn${open ? " is-open" : ""}`} aria-expanded={open} onClick={toggle}>
          <Icon.site size={16} />
          {site === ALL_SITES ? "All sites" : site}
          <Icon.chevronDown size={14} />
        </button>
      )}
    >
      {(close) => (
        <>
          {[{ id: ALL_SITES, name: "All sites", role: "" }, ...sites].map((s) => (
            <button
              key={s.id}
              className="t-popover__item"
              onClick={() => {
                setSite(s.id);
                close();
              }}
            >
              <span style={{ flex: 1 }}>
                <b style={{ fontWeight: 600 }}>{s.name}</b>
                {s.role && <span className="t-faint" style={{ marginLeft: 8, fontSize: 14.5 }}>{s.role}</span>}
              </span>
              {site === s.id && <Icon.check size={16} />}
            </button>
          ))}
          {sites.length === 0 && <div className="t-popover__note">Servers appear here once TOSSI Agents are connected.</div>}
          {sites.length > 0 && (
            <div className="t-popover__note">
              Filters the Overview and the TOSSI Agents pages. The alarm bar, Needs you, the sidebar&apos;s counts, Deploy and Servers cover every site.
            </div>
          )}
        </>
      )}
    </Menu>
  );
}

// A sample build says so on every page, with what each part shows (utils/sample.ts), so no one takes it for a live
// network. A live build has no SAMPLE flag and shows nothing here.
function SampleNote() {
  return (
    <Menu
      title="This NMS shows sample data"
      width={380}
      button={(open, toggle) => (
        <button className={`t-topbtn t-sample${open ? " is-open" : ""}`} aria-expanded={open} onClick={toggle} title="Not a live network: what each part shows">
          <Icon.info size={16} />
          Sample data
        </button>
      )}
    >
      {() => (
        <>
          {SAMPLE_PARTS.map((p) => (
            <div key={p.name} className="t-sample__part">
              <b>{p.name}</b>
              {p.text}
            </div>
          ))}
          <div className="t-popover__note">
            {RAN_SAMPLE ? "Nothing done here reaches a real network." : "Only TOSSI RAN is live: its controls act on that RAN backend."} A live build of the NMS shows none
            of this.
          </div>
        </>
      )}
    </Menu>
  );
}

function NeedsYou() {
  const aq = useAgents();
  const data = aq.data;
  const ranQ = useRanPoll<{ pending?: { created?: number }[] }>("/api/agents", 5000);
  const ran = ranQ.data?.pending ?? [];
  const mlQ = useMlEvaluations();
  const models = (mlQ.data ?? []).filter((m) => m.decision?.state === "awaiting-approval").length;
  const changes = (data?.changes ?? []).filter((c) => c.status === "awaiting-approval" || c.status === "paused").length;
  const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const ranAt = ran.map((p) => p.created).filter((x): x is number => typeof x === "number");
  const items: { id: string; title: string; detail: string; at?: string; href: string }[] = [
    ...(data?.needsYou ?? []),
    ...(changes ? [{ id: "changes", title: `${plural(changes, "change waits", "changes wait")} for an admin`, detail: "TOSSI Agents · Changes", href: "/changes" }] : []),
    ...(ran.length
      ? [{ id: "ran", title: `RAN agents: ${plural(ran.length, "decision", "decisions")} waiting for approval`, detail: "TOSSI RAN · Agents, RAN agents tab", at: ranAt.length ? new Date(Math.min(...ranAt) * 1000).toISOString() : undefined, href: "/agents?view=ran" }]
      : []),
    ...(models ? [{ id: "models", title: `${plural(models, "model version waits", "model versions wait")} for an admin's decision`, detail: "ML Training · Evaluations", href: "/ml/evaluations" }] : []),
  ];
  const total = (data?.needsYou?.length ?? 0) + changes + ran.length + models;
  // what cannot be known is said, never "nothing is waiting"
  const why = aq.error instanceof Error ? aq.error.message : "";
  const unread =
    aq.isError && !data
      ? /: 503$/.test(why)
        ? "TOSSI Agents are not connected to this NMS: what waits for you there is not known."
        : "TOSSI Agents are not answering: what waits for you there is not known."
      : data?.changesUnread
        ? "TOSSI Agents' change list cannot be read: a change waiting for you may be missing."
        : "";
  const notes = [
    unread,
    !ranQ.data && ranQ.isError
      ? `TOSSI RAN ${ranQ.error instanceof RanUnauthorized ? "needs its access token" : "is not answering"}: the RAN agents' decisions waiting for approval are not known.`
      : "",
    !mlQ.data && mlQ.isError ? "ML Training is not answering: model versions waiting for a decision are not known." : "",
  ].filter(Boolean);
  return (
    <Menu
      title="Needs you"
      width={360}
      button={(open, toggle) => (
        <button
          className={`t-topbtn${open ? " is-open" : ""}`}
          aria-label={total ? `Needs you, ${total} waiting` : "Needs you"}
          aria-expanded={open}
          title="Needs you"
          onClick={toggle}
        >
          <Icon.bell size={16} />
          {total > 0 && <span className="t-topbtn__dot">{total}</span>}
        </button>
      )}
    >
      {(close) => (
        <>
          {notes.map((n) => (
            <div key={n} className="t-popover__note">
              {n}
            </div>
          ))}
          {items.length === 0 && notes.length === 0 && <div className="t-popover__note">Nothing is waiting for you.</div>}
          {items.map((n) => (
            <Link key={n.id} href={n.href} className="t-popover__item" onClick={close} style={{ alignItems: "flex-start" }}>
              <span style={{ minWidth: 0 }}>
                <span className="t-popover__title">{n.title}</span>
                <span className="t-popover__detail">{n.detail}</span>
                {n.at && <span className="t-popover__time">{ago(n.at)}</span>}
              </span>
            </Link>
          ))}
        </>
      )}
    </Menu>
  );
}

export function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const attr = document.documentElement.getAttribute("data-theme");
    setDark(attr ? attr === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  const flip = () => {
    const next = dark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("tossi-theme", next);
    } catch {}
    setDark(!dark);
  };
  return (
    <button className="t-topbtn" onClick={flip} aria-label={dark ? "Switch to light" : "Switch to dark"} title={dark ? "Switch to light" : "Switch to dark"}>
      {dark ? <Icon.sun size={16} /> : <Icon.moon size={16} />}
      {dark ? "Light" : "Dark"}
    </button>
  );
}

// which build is running (next.config.js puts the package version and build date in)
const BUILD = process.env.NEXT_PUBLIC_NMS_VERSION
  ? `TOSSI NMS ${process.env.NEXT_PUBLIC_NMS_VERSION}${process.env.NEXT_PUBLIC_NMS_BUILT ? ` · built ${process.env.NEXT_PUBLIC_NMS_BUILT}` : ""}`
  : "";

function UserMenu() {
  const { user, logout } = useAuth();
  const name = user?.username ?? "";
  const role = user?.role === 1 ? "Admin" : "User";
  const initials = name.trim().slice(0, 2).toUpperCase() || "U";
  // the own-password window (the NMS backend decides whether a user may; a refusal shows in the window)
  const [pw, setPw] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // times in this browser's zone or in UTC (components/tossi/ui.tsx); every time on the page follows after a reload
  const [utc, setUtcOn] = useState(false);
  useEffect(() => setUtcOn(isUtc()), []);
  const local = new Intl.DateTimeFormat([], { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "local";
  const pickZone = (on: boolean) => {
    if (on === utc) return;
    setUtc(on);
    window.location.reload();
  };
  return (
    <>
      <Menu
        title="Account"
        width={280}
        button={(open, toggle) => (
          <button id="t-account-btn" className={`t-topbtn${open ? " is-open" : ""}`} aria-expanded={open} onClick={toggle} style={{ paddingLeft: 5 }}>
            <span className="t-avatar">{initials}</span>
            <span className="t-topuser">
              <span className="t-topuser__name">{name || "…"}</span>
              <span className="t-topuser__role">{role}</span>
            </span>
            <Icon.chevronDown size={14} />
          </button>
        )}
      >
        {(close) => (
          <>
            <div className="t-popover__note">
              Signed in as <b style={{ color: "var(--ink)" }}>{name}</b> ({role.toLowerCase()})
            </div>
            {user && (
              <button
                className="t-popover__item"
                onClick={() => {
                  close();
                  setPw(true);
                }}
              >
                <Icon.shield size={16} />
                Change my password
              </button>
            )}
            <div className="t-popover__note t-tzpick">
              <span id="t-tzpick-label">Show times in</span>
              <span className="t-tzpick__opts" role="group" aria-labelledby="t-tzpick-label">
                {[false, true].map((on) => (
                  <button key={String(on)} type="button" className={`t-tzpick__opt${utc === on ? " is-on" : ""}`} aria-pressed={utc === on} onClick={() => pickZone(on)}>
                    {on ? "UTC" : `Local (${local})`}
                  </button>
                ))}
              </span>
            </div>
            <button className="t-popover__item" onClick={logout} style={{ color: "var(--danger-fg)" }}>
              <Icon.logout size={16} />
              Sign out
            </button>
            {BUILD && <div className="t-popover__note t-faint">{BUILD}</div>}
          </>
        )}
      </Menu>
      {pw && user && (
        <ChangePasswordModal
          user={{ username: user.username, role: user.role }}
          closeFn={(done) => {
            setPw(false);
            if (done) setNote(done);
            setTimeout(() => document.getElementById("t-account-btn")?.focus(), 0);
          }}
        />
      )}
      <Toast text={note} onDone={() => setNote(null)} />
    </>
  );
}

export default function TopBar() {
  return (
    <div className="t-topbar">
      <SiteSelect />
      <CoreSelect />
      <FindButton />
      {SAMPLE && <SampleNote />}
      <AlarmBar />
      <NeedsYou />
      <ThemeToggle />
      <UserMenu />
    </div>
  );
}
