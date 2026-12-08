"use client";

// The copilot's messages as both the panel and the Copilot page (TOSSI Agents > Copilot) draw them: the model's text,
// the steps it took, each proposed fix and what became of it, whether the answer helped.
import { Fragment, useState, type ReactNode } from "react";
import { Icon } from "@/components/tossi/Icon";
import { stamp } from "@/components/tossi/ui";
import type { Decision, Feedback, Message, Proposal, TurnView } from "@/utils/copilot";

// TOSSI Agents write the products as one word; the NMS names them "TOSSI Core", "TOSSI RAN"
export const named = (s: string) => s.replace(/\bTossiCore\b/g, "TOSSI Core").replace(/\bTossiRAN\b/g, "TOSSI RAN").replace(/\bTossiANAF\b/g, "TOSSI Agents");

/** copies a text, and says so for a moment */
export function CopyButton({ text, label = "Copy", className = "t-cop-link" }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={className} aria-label={done ? "Copied" : label} title={done ? "Copied" : label}
      onClick={() => navigator.clipboard?.writeText(text).then(() => {
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }, () => {})}>
      {done ? <Icon.check size={13} /> : <Icon.copy size={13} />}
      <span>{done ? "Copied" : label}</span>
    </button>
  );
}

/** a line's inline parts: **bold** and `code` */
function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`\n]+`)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <b key={i}>{p.slice(2, -2)}</b>
      : p.startsWith("`") && p.endsWith("`") && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code>
        : <Fragment key={i}>{p}</Fragment>);
}

/** the model's plain text: paragraphs, short lists, **bold**, `code`, and fenced code blocks (each with a copy button) */
export function Words({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of named(text).split("\n")) {
    if (/^\s*```/.test(line)) {
      if (code) {
        const body = code.join("\n");
        blocks.push(
          <div key={blocks.length} className="t-cop-code">
            <pre><code>{body}</code></pre>
            <CopyButton text={body} label="Copy code" className="t-cop-code__copy" />
          </div>,
        );
        code = null;
      } else {
        flush();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) {
      list.push(m[1]);
      continue;
    }
    flush();
    if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
  }
  if (code) blocks.push(<div key={blocks.length} className="t-cop-code"><pre><code>{code.join("\n")}</code></pre></div>);
  flush();
  return <div className="t-cop-words">{blocks}</div>;
}

export function StepRow({ s }: { s: TurnView["steps"][number] }) {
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

/** who decided and when, after the outcome */
const byWhom = (d: Decision) => [d.by ? `by ${d.by}` : "", d.at ? stamp(d.at) : ""].filter(Boolean).join(", ");

/** a proposed fix: Confirm and Dismiss while it waits (the panel), or what became of it (`readOnly`: the Copilot page) */
export function ProposalCard({ p, admin, busy, decided, onConfirm, onDismiss, readOnly }: {
  p: Proposal;
  admin?: boolean;
  busy?: boolean;
  decided?: Decision;
  onConfirm?: () => void;
  onDismiss?: () => void;
  readOnly?: boolean;
}) {
  const done = decided && !decided.dismissed ? decided : null;
  const who = decided ? byWhom(decided) : "";
  return (
    <div className={`t-cop-prop${done ? (done.ok ? " is-done" : " is-bad") : ""}${decided?.dismissed ? " is-dismissed" : ""}`}>
      <div className="t-cop-prop__head">Proposed change</div>
      <div className="t-cop-prop__label">{named(p.label)}</div>
      {p.why && <div className="t-cop-prop__why">{p.why}</div>}
      {p.note && !p.note.startsWith("automatic fixes are off in this") && <div className="t-cop-prop__note">Not run by itself: {p.note}.</div>}
      {p.invalid && <div className="t-cop-prop__bad">This change cannot run: {p.invalid}</div>}
      {done ? (
        <div className={done.ok ? "t-cop-prop__result" : "t-cop-prop__bad"}>
          {done.ok ? `Confirmed and done${who ? ` (${who})` : ""}. ${done.text ?? ""}` : `Confirmed${who ? ` (${who})` : ""}, but it did not go through: ${done.text ?? ""}`}
        </div>
      ) : decided?.dismissed ? (
        <div className="t-cop-prop__note">Dismissed{who ? ` ${who}` : ""}.</div>
      ) : readOnly ? (
        <div className="t-cop-prop__note">Not decided.</div>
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

/** whether an answer helped: two buttons for its owner, the choice shown to anyone else */
export function FeedbackButtons({ value, onSet, readOnly }: { value?: Feedback; onSet?: (up: boolean | null) => void; readOnly?: boolean }) {
  if (readOnly) return value ? <span className="t-cop-fb__said">{value.up ? "Marked helpful" : "Marked not helpful"}{value.by ? ` by ${value.by}` : ""}</span> : null;
  const pick = (up: boolean) => onSet?.(value?.up === up ? null : up);
  return (
    <span className="t-cop-fb" role="group" aria-label="Did this answer help?">
      <button type="button" className={`t-cop-fb__btn${value?.up === true ? " is-on" : ""}`} aria-pressed={value?.up === true} onClick={() => pick(true)} title="Helpful">
        <Thumb />
      </button>
      <button type="button" className={`t-cop-fb__btn${value?.up === false ? " is-on" : ""}`} aria-pressed={value?.up === false} onClick={() => pick(false)} title="Not helpful">
        <Thumb down />
      </button>
    </span>
  );
}
function Thumb({ down }: { down?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"
      style={down ? { transform: "rotate(180deg)" } : undefined} aria-hidden>
      <path d="M7 10v10H4V10h3zM7 10l4-7c1.4 0 2.3 1 2 2.4L12.4 9H18a2 2 0 0 1 2 2.3l-1.2 6.6A2.6 2.6 0 0 1 16.2 20H7" />
    </svg>
  );
}

/** the copilot's own mark (operator 2026-12-08: "a nice simple elegant robot"): a line robot on a soft round tile */
export function CopilotBot({ size }: { size: number }) {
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

/** a kept answer, read only (the Copilot page): its steps, its text or why it stopped, each fix and what became of it */
export function AnswerView({ m, actions }: { m: Message; actions?: ReactNode }) {
  return (
    <div className="t-cop-a">
      {(m.view?.steps.length ?? 0) > 0 && (
        <ul className="t-cop-steps">
          {m.view!.steps.map((s, i) => (
            <StepRow key={i} s={s} />
          ))}
        </ul>
      )}
      {m.failed ? (
        <div className="t-cop-fail">{m.failed.error}</div>
      ) : m.text ? (
        <Words text={m.text} />
      ) : m.state === "running" ? (
        <div className="t-cop-wait">
          <Icon.spinner size={14} /> Still working on this answer
        </div>
      ) : null}
      {(m.view?.proposals ?? []).map((p) => (
        <ProposalCard key={p.id} p={p} decided={m.decided?.[p.id]} readOnly />
      ))}
      {actions}
    </div>
  );
}
