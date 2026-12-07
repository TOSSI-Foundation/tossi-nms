"use client";

import { Suspense, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/utils/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ALL_SITES, onSite, standing, useAgents, useSite } from "@/utils/agents/hooks";
import { RUN_ENDED, agentsGet, agentsPost, changeDetail } from "@/utils/agents/live";
import type { ApprovalRequest, ChangeDetail, ChangeRecord, ChangeStatus, PartUnread } from "@/utils/agents/types";
import { Card, CardHead, Drawer, Empty, Kv, PageHead, Pill, Seg, Term, Toast, ago, clock, dur, stamp, stampZ, useNow, zoneOf, AgentsOffline } from "@/components/tossi/ui";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { AgentsReading, CHANGE_MEANS, ChangePill, CheckMark, PartBanner, agentByName, lastKnownTitle } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { JournalView } from "@/components/tossi/JournalView";
import { LearnedView } from "@/components/tossi/LearnedView";
import { MlStale, Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";

type Filter = "active" | "finished" | "all";
const ACTIVE: ChangeStatus[] = ["awaiting-approval", "paused", "planned", "running"];
const DAY = 86400e3;

const SUB = "Planned changes: checked, applied, rolled back if needed.";

// the request's exact parameter changes ("- ocudu-cu: cu_cp.amf.addrs: 10.10.1.115 -> 10.10.1.111")
const isParam = (l: string) => /^\s*-\s/.test(l);
const param = (l: string) => l.replace(/^\s*-\s*/, "").replace(/\s*->\s*/g, " → ");
/** A change request as the agents write it: a sentence (the drawer's title), "Exactly these changes…", one line per
 *  parameter, "Keep as it is (already so): …", "Change nothing else…", "(The operator's own words: "…")". */
function readAsk(intent: string) {
  const lines = intent.split("\n").map((l) => l.trim()).filter(Boolean);
  const params: string[] = [];
  const kept: string[] = [];
  const other: string[] = [];
  let words = "";
  for (const l of lines.slice(1)) {
    if (isParam(l)) params.push(param(l));
    else if (/^Keep as it is/i.test(l)) kept.push(l.replace(/^Keep as it is( \(already so\))?:\s*/i, ""));
    else if (/^\(The operator's own words:/i.test(l)) words = l.replace(/^\(The operator's own words:\s*"?/i, "").replace(/"?\)\s*$/, "");
    else if (/^(Exactly these changes|Change nothing else)/i.test(l)) continue;
    else other.push(l);
  }
  return { first: lines[0] ?? "", params, kept, words, other };
}
/** "ocu-cu: cu_cp.amf.addrs: 192.168.1.115 → 192.168.1.111" as its field, old value and new value */
function diffOf(p: string): { field: string; from: string; to: string } | null {
  const m = p.match(/^(.*?):\s*([^:]*?)\s*→\s*(.*)$/);
  return m ? { field: m[1], from: m[2], to: m[3] } : null;
}
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// what the list knows before the plan is read: the change's policy
function ImpactPill({ c }: { c: ChangeRecord }) {
  const may = c.risk !== "low";
  return (
    <span className="t-sevtag" title={c.disruption}>
      <State tone={may ? "warn" : "ok"}>{may ? "May interrupt service" : "No interruption expected"}</State>
    </span>
  );
}

// the interruption a change brings, in one sentence: from its plan when read, else from its policy. The plan's time is
// how long the interruption lasts when there is one ("Active sessions drop for about 1 min 30 s"), else how long the
// change takes ("No interruption expected; it takes about 30 s"), never "no interruption for 30 s"
function interruption(c: ChangeRecord, d: ChangeDetail | null): string {
  const imp = d?.impact;
  if (!imp) return c.disruption;
  const t = imp.seconds ? dur(imp.seconds) : "";
  return `${imp.disruption}${t ? (imp.interrupts ? ` for about ${t}` : `; it takes about ${t}`) : ""}${imp.restarts.length ? `; it restarts ${and(imp.restarts)}` : ""}.`;
}

function Section({ title, meta, children }: { title: string; meta?: string; children: ReactNode }) {
  return (
    <div className="t-chg-sec">
      <div className="t-section-title">
        {title}
        {meta && <span className="t-faint">{`, ${meta}`}</span>}
      </div>
      {children}
    </div>
  );
}

// the executor's run log, in words
const STATE_WORD: Record<string, string> = {
  leased: "Taken by the executor",
  applying: "Applying",
  verifying: "Checking that it took effect",
  committed: "Done",
  "rolling-back": "Rolling back",
  "rolled-back": "Rolled back",
  refused: "Refused",
  failed: "Failed",
  cancelled: "Cancelled",
  paused: "Paused",
};
function runWords(e: ChangeDetail["run"][number]): string {
  if (e.kind === "received") return "Received by the executor";
  if (e.kind === "state") {
    const w = STATE_WORD[e.to ?? ""] ?? (e.to ? e.to : "State changed");
    // what it checks or applies is listed above; the step keeps only a short result ("83 fact(s) ok before the change")
    return e.to === "verifying" || e.to === "applying" || e.to === "committed" ? w : [w, e.text].filter(Boolean).join(": ");
  }
  if (e.kind === "snapshot") return "Rollback point saved";
  if (e.kind === "applied") return `Applied${/: ([^:]+)$/.test(e.text) ? ` (${e.text.match(/: ([^:]+)$/)?.[1]})` : ""}`;
  if (e.kind === "stage-verified") {
    const t = e.text.match(/\((\d+)\s*s\)/);
    return `All checks held${t ? ` (${t[1]} s)` : ""}`;
  }
  return e.text || e.kind;
}

// a change read in full: what it does, its impact, how it is checked and undone, and how its run went
function Plan({ c, d, reading, failed, now }: { c: ChangeRecord; d: ChangeDetail | null; reading: boolean; failed: boolean; now: number }) {
  const lines = c.intent
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const ask = readAsk(c.intent);
  const imp = d?.impact ?? null;
  const exp = d?.expiresAt ?? c.expiresAt;
  const closed = !!exp && Date.parse(exp) < now;
  return (
    <>
      {(c.status === "awaiting-approval" || c.status === "expired") && exp && (
        <div className={`t-banner${closed ? " t-banner--warn" : ""}`}>
          <Icon.clock size={17} />
          {closed ? (
            <span>
              {c.lapsed === "run"
                ? `Its plan held until ${stampZ(exp)}, ${ago(exp, now)}, and its executor never took it, so it does not run.`
                : `Its approval window closed ${ago(exp, now)}, on ${stampZ(exp)}, with nobody approving it, so it does not run.`}{" "}
              To make this change now, ask for it again on <Link href="/agents/intent">Intent</Link>: it is then planned against the network as it is now.
            </span>
          ) : (
            <span>It waits for an admin until {stampZ(exp)}; after that it does not run.</span>
          )}
        </div>
      )}
      <Section title="The change">
        {ask.params.length > 0 ? (
          <div className="t-chg-diffs">
            {ask.params.map((p) => {
              const df = diffOf(p);
              return df ? (
                <div key={p} className="t-chg-diff">
                  <span className="t-chg-diff__field t-mono">{df.field}</span>
                  <span className="t-chg-diff__vals t-mono">
                    <span className="t-chg-diff__from">{df.from}</span>
                    <Icon.chevronRight size={14} />
                    <b className="t-chg-diff__to">{df.to}</b>
                  </span>
                </div>
              ) : (
                <div key={p} className="t-chg-param t-mono">{p}</div>
              );
            })}
          </div>
        ) : (
          <p className="t-chg-plain">{ask.first || lines[0]}</p>
        )}
        {ask.kept.length > 0 && (
          <div className="t-chg-kept">
            <span>Unchanged</span> <span className="t-mono">{ask.kept.join("; ")}</span>
          </div>
        )}
        {ask.other.map((l) => (
          <p key={l} className="t-chg-plain">{l}</p>
        ))}
        {ask.words && (
          <blockquote className="t-chg-quote">
            <span>Request as entered</span>
            {ask.words}
          </blockquote>
        )}
      </Section>
      {reading && <span className="t-muted">Reading its plan from TOSSI Agents…</span>}
      {failed && <div className="t-banner t-banner--down">Its plan could not be read.</div>}
      <Section title="Impact on the service">
        <Kv
          rows={[
            ["Interruption", interruption(c, d)],
            ...(imp?.ues.length ? ([["UEs affected", imp.ues.join(", ")]] as [string, string][]) : []),
            ...(imp?.dependents.length ? ([["Also affects", imp.dependents.join(", ")]] as [string, string][]) : []),
            ...(imp?.disturbed.length
              ? ([["Checks paused", `${and(imp.disturbed)} (expected to fail while it runs)`]] as [string, string][])
              : []),
          ]}
        />
        {imp?.notes.map((n) => (
          <div key={n} className="t-muted" style={{ fontSize: 15.5 }}>
            {n}
          </div>
        ))}
      </Section>
      {d && d.changes.length > 0 && (
        <Section title="What it changes">
          <div style={{ display: "grid", gap: 8 }}>
            {d.changes.map((x, k) => (
              <div key={k} className="t-box" style={{ padding: "8px 12px", display: "grid", gap: 4 }}>
                <span className="t-mono" style={{ fontSize: 14.5, overflowWrap: "anywhere" }}>
                  {x.what}
                </span>
                {x.stage && d.stages.length > 1 && <span className="t-muted" style={{ fontSize: 14.5 }}>Stage {x.stage}</span>}
                {x.why && x.why.trim() !== (ask.first || "").trim() && !x.stage && (
                  <span className="t-muted" style={{ fontSize: 14.5 }}>{x.why}</span>
                )}
              </div>
            ))}
          </div>
        </Section>
      )}
      {d && (d.preconditions.length > 0 || d.stages.some((s) => s.verify.length > 0)) && (
        <Section title="How it is checked">
          {d.preconditions.length > 0 && (
            <>
              <div className="t-chg-sub">Before applying</div>
              <ul className="t-chg-list t-chg-checks">
                {d.preconditions.map((p, k) => (
                  <li key={k}>
                    <CheckMark healthy={p.met} />
                    <span>
                      {p.text}
                      {p.note && <span className="t-chg-note">{p.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.stages.map(
            (s, k) =>
              s.verify.length > 0 && (
                <div key={k}>
                  <div className="t-chg-sub">
                    {d.stages.length > 1 ? `Stage ${k + 1}: ` : ""}After applying: kept only if all hold{s.canary ? " (on a canary first)" : ""}, else rolled back
                  </div>
                  <ul className="t-chg-list">
                    {s.verify.map((v) => (
                      <li key={v}>{v}</li>
                    ))}
                  </ul>
                </div>
              ),
          )}
        </Section>
      )}
      {d?.snapshot && (
        <Section title="Rollback point">
          <div style={{ fontSize: 15.5 }}>
            Kept before applying: <span className="t-mono">{d.snapshot}</span>
          </div>
        </Section>
      )}
      {d && d.run.length > 0 && (
        <Section title="Steps" meta={`times in ${zoneOf()}`}>
          <ol className="t-chg-run">
            {d.run.map((e, k) => (
              <li key={k}>
                <span className="t-num t-faint" title={stampZ(e.at)}>
                  {clock(e.at)}
                </span>
                <span>{runWords(e)}</span>
              </li>
            ))}
          </ol>
          {d.runError && <div className="t-banner t-banner--down">{d.runError}</div>}
        </Section>
      )}
      <Section title="Approval">
        <div style={{ fontSize: 15.5, lineHeight: 1.55 }}>
          {d?.approvedBy
            ? `Approved by ${d.approvedBy}.`
            : c.status === "awaiting-approval"
              ? "Not approved yet."
              : c.lapsed === "run"
                ? "Approved, but its executor never took it before its window closed, so nothing of it was applied."
                : !["planned", "running", "paused", "done", "rolled-back"].includes(c.status)
                  ? `Not applied: ${lowerFirst(CHANGE_MEANS[c.status])}`
                  : c.risk === "low"
                    ? "Approved when confirmed on Intent (no interruption)."
                    : "Approved (the agents record no approver's name)."}
          {d?.refusal && <div className="t-banner t-banner--down" style={{ marginTop: 8 }}>Refused: {d.refusal}</div>}
        </div>
      </Section>
      {c.outcome && (
        <Section title="Outcome">
          <div style={{ fontSize: 15.5, lineHeight: 1.6 }}>
            {c.replacedBy ? (
              <>
                Replaced by <Link href={`/agents/changes?id=${encodeURIComponent(c.replacedBy)}`} className="t-mono">{c.replacedBy}</Link>.
              </>
            ) : (
              c.outcome
            )}
          </div>
        </Section>
      )}
    </>
  );
}

// The agents' requests for an admin: a repair that needs one first (provisioning a SIM, for example). Listed here so
// none expires unseen; the NMS cannot answer them yet (the agents API gives it no way to).
// what an admin gives with a request: a SIM's IMSI, K and OPc (K and OPc are on the SIM vendor's card data). They go
// to the agent with Approve and are kept nowhere: not in this page's data, not in the browser
const FIELDS: Record<string, { label: string; ok: RegExp; hint: string }> = {
  imsi: { label: "IMSI", ok: /^\d{5,15}$/, hint: "5 to 15 digits" },
  key: { label: "K", ok: /^[0-9a-fA-F]{32}$/, hint: "32 hex characters" },
  opc: { label: "OPc", ok: /^[0-9a-fA-F]{32}$/, hint: "32 hex characters" },
};

/** One request waiting for an admin: what it asks, then Approve (with what it needs) or Decline */
function Ask({ r, windowMin, now, isAdmin, onDone }: { r: ApprovalRequest; windowMin: number | null; now: number; isAdmin: boolean; onDone: (text: string) => void }) {
  const needs = (r.needs ?? []).filter((n) => FIELDS[n]);
  const [vals, setVals] = useState<Record<string, string>>(() => (r.args?.imsi ? { imsi: String(r.args.imsi) } : {}) as Record<string, string>);
  const [busy, setBusy] = useState(false);
  const missing = needs.filter((n) => !FIELDS[n].ok.test((vals[n] ?? "").trim()));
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
              <span>{FIELDS[n].label}</span>
              <input
                className="t-input t-mono"
                value={vals[n] ?? ""}
                placeholder={FIELDS[n].hint}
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
          title={!isAdmin ? "Only admins can decide requests" : missing.length ? `Fill in ${missing.map((n) => FIELDS[n].label).join(", ")}` : undefined}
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

function Requests({ list, windowMin, now, isAdmin, onDone }: { list: ApprovalRequest[]; windowMin: number | null; now: number; isAdmin: boolean; onDone: (text: string) => void }) {
  const waiting = list.filter((r) => !r.decision);
  const decided = list.filter((r) => r.decision).sort((a, b) => (b.decidedAt ?? b.at).localeCompare(a.decidedAt ?? a.at));
  const word = (d?: string) => (d === "expired" ? "Expired, nobody decided" : d === "approved" ? "Approved" : d === "declined" || d === "refused" ? "Declined" : d ? d[0].toUpperCase() + d.slice(1) : "");
  return (
    <section id="approvals" className="t-core-sec" aria-labelledby="chg-req-h" style={{ scrollMarginTop: 80 }}>
      <div className="t-core-sec__head">
        <h2 id="chg-req-h">Agents&apos; requests for an admin</h2>
        <p>{`${waiting.length} waiting, ${decided.length} decided. Some repairs, like adding a SIM, ask an admin first. ${windowMin ? `Undecided after ${windowMin} min, they expire.` : "Undecided in time, they expire."}`}</p>
      </div>
      <div className="t-chg-req">
          {waiting.map((r) => (
            <Ask key={r.id} r={r} windowMin={windowMin} now={now} isAdmin={isAdmin} onDone={onDone} />
          ))}
          {decided.length > 0 ? (
            <div className="t-alm-scroll">
            <table className="t-alm-table t-chg-table">
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Agent</th>
                  <th scope="col">Decision</th>
                  <th scope="col">{`Decided (${zoneOf()})`}</th>
                </tr>
              </thead>
              <tbody>
                {decided.slice(0, 20).map((r) => (
                  <tr key={r.id}>
                    <td style={{ overflowWrap: "anywhere" }}>
                      {r.request.replace(/^./, (x) => x.toUpperCase())}
                      {r.action && <div className="t-cell-sub t-mono">{r.action}</div>}
                    </td>
                    <td className="t-chg-table__muted">{r.agent}</td>
                    <td>
                      <State tone={r.decision === "approved" ? "ok" : r.decision === "expired" ? "warn" : "idle"}>{word(r.decision)}</State>
                      {(r.reason || r.by) && <div className="t-cell-sub">{[r.reason, r.by && r.by !== "system" ? `by ${r.by}` : ""].filter(Boolean).join(", ").replace(/^./, (x) => x.toUpperCase())}</div>}
                    </td>
                    <td className="t-num t-chg-table__muted">{stamp(r.decidedAt ?? r.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          ) : (
            waiting.length === 0 && <p className="t-smo-quiet">No request yet.</p>
          )}
      </div>
    </section>
  );
}

/** Changes | History | Learned fixes, kept in the address as ?view=history / ?view=learned. History is the journal
 *  (every action the agents ran); Learned fixes are the fixes they verified and reuse */
type View = "changes" | "history" | "learned";
function useView(): [View, (v: View) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const p = params.get("view");
  const view: View = p === "history" || p === "learned" ? p : "changes";
  const set = (v: View) => {
    const q = new URLSearchParams(params.toString());
    if (v === "changes") q.delete("view");
    else q.set("view", v);
    const t = q.toString();
    router.replace(t ? `/agents/changes?${t}` : "/agents/changes", { scroll: false });
  };
  return [view, set];
}

function ViewTabs({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return (
    <div className="t-ran-tabswitch">
      <Seg<View>
        options={[
          { value: "changes", label: "Changes" },
          { value: "history", label: "History" },
          { value: "learned", label: "Learned fixes" },
        ]}
        value={view}
        onChange={onChange}
      />
    </div>
  );
}

function ChangesInner({ tabs }: { tabs: ReactNode }) {
  const q = useAgents();
  const { data } = q;
  const { user } = useAuth();
  const { site } = useSite();
  const params = useSearchParams();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // "… ago" times stay true while the data does not change (an unchanged poll does not re-render)
  const now = useNow(5000);
  const qc = useQueryClient();
  const openId = params.get("id") ?? "";
  // the change in full (plan, impact, run), read whenever one is open: approving it blind is not an option. It is read
  // again every 3 s while the list has it planned or running, and until its run has ended, so its run log, its rollback
  // point and how it ended show as they happen. Right after an approval its record has no run yet (its executor has not
  // taken it), and a run starts "received": neither stops the reading.
  const listed = data?.changes.find((c) => c.id === openId)?.status;
  // (a record not read yet keeps its failure while it is asked again: never "Reading its plan" again in between)
  const rec = standing(
    ["agents", "change-record", openId],
    useQuery({
      queryKey: ["agents", "change-record", openId],
      queryFn: () => agentsGet(`change-records/${encodeURIComponent(openId)}`),
      enabled: !!openId,
      retry: false,
      refetchInterval: (qq) => {
        const r = qq.state.data?.record ?? qq.state.data;
        const tx = r?.txn ?? (Array.isArray(r?.transactions) && r.transactions.length ? r.transactions[r.transactions.length - 1] : null);
        const st = String(tx?.state ?? "");
        return listed === "planned" || listed === "running" || (!!st && !RUN_ENDED.includes(st)) ? 3000 : false;
      },
    }),
  );
  // /changes#approvals (the top bar, the Agents page): the requests are drawn only once the agents answer, after the
  // browser looked for them, so the page scrolls there itself when they appear
  const hasData = !!data;
  useEffect(() => {
    if (hasData && window.location.hash === "#approvals") document.getElementById("approvals")?.scrollIntoView();
  }, [hasData]);
  if (!data)
    return (
      <>
        <PageHead title="Changes" sub={SUB} />
        {tabs}
        {q.isPending ? <AgentsReading bar="rose" /> : <AgentsOffline what="changes" bar="rose" />}
      </>
    );

  const isAdmin = user?.role === 1;
  const notAdmin = isAdmin ? undefined : "Only admins can act on changes";
  const here = data.changes.filter((c) => onSite(c.target, site));
  const elsewhere = site === ALL_SITES ? [] : data.changes.filter((c) => !onSite(c.target, site));
  const shown = here.filter((c) => (filter === "all" ? true : filter === "active" ? ACTIVE.includes(c.status) : !ACTIVE.includes(c.status)));
  const open = data.changes.find((c) => c.id === openId) ?? null;
  const detail = rec.data ? changeDetail(rec.data) : null;
  // its executor has taken it: its record has a run that has not ended, though the list (read less often, and behind
  // the run) may still have it waiting, planned or expired. It is then a running change: Stop and roll back, not Cancel.
  // A run its executor paused part-way waits for an admin (Resume, or Cancel and roll back), whatever the list says yet.
  const runPaused = !!open && detail?.runState === "paused" && (ACTIVE.includes(open.status) || open.status === "expired");
  const inRun = !!open && !!detail?.runState && !RUN_ENDED.includes(detail.runState) && !runPaused && (ACTIVE.includes(open.status) || open.status === "expired");
  const seen: ChangeRecord | null =
    open && runPaused && open.status !== "paused"
      ? { ...open, status: "paused", lapsed: undefined }
      : open && inRun && open.status !== "running"
        ? { ...open, status: "running", lapsed: undefined }
        : open;
  const paused = seen?.status === "paused";
  // why it paused, in the executor's words ("precondition no longer holds: amf-sctp")
  const pauseWhy = (detail?.run ?? []).filter((e) => e.to === "paused" && e.text).pop()?.text ?? "";
  type Q = { id: string; text?: string; question?: string; options?: string[] };
  const questions: Q[] = (((rec.data?.record ?? rec.data)?.plan ?? {}).questions ?? []) as Q[];
  const answerOf = (q: Q) => answers[q.id] ?? (/^accept-/.test(q.id) ? "accept" : "");
  // the Change Engine's decision on this change: its own answer, then the list again
  const decide = async (op: string, body: Record<string, unknown>, label: string) => {
    if (!open) return;
    setBusy(op);
    const r = await agentsPost(`change-records/${encodeURIComponent(open.id)}/${op}`, body);
    setBusy("");
    setToast(r.ok === false ? `${label}: ${r.error || "refused"}` : `${label}: ${String(r.answer || r.note || "sent").slice(0, 200)}`);
    qc.invalidateQueries({ queryKey: ["agents"] });
  };
  const may = !!open && (detail?.impact ? detail.impact.interrupts !== false : open.risk !== "low");
  // Accept or Approve and run acts on what the plan says (its impact, what it changes), so it waits until the plan is
  // read, and every question has an answer that accepts it: "cancel" there is no way to run it
  const saidCancel = questions.some((x) => answerOf(x) === "cancel");
  // past its window it does not run (the list may still say it waits or is planned): only Cancel is left, to clear it
  const closesAt = detail?.expiresAt ?? open?.expiresAt;
  const lapsed =
    !!open &&
    !inRun &&
    !paused &&
    (open.status === "expired" || ((open.status === "awaiting-approval" || open.status === "planned") && !detail?.runState && !!closesAt && Date.parse(closesAt) < now));
  // the risks Accept and run accepts, in the agents' words, said again in its confirm (the interruption is said already)
  const accepted =
    open?.needs === "answer"
      ? questions.filter((x) => x.id !== "accept-disruption" && answerOf(x) === "accept").map((x) => (x.text || x.question || x.id).replace(/\s*Accept (?:the risk|it)\?\s*$/i, "").trim())
      : [];
  // with TOSSI Agents not answering, the list and the plan are their last answer (its window may have closed since, or
  // another admin decided it), and a decision sent now reaches them late or never: nothing runs from here until they answer
  const down = q.status !== "success";
  const unheard = down ? " TOSSI Agents are not answering this NMS now: this reaches them only once they answer again." : "";
  const holdRun = !open
    ? ""
    : down
      ? "TOSSI Agents are not answering this NMS: run it once they answer again"
      : !detail
      ? rec.isError
        ? "Its plan could not be read, so it cannot be run from here"
        : "Reading its plan…"
      : open.needs === "answer" && questions.some((x) => !answerOf(x))
        ? "Answer every question first"
        : saidCancel
          ? "Answer was Cancel: use Cancel change to discard it"
          : "";
  // the agent that applies it: while it does not report it takes nothing, so the change does not run now but once it is
  // back, if that is before the change's window closes
  const execAgent = open?.executor ? agentByName(data.agents, open.executor) : undefined;
  // nor does a run it holds move, and Stop, Resume or Cancel reach it only once it is back
  const execQuiet = execAgent?.state === "unreachable";
  const lastRep = execAgent?.lastSeen ? ` (last report ${ago(execAgent.lastSeen, now)})` : "";
  const runs = !open
    ? ""
    : execAgent?.state === "unreachable"
      ? `It is applied by the ${open.executor}, which is not reporting${execAgent.lastSeen ? ` (last report ${ago(execAgent.lastSeen, now)})` : ""}: it does not run now, but once that agent is back${
          closesAt ? `, if that is before ${stampZ(closesAt)}, when its window closes` : ""
        }. If its checks fail, it is rolled back.`
      : `It runs on ${open.target} right away${open.executor ? `, applied by the ${open.executor}` : ""}; if its checks fail, it is rolled back.`;
  // the summary: what is active, what waits for an admin, what ran out of time
  const active = here.filter((c) => ACTIVE.includes(c.status));
  const waitingChg = here.filter((c) => c.status === "awaiting-approval").length;
  const expiredChg = here.filter((c) => c.status === "expired").length;
  const asks = (data.approvals ?? []).filter((r) => !r.decision).length;
  const newest = here.map((c) => c.at).sort().slice(-1)[0];
  const chgTitle = active.length ? `${active.length} active ${active.length === 1 ? "change" : "changes"}${waitingChg ? `, ${waitingChg} waiting for approval` : ""}` : "No change is active";
  const chgLine = `${here.length ? `${here.length} on record${newest ? `, the newest asked ${ago(newest, now)}` : ""}.` : "None on record."} A change is checked, applied, and rolled back if its checks fail.`;
  const chgTallies: Tally[] = [
    { k: "active", label: "Active", n: active.length, means: "Waiting, planned or running" },
    { k: "wait", label: "Waiting for approval", n: waitingChg, tone: waitingChg ? "warn" : undefined, means: "An admin decides" },
    { k: "finished", label: "Finished", n: here.length - active.length, means: "Done, rolled back or ended" },
    { k: "expired", label: "Expired", n: expiredChg, tone: expiredChg ? "warn" : undefined, means: "Not approved in time" },
    { k: "asks", label: "Requests for an admin", n: asks, tone: asks ? "warn" : undefined, href: "#approvals", means: asks ? "Waiting" : "None waiting" },
  ];
  const cancelBox = open && (
    <ConfirmAction
      className="t-btn"
      label="Cancel change"
      danger={false}
      disabled={!isAdmin || !!busy}
      title={notAdmin}
      question={`Cancel ${open.id}?`}
      detail={`Nothing of it runs. To do it later, ask for it again on Intent.${unheard}`}
      yes="Yes, cancel it"
      onConfirm={() => decide("cancel", {}, "Cancel")}
    />
  );

  return (
    <>
      <PageHead
        title="Changes"
        sub={SUB}
        actions={
          <button className="t-btn t-btn--primary" onClick={() => router.push("/agents/intent")}>
            <Icon.plus size={16} /> New change
          </button>
        }
      />
      {tabs}
      <MlStale q={q} what="changes" />
      {q.status === "success" && (
        <PartBanner
          u={data.changesUnread}
          what="change list"
          last="Showing its last answer."
          none="No change can be shown until it answers."
        />
      )}
      <Summary
        id="chg-head"
        title={chgTitle}
        lines={[chgLine]}
        source={q.status !== "success" ? "TOSSI Agents are not answering. These are their last answers." : undefined}
        tallies={chgTallies}
        value={filter === "all" ? "" : filter}
        onPick={(k) => {
          // waiting changes are active ones, expired ones finished; the requests are their own section below
          if (k === "asks") return document.getElementById("approvals")?.scrollIntoView({ behavior: "smooth" });
          const f: Filter = k === "active" || k === "wait" ? "active" : "finished";
          setFilter(filter === f ? "all" : f);
        }}
        label="Show these changes"
      />
      <section className="t-core-sec t-chg-sec-list" aria-labelledby="chg-list-h">
        <div className="t-core-sec__head">
          <h2 id="chg-list-h">{filter === "active" ? "Active changes" : filter === "finished" ? "Finished changes" : "Changes"}</h2>
          <p>{`${shown.length} ${shown.length === 1 ? "change" : "changes"}, the newest first. Select one for its plan, its impact and its run.`}</p>
          <span className="t-inc-sec__seg">
            <Seg<Filter>
              label="Show"
              options={[
                { value: "active", label: "Active" },
                { value: "finished", label: "Finished" },
                { value: "all", label: "All" },
              ]}
              value={filter}
              onChange={setFilter}
              counts={{
                active: here.filter((c) => ACTIVE.includes(c.status)).length,
                finished: here.filter((c) => !ACTIVE.includes(c.status)).length,
                all: here.length,
              }}
            />
          </span>
        </div>
        {shown.length === 0 ? (
          <Empty
            icon="changes"
            title={data.changesUnread && !data.changesUnread.since ? "Change list not read" : "No changes"}
            action={
              <Link className="t-btn" href="/agents/intent">
                Ask on Intent
              </Link>
            }
          >
            {data.changesUnread && !data.changesUnread.since
              ? "The change list could not be read. "
              : here.length === 0 && elsewhere.length > 0
                ? `None on ${site}: the ${elsewhere.length === 1 ? "change" : `${elsewhere.length} changes`} on other servers ${elsewhere.length === 1 ? "shows" : "show"} with All sites selected in the top bar. `
                : ""}
            Ask for one on the Intent page.
          </Empty>
        ) : (
          <div className="t-alm-scroll">
          <table className="t-alm-table t-chg-table">
            <thead>
              <tr>
                <th scope="col">Change</th>
                <th scope="col">Where</th>
                <th scope="col">Impact</th>
                <th scope="col">State</th>
                <th scope="col">{`Requested (${zoneOf()})`}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const ps = c.intent.split("\n").filter(isParam).map(param);
                return (
                  <tr key={c.id} className="t-alm-row" onClick={() => router.push(`/agents/changes?id=${encodeURIComponent(c.id)}`)}>
                    <td style={{ maxWidth: 440 }}>
                      <Link className="t-cell-title t-chg-link" href={`/agents/changes?id=${encodeURIComponent(c.id)}`} onClick={(e) => e.stopPropagation()}>
                        {c.title}
                      </Link>
                      <div className="t-cell-sub">
                        <span className="t-mono">{c.id}</span>
                        {ps.length > 0 && (
                          <>
                            {", "}
                            <span className="t-mono">{ps.join(", ")}</span>
                          </>
                        )}
                        {`, asked by ${c.requestedBy}`}
                      </div>
                    </td>
                    <td className="t-muted t-mono">{c.target}</td>
                    <td>
                      <ImpactPill c={c} />
                    </td>
                    <td>
                      <ChangePill status={c.status} />
                    </td>
                    <td className="t-num t-chg-table__muted">
                      {stamp(c.at)}
                      <div className="t-cell-sub">{ago(c.at, now)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
        <div className="t-chg-key">
          {(Object.keys(CHANGE_MEANS) as ChangeStatus[])
            .filter((s) => here.some((c) => c.status === s))
            .map((s) => (
              <span key={s}>
                <ChangePill status={s} /> {CHANGE_MEANS[s]}
              </span>
            ))}
        </div>
      </section>

      <div className="t-smo-page">
        <Requests
          list={data.approvals ?? []}
          windowMin={data.policy?.windowMin ?? null}
          now={now}
          isAdmin={isAdmin}
          onDone={(text) => {
            setToast(text);
            qc.invalidateQueries({ queryKey: ["agents"] });
          }}
        />
      </div>

      <Drawer
        open={!!open}
        onClose={() => router.push("/agents/changes")}
        title={open?.title}
        head={
          open && (
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <ChangePill status={seen?.status ?? open.status} />
              <ImpactPill c={open} />
              <span className="t-tag t-mono">{open.id}</span>
              <span className="t-faint" style={{ fontSize: 14.5 }}>
                {`${open.target}, asked by ${open.requestedBy} on ${stampZ(open.at)}`}
              </span>
            </div>
          )
        }
        foot={
          open && lapsed ? (
            cancelBox
          ) : open && !inRun && !paused && (open.needs === "answer" || open.needs === "approve") ? (
            <>
              {cancelBox}
              <ConfirmAction
                className="t-btn t-btn--primary"
                icon={<Icon.play size={15} />}
                label={open.needs === "answer" ? "Accept and run" : "Approve and run"}
                danger={may}
                disabled={!isAdmin || !!busy || !!holdRun}
                title={notAdmin ?? (holdRun || undefined)}
                question={execAgent?.state === "unreachable" ? `Run ${open.id} once its executor is back?` : `Run ${open.id} now?`}
                detail={`${interruption(open, detail)} ${runs}${accepted.length ? ` Accepted: ${accepted.join(" ")}` : ""}`}
                yes={may ? "Yes, run it and accept the interruption" : "Yes, run it"}
                onConfirm={() =>
                  open.needs === "answer"
                    ? decide("answer", { answers: Object.fromEntries(questions.map((x) => [x.id, answerOf(x)])), run: true }, "Accept and run")
                    : decide("approve", {}, "Approve and run")
                }
              />
            </>
          ) : open && paused ? (
            <>
              <ConfirmAction
                className="t-btn"
                label="Cancel and roll back"
                disabled={!isAdmin || !!busy}
                title={notAdmin}
                question={execQuiet ? `Cancel ${open.id} and roll it back once its executor is back?` : `Cancel ${open.id} and roll it back?`}
                detail={
                  execQuiet
                    ? `The ${open.executor} is not reporting${lastRep}: it rolls back once it is back.`
                    : `Undoes what it applied, back to its rollback point.${unheard}`
                }
                yes="Yes, cancel and roll back"
                onConfirm={() => decide("cancel", {}, "Cancel")}
              />
              <ConfirmAction
                className="t-btn t-btn--primary"
                icon={<Icon.play size={15} />}
                label="Resume"
                danger={may}
                disabled={!isAdmin || !!busy || down}
                title={notAdmin ?? (down ? "TOSSI Agents are not answering this NMS: resume it once they answer again" : undefined)}
                question={execQuiet ? `Resume ${open.id} once its executor is back?` : `Resume ${open.id}?`}
                detail={`${
                  execQuiet ? `It goes on from where it stopped once the ${open.executor} is back: that agent is not reporting${lastRep}.` : "It goes on from where it stopped."
                } ${interruption(open, detail)}`}
                yes="Yes, resume it"
                onConfirm={() => decide("resume", {}, "Resume")}
              />
            </>
          ) : open && open.status === "planned" && !inRun ? (
            // approved, and its executor has not taken it yet: it can still be dropped before it runs
            cancelBox
          ) : open && (open.status === "running" || inRun) ? (
            <ConfirmAction
              className="t-btn t-btn--danger"
              icon={<Icon.undo size={16} />}
              label="Stop and roll back"
              disabled={!isAdmin || !!busy}
              title={notAdmin}
              question={execQuiet ? `Stop ${open.id} and roll it back once its executor is back?` : `Stop ${open.id} and roll it back?`}
              detail={
                execQuiet
                  ? `The ${open.executor} is not reporting${lastRep}: it stops and rolls back once it is back.`
                  : `Stops now and undoes what it applied.${unheard}`
              }
              yes="Yes, stop and roll back"
              onConfirm={() => decide("cancel", {}, "Stop and roll back")}
            />
          ) : undefined
        }
      >
        {open && (
          <>
            {busy && (
              <div className="t-banner" role="status">
                <Icon.spinner size={17} className="t-spin" />
                <span>Sent. Waiting for TOSSI Agents to answer.</span>
              </div>
            )}
            {down && (ACTIVE.includes(open.status) || open.status === "expired") && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  TOSSI Agents not answering{q.dataUpdatedAt ? ` (last ${ago(new Date(q.dataUpdatedAt).toISOString(), now)})` : ""}: shown as last listed. Actions wait until they answer.
                </span>
              </div>
            )}
            {!isAdmin && (paused || inRun || ACTIVE.includes(open.status) || open.status === "expired") && (
              <div className="t-banner">
                <Icon.info size={17} />
                <span>
                  Only an admin can{" "}
                  {paused
                    ? "resume or cancel"
                    : inRun
                      ? "stop and roll back"
                      : !lapsed && (open.needs === "answer" || open.needs === "approve")
                        ? "approve or cancel"
                        : "cancel"}{" "}
                  a change. All change details are available on this page.
                </span>
              </div>
            )}
            {paused && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  Paused part-way{pauseWhy ? `: ${pauseWhy}` : ""}. Resume it, or cancel and roll back.
                </span>
              </div>
            )}
            {(paused || seen?.status === "running") && execQuiet && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  The {open.executor}, which applies it, has not reported for {execAgent?.lastSeen ? ago(execAgent.lastSeen, now).replace(/ ago$/, "") : "a while"}: its run log
                  below stops where that agent last reported, and {paused ? "Resume or Cancel and roll back reaches" : "Stop and roll back reaches"} it only once it is
                  back. See its server on <Link href="/system/servers">Servers</Link>.
                </span>
              </div>
            )}
            {open.needs === "answer" && !lapsed && !inRun && !paused && (
              <div className="t-box" style={{ padding: "12px 14px", display: "grid", gap: 12 }}>
                <div className="t-section-title" style={{ margin: 0 }}>
                  The agents ask before running it
                </div>
                {rec.isLoading && <span className="t-muted">Reading the plan…</span>}
                {questions.map((x) => (
                  <div key={x.id} style={{ display: "grid", gap: 6 }}>
                    <span style={{ fontSize: 15.5 }}>{x.text || x.question || x.id}</span>
                    {x.options && x.options.length > 0 ? (
                      <span className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        {x.options.map((o) => (
                          <button key={o} type="button" className={`t-chipbtn${answerOf(x) === o ? " is-on" : ""}`} aria-pressed={answerOf(x) === o} disabled={!isAdmin} onClick={() => setAnswers({ ...answers, [x.id]: o })}>
                            {o}
                          </button>
                        ))}
                      </span>
                    ) : /^accept-/.test(x.id) ? (
                      <span className="t-faint" style={{ fontSize: 14.5 }}>Accept and run answers: accept.</span>
                    ) : (
                      <input className="t-input" aria-label={x.text || x.question || x.id} value={answers[x.id] ?? ""} disabled={!isAdmin} onChange={(e) => setAnswers({ ...answers, [x.id]: e.target.value })} />
                    )}
                  </div>
                ))}
                {saidCancel && (
                  <span className="t-faint" style={{ fontSize: 14.5 }}>
                    Answer was Cancel, so Accept and run is disabled. To discard the change, use Cancel change.
                  </span>
                )}
              </div>
            )}
            {open.status === "planned" && !lapsed && !inRun && !paused && (
              <div className="t-muted" style={{ fontSize: 15.5, lineHeight: 1.55 }}>
                Planned, with nothing left to approve: it runs when the {open.executor ?? "executor"} takes it. Asked for {ago(open.at, now)}, it has not
                been taken yet.
                {open.executor && agentByName(data.agents, open.executor)?.state === "unreachable" ? " That agent is not reporting, so it may not run until it is back." : ""}
              </div>
            )}
            <Plan c={seen ?? open} d={detail} reading={rec.isLoading} failed={rec.isError} now={now} />
          </>
        )}
      </Drawer>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

function ChangesOrHistory() {
  const [view, setView] = useView();
  const tabs = <ViewTabs view={view} onChange={setView} />;
  const head = <><PageHead title="Changes" sub={SUB} />{tabs}</>;
  if (view === "history") return <JournalView head={head} />;
  if (view === "learned") return <LearnedView head={head} />;
  return <ChangesInner tabs={tabs} />;
}

export default function ChangesPage() {
  return (
    <Suspense fallback={null}>
      <ChangesOrHistory />
    </Suspense>
  );
}
