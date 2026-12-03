// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useState } from "react";
import { Card, CardHead, Empty, PageHead, Pill, Seg, Stat, dur, stamp, useNow, type Tone } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { failed } from "@/utils/cluster/view";
import { autonomyMove, useServers, useSmoAdmin } from "@/utils/smo/api";
import {
  AUTONOMY_NAME, opsApi, secondsLeft, useOpsActivity, useOpsIncident, useOpsIncidents, useOpsLearned, useOpsNotifications, useOpsRefresh, useOpsStatus,
  type Autonomy, type IncidentStatus, type OpsIncident, type OpsNotification, type OpsStatus,
} from "@/utils/smo/ops-api";
import { ModelCard } from "./SmoOpsModel";

const SUB = "Watches the SMO after it is deployed and fixes it: a known problem is announced here first and fixed after ten minutes unless you answer; an unknown one is investigated and you are asked.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const STATUS_TEXT: Record<IncidentStatus, string> = {
  new: "Just found", noticed: "Fix announced", investigating: "Investigating", asked: "Waiting for you", info: "Nothing to do from here", verifying: "Checking the fix", resolved: "Resolved", held: "Left as it is",
};
const STATUS_TONE: Record<IncidentStatus, Tone> = { new: "info", noticed: "warn", investigating: "info", asked: "warn", info: "idle", verifying: "info", resolved: "ok", held: "idle" };
const VERDICT_TEXT: Record<string, string> = {
  EVIDENCED: "Every quote is in what the agent read",
  "PARTLY EVIDENCED": "Some quotes are not in what the agent read",
  UNVERIFIED: "Not backed by evidence",
};

/** TOSSI SMO, Ops agent: what the agent found, its announced fixes with their countdown, its questions, and its settings. */
export function SmoOps() {
  const st = useOpsStatus();
  const sq = useServers();
  const { admin, why } = useSmoAdmin();
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  const s = st.data;
  if (failed(st) && !s) {
    // Q234: the ops agent starts with an SMO and stops when it is gone: with no SMO anywhere, that is the reason
    const noSmo = sq.isSuccess && !(sq.data?.servers ?? []).some((x) => !!x.facts?.phase && x.facts.phase !== "idle");
    if (noSmo)
      return (
        <>
          <PageHead title="SMO ops agent" sub={SUB} />
          <Card>
            <CardHead title="No SMO deployed" />
            <Empty icon="coordinator" title="The ops agent starts with an SMO">
              The SMO ops agent runs while an SMO runs: the SMO deploy agent starts it with the SMO and stops it when the
              SMO is removed. <Link href="/smo/deploy">Deploy an SMO</Link> and it starts with it.
            </Empty>
          </Card>
        </>
      );
    return (
      <>
        <PageHead title="SMO ops agent" sub={SUB} />
        <Card>
          <CardHead title="SMO ops agent not answering" />
          <Empty icon="coordinator" title="No ops agent">
            {`${st.error?.message ?? "The ops agent did not answer."} The ops agent is set with TOSSI_SMO_OPS_URL on the NMS; check it runs and that this NMS has its token (TOSSI_SMO_OPS_TOKEN).`}
          </Empty>
        </Card>
      </>
    );
  }
  return (
    <>
      <PageHead
        title="SMO ops agent"
        sub={SUB}
        actions={
          <button
            type="button"
            className="t-btn t-btn--sm"
            disabled={!admin}
            title={admin ? "Read the pods now instead of at the next scan" : why}
            onClick={async () => {
              setErr("");
              try {
                await opsApi("/scan", {});
                setTimeout(refresh, 1500);
              } catch (e) {
                setErr(msg(e));
              }
            }}
          >
            Look now
          </button>
        }
      />
      <ErrLine text={err} />
      <StatusStrip s={s} />
      <Notifications admin={admin} why={why} />
      <Incidents admin={admin} why={why} />
      <Settings s={s} admin={admin} why={why} />
      <ModelCard s={s} admin={admin} why={why} />
      <ActivityCard />
      <LearnedCard />
    </>
  );
}

// ---- status -------------------------------------------------------------------------------------------------------

