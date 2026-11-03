"use client";

import { useState } from "react";
import { Term } from "@/components/tossi/ui";
import { hex, useRanPoll } from "@/utils/ran/api";
import { DL, S3, UL } from "@/components/tossi/ran/charts";

type Ev = { t: string; kind: "msg" | "note"; proto?: string; msg: string; from?: string; to?: string; lane?: string; ok?: boolean; level: string; line: string };
type Flow = { source: string | null; lanes: string[]; events: Ev[]; ue_index: number | null; truncated?: boolean };

// one colour per protocol, in the fixed series order; E1AP (CU-CP to CU-UP) is neutral and dashed
const PROTO: Record<string, { color: string; dash?: string }> = {
  RRC: { color: DL },
  F1AP: { color: UL },
  NGAP: { color: S3 },
  E1AP: { color: "var(--idle-solid)", dash: "5 3" },
};

/** The signalling ladder of one UE's latest attach: RRC, F1AP, E1AP and NGAP between UE, DU, CU-CP, CU-UP and AMF. */
export function CallFlow({ rnti, endpoint }: { rnti: number; endpoint?: string }) {
  const [hide, setHide] = useState<Set<string>>(new Set());
  // the picked event, by its time and line (an index would point at another event once a protocol is hidden)
  const [open, setOpen] = useState<string | null>(null);
  const { data: f, error } = useRanPoll<Flow>(`/api/logs/ue-flow?rnti=${rnti}${endpoint ? `&endpoint=${encodeURIComponent(endpoint)}` : ""}`, 5000);
  const lanes = f?.lanes ?? ["UE", "DU", "CU-CP", "CU-UP", "AMF"];
  const evs = (f?.events ?? []).filter((e) => !(e.proto && hide.has(e.proto)) && !(e.kind === "note" && hide.has("notes")));
  const W = 760, LW = 74, colW = (W - LW) / lanes.length, rowH = 24;
  const cx = (lane?: string) => LW + colW * (Math.max(0, lanes.indexOf(lane ?? "")) + 0.5);
  const H = 34 + evs.length * rowH;
  const toggle = (k: string) =>
    setHide((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const id = (e: Ev) => `${e.t}|${e.line}`;
  const pick = (e: Ev) => setOpen(open === id(e) ? null : id(e));
  const picked = evs.find((e) => id(e) === open);
  const NOTE = 52;
  return (
    <div className="t-ran-flow">
      <p className="t-ran-flow__lead">
        Each arrow is one signalling message the gNB logged for this UE&apos;s latest attach: <Term t="RRC" /> with the UE, <Term t="F1AP" /> between DU and CU,{" "}
        <Term t="E1AP" /> inside the CU, <Term t="NGAP" /> with the AMF. Outcomes are the gNB&apos;s own notes (accepted, released, failed). Times are the gNB log&apos;s.
      </p>
      <div className="t-ran-flow__bar">
        {[...Object.keys(PROTO), "notes"].map((k) => (
          <button key={k} type="button" className={`t-chipbtn${hide.has(k) ? "" : " is-on"}`} aria-pressed={!hide.has(k)} onClick={() => toggle(k)}>
            {PROTO[k] && <i className={`t-ran-flow__key${PROTO[k].dash ? " is-dashed" : ""}`} style={{ borderColor: PROTO[k].color }} />}
            {k === "notes" ? "Outcomes" : k}
          </button>
        ))}
        <span className="t-ran-flow__count">
          {f
            ? `${evs.length} events${f.ue_index != null ? ` · ue=${f.ue_index}` : ""} · RNTI ${hex(rnti)}${f.truncated ? " · first part only" : ""}`
            : error
              ? "Not read"
              : "Reading…"}
        </span>
      </div>
      {!f && error ? (
        <div className="t-ran-flow__none" role="alert">
          Could not read the call flow of RNTI {hex(rnti)}: {error.message}
        </div>
      ) : f && !f.events.length ? (
        <div className="t-ran-flow__none">
          No attach of RNTI {hex(rnti)} found in {f.source ?? "the gNB log"}. RRC, F1AP and NGAP must be logged at info level or more.
        </div>
      ) : (
        <div className="t-ran-flow__frame" tabIndex={0} role="region" aria-label="Call flow, scrolls">
          <svg viewBox={`0 0 ${W} ${H}`} style={{ minWidth: W }} role="img" aria-label={`Call flow of RNTI ${hex(rnti)}: ${evs.length} events`}>
            {lanes.map((l) => (
              <g key={l}>
                <rect className="t-ran-flow__lane" x={cx(l) - 34} y={4} width={68} height={22} rx={4} />
                <text className="t-ran-flow__lanename" x={cx(l)} y={19} textAnchor="middle">
                  {l}
                </text>
                <line className="t-ran-flow__life" x1={cx(l)} x2={cx(l)} y1={26} y2={H} />
              </g>
            ))}
            {evs.map((e, i) => {
              const y = 34 + i * rowH + rowH / 2;
              const time = (
                <text className="t-ran-flow__time" x={4} y={y + 4}>
                  {e.t.slice(11, 23)}
                </text>
              );
              if (e.kind === "note") {
                const tone = e.ok === false ? "is-bad" : e.ok === true ? "is-ok" : "";
                const mark = e.ok === false ? "✕ " : e.ok === true ? "✓ " : "";
                return (
                  <g key={i} className={`t-ran-flow__ev ${tone}${open === id(e) ? " is-picked" : ""}`} onClick={() => pick(e)}>
                    {time}
                    <title>{e.line}</title>
                    <rect className="t-ran-flow__note" x={cx(e.lane) - 160} y={y - 9} width={320} height={18} rx={9} />
                    <text className="t-ran-flow__notetext" x={cx(e.lane)} y={y + 4} textAnchor="middle">
                      {mark}
                      {e.msg.length > NOTE ? `${e.msg.slice(0, NOTE - 1)}…` : e.msg}
                    </text>
                  </g>
                );
              }
              const x1 = cx(e.from), x2 = cx(e.to), p = PROTO[e.proto ?? ""], c = p?.color ?? "var(--text-muted)", dir = x2 > x1 ? 1 : -1;
              return (
                <g key={i} className={`t-ran-flow__ev${open === id(e) ? " is-picked" : ""}`} onClick={() => pick(e)}>
                  {time}
                  <title>{`${e.proto ?? ""} ${e.msg}: ${e.line}`}</title>
                  <line x1={x1} x2={x2 - dir * 6} y1={y + 3} y2={y + 3} style={{ stroke: c, strokeDasharray: p?.dash }} strokeWidth={1.6} />
                  <path d={`M ${x2} ${y + 3} l ${-dir * 7} -4 v 8 z`} style={{ fill: c }} />
                  <text className="t-ran-flow__msg" x={(x1 + x2) / 2} y={y - 2} textAnchor="middle">
                    {e.msg}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
      {f && evs.length > 0 && (
        <label className="t-field t-ran-flow__pick">
          <span className="t-field__label">Log line of an event</span>
          <select className="t-input" value={picked ? open ?? "" : ""} onChange={(e) => setOpen(e.target.value === "" ? null : e.target.value)}>
            <option value="">Click an arrow, or pick one here</option>
            {evs.map((e, i) => (
              <option key={i} value={id(e)}>
                {e.t.slice(11, 23)} · {e.proto ?? "outcome"} · {e.msg}
              </option>
            ))}
          </select>
        </label>
      )}
      {picked && (
        <div className="t-ran-flow__line t-mono">
          {picked.t} · {picked.line}
        </div>
      )}
    </div>
  );
}
