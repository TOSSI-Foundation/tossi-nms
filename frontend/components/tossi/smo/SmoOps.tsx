// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { Empty, PageHead, Seg, dur, stamp, useNow } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { failed } from "@/utils/cluster/view";
import { autonomyMove, useServers, useSmoAdmin } from "@/utils/smo/api";
import {
  AUTONOMY_NAME, opsApi, secondsLeft, useOpsActivity, useOpsIncident, useOpsIncidents, useOpsLearned, useOpsNotifications, useOpsRefresh, useOpsStatus,
  type Autonomy, type IncidentStatus, type OpsIncident, type OpsNotification, type OpsStatus,
} from "@/utils/smo/ops-api";
import { ModelCard } from "./SmoOpsModel";

// TOSSI SMO, Ops agent (redesign 2026-12-06, the Core pages' parts): the agent's state and counts in the summary; what it
// asks of the operator; the issues it found, each opening in place; how far it may go; its model; what it did; what it
// learned.
const SUB = "Monitors and repairs the SMO after deployment. A known problem is announced here and repaired after ten minutes unless an operator responds; an unknown problem is investigated and escalated to the operator.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Dot = "ok" | "warn" | "danger" | "idle";
const STATUS_TEXT: Record<IncidentStatus, string> = {
  new: "New", noticed: "Fix announced", investigating: "Investigating", asked: "Awaiting operator", info: "No action required", verifying: "Checking the fix", resolved: "Resolved", held: "Left as it is",
};
const STATUS_TONE: Record<IncidentStatus, Dot> = { new: "idle", noticed: "warn", investigating: "idle", asked: "warn", info: "idle", verifying: "idle", resolved: "ok", held: "idle" };
const VERDICT_TEXT: Record<string, string> = {
  EVIDENCED: "Every quote is in what the agent read",
  "PARTLY EVIDENCED": "Some quotes are not in what the agent read",
  UNVERIFIED: "Not backed by evidence",
};
const CAUSE_TEXT: Record<string, string> = {
  "dead-leftover": "Dead pods left behind", "image-pull": "Image cannot be pulled", "crash-loop": "Keeps crashing", "oom-killed": "Ran out of memory",
  "config-error": "Bad configuration", unschedulable: "Cannot be placed on a node", "not-ready": "Running but not ready", "stuck-terminating": "Stuck stopping",
};
const level = (a: Autonomy) => `${a} ${AUTONOMY_NAME[a]}`;
// an agent's own sentence, as it wrote it, but for its first letter ("minio: its image does not exist")
const cap = (t: string) => t.replace(/^./, (x) => x.toUpperCase());

/** a section of the page: its heading, a short note, its actions at the right */
function Sec({ id, title, note, actions, children }: { id: string; title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="t-core-sec" aria-labelledby={id}>
      <div className="t-core-sec__head">
        <h2 id={id}>{title}</h2>
        {note && <p>{note}</p>}
        {actions && <span className="t-ops-act">{actions}</span>}
      </div>
      {children}
    </section>
  );
}

