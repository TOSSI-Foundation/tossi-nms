"use client";

// Agents, RAN layers agent (phase 4, operator 2026-12-07): the one agent that looks after each RAN stack, beside the core
// agents. What it sees in every RAN layer (PHY, MAC, RLC, PDCP, RRC, slices, the RU), its specialists' recommendations,
// every change it made with its outcome (verified, no effect, rolled back), and the layers whose changes need the
// operator's approval after a rollback. Read from the master (GET /api/v1/agents/ran-layers). Phase 5: the operator's
// brakes, its autonomy level and its kill switch (POST /api/v1/agents/ran-layers, admins only).
import { Fragment, useState, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { State, type Tally } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { Toast } from "@/components/tossi/ui";
import { agentsGet, agentsPost } from "@/utils/agents/live";
import { agoS } from "@/utils/ran/api";
import { useAuth } from "@/utils/auth";

type Json = Record<string, any>;
type Tone = "ok" | "warn" | "danger" | "idle";
type Layer = { id: string; status: string; evidence?: string; layer?: string; du?: string; cu?: string; pci?: string; scope?: string;
  findings?: string[]; advice?: { cause?: string; recommendation?: string; change?: Json | null; expected_effect?: Json | null;
  owner?: string; confidence?: number; at?: number } };
type Change = { at: number; kind: string; agent: string; tool?: string; layer?: string; ok?: boolean; detail?: string; why?: string;
  verdict?: string; pre?: number | null; post?: number | null; guard?: string | null; undo?: Json | null; approved_by?: string | null;
  args?: Json; kpi?: string };
type Level = "observe" | "recommend" | "act";
type Control = { killed: boolean; autonomy: Level; by?: string; at?: number };
type View = { agents: Record<string, { ts?: number; shadow?: boolean; frozen?: boolean; layers: Layer[] }>; changes: Change[];
  chains: Record<string, { ok: boolean; records: number; broken_at: number | null }>; demoted: Record<string, Record<string, number>>;
  control?: Control };

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const LAYER: Record<string, string> = { phy: "PHY", mac: "MAC", rlc: "RLC", pdcp: "PDCP", rrc: "RRC", slice: "Slice", ru: "RU" };
const ORDER = ["phy", "mac", "rlc", "pdcp", "rrc", "slice", "ru"];
// each change by what it does, in plain words
const TOOL: Record<string, string> = {
  "rl-cell-bar": "Bar a cell", "rl-cell-unbar": "Unbar a cell", "rl-cell-lock": "Lock a cell", "rl-cell-unlock": "Unlock a cell",
  "rl-slice-ratio": "Slice PRB share", "rl-ssb-power": "SSB power", "rl-ru-gain": "RU gain", "rl-ue-sched": "UE scheduling",
  "rl-la-policy": "Link adaptation (off or shadow)", "rl-la-policy-active": "Link adaptation (active)", "rl-handover": "Handover",
  "rl-mobility-config": "Mobility reports", "rl-gnb-config": "gNB start-up setting", "rl-dapp-state": "dApp on or off",
  "rl-dapp-config": "dApp settings", "rl-release-ue": "Release a UE", "rl-ru-time-offset": "RU time offset",
  "rl-la-reset": "Link adaptation off", "rl-console": "Console command",
};
// the autonomy levels, as the RAN team's layer agents named them
const LEVEL: Record<Level, [string, string]> = {
  observe: ["Observe", "It watches and diagnoses, and changes nothing on its own."],
  recommend: ["Recommend", "Every change it would make waits for an admin, on Changes."],
  act: ["Act", "It makes its changes; the ones that need approval still wait for an admin."],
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
  if (c.kind === "kill-switch") return ["Kill switch", "warn"];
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
  const what = c.kind === "kill-switch" ? "Kill switch: put back what it changes"
    : c.kind === "assurance" ? `Measured: ${TOOL[c.tool ?? ""] ?? c.tool}` : TOOL[c.tool ?? ""] ?? c.tool ?? c.kind;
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

/** The operator's brakes: one setting for every RAN layers agent */
function Brakes({ c, onSet, admin }: { c: Control; onSet: (body: Record<string, unknown>, said: string) => Promise<void>; admin: boolean }) {
  const [want, setWant] = useState<Level | "">("");
  const notAdmin = admin ? undefined : "Only admins can change this";
  const set = c.by ? ` Set by ${c.by}${c.at ? ` ${agoS(c.at)}` : ""}.` : "";
  return (
    <section className="t-core-sec" aria-labelledby="rl-brakes-h">
      <div className="t-core-sec__head">
        <h2 id="rl-brakes-h">Autonomy and kill switch</h2>
        <p>
          {c.killed
            ? "The kill switch is on: the agent changes nothing on its own. An admin's approval and the undo of its own last change still run."
            : `Autonomy: ${LEVEL[c.autonomy][0]}. ${LEVEL[c.autonomy][1]}`}
          {set}
        </p>
      </div>
      <div className="t-rl-brakes">
        <div className="t-rl-brakes__levels" role="group" aria-label="Autonomy">
          {(Object.keys(LEVEL) as Level[]).map((l) => (
            <button key={l} type="button" className={`t-chipbtn${(want || c.autonomy) === l ? " is-on" : ""}`} aria-pressed={c.autonomy === l}
              disabled={!admin || (c.killed && l !== "observe")} title={notAdmin ?? (c.killed && l !== "observe" ? "Release the kill switch first" : LEVEL[l][1])}
              onClick={() => setWant(l === c.autonomy ? "" : l)}>
              {LEVEL[l][0]}
            </button>
          ))}
          {want && want !== c.autonomy && (
            <ConfirmAction label={`Set to ${LEVEL[want][0]}`} className="t-btn t-btn--sm t-btn--primary" danger={want === "act"} disabled={!admin}
              question={`Set the RAN layers agent's autonomy to ${LEVEL[want][0]}?`} detail={LEVEL[want][1]} yes={`Set to ${LEVEL[want][0]}`}
              onConfirm={() => onSet({ op: "autonomy", level: want }, `Autonomy set to ${LEVEL[want][0]}`).then(() => setWant(""))} />
          )}
        </div>
        {c.killed ? (
          <ConfirmAction label="Release the kill switch" danger={false} disabled={!admin} title={notAdmin}
            question="Release the kill switch?" detail="The autonomy stays at Observe: raise it when you are ready." yes="Release"
            onConfirm={() => onSet({ op: "kill", on: false }, "Kill switch released")} />
        ) : (
          <ConfirmAction label="Kill switch" className="t-btn t-btn--sm t-btn--danger" disabled={!admin} title={notAdmin}
            question="Stop every change the RAN layers agent makes on its own?"
            detail="Its autonomy drops to Observe, every link adaptation policy goes back off, every active dApp is deactivated, and its waiting requests are declined."
            yes="Turn the kill switch on" onConfirm={() => onSet({ op: "kill", on: true }, "Kill switch on")} />
        )}
      </div>
    </section>
  );
}

/** the RAN layers agent's own view, from the master (GET /api/v1/agents/ran-layers) */
export const useRanLayersView = () =>
  useQuery({ queryKey: ["agents", "ran-layers"], queryFn: () => agentsGet("ran-layers") as Promise<View>, refetchInterval: 10_000, retry: false });
type ViewQuery = ReturnType<typeof useRanLayersView>;

const layersOf = (v?: View) => {
  const names = Object.keys(v?.agents ?? {}).sort();
  return names.flatMap((a) =>
    [...(v!.agents[a].layers ?? [])].sort((x, y) => ORDER.indexOf(x.layer ?? "") - ORDER.indexOf(y.layer ?? "") || x.id.localeCompare(y.id)).map((l) => ({ a, l })),
  );
};

/** what the RAN tab's summary adds for the layers: its lines and its figures */
export function ranLayersSummary(q: ViewQuery): { lines: string[]; tallies: Tally[]; failing: number } {
  const v = q.data;
  const names = Object.keys(v?.agents ?? {});
  const layers = layersOf(v);
  const failing = layers.filter((x) => x.l.status === "fail");
  const advised = layers.filter((x) => x.l.advice);
  const changes = v?.changes ?? [];
  const dayAgo = Date.now() / 1000 - 86400;
  const applied = changes.filter((c) => c.kind === "change" && c.ok && c.at > dayAgo).length;
  const rolled = changes.filter((c) => c.kind === "assurance" && c.verdict === "rolled_back" && c.at > dayAgo).length;
  const demoted = Object.values(v?.demoted ?? {}).reduce((t, ls) => t + Object.keys(ls).length, 0);
  return {
    failing: failing.length,
    lines: [
      q.isError ? `Its layers could not be read: ${(q.error as Error).message}` : "",
      names.some((a) => v!.agents[a].shadow) ? "Watching only: it reports what it sees and hands the master no diagnosis." : "",
      names.some((a) => v!.agents[a].frozen) ? "Frozen by the install: it recommends and changes nothing." : "",
      v?.control?.killed ? "The kill switch is on: it changes nothing on its own." : "",
      advised.length ? `${plural(advised.length, "recommendation")} from the layer specialists, never applied by themselves.` : "",
      demoted ? `${plural(demoted, "layer")} ${demoted === 1 ? "needs" : "need"} an admin's approval for every change after a rollback.` : "",
    ],
    tallies: [
      { k: "fail", label: "Layers with a problem", n: v ? failing.length : null, tone: failing.length ? "danger" : undefined, means: `Of ${layers.filter((x) => x.l.status !== "n/a").length} checked` },
      { k: "changes", label: "Layer changes today", n: v ? applied : null, means: rolled ? `${rolled} rolled back` : "None rolled back", tone: rolled ? "warn" : undefined },
    ],
  };
}

/** the RAN layers agent's own sections on the RAN tab: its brakes, its layers, its change log */
export function RanLayersSections({ q, only }: { q: ViewQuery; only: "brakes" | "rest" }) {
  const [open, setOpen] = useState<string>("");
  const [toast, setToast] = useState<string | null>(null);
  const qc = useQueryClient();
  const admin = useAuth().user?.role === 1;
  const onSet = async (body: Record<string, unknown>, said: string) => {
    const r = await agentsPost("ran-layers", body);
    setToast(r.ok === false ? `Not changed: ${r.error || "refused"}` : `${said}${r.declined ? `; ${r.declined} waiting requests declined` : ""}.`);
    await qc.invalidateQueries({ queryKey: ["agents"] });
  };
  const now = Date.now();
  const v = q.data;
  const names = Object.keys(v?.agents ?? {}).sort();
  const many = names.length > 1;
  const layers = layersOf(v);
  const changes = v?.changes ?? [];
  const demoted = Object.entries(v?.demoted ?? {}).flatMap(([a, ls]) => Object.entries(ls).map(([layer, until]) => ({ a, layer, until })));
  const broken = Object.entries(v?.chains ?? {}).filter(([, c]) => !c.ok);

  return (
    only === "brakes" ? (
      <>
        {v?.control && <Brakes c={v.control} onSet={onSet} admin={admin} />}
        <Toast text={toast} onDone={() => setToast(null)} />
      </>
    ) : (
    <div className="t-smo-page t-rl-page">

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
    )
  );
}
