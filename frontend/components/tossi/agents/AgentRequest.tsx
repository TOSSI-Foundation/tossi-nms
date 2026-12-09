// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// One agent's request waiting for an admin (provisioning a SIM, for example): what it asks, then Approve, with what it
// needs, or Decline (the master's execute and reject). On Changes and on each agent family's tab.
import { useState } from "react";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ago, stampZ } from "@/components/tossi/ui";
import { agentsPost } from "@/utils/agents/live";
import type { ApprovalRequest } from "@/utils/agents/types";
import { known, asWords } from "@/utils/lookup";

// what an admin gives with a request: a SIM's IMSI, K and OPc (K and OPc are on the SIM vendor's card data). They go
// to the agent with Approve and are kept nowhere: not in this page's data, not in the browser
const FIELDS: Record<string, { label: string; ok: RegExp; hint: string }> = {
  imsi: { label: "IMSI", ok: /^\d{5,15}$/, hint: "5 to 15 digits" },
  key: { label: "K", ok: /^[0-9a-fA-F]{32}$/, hint: "32 hex characters" },
  opc: { label: "OPc", ok: /^[0-9a-fA-F]{32}$/, hint: "32 hex characters" },
};

/** One request waiting for an admin: what it asks, then Approve (with what it needs) or Decline */
export function AgentRequest({ r, windowMin, now, isAdmin, onDone }: { r: ApprovalRequest; windowMin: number | null; now: number; isAdmin: boolean; onDone: (text: string) => void }) {
  const needs = (r.needs ?? []).filter((n) => known(FIELDS, n, (k) => ({ label: asWords(k), ok: /\S/, hint: "" })));
  const [vals, setVals] = useState<Record<string, string>>(() => (r.args?.imsi ? { imsi: String(r.args.imsi) } : {}) as Record<string, string>);
  const [busy, setBusy] = useState(false);
  const missing = needs.filter((n) => !known(FIELDS, n, (k) => ({ label: asWords(k), ok: /\S/, hint: "" })).ok.test((vals[n] ?? "").trim()));
  const what = r.request.replace(/^./, (x) => x.toUpperCase());
  const send = async (op: "execute" | "reject") => {
    setBusy(true);
    const given = Object.fromEntries(needs.map((n) => [n, (vals[n] ?? "").trim()]));
    const res =
      op === "execute"
        ? await agentsPost("execute", { approval_id: r.id, agent: r.agentId, action: r.action, args: { ...r.args, ...given }, request: r.ask })
        : await agentsPost("reject", { approval_id: r.id, reason: "declined by an admin" });
    setBusy(false);
    if (res.ok !== false) setVals({});
    const done = op === "execute" ? "Approved" : "Declined";
    onDone(res.ok === false ? `${what}: ${res.error || "refused"}` : `${done}: ${what}${op === "execute" && res.message ? `. ${String(res.message).slice(0, 160)}` : ""}`);
  };
  return (
    <div className="t-smo-note is-warn t-chg-wait">
      <b>{what}</b>
      {r.detail && <p>{r.detail}</p>}
      <p className="t-smo-note__fix">{`Asked by the ${r.agent} ${ago(r.at, now)}${windowMin ? `; it expires on ${stampZ(Date.parse(r.at) + windowMin * 60e3)}` : ""}.`}</p>
      {needs.length > 0 && (
        <div className="t-chg-wait__fields">
          {needs.map((n) => (
            <label key={n}>
              <span>{known(FIELDS, n, (k) => ({ label: asWords(k), ok: /\S/, hint: "" })).label}</span>
              <input
                className="t-input t-mono"
                value={vals[n] ?? ""}
                placeholder={known(FIELDS, n, (k) => ({ label: asWords(k), ok: /\S/, hint: "" })).hint}
                autoComplete="off"
                spellCheck={false}
                disabled={!isAdmin || busy}
                onChange={(e) => setVals({ ...vals, [n]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      <div className="t-chg-wait__acts">
        <ConfirmAction
          label={r.confirm || "Approve"}
          className="t-btn t-btn--sm t-btn--primary"
          danger={false}
          disabled={!isAdmin || busy || missing.length > 0}
          title={!isAdmin ? "Only admins can decide requests" : missing.length ? `Fill in ${missing.map((n) => known(FIELDS, n, (k) => ({ label: asWords(k), ok: /\S/, hint: "" })).label).join(", ")}` : undefined}
          question={`Approve: ${r.request}?`}
          detail={`The ${r.agent} carries it out now.`}
          yes="Approve"
          onConfirm={() => send("execute")}
        />
        <ConfirmAction
          label="Decline"
          disabled={!isAdmin || busy}
          title={!isAdmin ? "Only admins can decide requests" : undefined}
          question={`Decline: ${r.request}?`}
          detail="The agent does not ask again for a while."
          yes="Decline"
          onConfirm={() => send("reject")}
        />
      </div>
    </div>
  );
}
