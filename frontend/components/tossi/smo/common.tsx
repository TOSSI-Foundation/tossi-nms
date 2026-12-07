// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Field, Pill, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { serverLabel, smoApi, useSmoAdmin, useSmoRefresh, useTargets, type Health, type PodState } from "@/utils/smo/api";

/** What an SMO page shows while the SMO agent cannot be read: it is not connected to this NMS, or it does not answer. */
export function SmoProblem({ error, what }: { error: Error | null; what: string }) {
  return (
    <Card>
      <CardHead title="TOSSI SMO not answering" />
      <Empty icon="coordinator" title={`Cannot read ${what}`}>
        {error?.message
          ? `${error.message} The SMO agent is set with TOSSI_SMO_URL on the NMS; check it runs and that this NMS has its token.`
          : "The SMO agent did not answer."}
      </Empty>
    </Card>
  );
}

export function SourceChip({ agent, missing, up }: { agent: string; missing: string; up: boolean }) {
  const tip = up ? `The ${agent} deploy agent is connected: ${missing} are available.` : `Read from the cluster. The ${agent} deploy agent is not answering, so ${missing} are not available.`;
  return (
    <span className={`t-src t-src--${up ? "agent" : "cluster"}`} tabIndex={0} aria-label={tip}>
      {up ? "Agent connected" : "Live from the cluster"}
      <span className="t-src__tip" aria-hidden="true">{tip}</span>
    </span>
  );
}

export function SourceActions({ agentDown, fromCluster, agent, missing, pick }: { agentDown: boolean; fromCluster: boolean; agent: string; missing: string; pick: ReactNode }) {
  const here = (
    <span className="t-target">
      <span className="t-faint">Server</span>
      <span className="t-mono">{serverLabel("host")}</span>
    </span>
  );
  return (
    <div className="t-source">
      {agentDown || !fromCluster ? <SourceChip agent={agent} missing={missing} up={!agentDown} /> : <span className="t-src t-src--wait">Connecting…</span>}
      {agentDown ? here : pick}
    </div>
  );
}

/** The server the SMO goes on: the agent's choice, changed here by an admin (the Deploy page shows what each server is). */
export function TargetPick({ disabled }: { disabled?: boolean }) {
  const t = useTargets();
  const refresh = useSmoRefresh();
  const { admin, why } = useSmoAdmin();
  const [err, setErr] = useState("");
  if (!t.data) return <span className="t-target"><span className="t-faint">Server</span><span className="t-mono">{t.isPending ? "…" : serverLabel("host")}</span></span>;
  const one = t.data.targets.length < 2;
  return (
    <span className="t-target" title={err || (admin ? undefined : why)}>
      <span className="t-faint">Server</span>
      {one ? (
        <span className="t-mono">{serverLabel(t.data.selected)}</span>
      ) : (
        <select
          className="t-input t-mono"
          value={t.data.selected}
          disabled={!admin || disabled}
          title={disabled ? "A job is running on the selected server" : admin ? undefined : why}
          onChange={async (e) => {
            setErr("");
            try {
              await smoApi("/targets", { name: e.target.value });
              refresh();
            } catch (x) {
              setErr(x instanceof Error ? x.message : String(x));
            }
          }}
        >
          {t.data.targets.map((n) => (
            <option key={n} value={n}>
              {serverLabel(n)}
            </option>
          ))}
        </select>
      )}
      {err && <span className="t-target__err">{err}</span>}
    </span>
  );
}

export const POD_TONE: Record<PodState, Tone> = { running: "ok", completed: "idle", pending: "warn", failed: "danger" };
export const POD_TEXT: Record<PodState, string> = { running: "Running", completed: "Completed", pending: "Starting", failed: "Failed" };

export const HEALTH_TONE: Record<Health, Tone> = { none: "idle", starting: "info", ok: "ok", partial: "warn", degraded: "warn", failing: "danger" };
export const HEALTH_TEXT: Record<Health, string> = {
  none: "Not deployed", starting: "Installing", ok: "Running", partial: "Up with problems", degraded: "A component is down", failing: "Failing",
};
export const COMPONENT_TONE: Record<"running" | "starting" | "failed", Tone> = { running: "ok", starting: "warn", failed: "danger" };
export const COMPONENT_TEXT: Record<"running" | "starting" | "failed", string> = { running: "Up", starting: "Starting", failed: "Failed" };

export function HealthPill({ h, stopping = false }: { h: Health; stopping?: boolean }) {
  // a stop keeps the agent's phase "deploying" (nothing else starts meanwhile): said as Stopping, not Installing (Q162)
  return stopping ? <Pill tone="info">Stopping</Pill> : <Pill tone={HEALTH_TONE[h]}>{HEALTH_TEXT[h]}</Pill>;
}

// how a job log line reads: a section, a command, an error
const LINE: [RegExp, string][] = [
  [/\[E\]|\bERROR\b|\bfailed\b|\[failed\]|\[cancelled\]/i, "is-bad"],
  [/^!!\s/, "is-warn"],
  [/^==\s|^\[ok\]/, "is-head"],
  [/^\$\s|^\.\/|^git |^kubectl |^helm /, "is-cmd"],
];

/** A log on a light sheet (the terminal's colours, light): follows the end unless you scroll up. */
export function SmoTerm({ text, title, state }: { text: string; title: ReactNode; state?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <div className="t-term t-term--light">
      <div className="t-term__head">
        <span className="t-ran-term__title">{title}</span>
        {state && <span className="t-term__state">{state}</span>}
      </div>
      <pre
        ref={ref}
        className="t-term__body t-ran-term"
        tabIndex={0}
        aria-label={typeof title === "string" ? title : "Log"}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {text
          ? text.split("\n").map((l, i) => (
              <div key={i} className={`t-term__line ${LINE.find(([re]) => re.test(l))?.[1] ?? ""}`}>
                {l || " "}
              </div>
            ))
          : "—"}
      </pre>
    </div>
  );
}

export function FoldCard({ id, title, meta, children }: { id: string; title: string; meta?: ReactNode; children: ReactNode }) {
  const key = `tossi.fold.${id}`;
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(key) === "0") setOpen(false);
    } catch {}
  }, [key]);
  const flip = () => {
    setOpen(!open);
    try {
      localStorage.setItem(key, open ? "0" : "1");
    } catch {}
  };
  const button = (
    <button type="button" className="t-btn t-btn--sm t-fold" aria-expanded={open} onClick={flip}>
      <Icon.chevronDown size={14} className={open ? "" : "t-fold--shut"} />
      {open ? "Collapse" : "Expand"}
    </button>
  );
  return (
    <Card>
      <CardHead title={title} meta={meta} actions={button} />
      {open && <div className="t-card__body">{children}</div>}
    </Card>
  );
}

/** A step of a deploy or a setup: its number, its name and a note, its actions at the right (O1 Setup, SMO Deploy). */
export function Step({ n, id, title, note, actions, children }: { n: number; id: string; title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="t-core-sec t-smo-step" aria-labelledby={id}>
      <div className="t-core-sec__head">
        <h2 id={id}>
          <span className="t-smo-step__n" aria-hidden>
            {n}
          </span>
          <span className="u-off-screen">{`Step ${n}: `}</span>
          {title}
        </h2>
        {note && <p>{note}</p>}
        {actions && <span className="t-smo-step__act">{actions}</span>}
      </div>
      {children}
    </section>
  );
}