export function SmoOps() {
  const st = useOpsStatus();
  const sq = useServers();
  const notes = useOpsNotifications();
  const { admin, why } = useSmoAdmin();
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  const s = st.data;
  if (failed(st) && !s) {
    // Q234: the ops agent starts with an SMO and stops when it is gone: with no SMO anywhere, that is the reason
    const noSmo = sq.isSuccess && !(sq.data?.servers ?? []).some((x) => !!x.facts?.phase && x.facts.phase !== "idle");
    return (
      <>
        <PageHead title="SMO ops agent" sub={SUB} />
        <section className="t-core-sec">
          {noSmo ? (
            <Empty icon="coordinator" title="The ops agent starts with an SMO">
              The SMO ops agent runs while an SMO runs: the SMO deploy agent starts it with the SMO and stops it when the SMO is removed. <Link href="/smo/deploy">Deploy an SMO</Link> and it starts with it.
            </Empty>
          ) : (
            <Empty icon="coordinator" title="SMO ops agent not answering">
              {`${st.error?.message ?? "The ops agent did not answer."} The ops agent is set with TOSSI_SMO_OPS_URL on the NMS; check it runs and that this NMS has its token (TOSSI_SMO_OPS_TOKEN).`}
            </Empty>
          )}
        </section>
      </>
    );
  }
  const n = notes.data ?? [];
  const questions = n.filter((x) => x.kind === "question").length;
  const announced = n.filter((x) => x.kind === "notice").length;
  const g = s?.gate;
  const title = !s ? "Reading the ops agent" : s.governance.frozen ? "Kill switch on: the agent changes nothing" : g?.may_act ? "The agent may fix the SMO" : g?.quiet ? "Waiting for the deploy agent" : "Watching only";
  const lines = s
    ? [
        s.governance.frozen ? "It goes on watching and telling you; no fix is applied until the switch is released." : g?.may_act ? "The deploy agent is idle and the SMO has been up before." : `${(g?.why ?? "").replace(/^./, (x) => x.toUpperCase())}.`,
        `Autonomy ${level(s.governance.autonomy)}: ${(s.governance.levels[s.governance.autonomy] ?? "").replace(/^[A-Z][a-z]+: /, "")}`,
      ]
    : [];
  const c = s?.scan.counts ?? {};
  const tallies: Tally[] = s
    ? [
        { k: "ask", label: "Awaiting operator", n: s.incidents.waiting_for_operator, tone: s.incidents.waiting_for_operator ? "warn" : undefined, means: questions ? `${questions} question${questions > 1 ? "s" : ""} below` : "Nothing to answer" },
        { k: "open", label: "Open issues", n: s.incidents.open, means: `${s.incidents.held} left as they are` },
        { k: "fix", label: "Fixes announced", n: announced, means: `Applied after ${dur(s.grace_s)}` },
        { k: "pods", label: "Pods", n: s.scan.at ? s.scan.pods : null, means: s.scan.at ? `${c.ok ?? 0} up, ${c.dead ?? 0} dead, ${c.bad ?? 0} failing, ${c.starting ?? 0} starting` : "Not looked at yet" },
        { k: "learned", label: "Learned fixes", n: s.learned, means: "Approved and verified" },
      ]
    : [];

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
      <Summary id="ops-head" title={title} lines={lines} tallies={tallies} />
      <div className="t-smo-page">
        <ErrLine text={err} />
        <Notifications list={n} error={notes.error && !notes.data ? notes.error.message : ""} answeredAt={notes.dataUpdatedAt} admin={admin} why={why} />
        <Incidents admin={admin} why={why} />
        <Settings s={s} admin={admin} why={why} />
        <ModelCard s={s} admin={admin} why={why} />
        <ActivityCard />
        <LearnedCard />
      </div>
    </>
  );
}

// ---- what the agent asks of the operator --------------------------------------------------------------------------------

function Notifications({ list, error, answeredAt, admin, why }: { list: OpsNotification[]; error: string; answeredAt: number; admin: boolean; why: string }) {
  const now = useNow(1000);
  return (
    <Sec id="ops-ask" title="Action required" note={list.length ? `${list.length} item${list.length > 1 ? "s" : ""}: questions, announced fixes and notices, the newest first.` : "Nothing to answer."}>
      {error ? (
        <div className="t-ops-pad">
          <ErrLine text={error} />
        </div>
      ) : list.length === 0 ? (
        <Empty icon="info" title="Nothing to answer">
          The agent has no announced fix and no question right now.
        </Empty>
      ) : (
        <ul className="t-ops-asks">
          {list.map((x) => (
            <NotificationRow key={x.id} n={x} answeredAt={answeredAt} now={now} admin={admin} why={why} />
          ))}
        </ul>
      )}
    </Sec>
  );
}

