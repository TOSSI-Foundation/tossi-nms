"use client";

// The objects a sensing test tracks, drawn around the sensing gNB (operator 2026-11-28: "just one line subscribed,
// nothing, images or scenes or something?"): the area the AF asked about, each object's trail from the notifications
// and its latest position with its altitude. A local flat projection (metres east / north of the centre): exact enough
// for a few kilometres.

type Pos = { obj: string; lat: number; lon: number; alt: number };
type Note = { at: string; positions: Pos[] };

const SIZE = 320;
const M_PER_DEG_LAT = 110_540;

export function project(lat0: number, lon0: number, lat: number, lon: number): [number, number] {
  return [(lon - lon0) * 111_320 * Math.cos((lat0 * Math.PI) / 180), (lat - lat0) * M_PER_DEG_LAT];
}

export function SensingMap({ center, notes }: { center: { lat: number; lon: number; radius_m: number }; notes: Note[] }) {
  const r = Math.max(center.radius_m, 50);
  // zoomed to the objects (at least 100 m around the gNB, at most the whole area): drones a few metres apart in a
  // kilometre-wide area would sit on one dot (live 2026-11-28)
  let far = 0;
  for (const n of notes)
    for (const p of n.positions) {
      const [e, nn] = project(center.lat, center.lon, p.lat, p.lon);
      far = Math.max(far, Math.hypot(e, nn));
    }
  const view = Math.min(r, Math.max(100, far * 1.35));
  const k = (SIZE / 2 - 14) / view;                            // metres -> pixels
  const xy = (lat: number, lon: number) => {
    const [e, n] = project(center.lat, center.lon, lat, lon);
    return [SIZE / 2 + e * k, SIZE / 2 - n * k] as const;
  };
  const trails = new Map<string, Pos[]>();
  for (const n of notes) for (const p of n.positions) trails.set(p.obj, [...(trails.get(p.obj) ?? []), p]);
  // labels pushed apart vertically so close objects stay readable (13 px apart at least)
  const heads = Array.from(trails.entries()).map(([obj, ps]: [string, Pos[]]) => {
    const last = ps[ps.length - 1];
    const [lx, ly] = xy(last.lat, last.lon);
    return { obj, lx, ly, ty: ly - 6 };
  }).sort((a, b) => a.ty - b.ty);
  for (let i = 1; i < heads.length; i++) heads[i].ty = Math.max(heads[i].ty, heads[i - 1].ty + 13);
  const labelY = new Map(heads.map((h) => [h.obj, Math.min(SIZE - 6, Math.max(12, h.ty))]));
  return (
    <figure className="t-sensmap">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${trails.size} tracked object${trails.size === 1 ? "" : "s"} around the sensing gNB`}>
        <clipPath id="t-sensmap-clip"><rect x={0} y={0} width={SIZE} height={SIZE} /></clipPath>
        <circle className="t-sensmap__area" cx={SIZE / 2} cy={SIZE / 2} r={r * k} clipPath="url(#t-sensmap-clip)" />
        <line className="t-sensmap__axis" x1={SIZE / 2} y1={8} x2={SIZE / 2} y2={SIZE - 8} />
        <line className="t-sensmap__axis" x1={8} y1={SIZE / 2} x2={SIZE - 8} y2={SIZE / 2} />
        <text className="t-sensmap__n" x={10} y={18}>N ↑</text>
        <rect className="t-sensmap__gnb" x={SIZE / 2 - 5} y={SIZE / 2 - 5} width={10} height={10} />
        {Array.from(trails.entries()).map(([obj, ps]: [string, Pos[]]) => {
          const pts: (readonly [number, number])[] = ps.map((p: Pos) => xy(p.lat, p.lon));
          const [lx, ly] = pts[pts.length - 1];
          const last = ps[ps.length - 1];
          return (
            <g key={obj}>
              {pts.length > 1 && <polyline className="t-sensmap__trail" points={pts.map(([x, y]: readonly [number, number]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} />}
              <circle className="t-sensmap__obj" cx={lx} cy={ly} r={4.5} />
              {/* the label on the side with room: never cut at the drawing's edge */}
              <text className="t-sensmap__label" x={lx > SIZE * 0.6 ? lx - 7 : lx + 7} y={labelY.get(obj) ?? ly - 6}
                textAnchor={lx > SIZE * 0.6 ? "end" : "start"}>{obj} · {Math.round(last.alt)} m</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="t-faint">
        {trails.size ? `${trails.size} object${trails.size === 1 ? "" : "s"} tracked · ` : "No object tracked yet · "}
        area {Math.round(r)} m around the sensing gNB (square){view < r ? `, zoomed to ${Math.round(view)} m` : ""} · north up
      </figcaption>
    </figure>
  );
}
