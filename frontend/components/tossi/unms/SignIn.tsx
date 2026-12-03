// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState, type FormEvent } from "react";
import { Card, CardHead, Field } from "@/components/tossi/ui";
import { Err } from "./shared";

export function SignIn({ onSignIn }: { onSignIn: (user: string, password: string) => Promise<void> }) {
  const [user, setUser] = useState("admin");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await onSignIn(user.trim(), password);
      setPassword("");
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ maxWidth: 460 }}>
      <CardHead title="Sign in to UNMS" />
      <form className="t-stack" style={{ gap: 12, padding: "0 16px 16px" }} onSubmit={submit}>
        <Field label="Username">
          <input className="t-input" value={user} autoComplete="username" disabled={busy} onChange={(e) => setUser(e.target.value)} />
        </Field>
        <Field label="Password">
          <span className="t-pwd">
            <input type={show ? "text" : "password"} className="t-input" autoComplete="current-password" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="t-pwd__eye" onClick={() => setShow(!show)} aria-pressed={show} aria-label={show ? "Hide the password" : "Show the password"}>
              {show ? "Hide" : "Show"}
            </button>
          </span>
        </Field>
        <Err text={err} />
        <div>
          <button type="submit" className="t-btn t-btn--primary" disabled={busy || !user.trim() || !password}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
    </Card>
  );
}
