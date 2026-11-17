"use client";

// The TOSSI RAN deploy agent (tossi-ran-helm/agent) on the RAN Deploy tab: a chat with the agent, always on the page
// (DeployAgentCard), which changes nothing (settings, deploys, stops, a core pod recreated) until an admin approves it
// here; and, on the picked stack's Readiness tab, whether it can deploy on the agent's cluster now (Readiness).

import { Fragment, useEffect, useRef, useState } from "react";
import { Card, CardHead, Empty, Pill, type Tone } from "@/components/tossi/ui";
import { ranApi, useRanPoll } from "@/utils/ran/api";

type Problem = { level: "block" | "warn"; text: string; fix?: string };
type Report = {
  stack: string;
  verdict: "ready" | "prepare" | "incompatible";
  target: string;
  node?: string;
  core: { name: string; profile: string; amf: string | null; down: string[] } | null;
  problems: Problem[];
  prepare: string[];
  resources?: { cpu: number; host_ports: number[]; host_network: boolean };
  status?: string;
  note?: string;
  t: number;
};
type Item =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; calls: { name: string; input: Record<string, unknown> }[] }
  | { role: "tool"; name: string; result: string; error: boolean };
type ChatView = {
  items: Item[];
  running: boolean;
  pending: { tool: string; input: Record<string, unknown> } | null;
  error: string | null;
  llm: { provider: string; model: string; key_set: boolean };
};

const VERDICT: Record<Report["verdict"], [Tone, string]> = {
  ready: ["ok", "Ready to deploy"],
  prepare: ["info", "Ready: the deploy prepares the node first"],
  incompatible: ["danger", "Cannot deploy yet"],
};
// what approving a change does, in words
const CHANGE: Record<string, string> = {
  save_settings: "Save these settings for the stack",
  run_action: "Run this job",
  delete_pod: "Delete this pod (its controller starts a new one)",
  // AI studio's ML agent
  train_model: "Train a model on these datasets",
  set_ml_mode: "Set this ML mode and model (applies at the next deploy)",
  run_ai_action: "Run this job",
};

