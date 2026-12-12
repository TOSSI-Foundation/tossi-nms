// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// TOSSI Core and TOSSI RAN, connected or not: for every RAN stack running on a server and every TOSSI Core, the deploy
// agent (ranlink.py) says whether they work together and, when they do not, what connecting them changes, on which
// server, what the operator will notice (a gNB restart) and how the result is checked. Only an admin connects them.
// Shown on both Deploy tabs (TOSSI Core and TOSSI RAN), so it is found whichever was deployed first.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead } from "@/components/tossi/ui";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { useAuth } from "@/utils/auth";
import { useRanPoll } from "@/utils/ran/api";
import { connectLink, getLinks, stopLink, type LinkOffer, type LinkRow, type LinksView } from "@/utils/deploy";

const STACK = (o: LinkOffer) => o.ran.stack ?? (o.ran.foreign ? `gNB of ${o.ran.releases[0] ?? "?"}` : o.ran.candidates.join(" / "));

function ChangeTable({ o }: { o: LinkOffer }) {
  const groups: { where: string; rows: LinkRow[] }[] = [
    { where: `On ${o.ran.where}: ${o.ran.ue_only ? "the simulated UEs' settings" : "the gNB's settings"}`, rows: o.changes.ran.filter((r) => !r.same) },
    { where: `On ${o.ran.where}: its network`, rows: o.changes.network },
    { where: `On ${o.core.where}: TOSSI Core`, rows: o.changes.core },
  ].filter((g) => g.rows.length);
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t-table">
        <thead>
          <tr>
            <th>What changes</th>
            <th>Now</th>
            <th>After connecting</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => [
            <tr key={g.where}>
              <td colSpan={3} style={{ fontWeight: 600, background: "var(--surface-muted)" }}>
                {g.where}
              </td>
            </tr>,
            ...g.rows.map((r) => (
              <tr key={g.where + r.what}>
                <td>
                  <div>{r.what}</div>
                  <div className="t-faint" style={{ fontSize: 13 }}>
                    {r.about}
                  </div>
                </td>
                <td className="t-mono">{r.now}</td>
                <td className="t-mono" style={{ fontWeight: 600 }}>
                  {r.new}
                </td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
  );
}

// one that cannot be connected from here (deployed outside TOSSI RAN, or its stack not known): one line, what it uses,
// what it would need, and why it is not done here; nothing promised
function Cannot({ o }: { o: LinkOffer }) {
  const need = [...o.changes.ran.filter((r) => !r.same), ...o.changes.network].map((r) => `${r.what} ${r.new}`);
  return (
    <div className="t-banner t-banner--warn" style={{ marginBottom: 16, display: "block" }}>
      <strong>{o.why}</strong> {need.length > 0 && <>To use TOSSI Core it needs: {need.join(", ")}. </>}
      {o.cannot.charAt(0).toUpperCase() + o.cannot.slice(1)}.
    </div>
  );
}

// offers the operator hid, by id, in this browser (operator 2026-12-05: a whole box of details on top of the Deploy
// page, with no way to fold or hide it)
const HIDDEN = "tossi-hidden-ran-offers";
const hiddenIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(HIDDEN) || "[]");
  } catch {
    return [];
  }
};
const setHidden = (ids: string[]) => {
  try {
    localStorage.setItem(HIDDEN, JSON.stringify(ids));
  } catch {
    // no storage: hidden until the page is reloaded
  }
};

