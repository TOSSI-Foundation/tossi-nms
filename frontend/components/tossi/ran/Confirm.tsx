// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

// The one way a TOSSI page asks before an action that changes the network or its records (stop a gNB, lock a cell,
// remove a UE, approve an agent's change, engage the kill switch, promote a model...): in place, like the Deploy page
// before it destroys a core. The box says what will happen and what it means; only its Yes button acts. Focus lands on Cancel,
// the least destructive choice, so a double click or a held Enter cannot confirm by accident; Esc backs out without
// closing a drawer around it.

/** The question and its Yes and Cancel, for a confirm the page opens itself. */
export function ConfirmBox({
  question,
  detail,
  yes,
  onYes,
  onCancel,
  danger = true,
  busy = false,
}: {
  /** what will happen, as a question: "Stop gnb #4?" */
  question: ReactNode;
  /** what it means when that is not obvious: "Every UE on its cells loses its cell." */
  detail?: ReactNode;
  /** the Yes button's words: "Yes, stop #4" */
  yes: string;
  onYes: () => Promise<unknown> | void;
  onCancel: () => void;
  /** false for a change that removes or stops nothing: a navy Yes instead of a red one */
  danger?: boolean;
  /** the page's own request is under way */
  busy?: boolean;
}) {
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const detailId = useId();
  // focus starts on Cancel; when the box closes it goes back to what opened it, if that is still on the page and
  // nothing else took focus (ConfirmAction puts it on its own button)
  useEffect(() => {
    const opener = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) opener.focus();
    };
  }, []);
  const waiting = busy || working;
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || waiting) return;
    // the confirm closes, not the drawer or dialog it sits in
    e.stopPropagation();
    onCancel();
  };
  return (
    <div
      className={`t-box t-ranconfirm${danger ? " is-danger" : ""}`}
      role="alertdialog"
      aria-labelledby={questionId}
      aria-describedby={detail ? detailId : undefined}
      onKeyDown={onKey}
    >
      <span className="t-ranconfirm__question" id={questionId}>
        {question}
      </span>
      {detail && (
        // a div: a detail can be a list of what changes (the Deploy page's)
        <div className="t-ranconfirm__detail" id={detailId}>
          {detail}
        </div>
      )}
      {failed && (
        <div className="t-ranconfirm__detail t-ranconfirm__error" role="alert">
          {failed}
        </div>
      )}
      <span className="t-ranconfirm__btns">
        <button
          type="button"
          className={`t-btn t-btn--sm ${danger ? "t-btn--danger t-btn--solid" : "t-btn--primary"}`}
          disabled={waiting}
          onClick={async () => {
            setWorking(true);
            setFailed("");
            try {
              await onYes();
            } catch (e) {
              // a refusal (404, 403, 409) is said in the box, which stays open: never a silent no-op
              setFailed(e instanceof Error ? e.message : String(e));
            } finally {
              setWorking(false);
            }
          }}
        >
          {waiting ? "Sending…" : yes}
        </button>
        <button ref={cancel} type="button" className="t-btn t-btn--sm" disabled={waiting} onClick={onCancel}>
          Cancel
        </button>
      </span>
    </div>
  );
}

/** A button that asks first: a click opens the ConfirmBox in its place, and the action runs only on Yes. */
export function ConfirmAction({
  label,
  icon,
  className = "t-btn t-btn--sm",
  disabled,
  title,
  question,
  detail,
  yes,
  onConfirm,
  danger = true,
}: {
  label: ReactNode;
  icon?: ReactNode;
  className?: string;
  disabled?: boolean;
  /** the button's tooltip (why it is disabled, for instance) */
  title?: string;
  question: ReactNode;
  detail?: ReactNode;
  yes: string;
  onConfirm: () => Promise<unknown> | void;
  danger?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const wasArmed = useRef(false);
  // an open confirm closes when its action becomes unavailable under it, so its Yes never acts past the button's rule
  useEffect(() => {
    if (disabled) setArmed(false);
  }, [disabled]);
  // back on the button after Cancel or Yes (when the button is still there)
  useEffect(() => {
    if (!armed && wasArmed.current) btn.current?.focus();
    wasArmed.current = armed;
  }, [armed]);
  if (!armed)
    return (
      <button ref={btn} type="button" className={className} disabled={disabled} title={title} onClick={() => setArmed(true)}>
        {icon}
        {label}
      </button>
    );
  return (
    <ConfirmBox
      question={question}
      detail={detail}
      yes={yes}
      danger={danger}
      onCancel={() => setArmed(false)}
      onYes={async () => {
        try {
          await onConfirm();
        } finally {
          setArmed(false);
        }
      }}
    />
  );
}