// the agent writes light markdown: **bold** and `code` inline, "## heading" lines as bold; the rest stays text (line
// breaks kept by the CSS)
const inline = (t: string) =>
  t.split(/(\*\*[^*]+\*\*|`[^`\n]+`)/g).map((x, i) =>
    x.startsWith("**") && x.endsWith("**") && x.length > 4 ? <b key={i}>{x.slice(2, -2)}</b> : x.startsWith("`") && x.endsWith("`") && x.length > 2 ? <code key={i}>{x.slice(1, -1)}</code> : x,
  );
const md = (t: string) =>
  t.split("\n").map((l, i) => {
    const h = /^#{1,4}\s+(.*)$/.exec(l);
    return <Fragment key={i}>{h ? <b>{inline(h[1])}</b> : inline(l)}{"\n"}</Fragment>;
  });

export function Readiness({ stack }: { stack: string }) {
  const [rep, setRep] = useState<Report | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const read = (fresh: boolean) => {
    setBusy(true);
    setErr("");
    ranApi<Report>(`/api/deploy/stacks/${stack}/report${fresh ? "?fresh=1" : ""}`)
      .then(setRep)
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    setRep(null);
    read(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack]);
  if (!rep) return <Empty icon={err ? "info" : "spinner"} title={err || "The deploy agent is checking this stack against the cluster"} />;
  const [tone, word] = VERDICT[rep.verdict];
  return (
    <div className="t-ran-agent__check">
      <div className="t-ran-agent__head">
        <Pill tone={tone}>{word}</Pill>
        <span className="t-faint">
          {rep.target}
          {rep.node ? ` · ${rep.node}` : ""}
          {rep.core ? ` · core ${rep.core.name} (${rep.core.profile}, AMF ${rep.core.amf ?? "?"})` : " · no core"}
          {rep.resources ? ` · asks ${rep.resources.cpu} CPUs` : ""}
        </span>
        <button type="button" className="t-btn t-btn--sm" disabled={busy} onClick={() => read(true)}>
          {busy ? "Checking…" : "Check again"}
        </button>
      </div>
      {err && <div className="t-ran-err">{err}</div>}
      {rep.problems.length > 0 && (
        <ul className="t-ran-agent__list">
          {rep.problems.map((p, i) => (
            <li key={i} className={p.level === "block" ? "is-block" : "is-warn"}>
              <b>{p.level === "block" ? "Blocks" : "Note"}:</b> {p.text}
              {p.fix && <div className="t-faint">→ {p.fix}</div>}
            </li>
          ))}
        </ul>
      )}
      {rep.prepare.length > 0 && (
        <ul className="t-ran-agent__list">
          {rep.prepare.map((p) => (
            <li key={p}>
              <b>The deploy will:</b> {p}
            </li>
          ))}
        </ul>
      )}
      {rep.status && rep.status !== "tested" && rep.note && <div className="t-faint">Tested: {rep.note}</div>}
    </div>
  );
}

/** A chat with the deploy agent: `base` its conversation (/api/deploy/agent, or AI studio's ML agent at
 *  /api/deploy/agent/ml), `hint` the empty conversation's line, `chips` questions a click sends. */
export function AgentChat({ stack, admin, why, base = "/api/deploy/agent", hint, chips = [] }: { stack?: string; admin: boolean; why: string; base?: string; hint?: string; chips?: string[] }) {
  const q = useRanPoll<ChatView>(base, 2000);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const flip = (i: number) => setOpen((o) => (o.delete(i) ? new Set(o) : new Set(o.add(i))));
  const v = q.data;
  const n = v?.items.length ?? 0;
  // the newest message in view, scrolling the conversation's own box only (the card sits at the top of the page)
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [n, v?.pending, v?.running]);
  const post = (path: string, json: unknown) =>
    ranApi<ChatView>(`${base}${path}`, { method: "POST", json })
      .then(() => {
        setErr("");
        q.refetch();
      })
      .catch((e: Error) => setErr(e.message));
  const send = (say = text) => {
    if (!say.trim()) return;
    post("/message", { text: say, stack }).then(() => setText(""));
  };
  if (!v) return <Empty icon={q.isError ? "info" : "spinner"} title={q.isError ? "The deploy agent is not answering" : "Reading the conversation"} />;
  return (
    <div className="t-ran-agent__chat">
      <div className="t-ran-agent__items" aria-live="polite" ref={box}>
        {!n && <div className="t-faint">{hint ?? "Ask the deploy agent to check, deploy, debug or stop a stack, e.g. “why is the UE not attaching?”"}</div>}
        {!n && chips.length > 0 && (
          <div className="t-row" style={{ flexWrap: "wrap", gap: 8 }}>
            {chips.map((c) => (
              <button key={c} type="button" className="t-btn t-btn--sm" disabled={v.running || !!v.pending} onClick={() => send(c)}>
                {c}
              </button>
            ))}
          </div>
        )}
        {v.items.map((it, i) =>
          it.role === "user" ? (
            <div key={i} className="t-ran-agent__msg is-user">
              {it.text.replace(/^\[the operator is looking at stack [^\]]+\]\n/, "")}
            </div>
          ) : it.role === "assistant" ? (
            <div key={i} className="t-ran-agent__msg">
              {it.text && <div className="t-ran-agent__text">{md(it.text)}</div>}
              {it.calls.map((c, j) => (
                <div key={j} className="t-ran-agent__call t-mono">
                  → {c.name}({Object.entries(c.input).map(([a, b]) => `${a}=${JSON.stringify(b)}`).join(", ")})
                </div>
              ))}
            </div>
          ) : (
            <div key={i} className={`t-ran-agent__tool${it.error ? " is-err" : ""}`}>
              <button type="button" className="t-ran-agent__toggle t-mono" aria-expanded={open.has(i)} onClick={() => flip(i)}>
                {open.has(i) ? "▾" : "▸"} {it.name} {it.error ? "failed" : "answered"}
              </button>
              {open.has(i) && <pre>{it.result}</pre>}
            </div>
          ),
        )}
        {v.running && <div className="t-faint">The agent is working…</div>}
        {v.error && <div className="t-ran-err">{v.error}</div>}
        {v.pending && (
          <div className="t-ran-agent__pending" role="alert">
            <b>{CHANGE[v.pending.tool] ?? v.pending.tool}</b>
            <pre className="t-mono">{JSON.stringify(v.pending.input, null, 2)}</pre>
            {!admin && <div className="t-faint">{why}</div>}
            <div className="t-ran-fields__go">
              <button type="button" className="t-btn t-btn--primary" disabled={!admin} onClick={() => post("/decide", { approve: true })}>
                Approve
              </button>
              <button type="button" className="t-btn" disabled={!admin} onClick={() => post("/decide", { approve: false })}>
                Reject
              </button>
            </div>
          </div>
        )}
      </div>
      {err && <div className="t-ran-err">{err}</div>}
      <div className="t-ran-agent__ask">
        <textarea
          className="t-input"
          rows={2}
          value={text}
          placeholder={stack ? `Ask about ${stack} or the cluster` : "Ask about a stack or the cluster"}
          disabled={v.running || !!v.pending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="t-ran-fields__go">
          <button type="button" className="t-btn t-btn--primary" disabled={v.running || !!v.pending || !text.trim()} onClick={() => send()}>
            Send
          </button>
          {v.running && (
            <button type="button" className="t-btn" onClick={() => post("/stop", {})}>
              Stop
            </button>
          )}
          <button type="button" className="t-btn" disabled={v.running || !n} onClick={() => post("/reset", {})}>
            New conversation
          </button>
        </div>
      </div>
    </div>
  );
}

/** The agent's chat, on the page whatever is picked; `stack`: the one picked, which the agent is told about. */
export function DeployAgentCard({ stack, admin, why }: { stack?: string; admin: boolean; why: string }) {
  const llm = useRanPoll<ChatView["llm"]>("/api/deploy/agent/llm", 60000).data;
  return (
    <Card>
      <CardHead
        title="TOSSI RAN deploy agent"
        meta={
          <span className="t-faint">
            Changes wait for your approval{llm ? ` · ${llm.model}` : ""}
          </span>
        }
      />
      <div className="t-card__body t-ran-agent">
        <AgentChat stack={stack} admin={admin} why={why} />
      </div>
    </Card>
  );
}
