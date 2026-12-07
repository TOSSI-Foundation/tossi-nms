"use client";

// Agents, RAN layers agent (phase 4, operator 2026-12-07): the one agent that looks after each RAN stack, beside the core
// agents. What it sees in every RAN layer (PHY, MAC, RLC, PDCP, RRC, slices, the RU), its specialists' recommendations,
// every change it made with its outcome (verified, no effect, rolled back), and the layers whose changes need the
// operator's approval after a rollback. Read from the master (GET /api/v1/agents/ran-layers).
import { Fragment, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Summary, State, type Tally } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";
import { agentsGet } from "@/utils/agents/live";
import { agoS } from "@/utils/ran/api";

type Json = Record<string, any>;
type Tone = "ok" | "warn" | "danger" | "idle";
type Layer = { id: string; status: string; evidence?: string; layer?: string; du?: string; cu?: string; pci?: string; scope?: string;
  findings?: string[]; advice?: { cause?: string; recommendation?: string; change?: Json | null; expected_effect?: Json | null;
  owner?: string; confidence?: number; at?: number } };
type Change = { at: number; kind: string; agent: string; tool?: string; layer?: string; ok?: boolean; detail?: string; why?: string;
  verdict?: string; pre?: number | null; post?: number | null; guard?: string | null; undo?: Json | null; approved_by?: string | null;
  args?: Json; kpi?: string };
type View = { agents: Record<string, { ts?: number; shadow?: boolean; frozen?: boolean; layers: Layer[] }>; changes: Change[];
  chains: Record<string, { ok: boolean; records: number; broken_at: number | null }>; demoted: Record<string, Record<string, number>> };

const LAYER: Record<string, string> = { phy: "PHY", mac: "MAC", rlc: "RLC", pdcp: "PDCP", rrc: "RRC", slice: "Slice", ru: "RU" };
const ORDER = ["phy", "mac", "rlc", "pdcp", "rrc", "slice", "ru"];
// each change by what it does, in plain words
const TOOL: Record<string, string> = {
  "rl-cell-bar": "Bar a cell", "rl-cell-unbar": "Unbar a cell", "rl-cell-lock": "Lock a cell", "rl-cell-unlock": "Unlock a cell",
  "rl-slice-ratio": "Slice PRB share", "rl-ssb-power": "SSB power", "rl-ru-gain": "RU gain", "rl-ue-sched": "UE scheduling",
  "rl-la-policy": "Link adaptation (off or shadow)", "rl-la-policy-active": "Link adaptation (active)", "rl-handover": "Handover",
  "rl-mobility-config": "Mobility reports", "rl-gnb-config": "gNB start-up setting", "rl-dapp-state": "dApp on or off",
  "rl-dapp-config": "dApp settings",
};

const instanceName = (a: string) => {
  const m = a.match(/^ran-layers-agent-(\d+-\d+-\d+-\d+)$/);
  return m ? `RAN stack on ${m[1].replace(/-/g, ".")}` : "First RAN stack";
};
const part = (l: Layer) => (l.pci ? `Cell PCI ${l.pci}` : l.du ? `DU ${l.du}` : l.cu ? `CU ${l.cu}` : "");
const tone = (s: string): Tone => (s === "fail" ? "danger" : s === "ok" ? "ok" : "idle");
const word = (s: string) => (s === "fail" ? "Problem" : s === "ok" ? "Healthy" : s === "n/a" ? "No data" : "Unknown");
const pct = (x: unknown) => (typeof x === "number" ? `${Math.round(x * 100)} %` : "");
const num = (x: unknown) => (typeof x === "number" ? (Math.abs(x) < 1 ? x.toFixed(3) : x.toFixed(1)) : "no reading");

function result(c: Change): [string, Tone] {
  if (c.kind === "refused") return ["Refused", "idle"];
  if (c.kind === "assurance")
    return c.verdict === "verified" ? ["Verified", "ok"] : c.verdict === "rolled_back" ? ["Rolled back", "danger"] : ["No effect", "idle"];
  if (c.kind === "rollback") return [c.ok ? "Put back" : "Not put back", c.ok ? "warn" : "danger"];
  return c.ok ? ["Applied", "ok"] : ["Failed", "danger"];
}

