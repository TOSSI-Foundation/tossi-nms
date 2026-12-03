// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The few form, table and dialog pieces the NMS draws with Vanilla's CSS classes (p-button, p-form__group, p-modal,
// p-notification ...): the same markup as before, written here so the NMS needs no outside component library.
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FormHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  appearance?: "positive" | "negative" | "base" | "link" | "brand" | string;
  dense?: boolean;
  small?: boolean;
  inline?: boolean;
  hasIcon?: boolean;
  /** while true the button is busy: disabled, and said so to screen readers */
  loading?: boolean;
};

export function Button({ appearance, dense, small, inline, hasIcon, loading, disabled: off, className, type = "button", ...rest }: ButtonProps) {
  const disabled = off || loading;
  return (
    <button
      type={type}
      className={cx(appearance ? `p-button--${appearance}` : "p-button", hasIcon && "has-icon", dense && "is-dense",
        disabled && "is-disabled", inline && "is-inline", small && "is-small", className)}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-busy={loading || undefined}
      {...rest}
    />
  );
}

export function Form({ className, ...rest }: FormHTMLAttributes<HTMLFormElement>) {
  return <form className={cx("p-form", className)} {...rest} />;
}

type FieldProps = { id: string; label?: ReactNode; help?: ReactNode; error?: ReactNode; className?: string; children: ReactNode };

/** a labelled control with its help text and its error, as Vanilla lays a form field out */
function Field({ id, label, help, error, className, children }: FieldProps) {
  return (
    <div className={cx("p-form__group", "p-form-validation", className, !!error && "is-error")}>
      {label != null && <label className="p-form__label" htmlFor={id}>{label}</label>}
      <div className="p-form__control u-clearfix">
        {children}
        {!!error && <p className="p-form-validation__message" id={`${id}-error`}>{error}</p>}
        {!!help && <p className="p-form-help-text" id={`${id}-help`}>{help}</p>}
      </div>
    </div>
  );
}

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id"> & {
  id?: string;
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  wrapperClassName?: string;
};

const described = (id: string, help: unknown, error: unknown) =>
  [help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;

export function Input({ id, label, help, error, wrapperClassName, className, ...rest }: InputProps) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <Field id={fid} label={label} help={help} error={error} className={wrapperClassName}>
      <input id={fid} className={cx("p-form-validation__input", className)} aria-invalid={!!error}
        aria-describedby={described(fid, help, error)} {...rest} />
    </Field>
  );
}

/** a password field with a Show / Hide button */
export function PasswordToggle({ id, label, help, error, wrapperClassName, className, ...rest }: InputProps) {
  const auto = useId();
  const fid = id ?? auto;
  const [hidden, setHidden] = useState(true);
  return (
    <Field id={fid} help={help} error={error} className={wrapperClassName}>
      <div className="p-form-password-toggle">
        <label className="p-form__label" htmlFor={fid}>{label}</label>
        <Button appearance="base" className="u-no-margin--bottom" aria-controls={fid} aria-live="polite"
          onClick={() => setHidden((h) => !h)}>
          <span className="p-form-password-toggle__label">{hidden ? "Show" : "Hide"}</span>
          <i className={hidden ? "p-icon--show" : "p-icon--hide"} />
        </Button>
      </div>
      <input id={fid} className={cx("p-form-validation__input", className)} aria-invalid={!!error}
        aria-describedby={described(fid, help, error)} {...rest} type={hidden ? "password" : "text"} />
    </Field>
  );
}

export function Notification({ severity, title, children }: { severity?: string; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={severity ? `p-notification--${severity}` : "p-notification"}>
      <div className="p-notification__content">
        {title != null && <h5 className="p-notification__title">{title}</h5>}
        <p className="p-notification__message">{children}</p>
      </div>
    </div>
  );
}

export function Spinner({ text }: { text?: string }) {
  return (
    <span className="p-text--default" role="alert" aria-live="polite">
      <i className="p-icon--spinner u-animation--spin">{text ? "" : "Loading"}</i>
      {text && <>{" "}<span>{text}</span></>}
    </span>
  );
}

export function Icon({ name, className }: { name: string; className?: string }) {
  return <i className={cx(`p-icon--${name}`, className)} />;
}

export function List({ items, inline, className }: { items: ReactNode[]; inline?: boolean; className?: string }) {
  return (
    <ul className={cx(className, inline ? "p-inline-list" : "p-list")}>
      {items.map((item, i) => (
        <li key={i} className={inline ? "p-inline-list__item" : "p-list__item"}>{item}</li>
      ))}
    </ul>
  );
}

export type MainTableCell = { content: ReactNode; className?: string };
export type MainTableHeader = MainTableCell & { sortKey?: string };
export type MainTableRow = { key?: string; columns: MainTableCell[] };

/** a table of rows in the given order (none of its rows carried sort data, so it never re-sorted them) */
export function MainTable({ headers, rows, emptyStateMsg }: { headers: MainTableHeader[]; rows: MainTableRow[]; emptyStateMsg?: string }) {
  return (
    <table role="grid">
      <thead>
        <tr>{headers.map((h, i) => <th key={i} className={h.className}>{h.content}</th>)}</tr>
      </thead>
      {rows.length === 0 && emptyStateMsg ? (
        <caption>{emptyStateMsg}</caption>
      ) : (
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key ?? i}>{r.columns.map((c, j) => <td key={j} className={c.className}>{c.content}</td>)}</tr>
          ))}
        </tbody>
      )}
    </table>
  );
}

export type ModalProps = { title?: ReactNode; close?: () => void; buttonRow?: ReactNode; className?: string; children?: ReactNode };

/** a dialog: Escape and a click outside close it, as before */
export function Modal({ title, close, buttonRow, className, children }: ModalProps) {
  const titleId = useId();
  const bodyId = useId();
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {  // focus goes into the dialog: its first field or button
    body.current?.querySelector<HTMLElement>("input, select, textarea, button, [tabindex]")?.focus();
  }, []);
  const onKey = useCallback((e: KeyboardEvent) => { if (e.key === "Escape" && close) close(); }, [close]);
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onKey]);
  return (
    <div ref={box} className={cx("p-modal", className)} onClick={(e) => { if (e.target === box.current && close) close(); }}>
      <section className="p-modal__dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
        {!!title && (
          <header className="p-modal__header">
            <h2 className="p-modal__title" id={titleId}>{title}</h2>
            {!!close && <button className="p-modal__close" aria-label="Close active modal" onClick={close}>Close</button>}
          </header>
        )}
        <div id={bodyId} ref={body}>{children}</div>
        {!!buttonRow && <footer className="p-modal__footer">{buttonRow}</footer>}
      </section>
    </div>
  );
}
