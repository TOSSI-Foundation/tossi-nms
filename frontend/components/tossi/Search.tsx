"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { useAgents } from "@/utils/agents/hooks";
import { SEVERITY_LABEL, useAlarms } from "@/utils/alarms";
import { queryKeys } from "@/utils/queryKeys";
import { hex, useRanPoll } from "@/utils/ran/api";
import { apiGetAllSubscribersIds } from "@/utils/subscriberOperations";
import { changeWord, incidentWord } from "./agentsUi";
import { GLOSSARY } from "./glossary";
import { Icon, type IconName } from "./Icon";
import { PAGES } from "./Sidebar";

// Find: one box for everything an operator looks things up by, as an OSS's object search: an IMSI, a UE's RNTI or IP
// address, a cell's PCI, a server or an agent, an incident or a change, an active alarm, a page, a term. It searches
// what the NMS reads anyway (the SIM list and the RAN's UEs and cells only while it is open); nothing is sent anywhere
// else. Ctrl+K (⌘K) or / opens it from any page.

type Hit = { key: string; kind: string; icon: IconName; title: string; detail?: string; href: string; words: string };
type RanUe = { rnti: number; pci: number; imsi?: string; live?: boolean };
type SimUe = { id: number; imsi: string; ip?: string | null; state: string };
type RanCell = { pci: number; endpoint: string; ues?: unknown[]; metrics?: { nof_prbs?: number } };
const MAX = 40;
// the order kinds show in: what is wrong first, then the network's objects, then pages and terms
const KINDS = ["Alarm", "SIM", "UE", "Cell", "Server", "Agent", "Incident", "Change", "Page", "Term"];

function useHits(open: boolean): Hit[] {
  const { user } = useAuth();
  const token = user?.authToken ?? "";
  const sims = useQuery({ queryKey: [queryKeys.subscribers, "ids", token], queryFn: () => apiGetAllSubscribersIds(token), enabled: open && !!token, retry: false });
  const ues = useRanPoll<{ ues: RanUe[] }>(open ? "/api/ues" : null, 10_000);
  const uesim = useRanPoll<{ ues: SimUe[] }>(open ? "/api/uesim" : null, 10_000);
  const state = useRanPoll<{ cells: RanCell[] }>(open ? "/api/state" : null, 10_000);
  const agents = useAgents().data;
  const { active } = useAlarms();
  if (!open) return [];
  const hits: Hit[] = [];
  const add = (h: Omit<Hit, "words"> & { words?: string }) => hits.push({ ...h, words: `${h.title} ${h.detail ?? ""} ${h.words ?? ""}`.toLowerCase() });
  for (const a of active) add({ key: `alarm-${a.key}`, kind: "Alarm", icon: "alert", title: a.problem, detail: `${SEVERITY_LABEL[a.severity]} · ${a.object}`, href: a.href });
  for (const s of sims.data ?? []) {
    const imsi = String(s.ueId ?? "").replace(/^imsi-/, "");
    if (imsi) add({ key: `sim-${imsi}`, kind: "SIM", icon: "subscribers", title: `IMSI ${imsi}`, detail: "SIM on TossiCore: Subscribers", href: `/subscribers?q=${imsi}` });
  }
  for (const u of ues.data?.ues ?? [])
    add({
      key: `ue-${u.rnti}-${u.pci}`,
      kind: "UE",
      icon: "phone",
      title: `UE ${hex(u.rnti)}${u.imsi ? `, IMSI ${u.imsi}` : ""}`,
      detail: `RNTI ${u.rnti} on PCI ${u.pci}${u.live === false ? " · no longer reported" : ""}`,
      href: `/ran/ues?rnti=${u.rnti}`,
    });
  for (const s of uesim.data?.ues ?? [])
    add({ key: `sim-ue-${s.id}`, kind: "UE", icon: "phones", title: `Simulated UE ${s.id}, IMSI ${s.imsi}`, detail: `${s.state}${s.ip ? ` · IP ${s.ip}` : ""} · UE simulator`, href: "/ran/uesim" });
  for (const c of state.data?.cells ?? [])
    add({
      key: `cell-${c.endpoint}-${c.pci}`,
      kind: "Cell",
      icon: "cell",
      title: `Cell PCI ${c.pci}`,
      detail: [c.metrics?.nof_prbs ? `${c.metrics.nof_prbs} PRBs` : "", `${(c.ues ?? []).length} UEs`, c.endpoint].filter(Boolean).join(" · "),
      href: `/ran/cells?pci=${c.pci}`,
      words: `pci${c.pci}`,
    });
  for (const s of agents?.sites ?? []) add({ key: `site-${s.id}`, kind: "Server", icon: "servers", title: s.name, detail: [s.address, s.role].filter(Boolean).join(" · "), href: `/servers?id=${encodeURIComponent(s.id)}` });
  for (const a of agents?.agents ?? []) add({ key: `agent-${a.id}`, kind: "Agent", icon: "agents", title: a.name, detail: [a.server, a.state === "unreachable" ? "not reporting" : a.state].filter(Boolean).join(" · "), href: "/agents" });
  for (const i of agents?.incidents ?? []) add({ key: `inc-${i.id}`, kind: "Incident", icon: "incidents", title: i.title, detail: `${i.target} · ${incidentWord(i).toLowerCase()}`, href: `/incidents?id=${encodeURIComponent(i.id)}` });
  for (const c of agents?.changes ?? []) add({ key: `chg-${c.id}`, kind: "Change", icon: "changes", title: c.title, detail: `${c.target} · ${changeWord(c.status).toLowerCase()}`, href: `/changes?id=${encodeURIComponent(c.id)}` });
  for (const p of PAGES) if (!p.adminOnly || user?.role === 1) add({ key: `page-${p.href}`, kind: "Page", icon: "overview", title: p.label, detail: p.section, href: p.href });
  for (const [k, g] of Object.entries(GLOSSARY))
    add({ key: `term-${k}`, kind: "Term", icon: "info", title: k, detail: g.name ?? g.text, href: `/glossary#term-${k.replace(/[^A-Za-z0-9]+/g, "-")}`, words: g.text });
  return hits;
}

