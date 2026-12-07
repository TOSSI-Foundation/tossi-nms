// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The SenF's site settings (TS 23.137): its service area and the AFs it authorizes — kept by the core deploy agent
// (GET / POST /api/deploy/senf, admin); Save applies them at once and only the SenF restarts. Redesign 2026-12-05
// (tossi-nms-ui-research/CORE-DESIGN.md): two small tables with headings and one Save.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";

type Area = { lat: string; lon: string; radius_m: string };
type Af = { afId: string; types: string[]; areas: number[] };
// the sensing types the SenF serves (tossi-senf internal/service/validate.go: the others are refused as unknown);
// tracking reports each object's position, altitude, speed and heading too
const TYPES = [
  { k: "OBJECT_DETECTION", label: "Detect objects" },
  { k: "OBJECT_TRACKING", label: "Track objects" },
];
type GnbArea = { lat: number; lon: number; radius_m?: number };
export type SensingGnb = { id: string; name?: string; areas: GnbArea[] };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

/** the gNBs sensing for the SenF and the areas they cover (the SenF's own list, through the NMS) */
export const useSensingGnbs = () =>
  useQuery<{ ok: boolean; why?: string; gnbs: SensingGnb[] }>({
    queryKey: ["sensing", "gnbs"],
    queryFn: async () => (await fetch("/api/sensing/gnbs", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: 30_000,
  });

type Saved = { service_area: { point: { lat: number; lon: number }; uncertainty: number }[]; afs: { afId: string; sensingTypes: string[]; allowedAreas?: { targetArea: { point: { lat: number; lon: number } } }[] }[]; roll?: { state: string } };

// the form's rows as the saved settings read
function formOf(d: Saved): { areas: Area[]; afs: Af[] } {
  const area = d.service_area ?? [];
  return {
    areas: area.map((a) => ({ lat: String(a.point.lat), lon: String(a.point.lon), radius_m: String(a.uncertainty) })),
    afs: (d.afs ?? []).map((a) => ({
      afId: a.afId, types: a.sensingTypes,
      areas: (a.allowedAreas ?? []).map((x) => area.findIndex((s) => s.point.lat === x.targetArea.point.lat && s.point.lon === x.targetArea.point.lon)).filter((i) => i >= 0),
    })),
  };
}

// what is wrong with the form, in one sentence, or ""
function problem(areas: Area[], afs: Af[]): string {
  const bad = (v: string, lo: number, hi: number) => v.trim() === "" || !Number.isFinite(Number(v)) || Number(v) < lo || Number(v) > hi;
  const i = areas.findIndex((a) => bad(a.lat, -90, 90) || bad(a.lon, -180, 180) || bad(a.radius_m, 1, 1e6));
  if (i >= 0) return `Area ${i + 1}: latitude is -90 to 90, longitude -180 to 180, and the radius 1 to 1,000,000 metres.`;
  const j = afs.findIndex((a) => !a.afId.trim());
  if (j >= 0) return `Application ${j + 1} needs an AF ID.`;
  const ids = afs.map((a) => a.afId.trim());
  const dup = ids.find((x, k) => ids.indexOf(x) !== k);
  if (dup) return `${dup} is listed twice.`;
  const none = afs.find((a) => !a.types.length);
  if (none) return `${none.afId} must be allowed to detect or track objects.`;
  return "";
}

export function SenfSettings() {
  const admin = useAuth().user?.role === 1;
  const q = useQuery<Saved>({
    queryKey: ["deploy", "senf"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/senf", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`The core deploy agent answered ${r.status}.`);
      return r.json();
    },
    retry: false,
    refetchInterval: (qq) => (qq.state.data?.roll?.state === "running" ? 3000 : 30_000),
  });
  const gq = useSensingGnbs();
  const gnbAreas = (gq.data?.gnbs ?? []).flatMap((g) => g.areas);
  const [areas, setAreas] = useState<Area[]>([]);
  const [afs, setAfs] = useState<Af[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = q.data ? formOf(q.data) : { areas: [], afs: [] };
  const changed = JSON.stringify({ areas, afs }) !== JSON.stringify(saved);
  useEffect(() => {
    if (!q.data) return;
    const f = formOf(q.data);
    setAreas(f.areas);
    setAfs(f.afs);
  }, [q.data]);

  const fromGnbs = () => {
    const xs = gnbAreas.map((a) => ({ lat: String(a.lat), lon: String(a.lon), radius_m: String(a.radius_m || 3000) }));
    setAreas(xs);
    setAfs((cur) => (cur.length ? cur.map((a) => ({ ...a, areas: xs.map((_, j) => j) })) : [{ afId: "utm-1", types: TYPES.map((t) => t.k), areas: xs.map((_, j) => j) }]));
    setNote({ ok: true, text: "Filled in from the sensing gNBs. Save to apply." });
  };
  const wrong = problem(areas, afs);
  const save = async () => {
    if (wrong) return setNote({ ok: false, text: wrong });
    setBusy(true);
    try {
      const r = await fetch("/api/deploy/senf", {
        method: "POST",
        headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
        body: JSON.stringify({ areas, afs: afs.map((a) => ({ afId: a.afId.trim(), sensingTypes: a.types, areas: a.areas })) }),
      });
      const j = await r.json().catch(() => ({}));
      const ok = r.ok && j.ok !== false;
      setNote({ ok, text: ok ? j.note || "Saved. The SenF restarts with the new settings, which takes about 15 seconds." : `Not saved: ${j.why || `the core deploy agent answered ${r.status}`}.` });
      if (ok) q.refetch();
    } catch {
      setNote({ ok: false, text: "Not saved: the core deploy agent is not responding." });
    } finally {
      setBusy(false);
    }
  };
  const setArea = (i: number, k: keyof Area, v: string) => setAreas((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const setAf = (i: number, f: (a: Af) => Af) => setAfs((xs) => xs.map((x, j) => (j === i ? f(x) : x)));
  const off = !admin || busy;

  return (
    <section className="t-core-sec" aria-labelledby="senf-set">
      <div className="t-core-sec__head">
        <h2 id="senf-set">Settings</h2>
        <p>Where the SenF senses, and which applications may ask it to.</p>
        <button type="button" className="t-btn t-btn--sm" disabled={off || !gnbAreas.length} onClick={fromGnbs}
          title={gnbAreas.length ? "Use the areas the sensing gNBs cover, and let one application (utm-1) detect and track there" : "No sensing gNB reports an area yet"}>
          Use the gNBs&apos; areas
        </button>
      </div>
      {q.isError && <div className="t-banner t-banner--warn">The settings could not be loaded. {(q.error as Error).message}</div>}
      <div className="t-core-sec__body t-senf-form">
        <div>
          <h3>Areas</h3>
          {areas.length === 0 ? (
            <p>No area is set, so the SenF serves any area.</p>
          ) : (
            <table className="t-core-mini t-senf-table">
              <thead>
                <tr>
                  <th scope="col">Area</th>
                  <th scope="col">Latitude</th>
                  <th scope="col">Longitude</th>
                  <th scope="col">Radius (m)</th>
                  <th scope="col"><span className="u-off-screen">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {areas.map((a, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td><input className="t-input" inputMode="decimal" value={a.lat} onChange={(e) => setArea(i, "lat", e.target.value)} disabled={off} aria-label={`Area ${i + 1} latitude`} /></td>
                    <td><input className="t-input" inputMode="decimal" value={a.lon} onChange={(e) => setArea(i, "lon", e.target.value)} disabled={off} aria-label={`Area ${i + 1} longitude`} /></td>
                    <td><input className="t-input" inputMode="numeric" value={a.radius_m} onChange={(e) => setArea(i, "radius_m", e.target.value)} disabled={off} aria-label={`Area ${i + 1} radius in metres`} /></td>
                    <td>
                      <button type="button" className="t-btn t-btn--sm" disabled={off} onClick={() => {
                        setAreas((xs) => xs.filter((_, j) => j !== i));
                        setAfs((xs) => xs.map((x) => ({ ...x, areas: x.areas.filter((k) => k !== i).map((k) => (k > i ? k - 1 : k)) })));
                      }}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button type="button" className="t-btn t-btn--sm t-senf-add" disabled={off} onClick={() => {
            // a new area applies to every application listed (the table has no per-application areas)
            setAfs((xs) => xs.map((x) => ({ ...x, areas: [...x.areas, areas.length] })));
            setAreas((xs) => [...xs, { lat: "", lon: "", radius_m: "3000" }]);
          }}>Add an area</button>
        </div>
        <div>
          <h3>Applications allowed to ask (AFs)</h3>
          {afs.length === 0 ? (
            <p>No application is allowed, so the SenF refuses every request.</p>
          ) : (
            <table className="t-core-mini t-senf-table">
              <thead>
                <tr>
                  <th scope="col">AF ID</th>
                  {TYPES.map((t) => <th key={t.k} scope="col">{t.label}</th>)}
                  <th scope="col"><span className="u-off-screen">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {afs.map((a, i) => (
                  <tr key={i}>
                    <td><input className="t-input" value={a.afId} placeholder="utm-1" onChange={(e) => setAf(i, (x) => ({ ...x, afId: e.target.value }))} disabled={off} aria-label={`Application ${i + 1} AF ID`} /></td>
                    {TYPES.map((t) => (
                      <td key={t.k} className="t-senf-tick">
                        <input type="checkbox" checked={a.types.includes(t.k)} disabled={off} aria-label={`${a.afId || `Application ${i + 1}`}: ${t.label.toLowerCase()}`}
                          onChange={(e) => setAf(i, (x) => ({ ...x, types: e.target.checked ? [...x.types, t.k] : x.types.filter((y) => y !== t.k) }))} />
                      </td>
                    ))}
                    <td><button type="button" className="t-btn t-btn--sm" disabled={off} onClick={() => setAfs((xs) => xs.filter((_, j) => j !== i))}>Remove</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button type="button" className="t-btn t-btn--sm t-senf-add" disabled={off}
            onClick={() => setAfs((xs) => [...xs, { afId: "", types: TYPES.map((t) => t.k), areas: areas.map((_, j) => j) }])}>Add an application</button>
          {afs.length > 0 && areas.length > 0 && afs.every((a) => areas.every((_, j) => a.areas.includes(j))) && <p>Each application may sense in every area listed.</p>}
        </div>
      </div>
      <div className="t-core-sec__foot">
        <button type="button" className="t-btn t-btn--primary" disabled={off || !changed} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        {note ? (
          <span className={note.ok ? "" : "t-sub-warn"} role="status">{note.text}</span>
        ) : !admin ? (
          <span>Only an admin can change these settings.</span>
        ) : q.data?.roll?.state === "running" ? (
          <span>The SenF is restarting with the saved settings.</span>
        ) : (
          <span>Saving restarts only the SenF, which takes about 15 seconds.</span>
        )}
      </div>
    </section>
  );
}
