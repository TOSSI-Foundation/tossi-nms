"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentsGet, agentsPost } from "@/utils/agents/live";
import { gateCheck, inUseOf, lastReportAt, passes, previousOf, runSilentFor, useMlEvaluations, useMlRuns, type MlEvalModel, type MlGate, type MlRun, type MlVersion } from "@/utils/ml";
import { Card, CardHead, Empty, PageHead, Pill, Seg, Term, Toast, ago, useNow } from "@/components/tossi/ui";
import { CheckMark, DOMAIN_LABEL } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmAction, ConfirmBox } from "@/components/tossi/ran/Confirm";
import { Idents, Scroll, fmtDay, fmtDelta, fmtMetric, fmtWhenZ, inSentence, mlState, MlStale, useWidth } from "@/components/tossi/ml/MlUi";
import type { Domain } from "@/utils/agents/types";
import { ConCells, ConLine, ConMeters, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";

const SUB =
  "Each new model version is replayed against this network's own incidents, fixes and quiet periods before the agents may use it. It replaces the version in use only when it passes every promotion gate and an admin approves it, and the version it replaces is kept, so you can roll back.";

const vName = (v: MlVersion) => (v.state === "baseline" ? "Base model" : v.version);
const opText = (g: MlGate) => `${g.op === ">=" ? "at least" : "at most"} ${fmtMetric(g.threshold, g.unit, true)}`;
const timeUnit = (u: string) => u === "s" || u === "ms";

/** how the candidate compares with the version in use, in words */
function compare(g: MlGate, from: number, to: number) {
  const d = to - from;
  if (Math.abs(d) < 1e-9) return { text: "no change", better: true };
  const better = g.op === ">=" ? d > 0 : d < 0;
  const word = timeUnit(g.unit) ? (d < 0 ? "faster" : "slower") : d > 0 ? "higher" : "lower";
  return { text: `${fmtDelta(d, g.unit)} ${word}`, better };
}
const signed = (g: MlGate, d: number) => `${d > 0 ? "+" : d < 0 ? "−" : "±"}${fmtDelta(d, g.unit)}`;

function VersionHead({ v, m, run }: { v: MlVersion; m: MlEvalModel; run?: MlRun }) {
  const pending = m.decision?.state === "awaiting-approval" && m.decision.version === v.version;
  const when =
    v.state === "deployed" && v.deployedAt ? `since ${fmtDay(v.deployedAt)}` : v.state === "retired" && v.retiredAt ? `until ${fmtDay(v.retiredAt)}` : v.trainedAt ? fmtDay(v.trainedAt) : "";
  return (
    <div className="t-ml-vhead">
      <div className="t-ml-vhead__top">
        <span className={v.state === "baseline" ? "t-ml-vhead__name" : "t-ml-vhead__name t-mono"}>{vName(v)}</span>
        {v.state === "deployed" && <span className="t-tag t-ml-deployed">In use</span>}
        {v.state === "candidate" && (pending ? <Pill tone="rose">Needs you</Pill> : <span className="t-tag">Candidate</span>)}
        {v.state === "retired" && <span className="t-ml-vhead__state">Retired</span>}
      </div>
      <div className="t-ml-vhead__sub">
        {v.state === "baseline" ? (
          v.label ?? v.base
        ) : run ? (
          <Link href={`/ml/runs?id=${encodeURIComponent(run.id)}`} className="t-mono" onClick={(e) => e.stopPropagation()}>
            {run.name}
          </Link>
        ) : (
          v.run && <span className="t-mono">{v.run}</span>
        )}
        {when && (
          <span className="t-ml-vhead__when">
            <span className="t-ml-vhead__sep"> · </span>
            {when}
          </span>
        )}
      </div>
    </div>
  );
}

// The version the agents use now: since when, what it replaced, how it did on its latest evaluation, and the way
// back. Roll back puts the version it replaced back in use through the same promotion the agents take for a candidate,
// so it asks first, like Promote.
function InUse({ m, method, served, isAdmin, onToast }: { m: MlEvalModel; method: string; served: (name: string) => string; isAdmin: boolean; onToast: (t: string) => void }) {
  const qc = useQueryClient();
  const cur = inUseOf(m);
  const prev = previousOf(m);
  if (!cur)
    return (
      <div className="t-ml-inuse is-none">
        <Icon.info size={16} />
        <span className="t-ml-inuse__text">
          No version of <span className="t-mono">{m.id}</span> is in use yet.
        </span>
      </div>
    );
  const { failed } = gateCheck(m, cur);
  const prevGates = prev ? gateCheck(m, prev) : null;
  const prevFailed = prevGates ? prevGates.failed : [];
  const prevUnmeasured = prevGates ? prevGates.unmeasured : [];
  const host = cur.base ? served(cur.base) : "";
  const back = async () => {
    if (!prev) return;
    const r = await agentsPost(`ml/evaluations/${encodeURIComponent(m.id)}/promote`, { version: prev.version, replaces: cur.version });
    const err = r.ok === false ? String(r.error || "refused") : "";
    // an agents build that does not take this action from the NMS answers 404
    onToast(`Roll back to ${prev.version}: ${err ? (/\b404\b/.test(err) ? "TOSSI Agents do not take this action from the NMS" : err) : String(r.note || r.answer || "sent").slice(0, 200)}`);
    qc.invalidateQueries({ queryKey: ["agents", "ml"] });
  };
  return (
    <div className={`t-ml-inuse${failed.length ? " is-failing" : ""}`}>
      {failed.length ? <Icon.alert size={16} /> : <Icon.check size={16} />}
      <span className="t-ml-inuse__text">
        In use:{" "}
        <span className="t-mono">
          {m.id} {cur.version}
        </span>
        {cur.base && (
          <>
            {/fine-tun/i.test(method) ? `, a ${inSentence(method)} of ` : ", built on "}
            <span className="t-mono">{cur.base}</span>
            {host && (
              <>
                {" "}
                (the {host} model set on <Link href="/models">AI model</Link>)
              </>
            )}
          </>
        )}
        {cur.deployedAt && `, since ${fmtWhenZ(cur.deployedAt)}`}
        {prev && (
          <>
            , replacing <span className="t-mono">{prev.version}</span>
          </>
        )}
        .
        {failed.length > 0 && (
          <b className="t-ml-inuse__warn">
            {" "}
            On its latest evaluation{cur.evaluatedAt ? `, ${fmtDay(cur.evaluatedAt)},` : ""} it fails{" "}
            {failed.map((g) => `${inSentence(g.label)} (${fmtMetric(cur.results[g.key], g.unit)}, needs ${opText(g)})`).join(" and ")}.
          </b>
        )}
      </span>
      {prev && (
        <ConfirmAction
          label={`Roll back to ${prev.version}`}
          disabled={!isAdmin}
          title={isAdmin ? `Put ${prev.version} back in use instead of ${cur.version}` : "Only admins can roll back a model"}
          question={
            <>
              Roll back <span className="t-mono">{m.id}</span> to <span className="t-mono">{prev.version}</span>?
            </>
          }
          detail={
            <>
              Every agent that uses <span className="t-mono">{m.id}</span> goes back from <span className="t-mono">{cur.version}</span> to{" "}
              <span className="t-mono">{prev.version}</span>
              {prev.deployedAt && prev.retiredAt ? `, the version in use from ${fmtDay(prev.deployedAt)} to ${fmtDay(prev.retiredAt)}` : ""}.{" "}
              {prevFailed.length
                ? `On its last evaluation it failed ${prevFailed.map((g) => inSentence(g.label)).join(" and ")}.`
                : prevUnmeasured.length
                  ? `Its last evaluation has no result for ${prevUnmeasured.map((g) => inSentence(g.label)).join(" and ")}.`
                  : `It passed every gate on its last evaluation${prev.evaluatedAt ? `, on ${fmtDay(prev.evaluatedAt)}` : ""}.`}
            </>
          }
          yes={`Yes, roll back to ${prev.version}`}
          danger={false}
          onConfirm={back}
        />
      )}
    </div>
  );
}

function Decision({ m, isAdmin, onToast }: { m: MlEvalModel; isAdmin: boolean; onToast: (t: string) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  // promoting switches the model every agent uses, so it asks first, in the NMS's one confirm box: focus lands on
  // Cancel, so a double click or a held Enter cannot promote, and Esc backs out. The page keys this card on the model
  // and the version waiting, so a confirm armed for one never carries over to another.
  const [armed, setArmed] = useState(false);
  const promoteBtn = useRef<HTMLButtonElement>(null);
  const wasArmed = useRef(false);
  // back on Promote once the confirm closes
  useEffect(() => {
    if (!armed && wasArmed.current) promoteBtn.current?.focus();
    wasArmed.current = armed;
  }, [armed]);
  const d = m.decision!;
  const cand = m.versions.find((v) => v.version === d.version);
  const cur = m.versions.find((v) => v.version === d.replaces) ?? inUseOf(m);
  if (!cand) return null;
  const { failed, unmeasured, passed } = gateCheck(m, cand);
  const send = async (op: "promote" | "keep", label: string) => {
    setBusy(op);
    const r = await agentsPost(`ml/evaluations/${encodeURIComponent(m.id)}/${op}`, { version: cand.version, replaces: cur?.version });
    setBusy("");
    setArmed(false);
    const err = r.ok === false ? String(r.error || "refused") : "";
    // an agents build that does not take this action from the NMS answers 404
    onToast(err ? `${label}: ${/\b404\b/.test(err) ? "TOSSI Agents do not take this action from the NMS" : err}` : `${label}: ${String(r.note || r.answer || "sent").slice(0, 200)}`);
    qc.invalidateQueries({ queryKey: ["agents", "ml"] });
  };
  // the gates are the promotion rule: a version that fails one, or has no result for one, cannot be promoted from here,
  // whatever waits
  const why = !isAdmin
    ? "Only admins can promote or decline a model version"
    : failed.length
      ? `${cand.version} fails ${failed.map((g) => inSentence(g.label)).join(" and ")}, so it cannot be promoted`
      : unmeasured.length
        ? `${cand.version} has no result yet for ${unmeasured.map((g) => inSentence(g.label)).join(" and ")}, so it cannot be promoted`
        : undefined;
  const keepWhat = cur ? cur.version : "the version in use";
  const gatesText = [
    `passed ${passed === m.gates.length ? `all ${m.gates.length}` : `${passed} of ${m.gates.length}`} promotion gates`,
    failed.length ? `failed ${failed.length}` : "",
    unmeasured.length ? `has no result for ${unmeasured.length}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Card className="t-ml-decision">
      <CardHead
        title={
          <>
            Promote{" "}
            <span className="t-mono">
              {m.id} {cand.version}
            </span>
            ?
          </>
        }
        meta={d.since ? `Waiting for ${ago(d.since).replace(/ ago$/, "")}` : undefined}
        actions={<Pill tone="rose">Needs you</Pill>}
      />
      <div className="t-card__body t-ml-decision__body">
        <div className="t-ml-decision__text">
          <span className="t-mono">{cand.version}</span> {gatesText}. It would replace {cur ? <span className="t-mono">{cur.version}</span> : "the version"}, which the
          agents use now. <Idents text={d.note} />
        </div>
        {cur && (
          <div className="t-ml-deltas">
            {m.gates.map((g) => {
              const a = cur.results[g.key];
              const b = cand.results[g.key];
              const c = a !== null && a !== undefined && b !== null && b !== undefined ? compare(g, a, b) : null;
              return (
                <div key={g.key} className="t-ml-delta">
                  <span className="t-ml-delta__label">{g.label}</span>
                  <span className="t-ml-delta__value t-num">
                    {fmtMetric(a, g.unit)} <Icon.chevronRight size={13} /> <b>{fmtMetric(b, g.unit)}</b>
                  </span>
                  {c && (
                    <span className="t-ml-delta__sub">
                      {c.text}
                      {!c.better && passes(g, b) ? `, within the gate` : ""}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="t-ml-decision__foot">
        {why && <span className="t-faint t-ml-decision__why">{why}</span>}
        {armed ? (
          <ConfirmBox
            question={
              <>
                Promote{" "}
                <span className="t-mono">
                  {m.id} {cand.version}
                </span>
                ?
              </>
            }
            detail={
              <>
                Every agent that uses <span className="t-mono">{m.id}</span> switches from <span className="t-mono">{keepWhat}</span> to{" "}
                <span className="t-mono">{cand.version}</span>, and from then on {cand.version} makes every decision this model makes.
                {cur && (
                  <>
                    {" "}
                    <span className="t-mono">{cur.version}</span> is kept: Roll back on this page puts it back.
                  </>
                )}
              </>
            }
            yes={`Yes, promote ${cand.version}`}
            danger={false}
            busy={busy === "promote"}
            onYes={() => send("promote", `Promote ${cand.version}`)}
            onCancel={() => setArmed(false)}
          />
        ) : (
          <>
            <ConfirmAction
              className="t-btn"
              label={busy === "keep" ? "Sending…" : `Decline ${cand.version}`}
              disabled={!isAdmin || !!busy}
              title={isAdmin ? `Keeps ${keepWhat} in use and tells the agents you declined ${cand.version}` : why}
              question={
                <>
                  Decline{" "}
                  <span className="t-mono">
                    {m.id} {cand.version}
                  </span>
                  ?
                </>
              }
              detail={
                <>
                  {cur ? <span className="t-mono">{cur.version}</span> : "The version in use"} stays in use, and TOSSI Agents are told you declined{" "}
                  <span className="t-mono">{cand.version}</span>: the agents do not use it, and this page stops asking about it.
                </>
              }
              yes={`Yes, decline ${cand.version}`}
              danger={false}
              onConfirm={() => send("keep", `Decline ${cand.version}`)}
            />
            <button ref={promoteBtn} className="t-btn t-btn--primary" disabled={!isAdmin || !!busy || failed.length > 0 || unmeasured.length > 0} title={why} onClick={() => setArmed(true)}>
              <Icon.check size={16} /> Promote {cand.version}
            </button>
          </>
        )}
      </div>
    </Card>
  );
}

function GateMatrix({ m, runs, now }: { m: MlEvalModel; runs: MlRun[] | undefined; now: number }) {
  const cur = m.versions.find((v) => v.state === "deployed");
  const runOf = (id?: string) => (id ? runs?.find((r) => r.id === id) : undefined);
  const suite = (id: string) => m.suites.find((s) => s.id === id)?.name ?? id;
  const training = m.training.map((t) => ({ ...t, r: runOf(t.run) })).filter((t) => t.r && (t.r.status === "running" || t.r.status === "queued"));
  return (
    <Card>
      <CardHead
        title={<Term t="Promotion gate">Promotion gates</Term>}
        meta={`${m.versions.length} ${m.versions.length === 1 ? "version" : "versions"} · a version must pass every gate`}
      />
      <Scroll>
        <table className="t-table t-ml-matrix">
          <thead>
            <tr>
              <th>Gate</th>
              {m.versions.map((v) => (
                <th key={v.version} className={v.state === "candidate" ? "is-cand" : undefined}>
                  <VersionHead v={v} m={m} run={runOf(v.run)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.gates.map((g) => (
              <tr key={g.key}>
                <th scope="row">
                  <div className="t-cell-title">{g.label}</div>
                  <div className="t-cell-sub">
                    {opText(g)} · {suite(g.suite)}
                  </div>
                </th>
                {m.versions.map((v) => {
                  const val = v.results[g.key];
                  const ok = passes(g, val);
                  const base = cur && v.state === "candidate" ? cur.results[g.key] : null;
                  return (
                    <td key={v.version} className={v.state === "candidate" ? "is-cand" : undefined}>
                      <span className={`t-ml-gate${ok === false ? " is-fail" : ""}`} title={ok === null ? "Not measured" : `${ok ? "Passes" : "Fails"}: needs ${opText(g)}`}>
                        <CheckMark healthy={ok} />
                        <span className="t-num">{fmtMetric(val, g.unit)}</span>
                        <span className="t-ml-sr">{ok === null ? "not measured" : ok ? "passes" : "fails"}</span>
                      </span>
                      {base !== null && base !== undefined && val !== null && val !== undefined && (
                        <div className="t-ml-gate__delta t-num">
                          {signed(g, val - base)} on {cur!.version}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Result</th>
              {m.versions.map((v) => {
                const n = m.gates.filter((g) => passes(g, v.results[g.key]) === true).length;
                const failed = m.gates.filter((g) => passes(g, v.results[g.key]) === false).length;
                return (
                  <td key={v.version} className={v.state === "candidate" ? "is-cand" : undefined}>
                    {failed ? (
                      <Pill tone="danger">
                        {failed} {failed === 1 ? "gate" : "gates"} failed
                      </Pill>
                    ) : n < m.gates.length ? (
                      <Pill tone="idle" dot={false}>
                        {n} of {m.gates.length} measured
                      </Pill>
                    ) : (
                      <Pill tone="ok">All {n} passed</Pill>
                    )}
                    {v.evaluatedAt && <div className="t-ml-gate__delta">evaluated {ago(v.evaluatedAt, now)}</div>}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </Scroll>
      {training.map((t) => {
        // a run that stopped reporting is not training now, as Training runs says of it: the version may not come
        const last = lastReportAt(t.r!);
        const quiet = t.r!.status === "running" && runSilentFor(t.r!, now) !== null && !!last;
        return (
          <div key={t.run} className="t-ml-matrix__note">
            {quiet ? <Icon.alert size={16} /> : <Icon.activity size={16} />}
            <span>
              <span className="t-mono">{t.version}</span> {t.r!.status !== "running" ? "is queued to train" : quiet ? "was training" : "is training now"}:{" "}
              <Link href={`/ml/runs?id=${encodeURIComponent(t.run)}`} className="t-mono">
                {t.r!.name}
              </Link>
              {t.r!.status === "running" ? `, ${Math.round(t.r!.progress * 100)} % done` : ""}.{" "}
              {quiet
                ? `It has reported no progress for ${ago(last!, now).replace(/ ago$/, "")}, so it may have stopped and ${t.version} may not come.`
                : "It is evaluated on these suites as soon as it finishes."}
            </span>
          </div>
        );
      })}
    </Card>
  );
}

/**
 * The scale for one metric: a share (a percentage or a 0..1 score) ends at its top, anything else gets room past its
 * largest value. Steps are round (1, 2, 2.5, 5 × 10ⁿ), about four of them. Every other tick, counted from the top,
 * is minor: a narrow track labels only the major ones.
 */
function scaleOf(vals: number[], unit: string) {
  const top = unit === "%" ? 100 : unit === "" ? 1 : null;
  const min = Math.min(...vals);
  const max = top ?? Math.max(...vals);
  const pad = (max - min) * 0.1 || Math.abs(max) * 0.05 || 1;
  const raw = (max - Math.max(0, min - pad)) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((k) => k * mag >= raw - 1e-12) ?? 10) * mag;
  const lo = Math.max(0, Math.floor((min - pad) / step) * step);
  const hi = top ?? Math.ceil((max + pad) / step) * step;
  const n = Math.round((hi - lo) / step);
  const ticks = Array.from({ length: n + 1 }, (_, i) => ({ v: Number((lo + i * step).toFixed(6)), minor: (n - i) % 2 === 1 }));
  return { lo, hi, ticks };
}

// one metric per domain: the version in use against the one it is compared with, on one scale. The metric is the gate
// the agents name for their per-domain results, or the first gate; without one there is no card.
function ByDomain({ m }: { m: MlEvalModel }) {
  // the axis is as wide as every track: its width says how many pixels apart two values are drawn
  const [axis, trackW] = useWidth<HTMLDivElement>(254);
  const cur = m.versions.find((v) => v.state === "deployed");
  const other = m.versions.find((v) => v.version === m.decision?.version) ?? m.versions.find((v) => v.state === "candidate");
  const domains = Object.keys(cur?.byDomain ?? {}).filter((k) => other?.byDomain[k] !== undefined);
  const gate = m.gates.find((g) => g.key === (m.byDomainMetric ?? m.gates[0]?.key));
  if (!cur || !other || !gate || domains.length === 0) return null;
  const unit = gate.unit;
  const fmt = (v: number) => fmtMetric(v, unit);
  const vals = domains.flatMap((k) => [cur.byDomain[k], other.byDomain[k]]).concat([gate.threshold]);
  const { lo, hi, ticks } = scaleOf(vals, unit);
  const at = (v: number) => ((v - lo) / (hi - lo || 1)) * 100;
  const x = (v: number) => `${at(v)}%`;
  const suite = m.suites.find((s) => s.id === gate.suite)?.name;
  return (
    <Card>
      <CardHead title={`${gate.label} by domain`} meta={`${suite ? `${suite} · ` : ""}${other.version} against ${cur.version}`} />
      <div className="t-card__body t-ml-db">
        <div className="t-ml-db__legend">
          <span className="t-ml-chart__key">
            <span className="t-ml-db__key t-ml-db__key--cur" />
            <span className="t-mono">{cur.version}</span> in use
          </span>
          <span className="t-ml-chart__key">
            <span className="t-ml-db__key" />
            <span className="t-mono">{other.version}</span> {other.state === "candidate" ? "candidate" : ""}
          </span>
          <span className="t-ml-chart__key">
            <span className="t-ml-db__key t-ml-db__key--gate" />
            Gate {fmtMetric(gate.threshold, unit, true)}
          </span>
        </div>
        {domains.map((k) => {
          const a = cur.byDomain[k];
          const b = other.byDomain[k];
          const [l, r] = a <= b ? [a, b] : [b, a];
          // two dots less than a dot and a bit apart (14 px) sit a little apart vertically, so neither hides the other
          const close = (Math.abs(at(a) - at(b)) / 100) * trackW < 14;
          return (
            <div key={k} className={`t-ml-db__row${close ? " is-close" : ""}`}>
              <div className="t-ml-db__label">
                <span>{DOMAIN_LABEL[k as Domain] ?? k}</span>
                <span className="t-cell-sub">{m.domains[k] ? `${m.domains[k]} incidents` : ""}</span>
              </div>
              <div className="t-ml-db__track" role="img" aria-label={`${DOMAIN_LABEL[k as Domain] ?? k}: ${cur.version} ${fmt(a)}, ${other.version} ${fmt(b)}`}>
                {ticks.map((t) => (
                  <span key={t.v} className="t-ml-db__grid" style={{ left: x(t.v) }} />
                ))}
                <span className="t-ml-db__gate" style={{ left: x(gate.threshold) }} />
                <span className="t-ml-db__bar" style={{ left: x(l), width: `calc(${x(r)} - ${x(l)})` }} />
                <span className="t-ml-db__dot" style={{ left: x(b) }} title={`${other.version}: ${fmt(b)}`} />
                {/* the version in use is drawn last, so its ring stays on top */}
                <span className="t-ml-db__dot t-ml-db__dot--cur" style={{ left: x(a) }} title={`${cur.version}: ${fmt(a)}`} />
              </div>
              <div className="t-ml-db__values t-num">
                <span className="t-muted">{fmt(a)}</span>
                <Icon.chevronRight size={12} />
                <b>{fmt(b)}</b>
              </div>
            </div>
          );
        })}
        <div className="t-ml-db__axis" aria-hidden>
          <span />
          <div className="t-ml-db__ticks" ref={axis}>
            {ticks.map((t) => (
              <span key={t.v} className={t.minor ? "is-minor" : undefined} style={{ left: x(t.v) }}>
                {fmtMetric(t.v, unit, true)}
              </span>
            ))}
          </div>
          <span />
        </div>
      </div>
    </Card>
  );
}

function Suites({ m }: { m: MlEvalModel }) {
  return (
    <Card>
      <CardHead title="Benchmark suites" meta="Run on every new version" />
      <div className="t-ml-suites">
        {m.suites.map((s) => {
          const feeds = m.gates.filter((g) => g.suite === s.id).map((g) => g.label);
          return (
            <div key={s.id} className="t-ml-suite">
              <div className="t-ml-suite__top">
                <span className="t-cell-title">{s.name}</span>
                <span className="t-muted t-num" style={{ fontSize: 14.5 }}>
                  {s.size.toLocaleString("en-GB")} {s.unit}
                </span>
                {s.heldOut && (
                  <span className="t-tag" title="Never used for training">
                    Held out
                  </span>
                )}
              </div>
              <div className="t-ml-suite__text">
                <Idents text={s.detail} />
              </div>
              {feeds.length > 0 && <div className="t-cell-sub">Measures {feeds.join(", ").toLowerCase()}</div>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// digits and unit for a metric on the console: 92.5 %, 0.871, 33 s
const decOf = (u: string) => (u === "%" ? 1 : u === "" ? 3 : 0);
const unitOf = (u: string) => (u === "" ? u : ` ${u}`);
// oldest first: the base model, then each version in the order it was trained
const byAge = (vs: MlVersion[]) =>
  [...vs].sort((a, b) => Number(b.state === "baseline") - Number(a.state === "baseline") || new Date(a.trainedAt ?? 0).getTime() - new Date(b.trainedAt ?? 0).getTime());

// what waits for an admin across every model, then the model on show: its candidate against the gates and against
// the version in use, and the next version in training
function EvalConsole({ models, m, runs, stale, isAdmin }: { models: MlEvalModel[]; m: MlEvalModel; runs: MlRun[] | undefined; stale: boolean; isAdmin: boolean }) {
  const waiting = models.filter((x) => x.decision?.state === "awaiting-approval");
  const inUse = m.versions.find((v) => v.state === "deployed");
  const cand = m.versions.find((v) => v.version === m.decision?.version) ?? m.versions.find((v) => v.state === "candidate") ?? inUse;
  const g = m.gates[0];
  const passed = cand ? m.gates.filter((x) => passes(x, cand.results[x.key]) === true).length : 0;
  const failed = cand ? m.gates.filter((x) => passes(x, cand.results[x.key]) === false).length : 0;
  const training = m.training.map((t) => ({ ...t, r: runs?.find((r) => r.id === t.run) })).find((t) => t.r?.status === "running" || t.r?.status === "queued");
  // the next version's run has stopped reporting (Training runs says so too): no progress for this long
  const quietFor = training?.r?.status === "running" && runSilentFor(training.r) !== null ? ago(lastReportAt(training.r) ?? "").replace(/ ago$/, "") : "";
  const val = cand && g ? cand.results[g.key] : null;
  const was = inUse && g && cand !== inUse ? inUse.results[g.key] : null;
  const w = waiting[0];
  const who = isAdmin ? "your approval" : "an admin's approval";
  const wv = w?.versions.find((v) => v.version === w.decision!.version);
  const wCheck = w && wv ? gateCheck(w, wv) : null;
  const wFails = wCheck?.failed.length ?? 0;
  const wNone = wCheck?.unmeasured.length ?? 0;
  // a version the agents use that fails a gate on its latest evaluation
  const failing = models.flatMap((x) => {
    const v = inUseOf(x);
    const n = v ? gateCheck(x, v).failed.length : 0;
    return v && n ? [{ x, v, n }] : [];
  });
  const f = failing[0];
  const gates = (n: number) => (n === 1 ? "a promotion gate" : `${n} promotion gates`);
  const title =
    waiting.length > 1
      ? `${waiting.length} model versions wait for ${who}`
      : w
        ? `${w.id} ${w.decision!.version} ${wFails ? `fails ${gates(wFails)}` : wNone ? `has no result for ${gates(wNone)}` : "passed evaluation"} and waits for ${who}`
        : f
          ? `${f.x.id} ${f.v.version}, in use, fails ${gates(f.n)}${failing.length > 1 ? `, and ${failing.length - 1} more ${failing.length === 2 ? "model" : "models"}` : ""}`
          : `${models.filter((x) => x.versions.some((v) => v.state === "deployed")).length} of ${models.length} models in use, nothing waits for you`;

  const counters: ConCounter[] = [
    { key: "models", label: "models evaluated", value: models.length, stale },
    { key: "wait", label: isAdmin ? "waiting for your approval" : "waiting for an admin", value: waiting.length, tone: waiting.length ? "attn" : "none", stale },
  ];
  if (cand) counters.push({ key: "gates", label: `gates ${cand.version} passes`, value: passed, of: m.gates.length, tone: failed ? "danger" : passed === m.gates.length ? "ok" : "none", stale });
  if (cand && g && val !== null && val !== undefined)
    counters.push({ key: "val", label: `${inSentence(g.label)}, ${cand.version}`, value: val, decimals: decOf(g.unit), unit: g.unit || undefined, stale, title: `Needs ${opText(g)}` });
  if (g && val !== null && val !== undefined && was !== null && was !== undefined) {
    const d = val - was;
    const better = g.op === ">=" ? d > 0 : d < 0;
    counters.push({
      key: "delta",
      label: `on ${inUse!.version}, the version in use`,
      value: d,
      text: `${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d).toFixed(decOf(g.unit))}`,
      unit: g.unit === "%" ? "pts" : g.unit || undefined,
      tone: d === 0 ? "none" : better ? "ok" : "warn",
      stale,
    });
  }
  if (training?.r)
    counters.push(
      training.r.status === "running"
        ? {
            key: "next",
            label: quietFor ? `${training.version} trained, no progress for ${quietFor}` : `${training.version} trained so far`,
            value: Math.round(training.r.progress * 100),
            unit: "%",
            tone: quietFor ? "warn" : "none",
            title: quietFor ? `Its run has reported no progress for ${quietFor}: it may have stopped` : undefined,
            href: `/ml/runs?id=${encodeURIComponent(training.run)}`,
            stale,
          }
        : { key: "next", label: `${training.version} waits to train`, value: null, text: "Queued", href: `/ml/runs?id=${encodeURIComponent(training.run)}`, stale },
    );

  // the first gate across every version that reports it: how far training has moved it
  const line = g ? byAge(m.versions).filter((v) => v.results[g.key] !== null && v.results[g.key] !== undefined) : [];
  const dg = m.gates.find((x) => x.key === (m.byDomainMetric ?? m.gates[0]?.key));
  const domains = cand ? Object.keys(cand.byDomain) : [];
  const fmtD = (v: number) => fmtMetric(v, dg?.unit ?? "");
  return (
    <Console
      label="Evaluations at a glance"
      title={title}
      sub={`${m.task || m.id}: ${inUse ? `${inUse.version} in use` : "no version in use"}${cand && cand !== inUse ? `, ${cand.version} ${cand.state === "candidate" ? "candidate" : cand.state}` : ""}${training ? `, ${training.version} ${training.r?.status !== "running" ? "queued to train" : quietFor ? `training, no progress for ${quietFor}` : "training now"}` : ""}.`}
      counters={counters}
    >
      {g && line.length > 1 && (
        <ConLine
          title={`${g.label} by version`}
          series={[{ name: inSentence(g.label), values: line.map((v) => v.results[g.key] as number) }]}
          unit={unitOf(g.unit)}
          decimals={decOf(g.unit)}
          axis={line.map(vName)}
          mark={{ value: g.threshold, label: "gate" }}
        />
      )}
      {cand && (
        <ConCells
          title={`${cand.version} against the gates`}
          meta={failed ? `${failed} failed` : `${passed} of ${m.gates.length} passed`}
          cells={m.gates.map((x) => {
            const ok = passes(x, cand.results[x.key]);
            return {
              key: x.key,
              label: x.label,
              value: cand.results[x.key] ?? 0,
              tone: (ok === true ? "ok" : ok === false ? "danger" : "idle") as ConPartTone,
              title: `${x.label}: ${fmtMetric(cand.results[x.key], x.unit)}, needs ${opText(x)}`,
            };
          })}
        />
      )}
      {cand && dg && domains.length > 0 && (
        <ConMeters
          title={`${dg.label} by domain`}
          meta={cand.version}
          rows={domains.map((k) => {
            const b = cand.byDomain[k];
            const a = inUse && inUse !== cand ? inUse.byDomain[k] : undefined;
            const name = DOMAIN_LABEL[k as Domain] ?? k;
            return {
              key: k,
              label: a === undefined ? name : `${name} · ${signed(dg, b - a)} on ${inUse!.version}`,
              value: b,
              max: dg.unit === "%" ? 100 : dg.unit === "" ? 1 : Math.max(dg.threshold, ...domains.map((x) => cand.byDomain[x])) * 1.2,
              decimals: decOf(dg.unit),
              unit: unitOf(dg.unit),
              tone: (passes(dg, b) === false ? "warn" : "teal") as ConPartTone,
              title: a === undefined ? `${name}: ${fmtD(b)}` : `${name}: ${inUse!.version} ${fmtD(a)}, ${cand.version} ${fmtD(b)}`,
            };
          })}
        />
      )}
    </Console>
  );
}

function EvaluationsInner() {
  const now = useNow(30_000);
  const q = useMlEvaluations();
  const runs = useMlRuns();
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const params = useSearchParams();
  const router = useRouter();
  const [toast, setToast] = useState<string | null>(null);
  // what the agents run (AI model page): a base model that is also set there is named as such, so both pages agree
  const modelsQ = useQuery({ queryKey: ["agents", "models"], queryFn: () => agentsGet("models"), retry: false, refetchInterval: 30000 });
  const served = (name: string) => (modelsQ.data?.rca?.model === name ? "root cause" : modelsQ.data?.main?.model === name ? "main" : "");

  const head = <PageHead title="Evaluations" sub={SUB} />;
  const state = mlState(q, "evaluations", "audit", "Evaluations");
  if (state || !q.data)
    return (
      <>
        {head}
        {state}
      </>
    );

  const models = q.data;
  const m = models.find((x) => x.id === params.get("model")) ?? models.find((x) => x.decision?.state === "awaiting-approval") ?? models[0];
  const inUse = m?.versions.find((v) => v.state === "deployed");
  const method = (inUse?.run ? runs.data?.runs.find((r) => r.id === inUse.run)?.method : undefined) ?? "";
  if (!m)
    return (
      <>
        {head}
        <MlStale q={q} what="evaluations" />
        <Card>
          <Empty icon="audit" title="No model evaluated yet">
            A model version shows here once TOSSI has replayed it against this network&apos;s benchmark suites.
          </Empty>
        </Card>
      </>
    );

  return (
    <>
      {head}
      <EvalConsole models={models} m={m} runs={runs.data?.runs} stale={q.isError} isAdmin={isAdmin} />
      <MlStale q={q} what="evaluations" />
      {models.length > 1 && (
        <div className="t-ml-modelpick">
          <Seg<string> options={models.map((x) => ({ value: x.id, label: x.task || x.id }))} value={m.id} onChange={(id) => router.push(`/ml/evaluations?model=${encodeURIComponent(id)}`)} />
        </div>
      )}
      <div className="t-ml-model-head">
        <span className="t-ml-model-head__name">{m.task || m.id}</span>
        <span className="t-tag t-mono">{m.id}</span>
        {m.usedFor && <span className="t-ml-model-head__text">{m.usedFor}</span>}
      </div>
      <InUse key={`${m.id}:${inUse?.version ?? ""}`} m={m} method={method} served={served} isAdmin={isAdmin} onToast={setToast} />
      <div className="t-stack t-ml-evalstack">
        {m.decision?.state === "awaiting-approval" && <Decision key={`${m.id}:${m.decision.version}:${m.decision.replaces}`} m={m} isAdmin={isAdmin} onToast={setToast} />}
        <GateMatrix m={m} runs={runs.data?.runs} now={now} />
        <div className="t-ml-split">
          <ByDomain m={m} />
          <Suites m={m} />
        </div>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

export default function EvaluationsPage() {
  return (
    <Suspense fallback={null}>
      <EvaluationsInner />
    </Suspense>
  );
}
