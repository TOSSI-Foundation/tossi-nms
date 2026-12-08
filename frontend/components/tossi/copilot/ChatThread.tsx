"use client";

// A conversation's messages and the box to ask in, as the panel and the Copilot page both draw them (useChat holds the
// conversation). Another user's conversation is drawn read only: no Confirm, no feedback of one's own.
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import { stamp } from "@/components/tossi/ui";
import type { Chat } from "./useChat";
import { CopyButton, FeedbackButtons, ProposalCard, StepRow, Words } from "./parts";

export function Thread({ chat, admin, times = false }: { chat: Chat; admin: boolean; times?: boolean }) {
  const { messages, mine, turn, applying, elapsed, kept } = chat;
  return (
    <>
      {messages.map((m) =>
        m.role === "user" ? (
          <div key={m.id} className="t-cop-q">
            {(m.page || times) && <span className="t-cop-q__page">{[m.page ? `on ${m.page}` : "", times ? stamp(m.at) : ""].filter(Boolean).join(", ")}</span>}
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
            ) : m.state === "running" ? (
              <div className="t-cop-wait">
                <Icon.spinner size={14} /> {m.view?.steps.length ? "Working" : "Reading"}
                {elapsed && m.turn === turn ? `, ${elapsed} s` : ""}
                {mine && m.turn && turn === m.turn && (
                  <button type="button" className="t-cop-link" onClick={chat.stop}>
                    Stop
                  </button>
                )}
              </div>
            ) : null}
            {(m.view?.proposals ?? []).map((p) => (
              <ProposalCard key={p.id} p={p} admin={admin} busy={applying === p.id} decided={m.decided?.[p.id]} readOnly={!mine}
                onConfirm={() => chat.confirm(m, p)} onDismiss={() => chat.dismiss(m, p)} />
            ))}
            {m.text && !m.failed && m.state !== "running" && (
              <div className="t-cop-a__acts">
                <CopyButton text={m.text} />
                {kept && <FeedbackButtons value={m.feedback} readOnly={!mine} onSet={(up) => chat.rate(m, up)} />}
              </div>
            )}
          </div>
        ),
      )}
    </>
  );
}

export type ComposerHandle = { focus: () => void };

/** the box to ask in: Enter sends, Shift+Enter starts a new line */
export const Composer = forwardRef<ComposerHandle, { chat: Chat; admin: boolean; big?: boolean; placeholder?: string; onSent?: () => void }>(
  function Composer({ chat, admin, big, placeholder, onSent }, ref) {
    const [draft, setDraft] = useState("");
    const box = useRef<HTMLTextAreaElement | null>(null);
    useImperativeHandle(ref, () => ({ focus: () => box.current?.focus() }), []);
    const busy = !!chat.turn;
    const send = () => {
      if (!draft.trim() || busy) return;
      chat.ask(draft);
      setDraft("");
      onSent?.();
    };
    return (
      <div className={`t-cop-foot${big ? " is-big" : ""}`}>
        <div className="t-cop-input">
          <textarea ref={box} rows={big ? 3 : 2} value={draft} placeholder={busy ? "Working on it" : placeholder ?? "Ask, or say what to fix"}
            aria-label="Ask TOSSI Copilot" onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }} />
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!draft.trim() || busy} onClick={send} aria-label="Send">
            <Icon.send size={16} />
          </button>
        </div>
        <div className="t-cop-foot__row">
          {admin && (
            <label className="t-cop-auto" title="Only a retry of a deploy that has failed, once per conversation. Every other change waits for you.">
              <input type="checkbox" checked={chat.auto} onChange={(e) => chat.setAuto(e.target.checked)} />
              Retry a failed deploy without asking
            </label>
          )}
          {big && <span className="t-cop-foot__hint">Enter sends, Shift+Enter starts a new line</span>}
        </div>
        {chat.kept === false && <div className="t-cop-unkept">Not saved: this NMS has no database for conversations. This one is lost when you leave or reload the page.</div>}
      </div>
    );
  },
);
