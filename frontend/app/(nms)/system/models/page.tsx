// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentName, agentsGet, agentsPost } from "@/utils/agents/live";
import type { ModelLink } from "@/utils/agents/types";
import { inUseOf, useMlEvaluations } from "@/utils/ml";
import { standing } from "@/utils/agents/hooks";
import { Card, CardHead, Field, PageHead, Pill, Seg, Toast, type Bar } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { ConCells, ConShare, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";

const EMPTY: ModelLink = { mode: "local", address: "", url: "", keySet: false, model: "" };

// what the agents' master answers for one model server (models_api.probe)
type Probe = { ok: boolean; url: string; models: string[]; model?: string; why?: string; ms?: number };
type Result = { main?: Probe; rca?: Probe; ok?: boolean; error?: string; note?: string; test?: { main?: Probe; rca?: Probe } };

// what the agents use now, as a form value (an online provider's key is never read back)
function linkOf(m: { url?: string; model?: string; kind?: string } | null | undefined): ModelLink {
  if (!m?.url) return EMPTY;
  return m.kind === "online"
    ? { mode: "online", address: "", url: m.url, keySet: true, model: m.model ?? "" }
    : { mode: "local", address: m.url, url: "", keySet: false, model: m.model ?? "" };
}
// the form value as the agents take it
const wire = (m: ModelLink) => ({ url: m.mode === "local" ? m.address : m.url, model: m.model, key: m.mode === "online" ? m.key ?? "" : "" });

function ModelBox({ title, meta, bar, value, onChange, disabled, probe }: {
  title: string;
  meta: string;
  bar: Bar;
  value: ModelLink;
  onChange: (v: ModelLink) => void;
  disabled: boolean;
  probe?: Probe;
}) {
  const set = (patch: Partial<ModelLink>) => onChange({ ...value, ...patch });
  return (
    <Card bar={bar}>
      <CardHead title={title} meta={meta} />
      <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
        <div>
          <Seg<"local" | "online">
            options={[
              { value: "local", label: "Local" },
              { value: "online", label: "Online" },
            ]}
            value={value.mode}
            onChange={(m) => !disabled && set({ mode: m })}
          />
          <div className="t-muted" style={{ fontSize: 15.5, marginTop: 8 }}>
            {value.mode === "local"
              ? "A self-hosted model server. Logs remain on that server."
              : "A hosted model. Logs, which can contain subscriber identities, leave the operator network. Review the provider's terms."}
          </div>
        </div>
        {value.mode === "local" ? (
          <Field label="Server address" hint="IP or URL of the model server with its port.">
            <input className="t-input t-mono" placeholder="100.x.y.z:8000" value={value.address} onChange={(e) => set({ address: e.target.value })} disabled={disabled} />
          </Field>
        ) : (
          <>
            <Field label="API URL">
              <input className="t-input t-mono" placeholder="https://…" value={value.url} onChange={(e) => set({ url: e.target.value })} disabled={disabled} />
            </Field>
            <Field label="API key" hint={value.keySet ? "A key is saved. Paste a new one to replace it." : "Kept by TOSSI Agents and never shown again."}>
              <input className="t-input" type="password" autoComplete="off" placeholder={value.keySet ? "••••••••" : "Paste the key"} value={value.key ?? ""} onChange={(e) => set({ key: e.target.value })} disabled={disabled} />
            </Field>
          </>
        )}
        <Field label={value.mode === "local" ? "Model (optional)" : "Model"} hint={value.mode === "local" ? "Leave empty to use the first model the server serves. Test connection lists them." : "Test connection lists the models available to this API key."}>
          <input className="t-input t-mono" placeholder="Model name" value={value.model} onChange={(e) => set({ model: e.target.value })} disabled={disabled} />
        </Field>
        {probe && (
          <div className={`t-banner${probe.ok ? " t-banner--ok" : " t-banner--down"}`} style={{ display: "grid", gap: 6 }}>
            <span>
              {probe.ok ? `Answers in ${probe.ms ?? "?"} ms · uses ${probe.model}` : probe.why}
            </span>
            {probe.models.length > 0 && (
              <span style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <span className="t-muted" style={{ fontSize: 14.5 }}>It serves:</span>
                {probe.models.map((m) => (
                  <button key={m} type="button" className="t-btn t-btn--sm t-mono" disabled={disabled} title="Use this model" onClick={() => set({ model: m })}>
                    {m}
                  </button>
                ))}
              </span>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

// what the models are doing now (the agents' model-slot pool): calls in flight per model server, investigations that
// hold model time, how many wait
type Call = { holder?: string; lane?: string; for_s?: number };
const LANE: Record<string, string> = { live: "a live incident", operator: "an operator's request", background: "background work" };
type Activity = { calls?: Record<string, Call[]>; investigations?: { agent?: string; about?: string; for_s?: number }[]; waiting?: number };
function Working({ activity, main, rca }: { activity: Activity; main?: string; rca?: string }) {
  const at = (u?: string) => (u ? activity.calls?.[u.replace(/\/$/, "")] ?? [] : []);
  const rows: [string, Call[]][] = [["Main", at(main)], ...(rca ? [["Root cause", at(rca)] as [string, Call[]]] : [])];
  const inv = activity.investigations ?? [];
  const idle = rows.every(([, c]) => c.length === 0) && inv.length === 0 && !activity.waiting;
  return (
    <div style={{ display: "grid", gap: 6, borderTop: "1px solid var(--divider)", paddingTop: 10, marginTop: 4 }}>
      <b>Working now</b>
      {idle ? (
        <span className="t-muted">Idle: no agent is using a model right now.</span>
      ) : (
        <>
          {rows.map(([name, calls]) =>
            calls.map((c, i) => (
              <span key={`${name}-${i}`}>
                {name} model: {c.holder ? agentName(c.holder) : "an agent"} <span className="t-faint">({LANE[c.lane ?? ""] ?? c.lane} · {c.for_s ?? 0} s)</span>
              </span>
            )),
          )}
          {inv.map((x, i) => (
            <span key={`inv-${i}`}>
              {x.agent ? agentName(x.agent) : "An agent"} is investigating <b>{x.about}</b> <span className="t-faint">({x.for_s ?? 0} s)</span>
            </span>
          ))}
          {!!activity.waiting && <span className="t-faint">{activity.waiting} waiting for model time</span>}
        </>
      )}
    </div>
  );
}

// what the agents use now and how busy it is, from the same answer as the card below
type Live = { ok: boolean; why?: string; ms?: number | null };
type Used = { main?: { url?: string; model?: string; kind?: string; live?: Live } | null; rca?: { url?: string; model?: string; kind?: string; live?: Live } | null; activity?: Activity };
function ModelsConsole({ used, stale, probe }: { used: Used; stale: boolean; probe?: Probe }) {
  const act = used.activity ?? {};
  const at = (u?: string) => (u ? act.calls?.[u.replace(/\/$/, "")] ?? [] : []);
  const main = used.main?.url ? used.main : null;
  const rca = used.rca?.url ? used.rca : null;
  const mainCalls = at(main?.url);
  const rcaCalls = at(rca?.url);
  const inv = act.investigations ?? [];
  const waiting = act.waiting ?? 0;
  const local = [main, rca].filter(Boolean).every((m) => m!.kind !== "online");
  const servers = [
    ...(main ? [{ key: "main", name: "Main", m: main, calls: mainCalls }] : []),
    ...(rca ? [{ key: "rca", name: "Root cause", m: rca, calls: rcaCalls }] : []),
  ];
  const busy = servers.filter((x) => x.calls.length > 0).length;
  // online = answered TOSSI Agents' last live check; busy or idle is the calls below (operator 2026-12-04: "1/2
  // answering" read as busy when it meant one of two model servers online)
  const down = servers.filter((x) => x.m.live && !x.m.live.ok);
  const state = (x: (typeof servers)[number]) =>
    x.m.live && !x.m.live.ok ? "offline" : x.calls.length ? `answering ${x.calls.length} ${x.calls.length === 1 ? "call" : "calls"}` : "online, idle";
  const counters: ConCounter[] = [
    { key: "models", label: "models in use", value: servers.length, stale },
    // answering now, checked live by TOSSI Agents (operator 2026-11-28: "connected" was shown for a model that was down)
    {
      key: "live",
      label: "model servers",
      value: null,
      text: !servers.length ? "None" : !down.length ? (servers.length === 1 ? "Online" : "All online") : `${down.map((x) => x.name).join(", ")} offline`,
      tone: down.length ? "danger" : "none",
      stale,
      title: down.map((x) => `${x.name}: ${x.m.live?.why}`).join("\n") || undefined,
    },
    { key: "where", label: "where the main model runs", value: null, text: main ? (main.kind === "online" ? "Online" : "Local") : "None", stale },
    { key: "calls", label: "model calls now", value: mainCalls.length + rcaCalls.length, stale },
    { key: "inv", label: "investigations holding model time", value: inv.length, stale },
    { key: "wait", label: "waiting for model time", value: waiting, tone: waiting ? "warn" : "none", stale },
    {
      key: "ms",
      label: "answer time, last test",
      value: probe?.ok ? probe.ms ?? null : null,
      unit: "ms",
      tone: probe && !probe.ok ? "danger" : "none",
      title: probe ? (probe.ok ? `Uses ${probe.model}` : probe.why) : "Test connection measures it",
    },
  ];
  return (
    <Console
      label="AI model at a glance"
      title={
        main
          ? `The agents use ${main.model || "the server's first model"}` +
            (servers.some((x) => x.m.live && !x.m.live.ok) ? ` · not answering: ${servers.filter((x) => x.m.live && !x.m.live.ok).map((x) => x.m.model || x.name).join(", ")}` : "")
          : "No model set: the agents work without one"
      }
      sub={
        main ? (
          <>
            Root cause: {rca ? <span className="t-mono">{rca.model}</span> : "the main model"}.{" "}
            {local
              ? `Logs remain on ${rca ? "the local model servers" : "the local model server"}.`
              : "Hosted: logs, which can name subscribers, go to its provider."}
          </>
        ) : undefined
      }
      counters={counters}
    >
      <ConCells
        title="Model servers"
        meta={servers.length ? `${busy} busy · ${servers.length - busy} idle` : undefined}
        cells={servers.map((x) => ({
          key: x.key,
          label: `${x.name} · ${x.m.model || "first model"} · ${stale ? "not known" : state(x)}`,
          value: x.calls.length,
          tone: (stale ? "idle" : (x.m.live && !x.m.live.ok) || (x.key === "main" && probe && !probe.ok) ? "danger" : x.calls.length ? "teal" : "ok") as ConPartTone,
          title: `${x.m.url} · ${state(x)}`,
        }))}
      />
      <ConShare
        title="Model time now"
        note={mainCalls.length + rcaCalls.length + waiting ? `${mainCalls.length + rcaCalls.length} in flight` : "Idle"}
        parts={[
          { key: "main", label: "calls on the main model", value: mainCalls.length, tone: "teal" },
          ...(rca ? [{ key: "rca", label: "calls on the root cause model", value: rcaCalls.length, tone: "info" as ConPartTone }] : []),
          { key: "wait", label: "waiting", value: waiting, tone: "warn" },
        ]}
      />
    </Console>
  );
}

export default function ModelsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const qc = useQueryClient();
  // what the agents use now, from their master
  // (not read yet: its failure stands while it is asked again, never "Asking TOSSI Agents…" again in between)
  const now = standing(["agents", "models"], useQuery({ queryKey: ["agents", "models"], queryFn: () => agentsGet("models"), retry: false, refetchInterval: 5000 }));
  const [main, setMain] = useState<ModelLink>(EMPTY);
  const [rcaOn, setRcaOn] = useState(false);
  const [rca, setRca] = useState<ModelLink>(EMPTY);
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  const [result, setResult] = useState<Result | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // Save restarts TOSSI Agents, so it asks first; the box says whether the settings it saves answered a test
  const [confirmSave, setConfirmSave] = useState(false);
  const [tested, setTested] = useState("");
  const evals = useMlEvaluations();
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current || !now.data) return;
    loaded.current = true;
    setMain(linkOf(now.data.main));
    setRcaOn(!!now.data.rca);
    setRca(linkOf(now.data.rca));
  }, [now.data]);

  const filled = (m: ModelLink) => (m.mode === "local" ? !!m.address.trim() : !!m.url.trim() && !!m.model.trim());
  const ready = filled(main) && (!rcaOn || filled(rca));
  // the form as it would be sent: a test counts for Save only while the form still holds what was tested
  const formKey = JSON.stringify({ main: wire(main), rca: rcaOn ? wire(rca) : null });
  const send = async (op: "test" | "save") => {
    setBusy(op);
    const r: Result = await agentsPost("models", { op, main: wire(main), ...(rcaOn ? { rca: wire(rca) } : {}) });
    setBusy("");
    setResult(op === "save" ? { ...(r.test ?? {}), ok: r.ok, error: r.error, note: r.note } : r);
    if (op === "save") {
      setConfirmSave(false);
      // the agents' own answer when they give one: a fixed "Saved" would claim what they did not say
      setToast(r.ok ? (r.note ? `Save: ${String(r.note).slice(0, 200)}` : "Saved. TOSSI Agents restart to use it (about a minute).") : r.error || "Not saved.");
      if (r.ok) qc.invalidateQueries({ queryKey: ["agents", "models"] });
    } else {
      setTested(r.main?.ok && (!rcaOn || r.rca?.ok) ? formKey : "");
      if (r.error && !r.main) setToast(r.error);
    }
  };
  const used = now.data;
  // the versions in use that were fine-tuned here from a model set on this page, so this page and Evaluations agree
  const names = [used?.main?.model, used?.rca?.model].filter(Boolean);
  const trained = (evals.data ?? []).flatMap((x) => {
    const v = inUseOf(x);
    return v && names.includes(v.base) ? [{ x, v }] : [];
  });
  // A fine-tune runs only on the model it was trained from: a version in use whose model these settings no longer name
  // stops being used once they are saved (with the root cause model off, root cause goes to the main model). An empty
  // model name (the server's first model) names no model, so nothing is said then.
  const next = [main.model.trim(), rcaOn ? rca.model.trim() : main.model.trim()];
  const dropped = next.every(Boolean) ? trained.filter(({ v }) => !next.includes(v.base)) : [];
  // the last answer, read out: the banners under each model show it, but they appear without being announced
  const probeText = (name: string, p?: Probe) => (p ? `${name}: ${p.ok ? `answers in ${p.ms ?? "?"} ms` : p.why || "no answer"}` : "");
  const said = busy ? "" : [probeText("Main model", result?.main), probeText("Root cause model", result?.rca), result?.note ?? ""].filter(Boolean).join(". ");

  return (
    <>
      <PageHead
        title="AI model"
        sub="The language model used by TOSSI Agents. Saving restarts the agents."
        actions={
          <>
            {!isAdmin && (
              <span className="t-faint" style={{ fontSize: 14.5 }}>
                Only admins can change the AI model
              </span>
            )}
            <button className="t-btn" disabled={!isAdmin || !ready || !!busy} onClick={() => send("test")}>
              <Icon.play size={15} /> {busy === "test" ? "Testing…" : "Test connection"}
            </button>
            <button className="t-btn t-btn--primary" disabled={!isAdmin || !ready || !!busy || confirmSave} onClick={() => setConfirmSave(true)}>
              <Icon.check size={16} /> {busy === "save" ? "Saving…" : "Save"}
            </button>
          </>
        }
      />
      {confirmSave && (
        <div style={{ marginBottom: 16 }}>
          <ConfirmBox
            question="Save and restart TOSSI Agents?"
            detail={
              <>
                The agents restart: network monitoring pauses for about one minute.{" "}
                {dropped.length > 0 && (
                  <>
                    {dropped.map(({ x, v }, i) => (
                      <Fragment key={x.id}>
                        {i > 0 && " and "}
                        <span className="t-mono">
                          {x.id} {v.version}
                        </span>{" "}
                        (a fine-tune of <span className="t-mono">{v.base}</span>)
                      </Fragment>
                    ))}{" "}
                    {dropped.length === 1 ? "is" : "are"} dropped: a fine-tune runs only on its base model.{" "}
                  </>
                )}
                {tested === formKey
                  ? "Tested OK."
                  : "Not tested yet. Test connection first."}
              </>
            }
            yes="Yes, save and restart"
            busy={busy === "save"}
            onYes={() => send("save")}
            onCancel={() => setConfirmSave(false)}
          />
        </div>
      )}
      <span className="t-ml-sr" role="status">
        {said}
      </span>
      {used && <ModelsConsole used={used as Used} stale={now.isError} probe={result?.main} />}

      <div className="t-grid t-grid--2" style={{ alignItems: "start" }}>
        <ModelBox title="Main model" meta="Used for everything" bar="navy" value={main} onChange={setMain} disabled={!isAdmin} probe={result?.main} />

        <div className="t-stack">
          <Card bar="rose">
            <CardHead
              title="Root cause model"
              meta="Optional"
              actions={
                <button role="switch" aria-label="Use a separate root cause model" aria-checked={rcaOn} disabled={!isAdmin} onClick={() => setRcaOn(!rcaOn)} className={`t-switch${rcaOn ? " is-on" : ""}`}>
                  <span />
                </button>
              }
            />
            <div className="t-card__body t-muted" style={{ fontSize: 15.5 }}>
              {rcaOn
                ? "A larger model for hard incidents. Set it below."
                : "Off: the main model handles root cause too."}
            </div>
          </Card>
          {rcaOn && <ModelBox title="Root cause model" meta="Hard incidents" bar="rose" value={rca} onChange={setRca} disabled={!isAdmin} probe={result?.rca} />}
          <Card bar="steel">
            <CardHead title="What TOSSI Agents use now" />
            <div className="t-card__body" style={{ display: "grid", gap: 8, fontSize: 15.5 }}>
              {now.isError ? (
                <Pill tone="danger">TOSSI Agents could not be reached</Pill>
              ) : !used ? (
                <span className="t-muted">Asking TOSSI Agents…</span>
              ) : (
                <>
                  <div>
                    <b>Main</b>{" "}
                    {used.main?.url ? <span className="t-mono">{used.main.model} · {used.main.url}</span> : <span className="t-muted">none set: the agents work without a model</span>}
                  </div>
                  <div>
                    <b>Root cause</b>{" "}
                    {used.rca?.url ? <span className="t-mono">{used.rca.model} · {used.rca.url}</span> : <span className="t-muted">the main model</span>}
                  </div>
                  {trained.length > 0 && (
                    <div>
                      <b>Fine-tuned on this network</b>{" "}
                      {trained.map(({ x, v }, i) => (
                        <Fragment key={x.id}>
                          {i > 0 && ", "}
                          <Link href={`/ml/evaluations?model=${encodeURIComponent(x.id)}`} className="t-mono">
                            {x.id} {v.version}
                          </Link>{" "}
                          <span className="t-muted">from {v.base}</span>
                        </Fragment>
                      ))}
                    </div>
                  )}
                </>
              )}
              {used?.activity && <Working activity={used.activity} main={used.main?.url} rca={used.rca?.url} />}
              {result?.note && <div className="t-banner t-banner--ok">{result.note}</div>}
              {result?.error && <div className="t-banner t-banner--down">{result.error}</div>}
            </div>
          </Card>
        </div>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
