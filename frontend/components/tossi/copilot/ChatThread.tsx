// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A conversation's messages and the box to ask in, as the panel and the Copilot page both draw them (useChat holds the
// conversation). Another user's conversation is drawn read only: no Confirm, no feedback of one's own.
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import { stamp } from "@/components/tossi/ui";
import type { Message } from "@/utils/copilot";
import type { Chat } from "./useChat";
import { CopyButton, FeedbackButtons, ProposalCard, StepRow, Words } from "./parts";

/** an answer's body: the steps it took, its text (or why it stopped, or that it is working), each fix, Copy and feedback */
function Answer({ chat, admin, m }: { chat: Chat; admin: boolean; m: Message }) {
  const { mine, turn, applying, elapsed, kept } = chat;
  return (
    <>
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
    </>
  );
}

/** the panel's conversation: the questions as bubbles on the right, the answers below them */
export function Thread({ chat, admin }: { chat: Chat; admin: boolean }) {
  return (
    <>
      {chat.messages.map((m) =>
        m.role === "user" ? (
          <div key={m.id} className="t-cop-q">
            {m.page && <span className="t-cop-q__page">on {m.page}</span>}
            {m.text}
          </div>
        ) : (
          <div key={m.id} className="t-cop-a">
            <Answer chat={chat} admin={admin} m={m} />
          </div>
        ),
      )}
    </>
  );
}

/** the Copilot page's conversation, read like a run log: each question heads its turn (who asked, where, when), a line
 *  runs down from it through the copilot's steps, its answer and what became of each fix */
export function Turns({ chat, admin, owner }: { chat: Chat; admin: boolean; owner: string }) {
  const took = (m: Message) => (m.view?.took_s ? `, ${Math.max(1, Math.round(m.view.took_s))} s` : "");
  return (
    <div className="t-turns">
      {chat.messages.map((m) =>
        m.role === "user" ? (
          <div key={m.id} className="t-turn is-q">
            <span className="t-turn__node" aria-hidden />
            <div className="t-turn__who">{`${owner} asked${m.page ? ` on ${m.page}` : ""}, ${stamp(m.at)}`}</div>
            <h3 className={`t-turn__q${m.text.length > 220 ? " is-long" : ""}`}>{m.text}</h3>
          </div>
        ) : (
          <div key={m.id} className={`t-turn is-a${m.state === "running" ? " is-running" : ""}${m.failed ? " is-failed" : ""}`}>
            <span className="t-turn__node" aria-hidden />
            <div className="t-turn__who">
              <b>TOSSI Copilot</b>
              {m.state === "running" ? ", working" : m.state === "interrupted" ? ", interrupted" : took(m)}
            </div>
            <div className="t-turn__body">
              <Answer chat={chat} admin={admin} m={m} />
            </div>
          </div>
        ),
      )}
    </div>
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
