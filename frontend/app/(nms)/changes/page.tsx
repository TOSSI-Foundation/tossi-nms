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
import { AgentsReading, CHANGE_MEANS, ChangePill, CheckMark, PartBanner, agentByName, lastKnownTitle } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { JournalView } from "@/components/tossi/JournalView";
import { MlStale, Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ConBars, ConShare, Console, buckets, type ConCounter } from "@/components/tossi/console/Console";

type Filter = "active" | "finished" | "all";
const ACTIVE: ChangeStatus[] = ["awaiting-approval", "paused", "planned", "running"];
const DAY = 86400e3;

const SUB = "Planned changes: checked, applied, rolled back if needed.";

// the request's exact parameter changes ("- ocudu-cu: cu_cp.amf.addrs: 10.10.1.115 -> 10.10.1.111")
const isParam = (l: string) => /^\s*-\s/.test(l);
const param = (l: string) => l.replace(/^\s*-\s*/, "").replace(/\s*->\s*/g, " → ");
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// what the list knows before the plan is read: the change's policy
function ImpactPill({ c }: { c: ChangeRecord }) {
  const may = c.risk !== "low";
  return (
    <span className="t-sevtag" title={c.disruption}>
      <Pill tone={may ? "warn" : "ok"} dot={false}>
        {may ? "May interrupt service" : "No interruption expected"}
      </Pill>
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

// the changes at a glance: what runs now, what waits for an admin, how the finished ones ended, and the agents'
// requests nobody answered
function ChangesConsole({
  here,
  others,
  site,
  requests,
  live: answering,
  unread,
}: {
  here: ChangeRecord[];
  others: ChangeRecord[];
  site?: string;
  requests: ApprovalRequest[];
  live: boolean;
  /** TOSSI Agents answered without their change list: `here` is its last answer, or none */
  unread?: PartUnread;
}) {
  const now = Date.now();
  // the change list's last answer is last known; one that never came is not known at all (no count, not 0)
  const live = answering && !unread;
  const known = !unread || !!unread.since;
  // with a server picked in the top bar, what the other servers hold, which the sidebar and the Overview count
  const othersWaiting = others.filter((c) => c.status === "awaiting-approval" || c.status === "paused").length;
  const scope =
    site && others.length
      ? `Showing ${site} only, as picked in the top bar: ${others.length} more ${others.length === 1 ? "change" : "changes"} on other servers${
          othersWaiting ? `, ${othersWaiting} waiting for an admin` : ""
        }.`
      : undefined;
  const n = (s: ChangeStatus) => here.filter((c) => c.status === s).length;
  const running = n("running");
  const waiting = n("awaiting-approval");
  // stopped part-way by their executor: each waits for an admin to resume it, or to cancel it and roll it back
  const paused = n("paused");
  const planned = n("planned");
  const done = n("done");
  const back = n("rolled-back");
  // their window closed before they ran (nobody approved them, or their executor never took them): they do not run
  const expired = n("expired");
  const lapsedApproval = here.filter((c) => c.status === "expired" && c.lapsed !== "run").length;
  // a change record has no finish time: this counts the last 24 hours' requests that are done
  const done24 = here.filter((c) => c.status === "done" && now - Date.parse(c.at) < DAY).length;
  const expired24 = requests.filter((r) => r.decision === "expired" && now - Date.parse(r.decidedAt ?? r.at) < DAY).length;
  const pending = requests.filter((r) => !r.decision).length;
  const latest = here
    .map((c) => c.at)
    .sort()
    .slice(-1)[0];
  const title = lastKnownTitle(
    here.length === 0
      ? site
        ? `No changes on ${site}`
        : "No changes yet"
      : paused
        ? `${paused} ${paused === 1 ? "change is" : "changes are"} paused part-way, waiting for an admin${running ? ` · ${running} running` : ""}${waiting ? ` · ${waiting} waiting for approval` : ""}`
        : running
          ? `${running} ${running === 1 ? "change" : "changes"} running${waiting ? ` · ${waiting} waiting for approval` : ""}`
          : waiting
            ? `${waiting} ${waiting === 1 ? "change waits" : "changes wait"} for approval`
            : planned
              ? `${planned} planned ${planned === 1 ? "change waits" : "changes wait"} to run`
              : `Nothing running${done24 ? `, ${done24} of the last 24 hours' ${done24 === 1 ? "request" : "requests"} done` : ""}`,
    live,
  );
  const counters: ConCounter[] = [
    { key: "run", label: "running", value: running, stale: !live },
    {
      key: "wait",
      label: "waiting for approval",
      value: waiting,
      tone: waiting ? "attn" : "none",
      stale: !live,
      title: lapsedApproval
        ? `Not counted: ${lapsedApproval} whose approval window closed with nobody approving, so ${lapsedApproval === 1 ? "it does" : "they do"} not run`
        : undefined,
    },
    ...(paused
      ? [
          {
            key: "paused",
            label: "paused, waiting for an admin",
            value: paused,
            tone: "attn" as const,
            stale: !live,
            title: "Stopped part-way by their executor: each waits for an admin to resume it, or to cancel it and roll back what it applied",
          },
        ]
      : []),
    { key: "plan", label: "planned", value: planned, stale: !live, title: "Approved, waiting for the agent that applies them" },
    { key: "done", label: "done", value: done, stale: !live, title: "Applied, and their checks held" },
    { key: "back", label: "rolled back", value: back, tone: back ? "warn" : "none", stale: !live, title: "Their checks failed after applying, so they were undone" },
    {
      key: "expired",
      label: "requests expired, 24 h",
      value: expired24,
      tone: expired24 ? "warn" : "none",
      stale: !answering,
      href: "#approvals",
      title: `Agents' requests for an admin that nobody decided in time, in the last 24 hours${pending ? `; ${pending} waiting now` : ""}`,
    },
  ];
  return (
    <Console
      label="Changes at a glance"
      title={known ? title : "TOSSI Agents' change list cannot be read"}
      sub={scope}
      side={!answering ? "TOSSI Agents not answering" : unread ? "Change list not read" : latest ? `Last request ${ago(latest)}` : undefined}
      counters={known ? counters : counters.map((c) => (c.key === "expired" ? c : { ...c, value: null }))}
    >
      <ConBars title="Requested, last 24 hours" a={buckets(here.map((c) => c.at))} aName="requested" />
      <ConShare
        title="By status"
        unit="changes"
        parts={[
          { key: "done", label: "done", value: done, tone: "ok" },
          { key: "run", label: "running", value: running, tone: "info" },
          { key: "plan", label: "planned", value: planned, tone: "teal" },
          { key: "wait", label: "waiting for approval", value: waiting, tone: "attn" },
          { key: "paused", label: "paused", value: paused, tone: "attn" },
          { key: "expired", label: "expired, never run", value: expired, tone: "warn" },
          { key: "back", label: "rolled back", value: back, tone: "warn" },
          { key: "stop", label: "refused, cancelled or replaced", value: n("refused") + n("cancelled") + n("replaced"), tone: "idle" },
        ]}
      />
      <ConShare
        title="By impact"
        unit="changes"
        parts={[
          { key: "may", label: "may interrupt service", value: here.filter((c) => c.risk !== "low").length, tone: "warn" },
          { key: "none", label: "no interruption expected", value: here.filter((c) => c.risk === "low").length, tone: "ok" },
        ]}
      />
    </Console>
  );
}

function Section({ title, meta, children }: { title: string; meta?: string; children: ReactNode }) {
  return (
    <div className="t-chg-sec">
      <div className="t-section-title">
        {title}
        {meta && <span className="t-faint"> · {meta}</span>}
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
  if (e.kind === "state") return [STATE_WORD[e.to ?? ""] ?? (e.to ? e.to : "State changed"), e.text.replace(/^checking:\s*/i, "")].filter(Boolean).join(": ");
  if (e.kind === "snapshot") return `Rollback point kept: ${e.text}`;
  if (e.kind === "applied") return `Applied: ${e.text}`;
  if (e.kind === "stage-verified") return `Checks held: ${e.text}`;
  return e.text || e.kind;
}

// a change read in full: what it does, its impact, how it is checked and undone, and how its run went
function Plan({ c, d, reading, failed, now }: { c: ChangeRecord; d: ChangeDetail | null; reading: boolean; failed: boolean; now: number }) {
  const lines = c.intent
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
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
              To make this change now, ask for it again on <Link href="/intent">Intent</Link>: it is then planned against the network as it is now.
            </span>
          ) : (
            <span>It waits for an admin until {stampZ(exp)}; after that it does not run.</span>
          )}
        </div>
      )}
      <Section title="Asked for">
        <div className="t-chg-ask">
          {lines.map((l, k) =>
            isParam(l) ? (
              <div key={k} className="t-chg-param t-mono">
                {param(l)}
              </div>
            ) : (
              <p key={k}>{l}</p>
            ),
          )}
        </div>
      </Section>
      {reading && <span className="t-muted">Reading its plan from TOSSI Agents…</span>}
      {failed && <div className="t-banner t-banner--down">Its plan could not be read from TOSSI Agents, so what it changes, its impact and its run are not shown.</div>}
      <Section title="Impact on the service">
        <Kv
          rows={[
            ["Interruption", interruption(c, d)],
            ...(imp?.ues.length ? ([["UEs affected", imp.ues.join(", ")]] as [string, string][]) : []),
            ...(imp?.dependents.length ? ([["Also affects", imp.dependents.join(", ")]] as [string, string][]) : []),
            ...(imp?.disturbed.length
              ? ([["Checks held back", `${and(imp.disturbed)}: expected to fail while it runs, so they raise no incident then`]] as [string, string][])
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
                {x.stage ? (
                  <span className="t-muted" style={{ fontSize: 14.5 }}>
                    Changed in stage {x.stage}, as part of this change{x.why ? `: ${x.why}` : "."}
                  </span>
                ) : (
                  x.why && <span className="t-muted" style={{ fontSize: 14.5 }}>{x.why}</span>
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
              <div className="t-chg-sub">Before it applies</div>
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
                    {d.stages.length > 1 ? `Stage ${k + 1}${s.changes.length ? `, ${and(s.changes)}` : ""}: ` : ""}it is kept only if all of these hold{s.canary ? " (on a canary first)" : ""}; otherwise
                    it is rolled back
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
        <Section title="Run log" meta={`times in ${zoneOf()}`}>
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
                    ? "Approved when it was confirmed on Intent: a change with no interruption needs nothing more."
                    : "Approved, but TOSSI Agents keep no approver's name: they record every request as from the operator."}
          {d?.refusal && <div className="t-banner t-banner--down" style={{ marginTop: 8 }}>Refused: {d.refusal}</div>}
        </div>
      </Section>
      {c.outcome && (
        <Section title="Outcome">
          <div style={{ fontSize: 15.5, lineHeight: 1.6 }}>
            {c.replacedBy ? (
              <>
                Replaced by <Link href={`/changes?id=${encodeURIComponent(c.replacedBy)}`} className="t-mono">{c.replacedBy}</Link>.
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
function Requests({ list, windowMin, now }: { list: ApprovalRequest[]; windowMin: number | null; now: number }) {
  const waiting = list.filter((r) => !r.decision);
  const decided = list.filter((r) => r.decision).sort((a, b) => (b.decidedAt ?? b.at).localeCompare(a.decidedAt ?? a.at));
  const word = (d?: string) => (d === "expired" ? "Expired, nobody decided" : d === "approved" ? "Approved" : d === "declined" || d === "refused" ? "Declined" : d ? d[0].toUpperCase() + d.slice(1) : "");
  return (
    <section id="approvals" style={{ scrollMarginTop: 80 }}>
      <Card bar="rose">
        <CardHead title="Agents' requests for an admin" meta={`${waiting.length} waiting · ${decided.length} decided`} />
        <div className="t-card__body" style={{ display: "grid", gap: 12 }}>
          <div className="t-muted" style={{ fontSize: 15.5, lineHeight: 1.55 }}>
            Some repairs ask an admin first, such as provisioning a SIM.{" "}
            {windowMin ? `A request not decided within ${windowMin} min expires, and nothing runs.` : "A request not decided in time expires, and nothing runs."} This NMS lists
            them; answering them from here is not available yet.
          </div>
          {waiting.map((r) => (
            <div key={r.id} className="t-banner t-banner--warn">
              <Icon.bell size={17} />
              <span>
                <b style={{ fontWeight: 600 }}>{r.request}</b> · {r.agent} · asked {ago(r.at, now)}
                {windowMin ? `; it expires on ${stampZ(Date.parse(r.at) + windowMin * 60e3)}` : ""}
              </span>
            </div>
          ))}
          {decided.length > 0 ? (
            <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Agent</th>
                  <th>Decision</th>
                  <th>Decided ({zoneOf()})</th>
                </tr>
              </thead>
              <tbody>
                {decided.slice(0, 20).map((r) => (
                  <tr key={r.id}>
                    <td style={{ overflowWrap: "anywhere" }}>
                      {r.request}
                      {r.action && <div className="t-cell-sub t-mono">{r.action}</div>}
                    </td>
                    <td style={{ fontSize: 15.5 }}>{r.agent}</td>
                    <td>
                      <Pill tone={r.decision === "approved" ? "ok" : r.decision === "expired" ? "warn" : "idle"} dot={false}>
                        {word(r.decision)}
                      </Pill>
                      {(r.reason || r.by) && <div className="t-cell-sub">{[r.reason, r.by && r.by !== "system" ? `by ${r.by}` : ""].filter(Boolean).join(" · ")}</div>}
                    </td>
                    <td className="t-num t-muted" style={{ fontSize: 15.5, whiteSpace: "nowrap" }}>
                      {stamp(r.decidedAt ?? r.at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </Scroll>
          ) : (
            waiting.length === 0 && <span className="t-muted">No request yet.</span>
          )}
        </div>
      </Card>
    </section>
  );
}

/** Changes | History: History is the journal (every action the agents ran), kept in the address as ?view=history */
function useHistoryTab(): [boolean, (on: boolean) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const on = params.get("view") === "history";
  const set = (v: boolean) => {
    const q = new URLSearchParams(params.toString());
    if (v) q.set("view", "history");
    else q.delete("view");
    const t = q.toString();
    router.replace(t ? `/changes?${t}` : "/changes", { scroll: false });
  };
  return [on, set];
}

function HistoryTabs({ history, onChange }: { history: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="t-ran-tabswitch">
      <Seg
        options={[
          { value: "changes", label: "Changes" },
          { value: "history", label: "History" },
        ]}
        value={history ? "history" : "changes"}
        onChange={(v) => onChange(v === "history")}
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
          ? "You answered cancel: use Cancel change to drop it"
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
          <button className="t-btn t-btn--primary" onClick={() => router.push("/intent")}>
            <Icon.plus size={16} /> New change
          </button>
        }
      />
      {tabs}
      <ChangesConsole here={here} others={elsewhere} site={site === ALL_SITES ? undefined : site} requests={data.approvals ?? []} live={q.status === "success"} unread={data.changesUnread} />
      <MlStale q={q} what="changes" />
      {q.status === "success" && (
        <PartBanner
          u={data.changesUnread}
          what="change list"
          last="The changes below are its last answer: one asked for, approved, run or paused since then shows neither here nor on the sidebar and the Overview."
          none="Until it comes, no change shows here, on the sidebar or on the Overview, not even one waiting for approval or paused part-way."
        />
      )}
      <div className="t-row" style={{ marginBottom: 16, gap: 14, flexWrap: "wrap" }}>
        <Seg<Filter>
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
      </div>

      <Card>
        {shown.length === 0 ? (
          <Empty
            icon="changes"
            title={data.changesUnread && !data.changesUnread.since ? "Change list not read" : "No changes"}
            action={
              <Link className="t-btn" href="/intent">
                Ask on Intent
              </Link>
            }
          >
            {data.changesUnread && !data.changesUnread.since
              ? "TOSSI Agents' change list could not be read, so no change shows here: that does not mean none waits or runs. "
              : here.length === 0 && elsewhere.length > 0
                ? `None on ${site}: the ${elsewhere.length === 1 ? "change" : `${elsewhere.length} changes`} on other servers ${elsewhere.length === 1 ? "shows" : "show"} with All sites picked in the top bar. `
                : ""}
            Ask for a change in plain words on the Intent page; TOSSI Agents read it back to you before anything runs.
          </Empty>
        ) : (
          <Scroll>
          <table className="t-table">
            <thead>
              <tr>
                <th>Change</th>
                <th>Where</th>
                <th>Impact</th>
                <th>Status</th>
                <th>Requested ({zoneOf()})</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const ps = c.intent.split("\n").filter(isParam).map(param);
                return (
                  <tr key={c.id} className="is-clickable" onClick={() => router.push(`/changes?id=${encodeURIComponent(c.id)}`)}>
                    <td style={{ maxWidth: 440 }}>
                      <Link className="t-cell-title t-chg-link" href={`/changes?id=${encodeURIComponent(c.id)}`} onClick={(e) => e.stopPropagation()}>
                        {c.title}
                      </Link>
                      <div className="t-cell-sub">
                        <span className="t-mono">{c.id}</span>
                        {ps.length > 0 && (
                          <>
                            {" · "}
                            <span className="t-mono">{ps.join(" · ")}</span>
                          </>
                        )}
                        {" · asked by "}
                        {c.requestedBy}
                      </div>
                    </td>
                    <td className="t-muted t-mono">{c.target}</td>
                    <td>
                      <ImpactPill c={c} />
                    </td>
                    <td>
                      <ChangePill status={c.status} />
                    </td>
                    <td className="t-muted t-num" style={{ fontSize: 15.5, whiteSpace: "nowrap" }}>
                      {stamp(c.at)}
                      <div className="t-cell-sub">{ago(c.at, now)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </Scroll>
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
      </Card>

      <div style={{ marginTop: 16 }}>
        <Requests list={data.approvals ?? []} windowMin={data.policy?.windowMin ?? null} now={now} />
      </div>

      <Drawer
        open={!!open}
        onClose={() => router.push("/changes")}
        title={open?.title}
        head={
          open && (
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <ChangePill status={seen?.status ?? open.status} />
              <ImpactPill c={open} />
              <span className="t-tag t-mono">{open.id}</span>
              <span className="t-faint" style={{ fontSize: 14.5 }}>
                {open.target} · asked by {open.requestedBy} · {stampZ(open.at)}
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
                detail={`${interruption(open, detail)} ${runs}${accepted.length ? ` You accept: ${accepted.join(" ")}` : ""}`}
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
                    ? `It is rolled back by the ${open.executor}, which is not reporting${lastRep}: nothing is undone until that agent is back. Then what it has applied so far is undone, back to its rollback point.`
                    : `What it has applied so far is undone, back to its rollback point.${unheard}`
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
                  ? `It is stopped and rolled back by the ${open.executor}, which is not reporting${lastRep}: nothing stops until that agent is back. Then it stops where it is, and what it has applied so far is undone, back to its rollback point.`
                  : `It stops where it is, and what it has applied so far is undone, back to its rollback point.${unheard}`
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
                <span>Sent to TOSSI Agents: waiting for their answer. Until it comes, nothing here says whether they took it.</span>
              </div>
            )}
            {down && (ACTIVE.includes(open.status) || open.status === "expired") && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  TOSSI Agents are not answering this NMS{q.dataUpdatedAt ? ` (last answer ${ago(new Date(q.dataUpdatedAt).toISOString(), now)})` : ""}: this change is as they
                  last listed it, and nothing can be run or resumed from here until they answer again. Cancel and Stop reach them only then.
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
                  a change. You can read everything about it here.
                </span>
              </div>
            )}
            {paused && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  Paused part-way{pauseWhy ? `: ${pauseWhy}` : ""}. It waits for an admin: Resume goes on from where it stopped, and Cancel and roll back undoes what it
                  applied, back to its rollback point. Until then it stays as it is.
                </span>
              </div>
            )}
            {(paused || seen?.status === "running") && execQuiet && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  The {open.executor}, which applies it, has not reported for {execAgent?.lastSeen ? ago(execAgent.lastSeen, now).replace(/ ago$/, "") : "a while"}: its run log
                  below stops where that agent last reported, and {paused ? "Resume or Cancel and roll back reaches" : "Stop and roll back reaches"} it only once it is
                  back. See its server on <Link href="/servers">Servers</Link>.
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
                    You answered cancel, so Accept and run stays off. To drop the change, use Cancel change.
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
  const [history, setHistory] = useHistoryTab();
  const tabs = <HistoryTabs history={history} onChange={setHistory} />;
  if (history) return <JournalView head={<><PageHead title="Changes" sub={SUB} />{tabs}</>} />;
  return <ChangesInner tabs={tabs} />;
}

export default function ChangesPage() {
  return (
    <Suspense fallback={null}>
      <ChangesOrHistory />
    </Suspense>
  );
}