// an exact match first, then one that starts with the words, then one that has them anywhere
function rank(hits: Hit[], text: string): Hit[] {
  const w = text.trim().toLowerCase();
  if (!w) return [];
  const score = (h: Hit) => (h.title.toLowerCase() === w ? 0 : h.title.toLowerCase().startsWith(w) || h.title.toLowerCase().includes(` ${w}`) ? 1 : 2);
  return hits
    .filter((h) => w.split(/\s+/).every((p) => h.words.includes(p)))
    .sort((a, b) => score(a) - score(b) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
    .slice(0, MAX);
}

export function FindButton() {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
      if ((e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  return (
    <>
      <button ref={btn} type="button" className="t-topbtn t-findbtn" onClick={() => setOpen(true)} aria-haspopup="dialog" title="Find an IMSI, UE, cell, server, incident, alarm, page or term (Ctrl+K)">
        <Icon.search size={16} />
        <span className="t-findbtn__text">Find</span>
        <kbd className="t-findbtn__kbd">Ctrl K</kbd>
      </button>
      {open && (
        <FindDialog
          onClose={() => {
            setOpen(false);
            btn.current?.focus();
          }}
        />
      )}
    </>
  );
}

function FindDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const hits = rank(useHits(true), text);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setAt(0), [text]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const go = (h: Hit | undefined) => {
    if (!h) return;
    onClose();
    // on the Glossary already, a pushed URL fires no hashchange: set the hash, so the page shows the term
    if (h.kind === "Term" && window.location.pathname === "/glossary") window.location.hash = h.href.split("#")[1];
    else router.push(h.href);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(hits[at]);
    }
  };
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="t-skin">
      <div className="t-drawer-mask" onClick={onClose} />
      <div
        className="t-find"
        role="dialog"
        aria-modal="true"
        aria-label="Find"
        onKeyDown={(e) => {
          // Esc closes Find only (not a drawer open under it); Tab stays in the dialog: its box and its close button
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab") {
            e.preventDefault();
            (document.activeElement === input.current ? close.current : input.current)?.focus();
          }
        }}
      >
        <div className="t-find__bar">
          <Icon.search size={18} />
          <input
            ref={input}
            className="t-find__input"
            type="search"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={hits[at] ? `${id}-${at}` : undefined}
            aria-autocomplete="list"
            placeholder="IMSI, RNTI, IP address, PCI, server, incident, alarm, page or term"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
          <button ref={close} type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={onClose} aria-label="Close">
            Esc
          </button>
        </div>
        {text.trim() === "" ? (
          <p className="t-find__note">Type to search what the NMS knows: SIMs, UEs and cells, servers and agents, incidents, changes and active alarms, every page and the glossary.</p>
        ) : hits.length === 0 ? (
          <p className="t-find__note">Nothing matches “{text.trim()}”. Searching is over what the NMS has read: a source that is not connected is not searched.</p>
        ) : (
          <ul ref={list} className="t-find__list" role="listbox" id={`${id}-list`} aria-label="Results">
            {hits.map((h, i) => {
              const I = Icon[h.icon];
              return (
                <li
                  key={h.key}
                  id={`${id}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={i === at}
                  className={`t-find__hit${i === at ? " is-at" : ""}`}
                  onMouseEnter={() => setAt(i)}
                  onClick={() => go(h)}
                >
                  <I size={16} />
                  <span className="t-find__text">
                    <b>{h.title}</b>
                    {h.detail && <span>{h.detail}</span>}
                  </span>
                  <span className="t-find__kind">{h.kind}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}
