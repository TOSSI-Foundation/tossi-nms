"use client";

// TOSSI Core › Sensing: the SenF (TS 23.137) as the NMS reads it itself — its state, the gNBs that sense for it (Ns),
// and its recent warnings — from GET /api/core/senf (its own log lines, through Kubernetes). No TOSSI Agents needed.
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import type { PodView } from "@/utils/coreStatus";

type Line = { at: string; level: string; area: string; msg: string; fields?: Record<string, string> };
type Senf = { pod?: PodView; status?: Line | null; gnbs?: Line[]; problems?: Line[]; registered_seen?: boolean; error?: string; log_error?: string };

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

export default function SensingPage() {
  const q = useQuery<Senf>({
    queryKey: ["nms", "senf"],
    queryFn: async () => {
      const r = await fetch("/api/core/senf", { headers: { Authorization: "Bearer " + token() }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`/api/core/senf: ${r.status}`);
      return r.json();
    },
    refetchInterval: 10000,
    retry: false,
  });
  const d = q.data;
  const st = d?.status?.fields ?? {};
  const up = d?.pod?.ready;
  const n = (k: string) => (st[k] !== undefined ? st[k] : "—");
  return (
    <>
      <PageHead title="Sensing (SenF)" sub="The core's sensing function: the gNBs that sense for it, what they measure, and the AFs that ask (through the NEF)." />
      <Card bar={d?.error || (d && !up) ? "rose" : "steel"}>
        <CardHead
          title="SenF"
          meta={d?.pod ? <Pill tone={up ? "ok" : "danger"}>{up ? "running" : d.pod.why || "not ready"}</Pill> : undefined}
        />
        <div className="t-card__body">
          {q.isError && <div className="t-banner t-banner--warn">The NMS could not read the SenF ({(q.error as Error).message}).</div>}
          {d?.error && <div className="t-banner t-banner--warn">{d.error}</div>}
          {d?.log_error && <div className="t-banner t-banner--warn">Its log cannot be read: {d.log_error}</div>}
          {d && !d.error && (
            <div className="t-sensing__nums">
              <div><b>{n("gnbs")}</b><span>gNBs sensing</span></div>
              <div><b>{n("measurements")}</b><span>measurements</span></div>
              <div><b>{n("subscriptions")}</b><span>AF subscriptions</span></div>
              <div><b>{n("uptime")}</b><span>up for</span></div>
            </div>
          )}
          {d?.status && <div className="t-faint" style={{ fontSize: 13 }}>Last status {d.status.at} · {d.registered_seen ? "registered in the NRF" : "NRF registration not in its recent log"}</div>}
        </div>
      </Card>

      <Card bar="steel" style={{ marginTop: 16 }}>
        <CardHead title="gNBs on Ns" meta={<span className="t-faint">a gNB with sensing reports its points to the SenF over Ns (SCTP 38500)</span>} />
        <div className="t-card__body">
          {(d?.gnbs ?? []).length === 0 ? (
            <div className="t-faint">No gNB has set up Ns in the SenF&apos;s recent log. Deploy a stack with sensing (TOSSI RAN › ISAC › senf-sensing-sim).</div>
          ) : (
            <table className="t-table">
              <thead><tr><th>gNB</th><th>Name</th><th>From</th><th>Areas / TRPs</th><th>Set up</th></tr></thead>
              <tbody>
                {(d?.gnbs ?? []).map((g) => (
                  <tr key={g.fields?.gnb ?? g.at}>
                    <td className="t-mono">{g.fields?.gnb}</td>
                    <td>{g.fields?.name}</td>
                    <td className="t-mono">{g.fields?.peer}</td>
                    <td>{g.fields?.areas ?? "—"} / {g.fields?.trps ?? "—"}</td>
                    <td className="t-mono">{g.at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card bar="steel" style={{ marginTop: 16 }}>
        <CardHead title="How sensing starts" />
        <div className="t-card__body" style={{ fontSize: 14.5, lineHeight: 1.55 }}>
          Sensing is on demand (TS 23.137): an AF asks the NEF&apos;s <span className="t-mono">3gpp-sensing</span> API to sense an area; the NEF
          picks the SenF, the SenF asks its gNBs, and their measurements flow back as tracked objects. Until an AF asks, the gNBs stay
          connected with 0 measurements. The SenF accepts only the AFs the operator authorized (its site settings).
        </div>
      </Card>

      {(d?.problems ?? []).length > 0 && (
        <Card bar="rose" style={{ marginTop: 16 }}>
          <CardHead title="Recent warnings" />
          <div className="t-card__body">
            {(d?.problems ?? []).map((p, i) => (
              <div key={i} className="t-mono" style={{ fontSize: 13, padding: "3px 0" }}>
                {p.at} {p.level} {p.area} · {p.msg}
                {p.fields ? " · " + Object.entries(p.fields).map(([k, v]) => `${k}=${v}`).join(" ") : ""}
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
