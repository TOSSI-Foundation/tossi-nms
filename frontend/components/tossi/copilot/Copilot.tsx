"use client";

// TOSSI Copilot: the "TOSSI Copilot" pill on every page and its panel (operator 2026-12-06). Each question goes with what the
// page shows (utils/copilot.ts) to the NMS, which relays it to TOSSI Agents: the copilot there reads the deploy agents and
// its own incidents, retries a deploy that failed by itself for an admin who leaves that on, and proposes every other
// fix for an admin to confirm here. Its steps show as they happen. A failed deploy on the page turns the pill into an
// offer to take over. The conversation is kept in this browser, per user.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/utils/auth";
import { Icon } from "@/components/tossi/Icon";
import {
  applyProposal,
  failedDeploy,
  history,
  load,
  newSession,
  pageContext,
  readTurn,
  save,
  startTurn,
  stopTurn,
  suggestions,
  type Message,
  type Proposal,
  type Saved,
  type TurnView,
} from "@/utils/copilot";

const POLL_MS = 1000;
const TURN_LIMIT_MS = 6 * 60_000;
const uid = () => Math.random().toString(36).slice(2, 10);
// TOSSI Agents write the products as one word; the NMS names them "TOSSI Core", "TOSSI RAN"
const named = (s: string) => s.replace(/\bTossiCore\b/g, "TOSSI Core").replace(/\bTossiRAN\b/g, "TOSSI RAN").replace(/\bTossiANAF\b/g, "TOSSI Agents");

/** the model's plain text, with its short lists and **bold** kept */
function Words({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const bold = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length}>{list.map((l, i) => <li key={i}>{bold(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of named(text).split("\n")) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) {
      list.push(m[1]);
      continue;
    }
    flush();
    if (line.trim()) blocks.push(<p key={blocks.length}>{bold(line)}</p>);
  }
  flush();
  return <div className="t-cop-words">{blocks}</div>;
}

function StepRow({ s }: { s: TurnView["steps"][number] }) {
  return (
    <li className={`t-cop-step is-${s.state}${s.kind === "auto" ? " is-auto" : ""}`}>
      <span className="t-cop-step__mark" aria-hidden>
        {s.state === "running" ? <Icon.spinner size={14} /> : s.state === "ok" ? <Icon.check size={13} /> : <Icon.x size={13} />}
      </span>
      <span className="t-cop-step__text">
        {s.kind === "auto" ? <b>Fixed by itself: </b> : null}
        {named(s.label)}
        {s.state === "failed" && s.note ? <span className="t-cop-step__note">{s.note}</span> : null}
      </span>
    </li>
  );
}

function ProposalCard({ p, admin, busy, decided, onConfirm, onDismiss }: {
  p: Proposal;
  admin: boolean;
  busy: boolean;
  decided?: { ok: boolean; text: string } | "dismissed";
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const done = decided && decided !== "dismissed" ? decided : null;
  return (
    <div className={`t-cop-prop${done ? (done.ok ? " is-done" : " is-bad") : ""}${decided === "dismissed" ? " is-dismissed" : ""}`}>
      <div className="t-cop-prop__head">Proposed change</div>
      <div className="t-cop-prop__label">{named(p.label)}</div>
      {p.why && <div className="t-cop-prop__why">{p.why}</div>}
      {p.note && !p.note.startsWith("automatic fixes are off in this") && <div className="t-cop-prop__note">Not run by itself: {p.note}.</div>}
      {p.invalid && <div className="t-cop-prop__bad">This change cannot run: {p.invalid}</div>}
      {done ? (
        <div className={done.ok ? "t-cop-prop__result" : "t-cop-prop__bad"}>{done.ok ? `Done. ${done.text}` : `It did not go through: ${done.text}`}</div>
      ) : decided === "dismissed" ? (
        <div className="t-cop-prop__note">Dismissed.</div>
      ) : (
        <div className="t-cop-prop__acts">
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy || !!p.invalid} onClick={onConfirm}
            title={admin ? "Run this change now" : "Only an admin confirms a change"}>
            {busy ? "Running" : "Confirm"}
          </button>
          <button type="button" className="t-btn t-btn--ghost t-btn--sm" disabled={busy} onClick={onDismiss}>
            Dismiss
          </button>
          {!admin && <span className="t-cop-prop__note">An admin confirms changes.</span>}
        </div>
      )}
    </div>
  );
}

/** the copilot's own mark (operator 2026-12-08: "a nice simple elegant robot"): a line robot on a soft round tile */
function CopilotBot({ size }: { size: number }) {
  return (
    <span className="t-cop-bot" style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.68)} height={Math.round(size * 0.68)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3.6v2.6" />
        <circle cx="12" cy="2.9" r="1.05" fill="currentColor" stroke="none" />
        <rect x="4.6" y="6.2" width="14.8" height="12" rx="4" />
        <path d="M2.6 10.6v3.4M21.4 10.6v3.4" />
        <circle cx="9.2" cy="11.6" r="1.35" fill="currentColor" stroke="none" />
        <circle cx="14.8" cy="11.6" r="1.35" fill="currentColor" stroke="none" />
        <path d="M10 15.2c1.2.8 2.8.8 4 0" />
      </svg>
    </span>
  );
}

