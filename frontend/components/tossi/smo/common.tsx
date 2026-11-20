"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Field, Pill, type Tone } from "@/components/tossi/ui";
import { serverLabel, smoApi, useSmoAdmin, useSmoRefresh, useTargets, type Health, type PodState } from "@/utils/smo/api";

/** What an SMO page shows while the SMO agent cannot be read: it is not connected to this NMS, or it does not answer. */
export function SmoProblem({ error, what }: { error: Error | null; what: string }) {
  return (
    <Card>
      <CardHead title="TOSSI SMO not answering" />
      <Empty icon="coordinator" title={`No ${what}`}>
        {error?.message
          ? `${error.message} The SMO agent is set with TOSSI_SMO_URL on the NMS; check it runs and that this NMS has its token.`
          : "The SMO agent did not answer."}
      </Empty>
    </Card>
  );
}

/** The server the SMO goes on: the agent's choice, changed here by an admin (the Deploy page shows what each server is). */
export function TargetPick({ disabled }: { disabled?: boolean }) {
  const t = useTargets();
  const refresh = useSmoRefresh();
  const { admin, why } = useSmoAdmin();
  const [err, setErr] = useState("");
  if (t.isPending) return <span className="t-faint">Reading the servers…</span>;
  if (!t.data) return <span className="t-faint">{t.error?.message ?? "No servers"}</span>;
  return (
    <Field label="Server" hint={err || (admin ? undefined : why)}>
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
    </Field>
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

export function HealthPill({ h }: { h: Health }) {
  return <Pill tone={HEALTH_TONE[h]}>{HEALTH_TEXT[h]}</Pill>;
}

// how a job log line reads: a section, a command, an error
const LINE: [RegExp, string][] = [
  [/\[E\]|\bERROR\b|\bfailed\b|\[failed\]|\[cancelled\]/i, "is-bad"],
  [/^!!\s/, "is-warn"],
  [/^==\s|^\[ok\]/, "is-head"],
  [/^\$\s|^\.\/|^git |^kubectl |^helm /, "is-cmd"],
];

/** A log in the dark terminal: follows the end unless you scroll up. */
export function SmoTerm({ text, title, state }: { text: string; title: ReactNode; state?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <div className="t-term">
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