function StatusStrip({ s }: { s: OpsStatus | undefined }) {
  if (!s) return <span className="t-faint">Reading the ops agent…</span>;
  const g = s.gate;
  const [word, why, bar]: [string, string, "rose" | "leaf" | "navy"] = s.governance.frozen
    ? ["Kill switch on", "the agent changes nothing until it is released", "rose"]
    : g.may_act
      ? ["Free to fix", "the deploy agent is idle and the SMO has been up before", "leaf"]
      : g.quiet
        ? ["Waiting", `for the deploy agent: ${g.why}`, "navy"]
        : ["Watching only", g.why, "navy"];
  const c = s.scan.counts ?? {};
  return (
    <>
      <div className="t-grid t-ov-metrics">
        <Stat icon="coordinator" label="State" value={word} sub={why} bar={bar} />
        <Stat icon="agents" label="Autonomy" value={`${s.governance.autonomy} · ${AUTONOMY_NAME[s.governance.autonomy]}`} sub={s.governance.label.split(":")[1]?.trim()} bar={s.governance.frozen ? "rose" : "navy"} />
        <Stat icon="incidents" label="Open issues" value={String(s.incidents.open)} sub={`${s.incidents.waiting_for_operator} waiting for you, ${s.incidents.held} left as they are`} bar={s.incidents.waiting_for_operator ? "rose" : "leaf"} />
        <Stat icon="servers" label="Pods" value={s.scan.at ? String(s.scan.pods) : "—"} sub={s.scan.at ? `${c.ok ?? 0} up, ${c.dead ?? 0} dead, ${c.bad ?? 0} failing, ${c.starting ?? 0} starting` : "not looked at yet"} />
      </div>
    </>
  );
}

// ---- notifications --------------------------------------------------------------------------------------------------

function Notifications({ admin, why }: { admin: boolean; why: string }) {
  const q = useOpsNotifications();
  const now = useNow(1000);
  const list = q.data ?? [];
  return (
    <Card bar={list.length ? "rose" : "leaf"}>
      <CardHead title="Needs your attention" meta={list.length ? `${list.length}` : "nothing now"} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {q.error && !q.data ? (
          <ErrLine text={q.error.message} />
        ) : list.length === 0 ? (
          <Empty icon="info" title="Nothing to answer">The agent has no announced fix and no question right now.</Empty>
        ) : (
          list.map((n) => <NotificationRow key={n.id} n={n} answeredAt={q.dataUpdatedAt} now={now} admin={admin} why={why} />)
        )}
      </div>
    </Card>
  );
}