function LayerRow({ l, open, toggle, many, agent }: { l: Layer; open: boolean; toggle: () => void; many: boolean; agent: string }) {
  const id = `rl-${agent}-${l.id}`;
  const click = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a, button")) toggle();
  };
  const a = l.advice;
  return (
    <Fragment>
      <tr className={`t-alm-row${open ? " is-open" : ""}`} onClick={click}>
        <td>
          <button type="button" className="t-alm-what__btn" aria-expanded={open} aria-controls={id} onClick={toggle}>
            <Icon.chevronDown size={14} className="t-alm-what__chev" />
            <span>{LAYER[l.layer ?? ""] ?? l.layer}</span>
          </button>
        </td>
        {many && <td>{instanceName(agent)}</td>}
        <td className="t-rl__part">{part(l)}</td>
        <td>
          <State tone={tone(l.status)}>{word(l.status)}</State>
        </td>
        <td className="t-rl__finding">{l.status === "n/a" ? String(l.evidence ?? "").replace(/^n\/a — /, "").replace(/\.\s*$/, "") : l.evidence}</td>
        <td className="t-rl__advice">{a?.recommendation ?? (l.status === "fail" ? <span className="t-faint">Asked, no answer yet</span> : "")}</td>
      </tr>
      {open && (
        <tr className="t-alm-more" id={id}>
          <td colSpan={many ? 6 : 5}>
            <dl>
              {(l.findings ?? []).length > 1 && (
                <div>
                  <dt>Findings</dt>
                  <dd>{(l.findings ?? []).join("; ")}</dd>
                </div>
              )}
              {l.scope && (
                <div>
                  <dt>Checked</dt>
                  <dd>{l.scope}</dd>
                </div>
              )}
              {a ? (
                <>
                  <div>
                    <dt>Likely cause</dt>
                    <dd>{a.cause}</dd>
                  </div>
                  <div>
                    <dt>Recommended change</dt>
                    <dd>{a.change ? `${a.change.what ?? ""}${a.change.to != null ? `: ${a.change.to}` : ""}` : "No change: a diagnosis only"}</dd>
                  </div>
                  {a.expected_effect && (
                    <div>
                      <dt>Should improve</dt>
                      <dd>{`${a.expected_effect.kpi} ${a.expected_effect.direction === "down" ? "down" : "up"}`}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Owner of the fix</dt>
                    <dd>{(LAYER[a.owner ?? ""] ?? a.owner) || "Not said"}</dd>
                  </div>
                  <div>
                    <dt>Confidence</dt>
                    <dd>{pct(a.confidence) || "Not said"}</dd>
                  </div>
                  <div>
                    <dt>Applied</dt>
                    <dd>No. Recommendations are never applied by themselves.</dd>
                  </div>
                </>
              ) : (
                <div>
                  <dt>Recommendation</dt>
                  <dd>{l.status === "fail" ? "The layer's specialist is asked once per finding when TOSSI Agents have an AI model." : "None: nothing to fix."}</dd>
                </div>
              )}
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function ChangeRow({ c, now, open, toggle, many }: { c: Change; now: number; open: boolean; toggle: () => void; many: boolean }) {
  const [w, t] = result(c);
  const id = `rlc-${c.at}-${c.kind}`;
  const click = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a, button")) toggle();
  };
  const what = c.kind === "assurance" ? `Measured: ${TOOL[c.tool ?? ""] ?? c.tool}` : TOOL[c.tool ?? ""] ?? c.tool ?? c.kind;
  const detail =
    c.kind === "refused" ? c.why
      : c.kind === "assurance" ? `${c.kpi ?? ""} ${num(c.pre)} to ${num(c.post)}${c.guard ? `; ${c.guard}` : ""}`
        : c.detail;
  return (
    <Fragment>
      <tr className={`t-alm-row${open ? " is-open" : ""}`} onClick={click}>
        <td className="t-num" title={new Date(c.at * 1000).toISOString()}>{agoS(c.at, now)}</td>
        <td>
          <button type="button" className="t-alm-what__btn" aria-expanded={open} aria-controls={id} onClick={toggle}>
            <Icon.chevronDown size={14} className="t-alm-what__chev" />
            <span>{what}</span>
          </button>
        </td>
        {many && <td>{instanceName(c.agent)}</td>}
        <td>{LAYER[c.layer ?? ""] ?? c.layer ?? ""}</td>
        <td>
          <State tone={t}>{w}</State>
        </td>
        <td className="t-rl__detail">{String(detail ?? "").slice(0, 160)}</td>
      </tr>
      {open && (
        <tr className="t-alm-more" id={id}>
          <td colSpan={many ? 6 : 5}>
            <dl>
              {c.args && (
                <div>
                  <dt>Values</dt>
                  <dd className="t-mono">{JSON.stringify(c.args)}</dd>
                </div>
              )}
              <div>
                <dt>Undo</dt>
                <dd>{c.undo ? <span className="t-mono">{`${TOOL[c.undo.action] ?? c.undo.action} ${JSON.stringify(c.undo.args ?? {})}`}</span> : c.kind === "change" ? "None: this change cannot be put back by itself" : "Not applicable"}</dd>
              </div>
              {c.approved_by && (
                <div>
                  <dt>Approved by</dt>
                  <dd>{c.approved_by}</dd>
                </div>
              )}
              {detail && (
                <div>
                  <dt>Details</dt>
                  <dd>{String(detail)}</dd>
                </div>
              )}
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function RanLayersAgent() {
  const q = useQuery({ queryKey: ["agents", "ran-layers"], queryFn: () => agentsGet("ran-layers") as Promise<View>, refetchInterval: 10_000, retry: false });
  const [open, setOpen] = useState<string>("");
  const now = Date.now();
  const v = q.data;
  const names = Object.keys(v?.agents ?? {}).sort();
  const many = names.length > 1;
  const layers = names.flatMap((a) =>
    [...(v!.agents[a].layers ?? [])].sort((x, y) => ORDER.indexOf(x.layer ?? "") - ORDER.indexOf(y.layer ?? "") || x.id.localeCompare(y.id)).map((l) => ({ a, l })),
  );
  const failing = layers.filter((x) => x.l.status === "fail");
  const advised = layers.filter((x) => x.l.advice);
  const changes = v?.changes ?? [];
  const dayAgo = now / 1000 - 86400;
  const applied = changes.filter((c) => c.kind === "change" && c.ok && c.at > dayAgo).length;
  const rolled = changes.filter((c) => c.kind === "assurance" && c.verdict === "rolled_back" && c.at > dayAgo).length;
  const demoted = Object.entries(v?.demoted ?? {}).flatMap(([a, ls]) => Object.entries(ls).map(([layer, until]) => ({ a, layer, until })));
  const broken = Object.entries(v?.chains ?? {}).filter(([, c]) => !c.ok);
  const watching = names.filter((a) => v!.agents[a].shadow);
  const frozen = names.filter((a) => v!.agents[a].frozen);

  const title = q.isError
    ? "The RAN layers agent cannot be read"
    : !v
      ? "Reading the RAN layers agent"
      : !names.length
        ? "No RAN stack is watched yet"
        : failing.length
          ? `${failing.length} ${failing.length === 1 ? "layer has" : "layers have"} a problem`
          : `Every RAN layer is healthy`;
  const lines = [
    q.isError ? `TOSSI Agents did not answer: ${(q.error as Error).message}` : "",
    v && !names.length ? "The master starts one RAN layers agent for each RAN stack it watches. Deploy or watch a RAN stack and it shows here." : "",
    watching.length ? `Watching only, beside the CU and DU agents: it reports what it sees and changes nothing until it takes over from them.` : "",
    !watching.length && frozen.length ? "Frozen: it recommends and changes nothing." : "",
  ];
  const tallies: Tally[] = [
    { k: "stacks", label: "RAN stacks", n: v ? names.length : null, means: "One agent each" },
    { k: "fail", label: "Layers with a problem", n: v ? failing.length : null, tone: failing.length ? "danger" : undefined, means: `Of ${layers.filter((x) => x.l.status !== "n/a").length} checked` },
    { k: "advice", label: "Recommendations", n: v ? advised.length : null, means: "Never applied by themselves" },
    { k: "changes", label: "Changes today", n: v ? applied : null, means: rolled ? `${rolled} rolled back` : "None rolled back", tone: rolled ? "warn" : undefined },
    { k: "approval", label: "Need approval", n: v ? demoted.length : null, tone: demoted.length ? "warn" : undefined, means: demoted.length ? "After a rollback" : "No layer" },
  ];

  return (
    <div className="t-smo-page t-rl-page">
      <Summary id="rl-head" title={title} lines={lines} tallies={tallies} />

      {demoted.length > 0 && (
        <section className="t-core-sec" aria-labelledby="rl-appr-h">
          <div className="t-core-sec__head">
            <h2 id="rl-appr-h">Layers that need approval</h2>
            <p>A change on these layers made things worse and was rolled back. Until the time shown, every change on them waits for an admin.</p>
          </div>
          <table className="t-alm-table">
            <thead>
              <tr>
                <th scope="col">Layer</th>
                {many && <th scope="col">RAN stack</th>}
                <th scope="col">Until</th>
              </tr>
            </thead>
            <tbody>
              {demoted.map((d) => (
                <tr key={`${d.a}/${d.layer}`}>
                  <td>{LAYER[d.layer] ?? d.layer}</td>
                  {many && <td>{instanceName(d.a)}</td>}
                  <td className="t-num">{new Date(d.until * 1000).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="t-core-sec" aria-labelledby="rl-layers-h">
        <div className="t-core-sec__head">
          <h2 id="rl-layers-h">Layers</h2>
          <p>Each RAN layer as the agent last measured it. Open a row for the specialist&apos;s recommendation.</p>
        </div>
        {layers.length ? (
          <table className="t-alm-table t-rl-table">
            <thead>
              <tr>
                <th scope="col">Layer</th>
                {many && <th scope="col">RAN stack</th>}
                <th scope="col">Part</th>
                <th scope="col">State</th>
                <th scope="col">Finding</th>
                <th scope="col">Recommendation</th>
              </tr>
            </thead>
            <tbody>
              {layers.map(({ a, l }) => (
                <LayerRow key={`${a}/${l.id}`} l={l} agent={a} many={many} open={open === `${a}/${l.id}`}
                  toggle={() => setOpen(open === `${a}/${l.id}` ? "" : `${a}/${l.id}`)} />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="t-rl__empty">{v ? "Nothing measured yet." : "Reading…"}</p>
        )}
      </section>

      <section className="t-core-sec" aria-labelledby="rl-changes-h">
        <div className="t-core-sec__head">
          <h2 id="rl-changes-h">Changes</h2>
          <p>
            Every change the agent made or was refused, newest first, with how it turned out.{" "}
            {broken.length
              ? <span className="t-rl__bad">{`The change log of ${broken.map(([a]) => instanceName(a)).join(", ")} was edited: its record from line ${broken[0][1].broken_at} on cannot be trusted.`}</span>
              : changes.length ? "The change log is intact." : ""}
          </p>
        </div>
        {changes.length ? (
          <table className="t-alm-table t-rl-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Change</th>
                {many && <th scope="col">RAN stack</th>}
                <th scope="col">Layer</th>
                <th scope="col">Result</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {changes.slice(0, 100).map((c, i) => {
                const k = `c${i}-${c.at}`;
                return <ChangeRow key={k} c={c} now={now} many={many} open={open === k} toggle={() => setOpen(open === k ? "" : k)} />;
              })}
            </tbody>
          </table>
        ) : (
          <p className="t-rl__empty">{v ? "No change yet." : "Reading…"}</p>
        )}
      </section>
    </div>
  );
}
