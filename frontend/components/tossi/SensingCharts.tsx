"use client";

// What the sensing gNBs measure and what the SenF tracks, drawn like the ISAC page (operator 2026-11-28: "aren't we going
// to see any graph like in ISAC OCUDU?"):
//   Range-Doppler: every echo of the last measurement rounds (the SenF's GET /rounds, through the NMS), radial velocity
//   across, range up, coloured by power on the ISAC receiver's own colour map; older rounds fainter.
//   Over time: each tracked object's altitude and speed, from the sensing test's notifications.
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

type Echo = { trp: number; range_m: number; vr_mps: number; az_deg: number; zen_deg: number; power_db: number };
type Round = { at: string; points: Echo[] };
type Pos = { obj: string; alt: number; speed_kmh?: number };
type Note = { at: string; positions: Pos[] };

// the ISAC receiver's colour map (matplotlib "jet"), as on the ISAC page
const JET: [number, number, number][] = [[0, 0, 143], [0, 128, 255], [128, 255, 128], [255, 128, 0], [128, 0, 0]];
export function jet(x: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, x)) * (JET.length - 1);
  const i = Math.min(JET.length - 2, Math.floor(t));
  const f = t - i;
  return JET[i].map((c, k) => Math.round(c + (JET[i + 1][k] - c) * f)) as [number, number, number];
}

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

/** the axes' extents from the points: range from 0, velocity symmetric about 0 (approaching and leaving alike) */
export function extents(rounds: Round[]) {
  let rMax = 50, vMax = 2, pLo = Infinity, pHi = -Infinity;
  for (const r of rounds)
    for (const p of r.points) {
      rMax = Math.max(rMax, p.range_m);
      vMax = Math.max(vMax, Math.abs(p.vr_mps));
      pLo = Math.min(pLo, p.power_db);
      pHi = Math.max(pHi, p.power_db);
    }
  if (!Number.isFinite(pLo)) [pLo, pHi] = [0, 1];
  return { rMax: Math.ceil((rMax * 1.1) / 50) * 50, vMax: Math.ceil(vMax * 1.2), pLo, pHi: pHi > pLo ? pHi : pLo + 1 };
}

const W = 520, H = 300, PAD = { l: 52, r: 12, t: 10, b: 34 };

export function RangeDoppler({ live }: { live: boolean }) {
  const q = useQuery<{ ok: boolean; why?: string; rounds: Round[] }>({
    queryKey: ["sensing", "rounds"],
    queryFn: async () => (await fetch("/api/sensing/rounds", { headers: { Authorization: "Bearer " + token() } })).json(),
    retry: false,
    refetchInterval: live ? 2000 : 15_000,
  });
  const ref = useRef<HTMLCanvasElement>(null);
  const rounds = q.data?.rounds ?? [];
  const ext = extents(rounds);
  const echoes = rounds.reduce((a, r) => a + r.points.length, 0);
  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = W * dpr;
    c.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(c);
    const ink = css.getPropertyValue("--text-muted").trim() || "#667";
    const grid = css.getPropertyValue("--divider").trim() || "#ccd";
    g.clearRect(0, 0, W, H);
    const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
    const x = (v: number) => PAD.l + ((v + ext.vMax) / (2 * ext.vMax)) * pw;
    const y = (r: number) => PAD.t + ph - (r / ext.rMax) * ph;
    // grid and axes: velocity ticks across, range ticks up
    g.strokeStyle = grid;
    g.fillStyle = ink;
    g.font = "11px system-ui, sans-serif";
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = -ext.vMax + (i * ext.vMax) / 2, r = (i * ext.rMax) / 4;
      g.beginPath(); g.moveTo(x(v), PAD.t); g.lineTo(x(v), PAD.t + ph); g.stroke();
      g.beginPath(); g.moveTo(PAD.l, y(r)); g.lineTo(PAD.l + pw, y(r)); g.stroke();
      g.textAlign = "center"; g.fillText(`${v.toFixed(0)}`, x(v), H - 18);
      g.textAlign = "right"; g.fillText(`${Math.round(r)}`, PAD.l - 6, y(r) + 4);
    }
    g.textAlign = "center";
    g.fillText("radial velocity (m/s) · negative = approaching", PAD.l + pw / 2, H - 3);
    g.save(); g.translate(12, PAD.t + ph / 2); g.rotate(-Math.PI / 2); g.fillText("range (m)", 0, 0); g.restore();
    // the echoes: older rounds fainter, the newest on top
    rounds.forEach((r, i) => {
      g.globalAlpha = 0.25 + (0.75 * (i + 1)) / rounds.length;
      for (const p of r.points) {
        const [cr, cg, cb] = jet((p.power_db - ext.pLo) / (ext.pHi - ext.pLo));
        g.fillStyle = `rgb(${cr},${cg},${cb})`;
        g.beginPath(); g.arc(x(p.vr_mps), y(p.range_m), 2.6, 0, 2 * Math.PI); g.fill();
      }
    });
    g.globalAlpha = 1;
  }, [rounds, ext.rMax, ext.vMax, ext.pLo, ext.pHi]);
  return (
    <figure className="t-senschart">
      <figcaption><b>Range–Doppler</b> <span className="t-faint">· the sensing gNBs&apos; echoes, last {rounds.length} round{rounds.length === 1 ? "" : "s"}, {echoes} echoes</span></figcaption>
      {q.data && !q.data.ok ? <div className="t-faint">{q.data.why}</div> : null}
      {q.data?.ok && !echoes ? <div className="t-faint">No echoes yet: the gNBs measure while a sensing request runs (run a sensing test).</div> : null}
      <canvas ref={ref} style={{ width: "100%", maxWidth: W, aspectRatio: `${W} / ${H}` }} aria-label="Range-Doppler: echoes by range and radial velocity" />
      {echoes > 0 && (
        <div className="t-senschart__scale" aria-hidden>
          <span>{ext.pLo.toFixed(0)} dB</span>
          <i style={{ background: `linear-gradient(90deg, ${JET.map((c) => `rgb(${c.join(",")})`).join(",")})` }} />
          <span>{ext.pHi.toFixed(0)} dB</span>
        </div>
      )}
    </figure>
  );
}