function NotificationRow({ n, answeredAt, now, admin, why }: { n: OpsNotification; answeredAt: number; now: number; admin: boolean; why: string }) {
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const left = secondsLeft(n, answeredAt, now);
  const run = async (path: string, body: object = {}) => {
    setErr("");
    setBusy(true);
    try {
      await opsApi(`/incidents/${n.id}/${path}`, body);
      refresh();
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(false);
    }
  };
  const title = `${n.workload} · ${n.namespace}`;
  const off = !admin || busy;
  const offWhy = admin ? undefined : why;
  return (
    <div className="t-banner t-banner--warn" role="group" aria-label={title}>
      <div className="t-stack" style={{ gap: 8, width: "100%" }}>
        <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Pill tone={n.kind === "question" ? "warn" : n.kind === "notice" ? "info" : "idle"}>{n.kind === "question" ? "Question" : n.kind === "notice" ? "Fix announced" : "For your information"}</Pill>
          <b className="t-mono">{title}</b>
          <span className="t-faint">{stamp(n.opened * 1000)}</span>
        </div>

        {n.kind === "notice" && (
          <>
            <div>
              <b>Proposed fix:</b> {n.title}
            </div>
            {n.detail && <div>{n.detail}</div>}
            {n.note && <div className="t-faint">{n.note}</div>}
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              {left !== null ? (
                <span>
                  It goes ahead in <b className="t-mono">{dur(left)}</b> unless you hold it.
                </span>
              ) : (
                <span>It waits for you: it will not go ahead on its own.</span>
              )}
              <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={off} title={offWhy ?? "Apply the fix now"} onClick={() => run("approve")}>
                Apply now
              </button>
              <button type="button" className="t-btn t-btn--sm" disabled={off} title={offWhy ?? "Leave it as it is: the agent will not touch it"} onClick={() => run("hold")}>
                Hold
              </button>
            </div>
          </>
        )}

        {n.kind === "info" && (
          <>
            <div>{n.title || n.cause}</div>
            {n.detail && <div>{n.detail}</div>}
            {n.note && <div className="t-faint">{n.note}</div>}
            <div>
              <button type="button" className="t-btn t-btn--sm" disabled={off} title={offWhy ?? "Dismiss this notice"} onClick={() => run("hold")}>
                Understood
              </button>
            </div>
          </>
        )}

        {n.kind === "question" && n.question && (
          <>
            <div>{n.question.text}</div>
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Pill tone={n.question.verdict === "EVIDENCED" ? "ok" : "warn"}>{VERDICT_TEXT[n.question.verdict] ?? (n.question.verdict || "No investigation")}</Pill>
              {n.question.quotes_dropped > 0 && <span className="t-faint">{`${n.question.quotes_dropped} quote(s) were left out: they were not in what the agent read`}</span>}
            </div>
            {n.question.quotes.length > 0 && (
              <ul className="t-smo-problems">
                {n.question.quotes.map((x, i) => (
                  <li key={i}>
                    <span className="t-mono">{x}</span>
                  </li>
                ))}
              </ul>
            )}
            {n.question.why && <div>{n.question.why}</div>}
            {n.question.not_established && <div className="t-faint">{`Not established: ${n.question.not_established}`}</div>}
            {n.question.options.some((o) => o.id === "ask") && (
              <textarea className="t-input" rows={2} value={note} placeholder="Something the agent should know when it looks again (optional)" disabled={off} onChange={(e) => setNote(e.target.value)} />
            )}
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {n.question.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={`t-btn t-btn--sm${o.id === "apply" ? " t-btn--primary" : ""}`}
                  disabled={off}
                  title={offWhy}
                  onClick={() => run("answer", { choice: o.id, ...(o.id === "ask" ? { note } : {}) })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </>
        )}
        <ErrLine text={err} />
      </div>
    </div>
  );
}

// ---- incidents ------------------------------------------------------------------------------------------------------

function Incidents({ admin, why }: { admin: boolean; why: string }) {
  const [all, setAll] = useState("open");
  const q = useOpsIncidents(all === "all");
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data ?? [];
  return (
    <Card>
      <CardHead title="Issues" meta={rows.length ? `${rows.length}` : undefined} actions={<Seg label="Show" value={all} onChange={setAll} options={[{ value: "open", label: "Open" }, { value: "all", label: "All" }]} />} />
      <div className="t-card__body">
        {q.error && !q.data ? (
          <ErrLine text={q.error.message} />
        ) : rows.length === 0 ? (
          <Empty icon="incidents" title="No issues">Every pod of the onap, nonrtric and smo namespaces is as it should be.</Empty>
        ) : (
          <div className="t-ran-scroll">
            <table className="t-table">
              <thead>
                <tr>{["Workload", "Namespace", "Problem", "State", "Found"].map((h) => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <IncidentRow key={i.id} i={i} open={open === i.id} onToggle={() => setOpen(open === i.id ? null : i.id)} admin={admin} why={why} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

const CAUSE_TEXT: Record<string, string> = {
  "dead-leftover": "Dead pods left behind", "image-pull": "Image cannot be pulled", "crash-loop": "Keeps crashing", "oom-killed": "Ran out of memory",
  "config-error": "Bad configuration", unschedulable: "Cannot be placed on a node", "not-ready": "Running but not ready", "stuck-terminating": "Stuck stopping",
};

function IncidentRow({ i, open, onToggle, admin, why }: { i: OpsIncident; open: boolean; onToggle: () => void; admin: boolean; why: string }) {
  return (
    <>
      <tr className={`is-clickable${open ? " is-selected" : ""}`} onClick={onToggle}>
        <td className="t-mono">{i.workload}</td>
        <td className="t-mono">{i.namespace}</td>
        <td>{CAUSE_TEXT[i.cause] ?? i.cause}</td>
        <td>
          <Pill tone={STATUS_TONE[i.status]}>{STATUS_TEXT[i.status]}</Pill>
        </td>
        <td>{stamp(i.opened * 1000)}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
            <IncidentDetail id={i.id} status={i.status} admin={admin} why={why} />
          </td>
        </tr>
      )}
    </>
  );
}

function IncidentDetail({ id, status, admin, why }: { id: string; status: IncidentStatus; admin: boolean; why: string }) {
  const q = useOpsIncident(id);
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  const d = q.data;
  if (!d) return q.error ? <ErrLine text={q.error.message} /> : <span className="t-faint">Reading the issue…</span>;
  const inv = d.investigation;
  return (
    <div className="t-stack" style={{ gap: 8 }}>
      {d.detail && <div className="t-mono">{d.detail}</div>}
      {d.pods.length > 0 && <div className="t-faint">{`Pods: ${d.pods.join(", ")}`}</div>}
      {d.source && <div className="t-faint">{`Known from ${d.source}.`}</div>}
      {d.proposal && <div>{`Proposal: ${d.proposal.label}. ${d.proposal.why}`}</div>}
      {inv && (
        <div>
          {inv.error ? `The model could not investigate: ${inv.error}` : `The model's reading (${VERDICT_TEXT[inv.verdict ?? ""] ?? inv.verdict}, ${inv.turns} step(s)): ${inv.summary}`}
          {inv.not_established ? <div className="t-faint">{`Not established: ${inv.not_established}`}</div> : null}
        </div>
      )}
      {d.applied && <div>{`Done: ${d.applied.did}. ${d.applied.detail}`}</div>}
      {d.can_revert && (
        <div>
          <button
            type="button"
            className="t-btn t-btn--sm"
            disabled={!admin}
            title={admin ? "Put back what the agent changed" : why}
            onClick={async () => {
              setErr("");
              try {
                await opsApi(`/incidents/${id}/revert`, {});
                refresh();
              } catch (e) {
                setErr(msg(e));
              }
            }}
          >
            Undo this change
          </button>
        </div>
      )}
      {status === "held" && (
        <div>
          <button
            type="button"
            className="t-btn t-btn--sm"
            disabled={!admin}
            title={admin ? "Let the agent take this up again" : why}
            onClick={async () => {
              setErr("");
              try {
                await opsApi(`/incidents/${id}/reopen`, {});
                refresh();
              } catch (e) {
                setErr(msg(e));
              }
            }}
          >
            Take it up again
          </button>
        </div>
      )}
      <ErrLine text={err} />
      <div className="t-ran-scroll">
        <table className="t-table">
          <thead>
            <tr>{["When", "Who", "What"].map((h) => <th key={h}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {(d.log ?? []).map((l, k) => (
              <tr key={k}>
                <td>{stamp(l.at * 1000)}</td>
                <td>{l.who}</td>
                <td>{l.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- autonomy and the kill switch ---------------------------------------------------------------------------------------

function Settings({ s, admin, why }: { s: OpsStatus | undefined; admin: boolean; why: string }) {
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  // the level the operator has chosen but not applied: choosing only selects, so a misclick changes nothing
  const [chosen, setChosen] = useState<Autonomy | null>(null);
  if (!s) return null;
  const g = s.governance;
  const set = async (body: object): Promise<boolean> => {
    setErr("");
    try {
      await opsApi("/governance", body);
      refresh();
      return true;
    } catch (e) {
      setErr(msg(e));
      return false;
    }
  };
  const move = autonomyMove(g.autonomy, chosen);
  const pending = move !== "same" ? chosen : null;
  const apply = async () => {
    if (pending && (await set({ autonomy: pending }))) setChosen(null);
  };
  return (
    <Card>
      <CardHead title="How far the agent may go" meta={`${g.autonomy} · ${AUTONOMY_NAME[g.autonomy]}`} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <Seg<Autonomy>
          label="Autonomy"
          value={pending ?? g.autonomy}
          onChange={(v) => admin && setChosen(v)}
          options={(["L0", "L1", "L2", "L3"] as Autonomy[]).map((l) => ({ value: l, label: `${l} ${AUTONOMY_NAME[l]}` }))}
        />
        <div>{g.levels[pending ?? g.autonomy]}</div>
        {pending && (
          <div className="t-banner t-banner--warn t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span>{`Not applied yet: the agent is still at ${g.autonomy} · ${AUTONOMY_NAME[g.autonomy]}.`}</span>
            {move === "raise" ? (
              <ConfirmAction
                label={`Apply ${pending}`}
                className="t-btn t-btn--sm t-btn--primary"
                disabled={!admin}
                title={admin ? undefined : why}
                question={`Let the agent act at ${pending} · ${AUTONOMY_NAME[pending]}?`}
                detail={`It gets more freedom to change the SMO. ${g.levels[pending]}`}
                yes={`Yes, apply ${pending}`}
                onConfirm={apply}
              />
            ) : (
              <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin} title={admin ? undefined : why} onClick={apply}>
                {`Apply ${pending}`}
              </button>
            )}
            <button type="button" className="t-btn t-btn--sm" onClick={() => setChosen(null)}>
              {`Keep ${g.autonomy}`}
            </button>
          </div>
        )}
        {!admin && <div className="t-faint">{why}</div>}
        <div className="t-faint">
          {`Only the namespaces ${s.namespaces.join(", ")} are ever looked at or touched. A known fix is announced for ${dur(s.grace_s)} first. A workload with a data volume is never restarted without you. Every change is written to the activity list below.`}
        </div>
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          {g.frozen ? (
            <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin} title={admin ? undefined : why} onClick={() => set({ frozen: false })}>
              Release the kill switch
            </button>
          ) : (
            <ConfirmAction
              label="Kill switch"
              className="t-btn t-btn--sm"
              disabled={!admin}
              title={admin ? "Stop every change by the agent" : why}
              question="Stop the ops agent from changing anything?"
              detail="It still looks and still tells you, but no fix is applied, announced or not, until you release the switch."
              yes="Yes, stop its changes"
              onConfirm={() => set({ frozen: true })}
            />
          )}
        </div>
        <ErrLine text={err} />
      </div>
    </Card>
  );
}

// ---- activity and learned fixes ---------------------------------------------------------------------------------------------

function ActivityCard() {
  const q = useOpsActivity();
  return (
    <Card>
      <CardHead title="Activity" meta="everything the agent and the operators did, newest first" />
      <div className="t-card__body">
        {q.error && !q.data ? (
          <ErrLine text={q.error.message} />
        ) : (q.data ?? []).length === 0 ? (
          <Empty icon="journal" title="Nothing yet">The agent has not written anything down.</Empty>
        ) : (
          <div className="t-ran-scroll" style={{ maxHeight: 360, overflow: "auto" }}>
            <table className="t-table">
              <thead>
                <tr>{["When", "Who", "What"].map((h) => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {(q.data ?? []).slice(0, 100).map((a, k) => (
                  <tr key={k}>
                    <td>{stamp(a.at * 1000)}</td>
                    <td>{a.who}</td>
                    <td>{a.what}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

function LearnedCard() {
  const q = useOpsLearned();
  const rows = q.data ?? [];
  return (
    <Card>
      <CardHead title="Learned fixes" meta="a fix you approved that then held; next time it is announced, not asked" />
      <div className="t-card__body">
        {rows.length === 0 ? (
          <Empty icon="journal" title="None yet">A fix is learned only after you approved it and it was checked to have worked.</Empty>
        ) : (
          <table className="t-table">
            <thead>
              <tr>{["Workload", "Namespace", "Problem", "Fix", "Worked", "Did not"].map((h) => <th key={h}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((l, k) => (
                <tr key={k}>
                  <td className="t-mono">{l.workload}</td>
                  <td className="t-mono">{l.namespace}</td>
                  <td>{CAUSE_TEXT[l.cause] ?? l.cause}</td>
                  <td>{l.action.replace(/_/g, " ")}</td>
                  <td>{l.ok}</td>
                  <td>{l.fail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

// ---- on the Overview page ---------------------------------------------------------------------------------------------------

/** A line on the SMO Overview when the ops agent has an announced fix or a question for you; nothing when it has none, or is not connected. */
export function OpsNoticeBanner() {
  const q = useOpsNotifications(10_000);
  const n = q.data ?? [];
  if (!n.length) return null;
  const questions = n.filter((x) => x.kind === "question").length;
  const notices = n.filter((x) => x.kind === "notice").length;
  const parts = [notices ? `${notices} fix${notices > 1 ? "es" : ""} announced` : "", questions ? `${questions} question${questions > 1 ? "s" : ""} for you` : "", n.length - notices - questions ? `${n.length - notices - questions} notice(s)` : ""].filter(Boolean);
  return (
    <div className="t-banner t-banner--slim t-banner--warn" role="status">
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <span>{`The ops agent: ${parts.join(", ")}.`}</span>
        <Link href="/smo/ops" className="t-btn t-btn--sm">
          Open the ops agent
        </Link>
      </div>
    </div>
  );
}