const KIND: Record<OpsNotification["kind"], [Dot, string]> = { question: ["warn", "Question"], notice: ["warn", "Fix announced"], info: ["idle", "Notice"] };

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
  const off = !admin || busy;
  const offWhy = admin ? undefined : why;
  const [tone, word] = KIND[n.kind];
  return (
    <li className={`t-ops-ask is-${n.kind}`} aria-label={`${word}: ${n.workload} in ${n.namespace}`}>
      <div className="t-ops-ask__head">
        <State tone={tone}>{word}</State>
        <b className="t-mono">{n.workload}</b>
        <span className="t-ops-ask__ns">{`in ${n.namespace}`}</span>
        <span className="t-ops-ask__t t-num">{stamp(n.opened * 1000)}</span>
      </div>

      {n.kind === "notice" && (
        <>
          <p className="t-ops-ask__say">{`Proposed fix: ${n.title}.`.replace(/\.\.$/, ".")}</p>
          {n.detail && <p>{n.detail}</p>}
          {n.note && <p className="t-ops-ask__quiet">{n.note}</p>}
          <div className="t-ops-ask__act">
            <span className="t-ops-ask__when">{left !== null ? <>It goes ahead in <b className="t-num">{dur(left)}</b> unless it is held.</> : "Awaiting operator: it is not applied automatically."}</span>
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
          <p className="t-ops-ask__say">{cap(n.title || n.cause)}</p>
          {n.detail && <p>{n.detail}</p>}
          {n.note && <p className="t-ops-ask__quiet">{n.note}</p>}
          <div className="t-ops-ask__act">
            <button type="button" className="t-btn t-btn--sm" disabled={off} title={offWhy ?? "Dismiss this notice"} onClick={() => run("hold")}>
              Understood
            </button>
          </div>
        </>
      )}

      {n.kind === "question" && n.question && (
        <>
          <p className="t-ops-ask__say">{cap(n.question.text)}</p>
          <p className="t-ops-ask__ev">
            <State tone={n.question.verdict === "EVIDENCED" ? "ok" : "warn"}>{VERDICT_TEXT[n.question.verdict] ?? (n.question.verdict || "No investigation")}</State>
            {n.question.quotes_dropped > 0 && <span>{`${n.question.quotes_dropped} quote${n.question.quotes_dropped > 1 ? "s were" : " was"} left out: not in what the agent read.`}</span>}
          </p>
          {n.question.quotes.length > 0 && <pre className="t-ops-quotes">{n.question.quotes.join("\n")}</pre>}
          {n.question.why && <p>{n.question.why}</p>}
          {n.question.not_established && <p className="t-ops-ask__quiet">{`Not established: ${n.question.not_established}`}</p>}
          {n.question.options.some((o) => o.id === "ask") && (
            <textarea className="t-input" rows={2} value={note} placeholder="Something the agent should know when it looks again (optional)" disabled={off} onChange={(e) => setNote(e.target.value)} aria-label="A note for the agent" />
          )}
          <div className="t-ops-ask__act">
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
      {err && <ErrLine text={err} />}
    </li>
  );
}

// ---- issues ---------------------------------------------------------------------------------------------------------------

function Incidents({ admin, why }: { admin: boolean; why: string }) {
  const [all, setAll] = useState("open");
  const q = useOpsIncidents(all === "all");
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data ?? [];
  return (
    <Sec
      id="ops-issues"
      title="Issues"
      note={rows.length ? `${rows.length} ${all === "open" ? "open" : "in all"}. Select one for what the agent found and did.` : undefined}
      actions={<Seg label="Show" value={all} onChange={setAll} options={[{ value: "open", label: "Open" }, { value: "all", label: "All" }]} />}
    >
      {q.error && !q.data ? (
        <div className="t-ops-pad">
          <ErrLine text={q.error.message} />
        </div>
      ) : rows.length === 0 ? (
        <Empty icon="incidents" title="No issues">
          Every pod of the onap, nonrtric and smo namespaces is as it should be.
        </Empty>
      ) : (
        <div className="t-alm-scroll">
          <table className="t-alm-table t-ops-table">
            <thead>
              <tr>
                {["Workload", "Namespace", "Problem", "State", "Found"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <IncidentRow key={i.id} i={i} open={open === i.id} onToggle={() => setOpen(open === i.id ? null : i.id)} admin={admin} why={why} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Sec>
  );
}

function IncidentRow({ i, open, onToggle, admin, why }: { i: OpsIncident; open: boolean; onToggle: () => void; admin: boolean; why: string }) {
  return (
    <Fragment>
      <tr className={`t-alm-row${open ? " is-open" : ""}`} onClick={onToggle}>
        <td className="t-alm-what">
          <button type="button" className="t-alm-what__btn t-mono" aria-expanded={open} onClick={(e) => (e.stopPropagation(), onToggle())}>
            <Icon.chevronDown size={14} className="t-alm-what__chev" />
            <span>{i.workload}</span>
          </button>
        </td>
        <td className="t-mono t-ops-ns">{i.namespace}</td>
        <td>{CAUSE_TEXT[i.cause] ?? i.cause}</td>
        <td>
          <State tone={STATUS_TONE[i.status]}>{STATUS_TEXT[i.status]}</State>
        </td>
        <td className="t-num">{stamp(i.opened * 1000)}</td>
      </tr>
      {open && (
        <tr className="t-alm-more">
          <td colSpan={5}>
            <IncidentDetail id={i.id} status={i.status} admin={admin} why={why} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function IncidentDetail({ id, status, admin, why }: { id: string; status: IncidentStatus; admin: boolean; why: string }) {
  const q = useOpsIncident(id);
  const refresh = useOpsRefresh();
  const [err, setErr] = useState("");
  const d = q.data;
  if (!d) return q.error ? <ErrLine text={q.error.message} /> : <span className="t-faint">Reading the issue…</span>;
  const inv = d.investigation;
  const act = async (path: string) => {
    setErr("");
    try {
      await opsApi(`/incidents/${id}/${path}`, {});
      refresh();
    } catch (e) {
      setErr(msg(e));
    }
  };
  const facts: [string, ReactNode][] = [
    ...(d.detail ? ([["Found", <span key="d" className="t-mono">{d.detail}</span>]] as [string, ReactNode][]) : []),
    ...(d.pods.length ? ([["Pods", <span key="p" className="t-mono">{d.pods.join(", ")}</span>]] as [string, ReactNode][]) : []),
    ...(d.source ? ([["Known from", d.source]] as [string, ReactNode][]) : []),
    ...(d.proposal ? ([["Proposal", `${d.proposal.label}. ${d.proposal.why}`]] as [string, ReactNode][]) : []),
    ...(inv
      ? ([["The model's reading", inv.error ? `It could not investigate: ${inv.error}` : `${inv.summary} (${VERDICT_TEXT[inv.verdict ?? ""] ?? inv.verdict}, ${inv.turns} step${inv.turns === 1 ? "" : "s"})`]] as [string, ReactNode][])
      : []),
    ...(inv?.not_established ? ([["Not established", inv.not_established]] as [string, ReactNode][]) : []),
    ...(d.applied ? ([["Done", `${d.applied.did}. ${d.applied.detail}`]] as [string, ReactNode][]) : []),
  ];
  return (
    <div className="t-ops-detail">
      <dl>
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {(d.can_revert || status === "held") && (
        <div className="t-ops-ask__act">
          {d.can_revert && (
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={admin ? "Put back what the agent changed" : why} onClick={() => act("revert")}>
              Undo this change
            </button>
          )}
          {status === "held" && (
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={admin ? "Let the agent take this up again" : why} onClick={() => act("reopen")}>
              Take it up again
            </button>
          )}
        </div>
      )}
      {err && <ErrLine text={err} />}
      {(d.log ?? []).length > 0 && (
        <table className="t-alm-table t-ops-log">
          <thead>
            <tr>
              {["When", "Who", "What"].map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(d.log ?? []).map((l, k) => (
              <tr key={k}>
                <td className="t-num">{stamp(l.at * 1000)}</td>
                <td>{l.who}</td>
                <td>{l.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ---- autonomy and the kill switch ----------------------------------------------------------------------------------------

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
    <Sec
      id="ops-gov"
      title="How far the agent may go"
      note={`Now ${level(g.autonomy)}.`}
      actions={
        g.frozen ? (
          <button type="button" className="t-btn t-btn--sm t-btn--primary" disabled={!admin} title={admin ? undefined : why} onClick={() => set({ frozen: false })}>
            Release the kill switch
          </button>
        ) : (
          <ConfirmAction
            label="Kill switch"
            className="t-btn t-btn--sm t-btn--danger"
            disabled={!admin}
            title={admin ? "Stop every change by the agent" : why}
            question="Stop the ops agent from changing anything?"
            detail="Monitoring and notifications continue, but no fix is applied, announced or not, until the switch is released."
            yes="Yes, stop its changes"
            onConfirm={() => set({ frozen: true })}
          />
        )
      }
    >
      <div className="t-core-sec__body t-ops-gov">
        <Seg<Autonomy> label="Autonomy" value={pending ?? g.autonomy} onChange={(v) => admin && setChosen(v)} options={(["L0", "L1", "L2", "L3"] as Autonomy[]).map((l) => ({ value: l, label: level(l) }))} />
        <p className="t-ops-gov__what">{g.levels[pending ?? g.autonomy]}</p>
        {pending && (
          <div className="t-ops-pending" role="status">
            <span>{`Not applied yet: the agent is still at ${level(g.autonomy)}.`}</span>
            {move === "raise" ? (
              <ConfirmAction
                label={`Apply ${pending}`}
                className="t-btn t-btn--sm t-btn--primary"
                disabled={!admin}
                title={admin ? undefined : why}
                question={`Let the agent act at ${level(pending)}?`}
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
        {!admin && <p className="t-ops-quiet">{why}</p>}
        <p className="t-ops-quiet">
          {`Only the namespaces ${s.namespaces.join(", ")} are ever looked at or touched. A known fix is announced for ${dur(s.grace_s)} first. A workload with a data volume is never restarted without operator approval. Every change is written to the activity list below.`}
        </p>
        {err && <ErrLine text={err} />}
      </div>
    </Sec>
  );
}

// ---- activity and learned fixes -----------------------------------------------------------------------------------------

function ActivityCard() {
  const q = useOpsActivity();
  const rows = (q.data ?? []).slice(0, 100);
  return (
    <Sec id="ops-activity" title="Activity" note="Everything the agent and the operators did, the newest first.">
      {q.error && !q.data ? (
        <div className="t-ops-pad">
          <ErrLine text={q.error.message} />
        </div>
      ) : rows.length === 0 ? (
        <Empty icon="journal" title="Nothing yet">
          The agent has not written anything down.
        </Empty>
      ) : (
        <div className="t-logs-scroll t-ops-scroll">
          <table className="t-alm-table t-ops-log">
            <thead>
              <tr>
                {["When", "Who", "What"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((a, k) => (
                <tr key={k}>
                  <td className="t-num">{stamp(a.at * 1000)}</td>
                  <td>{a.who}</td>
                  <td>{a.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Sec>
  );
}

function LearnedCard() {
  const q = useOpsLearned();
  const rows = q.data ?? [];
  return (
    <Sec id="ops-learned" title="Learned fixes" note="Fixes an operator approved and the agent verified. When the problem comes back, the fix is announced instead of waiting for approval.">
      {rows.length === 0 ? (
        <Empty icon="journal" title="No learned fixes">
          A fix is learned only after operator approval and successful verification.
        </Empty>
      ) : (
        <div className="t-alm-scroll">
          <table className="t-alm-table t-ops-table">
            <thead>
              <tr>
                {["Workload", "Namespace", "Problem", "Fix", "Worked", "Did not"].map((h) => (
                  <th key={h} scope="col" className={h === "Worked" || h === "Did not" ? "is-num" : undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((l, k) => (
                <tr key={k}>
                  <td className="t-mono">{l.workload}</td>
                  <td className="t-mono t-ops-ns">{l.namespace}</td>
                  <td>{CAUSE_TEXT[l.cause] ?? l.cause}</td>
                  <td>{l.action.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase())}</td>
                  <td className="t-num is-num">{l.ok}</td>
                  <td className="t-num is-num">{l.fail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Sec>
  );
}