function Offer({ o, isAdmin, busy, onConnect, onHide }: { o: LinkOffer; isAdmin: boolean; busy: boolean; onConnect: () => Promise<unknown>; onHide: () => void }) {
  const [asking, setAsking] = useState(false);
  const [details, setDetails] = useState(false);
  const same = o.changes.ran.filter((r) => r.same);
  const name = STACK(o);
  if (!o.can_apply) return <Cannot o={o} />;
  // one line: what it is and the action; everything else only when asked for
  return (
    <div className="t-banner" role="status" style={{ marginBottom: 16, display: "block" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <span style={{ flex: "1 1 320px" }}>
          <b>{name}</b> on {o.ran.where} uses another core. Connect it to TOSSI Core on {o.core.where}?
        </span>
        {isAdmin && !asking && (
          <button type="button" className="t-btn t-btn--primary" disabled={busy} onClick={() => setAsking(true)}>
            Connect
          </button>
        )}
        <button type="button" className="t-btn" onClick={() => setDetails(!details)} aria-expanded={details}>
          {details ? "Hide details" : "Details"}
        </button>
        <button type="button" className="t-btn" onClick={onHide}>
          Hide
        </button>
      </div>
      {asking && (
        <div style={{ marginTop: 12 }}>
          <ConfirmBox
            question={`Connect ${name} on ${o.ran.where} to TOSSI Core on ${o.core.where} now?`}
            detail={o.impact}
            yes={`Yes, connect ${name}`}
            danger={false}
            busy={busy}
            onYes={async () => {
              await onConnect();
              setAsking(false);
            }}
            onCancel={() => setAsking(false)}
          />
        </div>
      )}
      {!isAdmin && <div className="t-muted" style={{ marginTop: 6 }}>An admin can connect them.</div>}
      {details && (
      <div style={{ display: "grid", gap: 14, marginTop: 12 }}>
        <div>{o.why}</div>
        <ChangeTable o={o} />
        {same.length > 0 && (
          <div className="t-muted">
            Already the same, not changed: {same.map((r) => `${r.what} ${r.now}`).join(", ")}
          </div>
        )}
        {o.impact && (
          <div>
            <div className="t-section-title" style={{ margin: "0 0 4px" }}>
              Expected impact
            </div>
            {o.impact}
          </div>
        )}
        <div>
          <div className="t-section-title" style={{ margin: "0 0 4px" }}>
            Checked after connecting
          </div>
          <ol style={{ margin: 0, paddingLeft: 20 }}>
            {o.checks.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
        </div>
      </div>
      )}
    </div>
  );
}

export function CoreRanLinks() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const [err, setErr] = useState("");
  const [hidden, setHiddenState] = useState<string[]>(() => (typeof window === "undefined" ? [] : hiddenIds()));
  const [confirmStop, setConfirmStop] = useState(false);
  const hide = (ids: string[]) => {
    setHidden(ids);
    setHiddenState(ids);
  };
  const q = useQuery<LinksView, Error>({
    queryKey: ["deploy", "links"],
    queryFn: () => getLinks(),
    retry: false,
    refetchInterval: (x) => (x.state.data?.job?.state === "running" ? 2000 : 15000),
  });
  // a RAN stack stopped, deployed or connected: the links are read again when its job ends, and once more after the
  // deploy agent's 20 s view (operator 2026-12-06: "after I stopped my RAN, Connected was still showing")
  const ranJobs = useRanPoll<{ id: string; state: string; ended: number | null }[]>("/api/deploy/jobs?limit=5", 5000);
  const lastRan = (Array.isArray(ranJobs.data) ? ranJobs.data : []).find((j) => j.ended);
  const ranEnded = lastRan ? `${lastRan.id}:${lastRan.ended}` : "";
  useEffect(() => {
    if (!ranEnded) return;
    const again = () => {
      qc.invalidateQueries({ queryKey: ["deploy", "links"] });
      qc.invalidateQueries({ queryKey: ["deploy", "prepare"] });
    };
    again();
    const t = setTimeout(again, 25000);
    return () => clearTimeout(t);
  }, [ranEnded, qc]);
  // a connect that has just ended: every view of that link reads it again now (operator 2026-12-06: the RAN page's own
  // Connect box still offered Connect for up to 30 s after the one above had connected). Before any early return.
  const lastJob = q.data?.job;
  const ended = lastJob && lastJob.state !== "running" ? `${lastJob.id}:${lastJob.state}` : "";
  useEffect(() => {
    if (!ended) return;
    qc.invalidateQueries({ queryKey: ["deploy", "prepare"] });
    qc.invalidateQueries({ queryKey: ["deploy", "targets"] });
    qc.invalidateQueries({ queryKey: ["ran"] });
  }, [ended, qc]);
  if (q.isError) {
    return (
      <div className="t-muted" style={{ marginBottom: 16 }}>
        TOSSI Core and TOSSI RAN: not read ({q.error.message})
      </div>
    );
  }
  if (!q.data) return null;
  const v = q.data;
  // only RAN stacks deployed by TOSSI RAN: a RAN the agents merely found (one deployed some other way) is not shown
  // an answer without the lists (an older deploy agent) shows nothing here: never a page that stops working
  const mine = (v.offers ?? []).filter((o) => !o.ran?.foreign);
  const errors = v.errors ?? [];
  const open = mine.filter((o) => o.status !== "linked");
  const linked = mine.filter((o) => o.status === "linked");
  const job = v.job;
  const running = job?.state === "running";
  // a running link job holds every TOSSI Core deploy back: it can be stopped here (live 12-12: "Connect UE sim" waited
  // on a UE that could get no data, Deploy did nothing, and there was no way to stop it)
  const stop = async () => {
    setErr("");
    setConfirmStop(false);
    try {
      await stopLink();
    } catch (e) {
      setErr((e as Error).message);
    }
    await qc.invalidateQueries({ queryKey: ["deploy", "links"] });
  };
  const connect = async (id: string) => {
    setErr("");
    try {
      await connectLink(id);
    } catch (e) {
      setErr((e as Error).message);
    }
    await qc.invalidateQueries({ queryKey: ["deploy", "links"] });
  };
  return (
    <div style={{ marginBottom: 16 }}>
      {job && (
        <Card bar={job.state === "failed" ? "rose" : "navy"} style={{ marginBottom: 16 }}>
          <CardHead
            title={running ? "Connecting a RAN to TOSSI Core" : job.state === "ok" ? "Connected" : job.state === "cancelled" ? "Stopped" : "Connecting stopped"}
            meta={job.id.split("|").filter(Boolean).reverse().join(" on ")}
          />
          <div className="t-card__body">
            {running && isAdmin && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
                <span className="t-muted" style={{ marginRight: "auto" }}>
                  TOSSI Core deploys wait until this ends. Stop ends it at its next step; what it already did stays.
                </span>
                {confirmStop && (
                  <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setConfirmStop(false)}>
                    Keep running
                  </button>
                )}
                <button type="button" className={`t-btn t-btn--sm ${confirmStop ? "t-btn--danger" : ""}`}
                  onClick={() => (confirmStop ? stop() : setConfirmStop(true))}>
                  {confirmStop ? "Stop it" : "Stop"}
                </button>
              </div>
            )}
            <pre className="t-term" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
              {job.lines.join("\n")}
            </pre>
          </div>
        </Card>
      )}
      {err && <div className="t-banner t-banner--down" style={{ marginBottom: 16 }}>{err}</div>}
      {open.filter((o) => !hidden.includes(o.id)).map((o) => (
        <Offer key={o.id} o={o} isAdmin={isAdmin} busy={running} onConnect={() => connect(o.id)} onHide={() => hide([...hidden, o.id])} />
      ))}
      {open.some((o) => hidden.includes(o.id)) && (
        <div className="t-faint" style={{ fontSize: 13, marginBottom: 8 }}>
          {open.filter((o) => hidden.includes(o.id)).length} RAN not connected to TOSSI Core (hidden) ·{" "}
          <button type="button" className="t-linkbtn" onClick={() => hide(hidden.filter((id) => !open.some((o) => o.id === id)))}>
            show
          </button>
        </div>
      )}
      {linked.length > 0 && (
        // one stack per line (operator 2026-11-29: not every stack in one run-on sentence)
        <div className="t-banner t-banner--ok t-links" style={{ marginBottom: errors.length ? 8 : 0 }}>
          <div className="t-links__head">Connected to TOSSI Core</div>
          <ul className="t-links__list">
            {linked.map((o) => (
              <li key={o.id}>
                <b>{STACK(o)}</b>
                <span className="t-faint"> on {o.ran.where}</span>
                <span className="t-links__arrow" aria-hidden> → </span>
                <span>TOSSI Core on {o.core.where}</span>
                <span className="t-links__facts t-mono">AMF {o.core.amf}, PLMN {o.core.plmn}, TAC {o.core.tac}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {errors.length > 0 && (
        <div className="t-faint" style={{ fontSize: 13, marginTop: 8 }}>
          Not read: {errors.join(", ")}
        </div>
      )}
    </div>
  );
}
