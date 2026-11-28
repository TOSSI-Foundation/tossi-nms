"use client";

// A sensing test from the NMS (operator 2026-11-28: the SenF measures nothing until an AF asks): the core deploy agent runs
// the test AF (image senf-af) beside the SenF for a few minutes as one of the AFs authorized above; what it receives
// shows here. GET / POST /api/deploy/senf/test (start: admin). Nothing in the core changes but that one Job.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { useAuth } from "@/utils/auth";
import { useCoreStatus } from "@/utils/coreStatus";
import { SensingMap } from "./SensingMap";
import { OverTime, RangeDoppler } from "./SensingCharts";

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

const TONE = { none: "idle", starting: "info", running: "ok", done: "idle", failed: "danger" } as const;

async function gnbArea(): Promise<Record<string, number>> {
  try {
    const j = await (await fetch("/api/sensing/gnbs", { headers: { Authorization: "Bearer " + token() } })).json();
    const a = (j.gnbs ?? []).flatMap((g: { areas: { lat: number; lon: number; radius_m?: number }[] }) => g.areas)[0];
    return a ? { gnb_lat: a.lat, gnb_lon: a.lon, gnb_radius_m: a.radius_m || 3000 } : {};
  } catch {
    return {};
  }
}

export function SenfTest() {
  const admin = useAuth().user?.role === 1;
  const [minutes, setMinutes] = useState("3");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const q = useQuery<View>({
    queryKey: ["deploy", "senf", "test"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/senf/test", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`the core deploy agent answered ${r.status}`);
      return r.json();
    },
    refetchInterval: (qq) => (qq.state.data?.state === "running" || qq.state.data?.state === "starting" ? 3000 : 20000),
    retry: false,
  });
  const start = async () => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const r = await fetch("/api/deploy/senf/test", {
        method: "POST",
        headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        // where to sense: the AF's own area (the deploy agent's default), else the first sensing gNB's area
        body: JSON.stringify({ minutes: Number(minutes) || 3, ...(await gnbArea()) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) setErr(j.why || `the core deploy agent answered ${r.status}`);
      else setMsg(j.note);
      q.refetch();
    } catch {
      setErr("The core deploy agent cannot be reached.");
    } finally {
      setBusy(false);
    }
  };
  const v = q.data;
  // what a test needs, each from live data (operator 2026-11-28: "it should check that condition ... or give a disclaimer")
  const core = useCoreStatus();
  const senf = core.data?.nfs.find((x) => x.nf === "senf");
  const gq = useQuery<{ ok: boolean; why?: string; gnbs: { areas: { lat: number; lon: number; radius_m?: number }[] }[] }>({
    queryKey: ["sensing", "gnbs"],
    queryFn: async () => (await fetch("/api/sensing/gnbs", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: 30_000,
  });
  const sq = useQuery<{ afs: { afId: string; sensingTypes: string[] }[]; roll?: { state: string } }>({
    queryKey: ["deploy", "senf"],
    queryFn: async () => (await fetch("/api/deploy/senf", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: (qq) => (qq.state.data?.roll?.state === "running" ? 3000 : 30_000),
  });
  const gnbs = Number((senf?.kpis ?? {}).gnbs ?? 0);
  const tracker = (sq.data?.afs ?? []).find((a) => a.sensingTypes.includes("OBJECT_TRACKING"));
  const checks: { ok: boolean | null; text: string; todo: string }[] = [
    { ok: senf ? senf.answers : null, text: "the SenF runs", todo: "Deploy › TossiCore (the SenF comes with it)" },
    { ok: sq.data ? sq.data.roll?.state !== "running" : null, text: "the SenF is not restarting",
      todo: "it restarts with the settings just saved: a test started now would go with the old pod (about 15 s)" },
    { ok: gq.data ? gq.data.ok : null, text: "the SenF is this release's build", todo: "press Save above once: it updates the SenF (about 15 s)" },
    { ok: senf ? (senf.answers && !senf.why ? gnbs > 0 : gq.data?.ok ? (gq.data.gnbs ?? []).length > 0 : null) : null,
      text: `a sensing gNB is connected${gnbs ? ` (${gnbs})` : ""}`, todo: "start a sensing stack: TOSSI RAN › senf-sensing-sim (the SenF measures only through sensing gNBs)" },
    { ok: sq.data ? !!tracker : null, text: `an AF may track${tracker ? ` (${tracker.afId})` : ""}, saved`, todo: "tick object tracking for an AF above, then Save" },
  ];
  const ready = checks.every((c) => c.ok === true);
  const notes = v?.notifications ?? [];
  const last = notes[notes.length - 1];
  return (
    <Card>
      <CardHead title="Sensing test" meta={v && v.ok ? <Pill tone={TONE[v.state] ?? "idle"}>{v.state === "none" ? "not run" : v.state}</Pill> : undefined} />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        <div className="t-faint">
          A test AF asks the SenF to track objects in the AF&apos;s area for a few minutes, as one of the AFs above that may track
          (OBJECT_TRACKING). The SenF&apos;s measurements count on this page while it runs.
        </div>
        {q.isError && <div className="t-banner t-banner--warn">{(q.error as Error).message}</div>}
        <ul className="t-senfchecks" aria-label="What a sensing test needs">
          {checks.map((c) => (
            <li key={c.text} className={c.ok === true ? "is-ok" : c.ok === false ? "is-bad" : ""}>
              <b>{c.ok === true ? "✓" : c.ok === false ? "✗" : "…"}</b> {c.text}
              {c.ok === false && <span> — {c.todo}</span>}
              {c.ok === null && <span> — not known yet (the SenF tells it once it is this release&apos;s build)</span>}
            </li>
          ))}
        </ul>
        {v && !v.ok && ready && <div className="t-banner t-banner--warn">{v.why}</div>}
        {err && <div className="t-banner t-banner--warn">{err}</div>}
        {msg && <div className="t-faint">{msg}</div>}
        <div className="t-row" style={{ gap: 8, alignItems: "center" }}>
          <label className="t-row" style={{ gap: 6, alignItems: "center" }}>
            <span>Minutes</span>
            <input className="t-input" style={{ width: 70 }} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} aria-label="Minutes" />
          </label>
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy || v?.state === "running" || !ready}
            title={!admin ? "Only an admin starts a test" : v?.state === "running" ? "A test is running" : !ready ? "Not ready: see the checks above" : "Start a sensing test"} onClick={start}>
            {busy ? "Starting…" : v?.state === "running" ? "Running…" : "Run a sensing test"}
          </button>
        </div>
        {v?.ok && v.state !== "none" && (
          <div className="t-stack" style={{ gap: 4 }}>
            <div>
              {v.subscribed === true ? "Subscribed" : v.subscribed === false ? "Refused by the SenF" : "Subscribing…"}
              {v.answer ? <span className="t-faint t-mono"> · {v.answer}</span> : null}
              {v.server ? <span className="t-faint"> · core on {v.server}</span> : null}
            </div>
            <div>
              <b>{notes.length}</b> notification{notes.length === 1 ? "" : "s"}
              {last ? <span className="t-faint"> · last {last.at}: {last.objects} object{last.objects === 1 ? "" : "s"}</span> : null}
            </div>
            {last?.positions.map((p) => (
              <div key={p.obj} className="t-faint t-mono">{p.obj} · lat {p.lat.toFixed(5)} lon {p.lon.toFixed(5)} · alt {p.alt} m{p.speed_kmh != null ? ` · ${p.speed_kmh} km/h @${p.heading_deg}°` : ""}</div>
            ))}
            <div className="t-sensviews">
              {(() => {
                const a = (gq.data?.gnbs ?? []).flatMap((g) => g.areas)[0];
                return a && notes.length > 0 ? <SensingMap center={{ lat: a.lat, lon: a.lon, radius_m: a.radius_m || 1000 }} notes={notes} /> : null;
              })()}
              <RangeDoppler live={v.state === "running"} />
              <OverTime notes={notes} pick={(p) => p.alt} label="Altitude" unit="m" />
              <OverTime notes={notes} pick={(p) => p.speed_kmh} label="Speed" unit="km/h" />
            </div>
            {(v.errors ?? []).map((e) => <div key={e} className="t-banner t-banner--warn t-mono">{e}</div>)}
            {v.ended && <div className="t-faint">{v.ended}</div>}
          </div>
        )}
      </div>
    </Card>
  );
}