export default function Copilot({ title }: { title: string }) {
  const path = usePathname() || "/";
  const { user } = useAuth();
  const who = user?.username || "operator";
  const admin = user?.role === 1;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Saved>({ session: "", messages: [], auto: true });
  const [ready, setReady] = useState(false);
  const [draft, setDraft] = useState("");
  const [turn, setTurn] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // the failure already handed to the copilot: not offered again (the page may still say it while the retry starts)
  const [handled, setHandled] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const live = useRef<Saved>(state);
  live.current = state;

  useEffect(() => {
    setState(load(who));
    setReady(true);
  }, [who]);
  const put = useCallback(
    (f: (s: Saved) => Saved) => {
      setState((s) => {
        const n = f(s);
        save(who, n);
        return n;
      });
    },
    [who],
  );
  const patch = (id: string, f: (m: Message) => Message) => put((s) => ({ ...s, messages: s.messages.map((m) => (m.id === id ? f(m) : m)) }));

  // a deploy that failed on the page in front of the operator: the pill offers to take over (looked at every few seconds)
  useEffect(() => {
    const look = () => setFailed(failedDeploy(path));
    look();
    const t = setInterval(look, 4000);
    return () => clearInterval(t);
  }, [path]);
  useEffect(() => {
    if (!turn) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [turn]);
  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [open, state.messages, turn]);
  // Ctrl+/ opens and closes it from anywhere; Esc closes it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape" && open && !document.querySelector("[role=dialog]")) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  const follow = async (aid: string, tid: string) => {
    const started = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try {
        const v = await readTurn(tid);
        if (!v.ok) {
          patch(aid, (m) => ({ ...m, failed: { code: v.code, error: v.error || "TOSSI Agents did not answer" } }));
          break;
        }
        patch(aid, (m) => ({ ...m, view: v, text: v.state === "running" ? "" : v.answer || v.error || "" }));
        if (v.state !== "running") {
          if (v.state === "failed") patch(aid, (m) => ({ ...m, failed: { error: v.error || "the copilot stopped" } }));
          break;
        }
      } catch {
        /* one read lost: the next one tries again */
      }
      if (Date.now() - started > TURN_LIMIT_MS) {
        patch(aid, (m) => ({ ...m, failed: { error: "No answer within 6 minutes. The work may still finish: look at the page, or ask again." } }));
        break;
      }
    }
    setTurn(null);
  };

  const ask = async (text: string) => {
    const message = text.trim();
    if (!message || turn) return;
    const s = live.current;
    const page = pageContext(path, title);
    const uMsg: Message = { id: uid(), role: "user", text: message, at: Date.now(), page: title || path };
    const aMsg: Message = { id: uid(), role: "assistant", text: "", at: Date.now() };
    const before = s.messages;
    put((x) => ({ ...x, messages: [...x.messages, uMsg, aMsg] }));
    setDraft("");
    setTurn("starting");
    setNow(Date.now());
    try {
      const r = await startTurn({ message, history: history(before), page, session: s.session, auto: s.auto });
      if (!r.ok) {
        patch(aMsg.id, (m) => ({ ...m, failed: { code: r.code, error: r.error || "the copilot could not start" } }));
        setTurn(null);
        return;
      }
      if (r.session && r.session !== s.session) put((x) => ({ ...x, session: r.session! }));
      if (r.view) {
        patch(aMsg.id, (m) => ({ ...m, view: r.view, text: r.view!.answer }));
        setTurn(null);
        return;
      }
      patch(aMsg.id, (m) => ({ ...m, turn: r.turn }));
      setTurn(r.turn!);
      await follow(aMsg.id, r.turn!);
    } catch (e) {
      patch(aMsg.id, (m) => ({ ...m, failed: { error: e instanceof Error ? e.message : String(e) } }));
      setTurn(null);
    }
  };

  const confirm = async (msg: Message, p: Proposal) => {
    setApplying(p.id);
    let res: { ok: boolean; text: string };
    try {
      const r = await applyProposal(live.current.session, p);
      res = r.ok ? { ok: true, text: r.done || "" } : { ok: false, text: r.error || "it did not go through" };
    } catch (e) {
      res = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    patch(msg.id, (m) => ({ ...m, decided: { ...(m.decided || {}), [p.id]: res } }));
    setApplying(null);
    // the copilot looks again: did it work, and is there more to do
    if (res.ok) await ask(`I confirmed: ${p.label}. Check that it worked, and fix what is left.`);
  };

  const takeOver = () => {
    setOpen(true);
    if (failed && !turn && failed !== handled) fix(failed);
  };
  const fix = (line: string) => {
    setHandled(line);
    ask(`A deploy failed. The page says: "${line.replace(/[.\s]+$/, "")}". Find out why and fix it.`);
  };
  const alert = failed && failed !== handled ? failed : null;

  const elapsed = turn && turn !== "starting" ? Math.max(0, Math.round((now - (state.messages.at(-1)?.at ?? now)) / 1000)) : 0;
  const empty = ready && state.messages.length === 0;

  return (
    <div className="t-cop" data-copilot-skip>
      {!open && (
        <button type="button" className={`t-cop-pill${alert ? " is-alert" : ""}`} onClick={alert ? takeOver : () => setOpen(true)}
          aria-keyshortcuts="Control+/" title="TOSSI Copilot (Ctrl+/)">
          <CopilotBot size={28} />
          <span>{alert ? "Deploy failed: let TOSSI fix it" : "TOSSI Copilot"}</span>
          {turn && <span className="t-cop-pill__busy" aria-label="working" />}
        </button>
      )}
      {open && (
        <aside className="t-cop-panel" aria-label="TOSSI Copilot">
          <header className="t-cop-head">
            <CopilotBot size={32} />
            <div className="t-cop-head__text">
              <b>TOSSI Copilot</b>
              <span title="What the copilot reads with your question">Sees: {title || path}</span>
            </div>
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" disabled={!!turn}
              onClick={() => put((s) => ({ ...s, session: newSession(), messages: [] }))} title="Start a new conversation">
              New
            </button>
            <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => setOpen(false)} aria-label="Close (Esc)">
              <Icon.x size={16} />
            </button>
          </header>

          <div className="t-cop-body" aria-live="polite">
            {alert && !turn && (
              <div className="t-cop-alert">
                <div>
                  <b>A deploy failed on this page.</b>
                  <span>{alert}</span>
                </div>
                <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={() => fix(alert)}>
                  Find out and fix
                </button>
              </div>
            )}
            {empty && (
              <div className="t-cop-empty">
                <b>Ask about anything on this page</b>
                <p>The copilot reads this page, the deploy agents and TOSSI Agents. It can find out why a deploy failed and fix it.</p>
                <div className="t-cop-sugg">
                  {suggestions(path, alert).map((q) => (
                    <button key={q} type="button" onClick={() => ask(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {state.messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="t-cop-q">
                  {m.page && <span className="t-cop-q__page">on {m.page}</span>}
                  {m.text}
                </div>
              ) : (
                <div key={m.id} className="t-cop-a">
                  {(m.view?.steps.length ?? 0) > 0 && (
                    <ul className="t-cop-steps">
                      {m.view!.steps.map((s, i) => (
                        <StepRow key={i} s={s} />
                      ))}
                    </ul>
                  )}
                  {m.failed ? (
                    <div className="t-cop-fail">
                      {m.failed.error}
                      {m.failed.code === "agents-down" && <span> Check TOSSI Agents on Agents, Control.</span>}
                    </div>
                  ) : m.text ? (
                    <Words text={m.text} />
                  ) : (
                    <div className="t-cop-wait">
                      <Icon.spinner size={14} /> {m.view?.steps.length ? "Working" : "Reading the page"}
                      {elapsed ? `, ${elapsed} s` : ""}
                      {m.turn && turn === m.turn && (
                        <button type="button" className="t-cop-link" onClick={() => stopTurn(m.turn!).catch(() => {})}>
                          Stop
                        </button>
                      )}
                    </div>
                  )}
                  {(m.view?.proposals ?? []).map((p) => (
                    <ProposalCard key={p.id} p={p} admin={admin} busy={applying === p.id} decided={m.decided?.[p.id]}
                      onConfirm={() => confirm(m, p)}
                      onDismiss={() => patch(m.id, (x) => ({ ...x, decided: { ...(x.decided || {}), [p.id]: "dismissed" } }))} />
                  ))}
                </div>
              ),
            )}
            <div ref={endRef} />
          </div>

          <footer className="t-cop-foot">
            <div className="t-cop-input">
              <textarea ref={inputRef} rows={2} value={draft} placeholder={turn ? "Working on it" : "Ask, or say what to fix"}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    ask(draft);
                  }
                }} />
              <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!draft.trim() || !!turn} onClick={() => ask(draft)} aria-label="Send">
                <Icon.send size={16} />
              </button>
            </div>
            {admin && (
              <label className="t-cop-auto" title="Only a retry of a deploy that has failed, once per conversation. Every other change waits for you.">
                <input type="checkbox" checked={state.auto} onChange={(e) => put((s) => ({ ...s, auto: e.target.checked }))} />
                Retry a failed deploy without asking
              </label>
            )}
          </footer>
        </aside>
      )}
    </div>
  );
}
