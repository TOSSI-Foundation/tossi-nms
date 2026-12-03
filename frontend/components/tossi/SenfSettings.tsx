// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The SenF's site settings (TS 23.137): its service area and the AFs it authorizes — kept by the core deploy agent
// (GET / POST /api/deploy/senf, admin) and rolled out with the next Deploy › TossiCore (only the SenF changes).
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead } from "@/components/tossi/ui";
import { useAuth } from "@/utils/auth";

type Area = { lat: string; lon: string; radius_m: string };
type Af = { afId: string; types: string[]; areas: number[] };
// the sensing types the SenF serves (tossi-senf internal/service/validate.go: the others are refused as unknown);
// tracking reports each object's position, altitude, speed and heading too
const TYPES = ["OBJECT_DETECTION", "OBJECT_TRACKING"];
type GnbArea = { lat: number; lon: number; radius_m?: number };
type Gnb = { id: string; name?: string; areas: GnbArea[] };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export function SenfSettings() {
  const admin = useAuth().user?.role === 1;
  const q = useQuery<{ service_area: { point: { lat: number; lon: number }; uncertainty: number }[]; afs: { afId: string; sensingTypes: string[]; allowedAreas?: { targetArea: { point: { lat: number; lon: number } } }[] }[] }>({
    queryKey: ["deploy", "senf"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/senf", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`the core deploy agent answered ${r.status}`);
      return r.json();
    },
    retry: false,
  });
  // the gNBs sensing for the SenF and the areas they cover (the SenF's own list, through the NMS): the defaults
  const gq = useQuery<{ ok: boolean; why?: string; gnbs: Gnb[] }>({
    queryKey: ["sensing", "gnbs"],
    queryFn: async () => (await fetch("/api/sensing/gnbs", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: 30_000,
  });
  const gnbAreas = (gq.data?.gnbs ?? []).flatMap((g) => g.areas);
  const useDefaults = () => {
    const xs = gnbAreas.map((a) => ({ lat: String(a.lat), lon: String(a.lon), radius_m: String(a.radius_m || 3000) }));
    setAreas(xs);
    setAfs([{ afId: "utm-1", types: [...TYPES], areas: xs.map((_, j) => j) }]);
    setNote("filled from the sensing gNBs: Save applies it");
  };
  const [areas, setAreas] = useState<Area[]>([]);
  const [afs, setAfs] = useState<Af[]>([]);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!q.data) return;
    setAreas(q.data.service_area.map((a) => ({ lat: String(a.point.lat), lon: String(a.point.lon), radius_m: String(a.uncertainty) })));
    setAfs(q.data.afs.map((a) => ({ afId: a.afId, types: a.sensingTypes, areas: (a.allowedAreas ?? []).map((x) => q.data!.service_area.findIndex((s) => s.point.lat === x.targetArea.point.lat && s.point.lon === x.targetArea.point.lon)).filter((i) => i >= 0) })));
  }, [q.data]);
  const save = async () => {
    const r = await fetch("/api/deploy/senf", {
      method: "POST",
      headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: JSON.stringify({ areas, afs: afs.map((a) => ({ afId: a.afId, sensingTypes: a.types, areas: a.areas })) }),
    });
    const j = await r.json().catch(() => ({}));
    setNote(r.ok ? j.note : j.why || `answered ${r.status}`);
    if (r.ok) q.refetch();
  };
  const setArea = (i: number, k: keyof Area, v: string) => setAreas((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <Card bar="steel" style={{ marginTop: 16 }}>
      <CardHead title="Service area and authorized AFs" meta={<span className="t-faint">Save applies it at once: only the SenF restarts</span>} />
      <div className="t-card__body" style={{ display: "grid", gap: 10 }}>
        {q.isError && <div className="t-banner t-banner--warn">{(q.error as Error).message}</div>}
        <div className="t-faint">
          {gq.data?.ok
            ? gq.data.gnbs.length
              ? `Sensing gNBs: ${gq.data.gnbs.map((g) => `${g.name || g.id}${g.areas[0] ? ` at ${g.areas[0].lat.toFixed(5)}, ${g.areas[0].lon.toFixed(5)}${g.areas[0].radius_m ? `, ${g.areas[0].radius_m} m` : ""}` : ""}`).join("; ")}`
              : "No gNB senses for the SenF yet: deploy a sensing stack (TOSSI RAN), then its area shows here."
            : gq.data?.why ?? "Reading the sensing gNBs…"}
        </div>
        <div>
          <button type="button" className="t-btn t-btn--sm" disabled={!admin || !gnbAreas.length} title={gnbAreas.length ? "The sensing gNBs' areas and an AF utm-1 that may detect and track" : "No sensing gNB reports an area yet"} onClick={useDefaults}>
            Use defaults
          </button>
        </div>
        <b>Areas</b>
        {areas.length === 0 && <span className="t-faint">None: the SenF serves any area.</span>}
        {areas.map((a, i) => (
          <div key={i} className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="t-faint">#{i + 1}</span>
            <input className="t-input" style={{ width: 130 }} placeholder="latitude" value={a.lat} onChange={(e) => setArea(i, "lat", e.target.value)} disabled={!admin} />
            <input className="t-input" style={{ width: 130 }} placeholder="longitude" value={a.lon} onChange={(e) => setArea(i, "lon", e.target.value)} disabled={!admin} />
            <input className="t-input" style={{ width: 120 }} placeholder="radius (m)" value={a.radius_m} onChange={(e) => setArea(i, "radius_m", e.target.value)} disabled={!admin} />
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => setAreas((xs) => xs.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => setAreas((xs) => [...xs, { lat: "", lon: "", radius_m: "3000" }])}>Add an area</button></div>
        <b>Authorized AFs</b>
        {afs.length === 0 && <span className="t-faint">None: every AF is refused until one is authorized here.</span>}
        {afs.map((a, i) => (
          <div key={i} className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input className="t-input" style={{ width: 160 }} placeholder="AF id" value={a.afId} disabled={!admin}
              onChange={(e) => setAfs((xs) => xs.map((x, j) => (j === i ? { ...x, afId: e.target.value } : x)))} />
            {TYPES.map((t) => (
              <label key={t} style={{ fontSize: 13 }}>
                <input type="checkbox" checked={a.types.includes(t)} disabled={!admin}
                  onChange={(e) => setAfs((xs) => xs.map((x, j) => (j === i ? { ...x, types: e.target.checked ? [...x.types, t] : x.types.filter((y) => y !== t) } : x)))} />{" "}
                {t.toLowerCase().replace(/_/g, " ")}
              </label>
            ))}
            <button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => setAfs((xs) => xs.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="t-btn t-btn--sm" disabled={!admin} onClick={() => setAfs((xs) => [...xs, { afId: "", types: [...TYPES], areas: areas.map((_, j) => j) }])}>Authorize an AF</button></div>
        <div className="t-row" style={{ gap: 8 }}>
          <button type="button" className="t-btn t-btn--primary" disabled={!admin} onClick={save}>Save</button>
          {note && <span className="t-faint">{note}</span>}
        </div>
      </div>
    </Card>
  );
}
