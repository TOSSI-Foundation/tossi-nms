// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// TossiCore and TossiRAN, connected or not: for every RAN stack running on a server and every TossiCore, the deploy
// agent (ranlink.py) says whether they work together and, when they do not, what connecting them changes, on which
// server, what the operator will notice (a gNB restart) and how the result is checked. Only an admin connects them.
// Shown on both Deploy tabs (TossiCore and TossiRAN), so it is found whichever was deployed first.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead } from "@/components/tossi/ui";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { useAuth } from "@/utils/auth";
import { connectLink, getLinks, type LinkOffer, type LinkRow, type LinksView } from "@/utils/deploy";

const STACK = (o: LinkOffer) => o.ran.stack ?? (o.ran.foreign ? `gNB of ${o.ran.releases[0] ?? "?"}` : o.ran.candidates.join(" / "));

function ChangeTable({ o }: { o: LinkOffer }) {
  const groups: { where: string; rows: LinkRow[] }[] = [
    { where: `On ${o.ran.where}: ${o.ran.ue_only ? "the simulated UEs' settings" : "the gNB's settings"}`, rows: o.changes.ran.filter((r) => !r.same) },
    { where: `On ${o.ran.where}: its network`, rows: o.changes.network },
    { where: `On ${o.core.where}: TossiCore`, rows: o.changes.core },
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

// one that cannot be connected from here (deployed outside TossiRAN, or its stack not known): one line, what it uses,
// what it would need, and why it is not done here; nothing promised
function Cannot({ o }: { o: LinkOffer }) {
  const need = [...o.changes.ran.filter((r) => !r.same), ...o.changes.network].map((r) => `${r.what} ${r.new}`);
  return (
    <div className="t-banner t-banner--warn" style={{ marginBottom: 16, display: "block" }}>
      <strong>{o.why}</strong> {need.length > 0 && <>To use TossiCore it needs: {need.join(", ")}. </>}
      {o.cannot.charAt(0).toUpperCase() + o.cannot.slice(1)}.
    </div>
  );
}

function Offer({ o, isAdmin, busy, onConnect }: { o: LinkOffer; isAdmin: boolean; busy: boolean; onConnect: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  const same = o.changes.ran.filter((r) => r.same);
  const name = STACK(o);
  if (!o.can_apply) return <Cannot o={o} />;
  return (
    <Card className="t-boxcard" style={{ marginBottom: 16 }}>
      <CardHead title={`Connect ${name} on ${o.ran.where} to TossiCore on ${o.core.where}`} meta={o.ran.desc || undefined} />
      <div className="t-card__body" style={{ display: "grid", gap: 14 }}>
        <div>{o.why}</div>
        <ChangeTable o={o} />
        {same.length > 0 && (
          <div className="t-muted">
            Already the same, not changed: {same.map((r) => `${r.what} ${r.now}`).join(" · ")}
          </div>
        )}
        {o.impact && (
          <div>
            <div className="t-section-title" style={{ margin: "0 0 4px" }}>
              What you will notice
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
        {asking ? (
            <ConfirmBox
              question={`Connect ${name} on ${o.ran.where} to TossiCore on ${o.core.where} now?`}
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
          ) : isAdmin ? (
            <div>
              <button type="button" className="t-btn t-btn--primary" disabled={busy} onClick={() => setAsking(true)}>
                Connect {name} to TossiCore
              </button>
            </div>
          ) : (
            <div className="t-muted">An admin can connect them.</div>
          )}
      </div>
    </Card>
  );
}

export function CoreRanLinks() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const [err, setErr] = useState("");
  const q = useQuery<LinksView, Error>({
    queryKey: ["deploy", "links"],
    queryFn: () => getLinks(),
    retry: false,
    refetchInterval: (x) => (x.state.data?.job?.state === "running" ? 2000 : 15000),
  });
  if (q.isError) {
    return (
      <div className="t-muted" style={{ marginBottom: 16 }}>
        TossiCore and TossiRAN: not read ({q.error.message})
      </div>
    );
  }
  if (!q.data) return null;
  const v = q.data;
  // only RAN stacks deployed by TossiRAN: a RAN the agents merely found (one deployed some other way) is not shown
  // an answer without the lists (an older deploy agent) shows nothing here: never a page that stops working
  const mine = (v.offers ?? []).filter((o) => !o.ran?.foreign);
  const errors = v.errors ?? [];
  const open = mine.filter((o) => o.status !== "linked");
  const linked = mine.filter((o) => o.status === "linked");
  const job = v.job;
  const running = job?.state === "running";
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
            title={running ? "Connecting a RAN to TossiCore" : job.state === "ok" ? "Connected" : "Connecting stopped"}
            meta={job.id.split("|").filter(Boolean).reverse().join(" on ")}
          />
          <div className="t-card__body">
            <pre className="t-term" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
              {job.lines.join("\n")}
            </pre>
          </div>
        </Card>
      )}
      {err && <div className="t-banner t-banner--down" style={{ marginBottom: 16 }}>{err}</div>}
      {open.map((o) => (
        <Offer key={o.id} o={o} isAdmin={isAdmin} busy={running} onConnect={() => connect(o.id)} />
      ))}
      {linked.length > 0 && (
        // one stack per line (operator 2026-11-29: not every stack in one run-on sentence)
        <div className="t-banner t-banner--ok t-links" style={{ marginBottom: errors.length ? 8 : 0 }}>
          <div className="t-links__head">Connected to TossiCore</div>
          <ul className="t-links__list">
            {linked.map((o) => (
              <li key={o.id}>
                <b>{STACK(o)}</b>
                <span className="t-faint"> on {o.ran.where}</span>
                <span className="t-links__arrow" aria-hidden> → </span>
                <span>TossiCore on {o.core.where}</span>
                <span className="t-links__facts t-mono">AMF {o.core.amf} · PLMN {o.core.plmn} · TAC {o.core.tac}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {errors.length > 0 && (
        <div className="t-faint" style={{ fontSize: 13, marginTop: 8 }}>
          Not read: {errors.join(" · ")}
        </div>
      )}
    </div>
  );
}
