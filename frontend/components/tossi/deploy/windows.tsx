// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Several deploys on one deploy page (Q151/Q153/Q154, operator 2026-11-30): "Start a new deploy" opens a new window and the
// earlier ones stay, each with its own choices (its draft) and its own job. A window's log is read from its agent by the
// job's id, so it is there again after going to another page or reloading. TOSSI CORE › Deploy has its own windows
// (deploy/page.tsx); every other deploy page uses these.
//
// Saved in this browser (localStorage) per page: the windows, which is open, each one's choices and job id. Never a secret:
// a password or a SIM key stays in plain page state (useState), never in useDraft.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/tossi/Icon";

export type DeployWindow = { id: string; job?: string; label?: string; draft?: Record<string, unknown> };
type State = { list: DeployWindow[]; active: string };
const FIRST: State = { list: [{ id: "1" }], active: "1" };
const MAX = 8;

export function useDeployWindows(page: string) {
  const key = `tossi-deploy-windows:${page}`;
  const [st, setSt] = useState<State>(FIRST);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || "null") as State | null;
      if (v && Array.isArray(v.list) && v.list.length && v.list.some((w) => w.id === v.active)) setSt(v);
    } catch {}
    setReady(true);
  }, [key]);
  const update = useCallback((fn: (s: State) => State) => {
    setSt((prev) => {
      const next = fn(prev);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [key]);
  const cur = st.list.find((w) => w.id === st.active) ?? st.list[0];
  return {
    ready,
    list: st.list,
    cur,
    /** the first window shows the agent's newest job until it has its own (a deploy made before windows existed) */
    isFirst: cur.id === st.list[0].id,
    open: (id: string) => update((s) => ({ ...s, active: id })),
    startNew: () => update((s) => {
      const id = String(Math.max(0, ...s.list.map((w) => Number(w.id) || 0)) + 1);
      const list = [...s.list, { id }].slice(-MAX);
      return { list, active: id };
    }),
    close: (id: string) => update((s) => {
      if (s.list.length < 2) return s;
      const list = s.list.filter((w) => w.id !== id);
      return { list, active: s.active === id ? list[list.length - 1].id : s.active };
    }),
    /** the open window's job (and a short name for its tab) once its deploy started */
    setJob: (job: string, label?: string) => update((s) => ({ ...s, list: s.list.map((w) => (w.id === s.active ? { ...w, job, ...(label ? { label } : {}) } : w)) })),
    setDraft: (name: string, v: unknown) => update((s) => ({
      ...s, list: s.list.map((w) => (w.id === s.active ? { ...w, draft: { ...(w.draft ?? {}), [name]: v } } : w)),
    })),
  };
}
export type DeployWindows = ReturnType<typeof useDeployWindows>;

const DraftCtx = createContext<{ draft: Record<string, unknown>; set: (name: string, v: unknown) => void } | null>(null);

/** the open window's choices for the form inside it; key it by the window's id so a switch starts from that window's choices */
export function DraftScope({ w, children }: { w: DeployWindows; children: ReactNode }) {
  // only once the saved windows are read (Q193, live 11-30: the form drew with empty defaults first, then wrote those
  // defaults over the saved choices, so every page change reset the Deploy page)
  if (!w.ready) return null;
  return <DraftCtx.Provider key={w.cur.id} value={{ draft: w.cur.draft ?? {}, set: w.setDraft }}>{children}</DraftCtx.Provider>;
}

/** useState that is kept in the open deploy window (and restored when the window is opened again). Never for a secret. */
export function useDraft<T>(name: string, init: T): [T, (v: T | ((p: T) => T)) => void] {
  const ctx = useContext(DraftCtx);
  const [v, setV] = useState<T>(() => (ctx && name in ctx.draft ? (ctx.draft[name] as T) : init));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    ctx?.set(name, v);
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  return [v, setV];
}

export function NewDeployButton({ w, disabled }: { w: DeployWindows; disabled?: boolean }) {
  return (
    <button type="button" className="t-btn" disabled={disabled} onClick={w.startNew} title="Opens a new deploy; the earlier ones stay in their tabs">
      <Icon.plus size={16} /> Start a new deploy
    </button>
  );
}

/** the windows as tabs (shown once there are two): number, name, state; × closes a window (nothing is removed anywhere) */
export function DeployTabs({ w, stateOf, labelOf }: { w: DeployWindows; stateOf?: (job: string | undefined, isFirst: boolean) => string;
  labelOf?: (x: DeployWindow) => string | undefined }) {
  if (w.list.length < 2) return null;
  return (
    <div className="t-wintabs" role="tablist" aria-label="Deploys">
      {w.list.map((x, i) => {
        const on = x.id === w.cur.id;
        return (
          <div key={x.id} className={`t-wintab${on ? " is-on" : ""}`}>
            <button type="button" role="tab" aria-selected={on} className="t-wintab__btn" onClick={() => w.open(x.id)}>
              <span className="t-wintab__n">{i + 1}</span>
              <span className="t-wintab__name">{labelOf?.(x) || x.label || (x.job ? "deploy" : i === 0 ? "Last deploy" : "New deploy")}</span>
              <span className="t-wintab__state">{stateOf ? stateOf(x.job, i === 0) : x.job ? "ran" : "new"}</span>
            </button>
            <button type="button" className="t-wintab__x" aria-label={`Close deploy ${i + 1}`} title="Close this window (nothing is removed from the server)" onClick={() => w.close(x.id)}>
              <Icon.x size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