const PALETTE = ["var(--warn-fg)", "var(--primary)", "var(--ok-fg)", "var(--danger-fg)", "var(--heading)"];

/** one value of each tracked object per notification, as a small line chart */
export function OverTime({ notes, pick, label, unit }: { notes: Note[]; pick: (p: Pos) => number | undefined; label: string; unit: string }) {
  const objs = Array.from(new Set(notes.flatMap((n) => n.positions.map((p) => p.obj))));
  const vals = notes.flatMap((n) => n.positions.map(pick)).filter((v): v is number => typeof v === "number");
  if (!vals.length || notes.length < 2) return null;
  const lo = Math.min(0, ...vals), hi = Math.max(...vals, lo + 1);
  const w = 260, h = 120, l = 34, b = 18;
  const x = (i: number) => l + (i / (notes.length - 1)) * (w - l - 6);
  const y = (v: number) => 6 + (1 - (v - lo) / (hi - lo)) * (h - b - 6);
  return (
    <figure className="t-senschart t-senschart--small">
      <figcaption><b>{label}</b> <span className="t-faint">· {unit}, per notification</span></figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${label} of each tracked object over time`}>
        <line className="t-senschart__axis" x1={l} y1={h - b} x2={w - 6} y2={h - b} />
        <text className="t-senschart__tick" x={l - 4} y={y(hi) + 4} textAnchor="end">{Math.round(hi)}</text>
        <text className="t-senschart__tick" x={l - 4} y={y(lo) + 4} textAnchor="end">{Math.round(lo)}</text>
        <text className="t-senschart__tick" x={l} y={h - 4}>{notes[0].at}</text>
        <text className="t-senschart__tick" x={w - 6} y={h - 4} textAnchor="end">{notes[notes.length - 1].at}</text>
        {objs.map((o, k) => {
          const pts = notes
            .map((n, i) => [i, n.positions.find((p) => p.obj === o)] as const)
            .filter(([, p]) => p && typeof pick(p) === "number")
            .map(([i, p]) => `${x(i).toFixed(1)},${y(pick(p as Pos) as number).toFixed(1)}`);
          return pts.length > 1 ? <polyline key={o} points={pts.join(" ")} fill="none" stroke={PALETTE[k % PALETTE.length]} strokeWidth={1.8} /> : null;
        })}
      </svg>
      <div className="t-senschart__legend">
        {objs.map((o, k) => <span key={o}><i style={{ background: PALETTE[k % PALETTE.length] }} />{o}</span>)}
      </div>
    </figure>
  );
}
