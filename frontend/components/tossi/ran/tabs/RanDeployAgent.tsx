"use client";

// The TOSSI RAN deploy agent (tossi-ran-helm/agent) on the RAN Deploy tab: a chat with the agent, always on the page
// (DeployAgentCard), which changes nothing (settings, deploys, stops, a core pod recreated) until an admin approves it
// here; and, on the picked stack's Readiness tab, whether it can deploy on the agent's cluster now (Readiness).

import { ServiceSwitch } from "@/components/tossi/smo/AgentSwitch";
import { useEffect, useRef, useState, type ReactElement } from "react";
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
  edit_stack_file: "Change this file (the old one is kept)",
  run_action: "Run this job",
  delete_pod: "Delete this pod (its controller starts a new one)",
  // AI studio's ML agent
  train_model: "Train a model on these datasets",
  set_ml_mode: "Set this ML mode and model (applies at the next deploy)",
  run_ai_action: "Run this job",
};

// The agent's answers are markdown: paragraphs, "-"/"*" and "1." lists, ``` code blocks (a model also fences with a
// lone ` line), "##" headings, **bold** and `code` inline. Rendered as such (operator 2026-11-27: "not in format").
const inline = (t: string) =>
  t.split(/(\*\*[^*]+\*\*|`[^`\n]+`)/g).map((x, i) =>
    x.startsWith("**") && x.endsWith("**") && x.length > 4 ? <b key={i}>{x.slice(2, -2)}</b> : x.startsWith("`") && x.endsWith("`") && x.length > 2 ? <code key={i}>{x.slice(1, -1)}</code> : x,
  );
export function md(t: string) {
  const out: ReactElement[] = [];
  const lines = t.replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*`{1,3}[\w-]*\s*$/.test(l)) {                       // a fenced block, to the next fence line
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*`{1,3}\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      if (code.some((c) => c.trim())) out.push(<pre key={out.length} className="t-ran-agent__code">{code.join("\n")}</pre>);
      continue;
    }
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/;
    if (li.test(l)) {                                              // a list: its lines in one list
      const ordered = /^\s*\d+[.)]/.test(l);
      const items: string[] = [];
      while (i < lines.length && li.test(lines[i])) items.push(li.exec(lines[i++])![1]);
      const L = ordered ? "ol" : "ul";
      out.push(<L key={out.length}>{items.map((x, j) => <li key={j}>{inline(x)}</li>)}</L>);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const h = /^#{1,4}\s+(.*)$/.exec(l);
    if (h) { out.push(<p key={out.length} className="t-ran-agent__h">{inline(h[1])}</p>); i++; continue; }
    const para: string[] = [];                                     // a paragraph: lines up to a blank, a list or a fence
    while (i < lines.length && lines[i].trim() && !li.test(lines[i]) && !/^\s*`{1,3}[\w-]*\s*$/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i])) para.push(lines[i++]);
    out.push(<p key={out.length}>{inline(para.join(" "))}</p>);
  }
  return out;
}

// the conversation as blocks: the operator's messages, the agent's answers, and between them the agent's work (its tool
// calls and their results) folded into ONE line that opens on a click
type Step = { name: string; input?: Record<string, unknown>; result?: string; error?: boolean };
type Block = { kind: "user"; text: string } | { kind: "text"; text: string } | { kind: "work"; steps: Step[] };
function blocks(items: Item[]): Block[] {
  const out: Block[] = [];
  const work = (): Step[] => {
    const last = out[out.length - 1];
    if (last?.kind === "work") return last.steps;
    const w: Block = { kind: "work", steps: [] };
    out.push(w);
    return w.steps;
  };
  for (const it of items) {
    if (it.role === "user") out.push({ kind: "user", text: it.text.replace(/^\[the operator is looking at stack [^\]]+\]\n/, "") });
    else if (it.role === "assistant") {
      if (it.text.trim()) out.push({ kind: "text", text: it.text });
      for (const c of it.calls) work().push({ name: c.name, input: c.input });
    } else {
      const steps = work();
      const open = [...steps].reverse().find((x) => x.name === it.name && x.result === undefined);
      if (open) { open.result = it.result; open.error = it.error; } else steps.push({ name: it.name, result: it.result, error: it.error });
    }
  }
  return out;
}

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
        {blocks(v.items).map((b, i) =>
          b.kind === "user" ? (
            <div key={i} className="t-ran-agent__msg is-user">{b.text}</div>
          ) : b.kind === "text" ? (
            <div key={i} className="t-ran-agent__msg t-ran-agent__text">{md(b.text)}</div>
          ) : (
            <div key={i} className="t-ran-agent__work">
              <button type="button" className="t-ran-agent__toggle" aria-expanded={open.has(i)} onClick={() => flip(i)}>
                {open.has(i) ? "▾" : "▸"} {b.steps.length} step{b.steps.length > 1 ? "s" : ""}: {b.steps.map((x) => x.name).join(" · ")}
                {b.steps.some((x) => x.error) && <span className="is-err"> · {b.steps.filter((x) => x.error).length} failed</span>}
              </button>
              {open.has(i) && b.steps.map((x, j) => (
                <div key={j} className={`t-ran-agent__step${x.error ? " is-err" : ""}`}>
                  <span className="t-mono">{x.name}({Object.entries(x.input ?? {}).map(([a, v]) => `${a}=${JSON.stringify(v)}`).join(", ")})</span>
                  {x.result !== undefined && <pre>{x.result}</pre>}
                </div>
              ))}
            </div>
          ),
        )}
        {v.running && <div className="t-faint">The agent is working…</div>}
        {v.error && <div className="t-ran-err">{v.error}</div>}
        {v.pending && (
          <div className="t-ran-agent__pending" role="alert">
            <b>{CHANGE[v.pending.tool] ?? v.pending.tool}</b>
            {v.pending.tool === "edit_stack_file" ? (
              <div className="t-ran-agent__diff">
                <div className="t-faint t-mono">{String(v.pending.input.path ?? "")}</div>
                <pre className="is-del">{String(v.pending.input.find ?? "")}</pre>
                <pre className="is-add">{String(v.pending.input.replace ?? "")}</pre>
              </div>
            ) : (
              <pre className="t-mono">{JSON.stringify(v.pending.input, null, 2)}</pre>
            )}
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
        {/* the RAN deploy agent itself, started here when it is stopped (the agent switch, operator 2026-11-28) */}
        <div className="t-grid t-ov-metrics" style={{ marginBottom: 12 }}>
          <ServiceSwitch unit="tossi-ran-deploy" label="RAN deploy agent" what="the TOSSI RAN deploy agent" invalidate={["ran"]}
            stopDetail="Deploying and stopping RAN stacks, their checks and this chat stop until it is started again; running stacks keep running." />
        </div>
        <AgentChat stack={stack} admin={admin} why={why} />
      </div>
    </Card>
  );
}
