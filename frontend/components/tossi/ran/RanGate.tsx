"use client";

import { useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import { Card, CardHead, Empty, clock, zoneOf } from "@/components/tossi/ui";
import { getRanToken, RanUnauthorized, setRanToken, useRanRefresh } from "@/utils/ran/api";

/** What a RAN page shows while the RAN backend cannot be read: it wants its access token, or it does not answer. */
export function RanProblem({ error, what }: { error: Error | null; what: string }) {
  const refresh = useRanRefresh();
  const [t, setT] = useState("");
  if (error instanceof RanUnauthorized)
    return (
      <Card>
        <CardHead title="TOSSI RAN needs its access token" />
        <form
          className="t-ran-gate"
          onSubmit={(e) => {
            e.preventDefault();
            setRanToken(t.trim());
            refresh();
          }}
        >
          <p>
            {/* a token this browser sent before: the backend has a new one (it restarted, or its token was changed) */}
            {getRanToken() ? "The RAN backend refused the token saved in this browser. " : ""}
            Enter the token <code className="t-mono">nms/run.sh</code> printed on the RAN server (also in <code className="t-mono">nms/var/token</code>).
            It stays in this browser.
          </p>
          <label className="t-field">
            <span className="t-field__label">Access token</span>
            <input className="t-input t-mono" type="password" autoComplete="off" value={t} onChange={(e) => setT(e.target.value)} />
          </label>
          <div>
            <button type="submit" className="t-btn t-btn--primary" disabled={!t.trim()}>
              Connect
            </button>
          </div>
        </form>
      </Card>
    );
  return (
    <Card>
      <CardHead title="TOSSI RAN not answering" />
      <Empty icon="radio" title={`No ${what}`}>
        {`The RAN backend did not answer${error?.message ? ` (${error.message})` : ""}. This page shows ${what} as soon as it does. Check that the RAN backend runs on the RAN server (nms/run.sh serve) and that this NMS was built with TOSSI_RAN_URL set to its address.`}
      </Empty>
    </Card>
  );
}

/**
 * Over a page whose numbers are from before: the RAN backend has not answered since `at` (its last answer, ms), or now
 * refuses this browser's token (then the token form, since only a new token brings the page back).
 */
export function RanStale({ show, at, error }: { show: boolean; at?: number; error?: Error | null }) {
  if (!show) return null;
  if (error instanceof RanUnauthorized) return <RanProblem error={error} what="new reports" />;
  return (
    <div className="t-banner t-banner--warn t-ranstale" role="status">
      <Icon.clock size={18} />
      {`${at ? `TOSSI RAN has not answered since ${clock(at)} ${zoneOf(at)}` : "TOSSI RAN is not answering"}. Everything below is its last known state.`}
    </div>
  );
}
