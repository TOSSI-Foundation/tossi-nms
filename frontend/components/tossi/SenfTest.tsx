// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// A sensing test from the NMS (operator 2026-11-28: the SenF measures nothing until an AF asks): the core deploy agent runs
// the test AF (image senf-af) beside the SenF for a few minutes as one of the AFs authorized in the settings; what it
// receives shows here. GET / POST /api/deploy/senf/test (start: admin). Nothing in the core changes but that one Job.
// Redesign 2026-12-05 (tossi-nms-ui-research/CORE-DESIGN.md): what a test needs as a checklist, Run, the last result.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ago, clock, stampZ, useNow } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { useAuth } from "@/utils/auth";
import { useCoreStatus } from "@/utils/coreStatus";
import { useSensingGnbs } from "@/components/tossi/SenfSettings";

type Pos = { obj: string; lat: number; lon: number; alt: number; speed_kmh?: number; heading_deg?: number };
type Note = { at: string; objects: number; report: string; terminated: string | null; positions: Pos[] };
type View = {
  ok: boolean; why?: string; state: "none" | "starting" | "running" | "done" | "failed"; server?: string; started?: string;
  subscribed?: boolean | null; answer?: string; notifications?: Note[]; ended?: string; errors?: string[];
};

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

const STATE: Record<View["state"], { tone: "ok" | "warn" | "danger" | "idle"; word: string }> = {
  none: { tone: "idle", word: "No test run yet" },
  starting: { tone: "warn", word: "Starting" },
  running: { tone: "ok", word: "Running" },
  done: { tone: "idle", word: "Finished" },
  failed: { tone: "danger", word: "Failed" },
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function SenfTest() {
  const admin = useAuth().user?.role === 1;
  const now = useNow(10_000);
  const [minutes, setMinutes] = useState("3");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const q = useQuery<View>({
    queryKey: ["deploy", "senf", "test"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/senf/test", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`The core deploy agent answered ${r.status}.`);
      return r.json();
    },
    refetchInterval: (qq) => (qq.state.data?.state === "running" || qq.state.data?.state === "starting" ? 3000 : 20000),
    retry: false,
  });
  // what a test needs, each from live data (operator 2026-11-28: "it should check that condition ... or give a disclaimer")
  const core = useCoreStatus();
  const senf = core.data?.nfs.find((x) => x.nf === "senf");
  const gq = useSensingGnbs();
  const sq = useQuery<{ afs: { afId: string; sensingTypes: string[] }[]; roll?: { state: string } }>({
    queryKey: ["deploy", "senf"],
    queryFn: async () => (await fetch("/api/deploy/senf", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: (qq) => (qq.state.data?.roll?.state === "running" ? 3000 : 30_000),
  });
  const gnbs = Number((senf?.kpis ?? {}).gnbs ?? 0);
  const tracker = (sq.data?.afs ?? []).find((a) => a.sensingTypes.includes("OBJECT_TRACKING"));
  const checks: { ok: boolean | null; text: string; todo: string }[] = [
    { ok: senf ? senf.answers : null, text: "The SenF is running.", todo: "Deploy TOSSI Core. The SenF is part of it." },
    { ok: sq.data ? sq.data.roll?.state !== "running" : null, text: "The SenF is not restarting.",
      todo: "It is restarting with newly saved settings. A test started now would reach the old SenF. Wait about 15 seconds." },
    { ok: gq.data ? gq.data.ok : null, text: "The SenF is this release's version.", todo: "Save the settings once. That updates the SenF, which takes about 15 seconds." },
    { ok: senf ? (senf.answers && !senf.why ? gnbs > 0 : gq.data?.ok ? (gq.data.gnbs ?? []).length > 0 : null) : null,
      text: gnbs ? `A sensing gNB is connected (${gnbs}).` : "A sensing gNB is connected.",
      todo: "Start a sensing stack under TOSSI RAN, such as senf-sensing-sim. The SenF measures only through sensing gNBs." },
    { ok: sq.data ? !!tracker : null, text: tracker ? `An application may track objects (${tracker.afId}).` : "An application may track objects.",
      todo: "In the settings, tick Track objects for an application, then save." },
  ];
  const ready = checks.every((c) => c.ok === true);
  const v = q.data;
  const running = v?.state === "running" || v?.state === "starting";

  const start = async () => {
    setBusy(true);
    setMsg(null);
    try {
      // where to sense: the AF's own area (the deploy agent's default), else the first sensing gNB's area
      const a = (gq.data?.gnbs ?? []).flatMap((g) => g.areas)[0];
      const r = await fetch("/api/deploy/senf/test", {
        method: "POST",
        headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ minutes: Number(minutes) || 3, ...(a ? { gnb_lat: a.lat, gnb_lon: a.lon, gnb_radius_m: a.radius_m || 3000 } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      setMsg(!r.ok || !j.ok ? { ok: false, text: `The test did not start: ${j.why || `the core deploy agent answered ${r.status}`}` } : { ok: true, text: j.note || "The test is starting." });
      q.refetch();
    } catch {
      setMsg({ ok: false, text: "The test did not start: the core deploy agent is not responding." });
    } finally {
      setBusy(false);
    }
  };

  const notes = v?.notifications ?? [];
  const last = notes[notes.length - 1];
  const st = v?.ok ? STATE[v.state] ?? STATE.none : null;
  const why = !admin ? "Only an admin can run a test." : running ? "A test is running." : !ready ? "The test needs every item on the checklist." : "";

  return (
    <section className="t-core-sec" aria-labelledby="senf-test">
      <div className="t-core-sec__head">
        <h2 id="senf-test">Sensing test</h2>
        <p>A test application asks the SenF to track objects for a few minutes. The counts above go up while it runs.</p>
        {st && <span className="t-senf-state"><State tone={st.tone}>{st.word}</State></span>}
      </div>
      {q.isError && <div className="t-banner t-banner--warn">The test could not be loaded. {(q.error as Error).message}</div>}
      <div className="t-core-sec__body t-senf-test">
        <div>
          <h3>Before a test</h3>
          <ul className="t-senf-checks" aria-label="What a sensing test needs">
            {checks.map((c) => (
              <li key={c.text}>
                <State tone={c.ok === true ? "ok" : c.ok === false ? "danger" : "idle"}>{c.text}</State>
                {c.ok === false && <span>{c.todo}</span>}
                {c.ok === null && <span>Not known yet. The SenF reports this once it runs this release&apos;s version.</span>}
              </li>
            ))}
          </ul>
        </div>
        <div className="t-senf-run">
          <h3>Run a test</h3>
          <label className="t-senf-dur">
            Length
            <select className="t-input" value={minutes} onChange={(e) => setMinutes(e.target.value)} disabled={!admin || busy || running}>
              {["1", "3", "5", "10"].map((m) => <option key={m} value={m}>{plural(Number(m), "minute")}</option>)}
            </select>
          </label>
          <button type="button" className="t-btn t-btn--primary" disabled={!!why || busy} onClick={start}>
            {busy ? "Starting…" : running ? "Test running…" : "Run test"}
          </button>
          {why && <p>{why}</p>}
          {msg && <p className={msg.ok ? "" : "t-sub-warn"} role="status">{msg.text}</p>}
          {v && !v.ok && ready && <p className="t-sub-warn">{v.why}</p>}
        </div>
      </div>
      {v?.ok && v.state !== "none" && (
        <div className="t-core-sec__body t-senf-result">
          <h3>{running ? "This test" : "Last test"}</h3>
          <p>
            {[
              v.started && `Started ${ago(v.started, now)}${v.server ? ` on ${v.server}` : ""}.`,
              v.subscribed === true ? `The SenF accepted the request${v.answer ? ` (${v.answer})` : ""}.` : v.subscribed === false ? `The SenF refused the request${v.answer ? ` (${v.answer})` : ""}.` : "Waiting for the SenF to accept the request.",
              `${plural(notes.length, "report")} received.`,
              v.ended,
            ].filter(Boolean).join(" ")}
          </p>
          {(v.errors ?? []).map((e) => <div key={e} className="t-banner t-banner--warn t-mono">{e}</div>)}
          {last && last.positions.length > 0 && (
            <>
              <h4>Positions in the last report, at <span title={stampZ(last.at)}>{clock(last.at)}</span></h4>
              <table className="t-core-mini">
                <thead>
                  <tr>
                    <th scope="col">Object</th>
                    <th scope="col">Latitude</th>
                    <th scope="col">Longitude</th>
                    <th scope="col">Altitude</th>
                    <th scope="col">Speed</th>
                    <th scope="col">Heading</th>
                  </tr>
                </thead>
                <tbody>
                  {last.positions.map((p) => (
                    <tr key={p.obj}>
                      <td className="t-mono">{p.obj}</td>
                      <td className="t-mono">{p.lat.toFixed(5)}</td>
                      <td className="t-mono">{p.lon.toFixed(5)}</td>
                      <td>{p.alt} m</td>
                      <td>{p.speed_kmh != null ? `${p.speed_kmh} km/h` : "Unknown"}</td>
                      <td>{p.heading_deg != null ? `${p.heading_deg}°` : "Unknown"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </section>
  );
}
