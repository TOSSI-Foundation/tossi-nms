"use client";

// Deploy (Q104, operator 2026-11-29): THE integrated deploy. TossiCore + TossiRAN always; TOSSI SMO, the Near-RT RIC and
// xApps when picked. Every stack is chosen on a grid like the RAN flowchart (the RAN's own flowchart here); one box runs
// the deploy agents these choices need; one Deploy. The core deploy agent runs the plan (deploy_agent/plan.py): each part
// by its own deploy agent, the links (core<->RAN, E2, A1) made because both ends are picked.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import { RicTerm } from "@/components/tossi/ric/common";
import { Icon } from "@/components/tossi/Icon";
import { Configs as RanConfigs, StackPicker, type Stack } from "@/components/tossi/ran/tabs/RanStacks";
import { useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { useAuth } from "@/utils/auth";
import { getQuestions, getTargets, type DeployTarget } from "@/utils/deploy";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { smoApi, useChoices } from "@/utils/smo/api";
import { serviceAction, useServices } from "@/utils/services";
import { failed } from "@/utils/cluster/view";
import { useXappList } from "@/utils/xapp/api";
import { checkPlan, destroyPlan, startPlan, usePlanJob, type Fit, type Plan, type PlanStep } from "@/utils/plan";

const TONE: Record<string, "ok" | "warn" | "info" | "idle" | "danger"> = {
  ok: "ok", running: "info", waiting: "idle", skipped: "idle", failed: "danger", interrupted: "warn",
};

// ---- a choice grid, the RAN flowchart's look: a row per choice, a cell per option -----------------------------------------
type Opt = { k: string; label: string; hint?: string; off?: string };
type Row = { key: string; label: string; opts: Opt[]; picked: string[]; onPick: (k: string) => void };

function Grid({ rows }: { rows: Row[] }) {
  return (
    <div className="t-ran-tree">
      {rows.map((r) => (
        <div key={r.key} className="t-ran-tree__row" role="group" aria-label={r.label}>
          <div className="t-ran-tree__label">{r.label}</div>
          <div className="t-ran-tree__cells">
            {r.opts.map((o) => {
              const on = r.picked.includes(o.k);
              return (
                <button key={o.k} type="button" className={`t-ran-node${on ? " is-on" : o.off ? " is-dim" : ""}`} aria-pressed={on}
                  disabled={!!o.off} title={o.off || o.hint} onClick={() => r.onPick(o.k)}>
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function ServerPick({ value, onChange, servers }: { value: string; onChange: (v: string) => void; servers: DeployTarget[] }) {
  return (
    <label className="t-field" style={{ maxWidth: 420 }}>
      <span className="t-field__label">Server</span>
      <select className="t-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={servers.length < 2}>
        {!servers.length && <option value="host">this server</option>}
        {servers.map((s) => (
          <option key={s.name} value={s.name} disabled={!s.host && !s.connected}>
            {s.host ? `this server (${s.address || s.name})` : `${s.name} (${s.address})${s.connected ? "" : " · not connected"}`}
          </option>
        ))}
      </select>
    </label>
  );
}

function Section({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHead title={title} meta={meta} />
      <div className="t-card__body" style={{ display: "grid", gap: 14 }}>{children}</div>
    </Card>
  );
}

// ---- the deploy agents these choices need: one box, a toggle each, Turn all on -----------------------------------------------
const AGENTS: { unit: string; name: string; need: (p: Picks) => boolean }[] = [
  { unit: "tossi-deploy", name: "TossiCore", need: () => true },
  { unit: "tossi-ran-deploy", name: "TossiRAN", need: () => true },
  { unit: "tossi-smo-deploy", name: "TOSSI SMO", need: (p) => p.smo },
  { unit: "tossi-ric-deploy", name: "TOSSI NRT RIC", need: (p) => p.ric },
  { unit: "tossi-xapp-deploy", name: "xApps", need: (p) => p.ric && p.xapps.length > 0 },
];
type Picks = { smo: boolean; ric: boolean; xapps: string[] };

function AgentsBox({ picks }: { picks: Picks }) {
  const q = useServices();
  const qc = useQueryClient();
  const admin = useAuth().user?.role === 1;
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const down = failed(q);
  const need = AGENTS.filter((a) => a.need(picks));
  const stateOf = (unit: string) => q.data?.services.find((s) => s.name === unit)?.active;
  const off = need.filter((a) => stateOf(a.unit) !== "active");
  const act = async (units: string[], verb: "start" | "stop") => {
    setErr("");
    setBusy(units.join(","));
    try {
      for (const u of units) await serviceAction(u, verb);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy("");
    qc.invalidateQueries({ queryKey: ["services"] });
  };
  return (
    <Card>
      <CardHead title="Deploy agents" meta={`the ${need.length} this deploy needs`}
        actions={off.length > 0 && (
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || down || !!busy} onClick={() => act(off.map((a) => a.unit), "start")}>
            Turn all on
          </button>
        )} />
      <div className="t-card__body">
        {down && <div className="t-banner t-banner--down"><span>TOSSI Agent Control does not answer: on the server run <span className="t-mono">sudo systemctl restart tossi-agent-control.socket</span>.</span></div>}
        <div className="t-agentlist">
          {need.map((a) => {
            const st = stateOf(a.unit);
            const on = st === "active" || st === "activating";
            const word = down ? "Unknown" : !q.data ? "—" : !st ? "Not installed" : on ? "Running" : st === "failed" ? "Failed" : "Off";
            return (
              <div key={a.unit} className={`t-agentlist__row is-${on ? "on" : st === "failed" ? "bad" : "off"}`}>
                <span className="t-agentlist__name">{a.name}</span>
                <span className="t-agentlist__state">{busy.includes(a.unit) ? (on ? "Stopping…" : "Starting…") : word}</span>
                <button type="button" role="switch" aria-checked={on} aria-label={`${a.name} deploy agent`}
                  className={`t-switch${on ? " is-on" : ""}`} disabled={!admin || down || !st || !!busy}
                  title={!admin ? "Only an admin turns agents on and off" : on ? "Turn off" : "Turn on"}
                  onClick={() => act([a.unit], on ? "stop" : "start")}>
                  <span />
                </button>
              </div>
            );
          })}
        </div>
        {err && <div className="t-banner t-banner--warn" style={{ marginTop: 10 }}><span>{err}</span></div>}
        <div className="t-faint" style={{ marginTop: 10 }}>Deploy turns on any of them that is off.</div>
      </div>
    </Card>
  );
}

// ---- a part's configs: the defaults the deploy agents use, each one editable (Q137 d) --------------------------------------------
type Cfg = { key: string; label: string; short?: string; value: string; options?: { value: string; label: string }[]; help?: string };

/** A part's configs: a small box (title, a one-line summary, Edit); Edit opens everything the part can change (Q141). */
function Fold({ title, summary, changed = 0, onReset, children }: {
  title: string; summary: ReactNode; changed?: number; onReset?: () => void; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`t-cfgbox${open ? " is-open" : ""}`}>
      <div className="t-cfgbox__head">
        <b>{title}</b>
        <span className="t-cfgbox__sum">{changed ? `${changed} changed · ` : ""}{summary}</span>
        <span className="t-row" style={{ gap: 6, marginLeft: "auto" }}>
          {changed > 0 && onReset && <button type="button" className="t-btn t-btn--sm" onClick={onReset}>Reset</button>}
          <button type="button" className="t-btn t-btn--sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Done" : "Edit"}</button>
        </span>
      </div>
      {open && <div className="t-cfgbox__body">{children}</div>}
    </div>
  );
}

function Configs({ title, rows, edits, onEdit, note, extra, extraChanged = 0 }: {
  title: string; rows: Cfg[]; edits: Record<string, string>; onEdit: (e: Record<string, string>) => void; note?: string;
  extra?: ReactNode; extraChanged?: number;
}) {
  const changed = Object.keys(edits).length + extraChanged;
  const summary = rows.length
    ? rows.slice(0, 4).map((r) => { const v = edits[r.key] ?? r.value; return `${r.short ?? r.label} ${(r.options?.find((o) => o.value === v)?.label ?? v) || "—"}`; }).join(" · ") +
      (rows.length > 4 ? ` · +${rows.length - 4} more` : "")
    : note ?? "Reading…";
  return (
    <Fold title={title} summary={summary} changed={changed} onReset={() => onEdit({})}>
      {rows.length > 0 && (
        <div className="t-cfgbox__rows">
          {rows.map((r) => {
            const v = edits[r.key] ?? r.value;
            const set = (x: string) => {
              const next = { ...edits };
              if (x === r.value) delete next[r.key];
              else next[r.key] = x;
              onEdit(next);
            };
            return (
              <label key={r.key} className={`t-cfgbox__row${r.key in edits ? " is-changed" : ""}`} title={r.help}>
                <span className="t-cfgbox__label">{r.label}</span>
                {r.options ? (
                  <select className="t-input" value={v} onChange={(e) => set(e.target.value)}>
                    {r.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (
                  <input className="t-input t-mono" value={v} onChange={(e) => set(e.target.value)} />
                )}
              </label>
            );
          })}
        </div>
      )}
      {extra}
    </Fold>
  );
}

type Question = { id: string; ask: string; default: unknown; type: string; options?: { value: unknown; label: string }[]; help?: string };
// the core's settings shown in its Configs (the rest come from the grid, or TOSSI CORE › Deploy for subscribers)
const CORE_CFG = ["plmn", "tac", "ue_pool", "five_qi", "arp", "ambr_dl_mbps", "ambr_ul_mbps", "pcscf"];
const SHORT_CFG: Record<string, string> = { plmn: "PLMN", tac: "TAC", ue_pool: "Pool", five_qi: "5QI", arp: "ARP", ambr_dl_mbps: "DL", ambr_ul_mbps: "UL", pcscf: "P-CSCF" };
type RanKnob = { key: string; label: string; help: string; value: string; choices: string[]; when: [string, string] | null };

function K8sChoice({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <div className="t-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <span className="t-field__label">A server without Kubernetes</span>
      <button type="button" className={`t-btn t-btn--sm${on ? " t-btn--primary" : ""}`} aria-pressed={on} onClick={() => set(true)}>Install it there</button>
      <button type="button" className={`t-btn t-btn--sm${!on ? " t-btn--primary" : ""}`} aria-pressed={!on} onClick={() => set(false)}>Never install</button>
    </div>
  );
}

// ---- fit, steps ------------------------------------------------------------------------------------------------------------
const FIT_BANNER = { ok: "t-banner--ok", low: "t-banner--warn", no: "t-banner--down", unknown: "" } as const;
const PART: Record<string, string> = { core: "TossiCore", ran: "TossiRAN", ric: "Near-RT RIC", smo: "SMO", xapp: "xApp" };

function FitRows({ fit, servers }: { fit: Fit[]; servers: DeployTarget[] }) {
  const name = (s: string) => { const t = servers.find((x) => x.name === s); return t?.host ? `this server (${t.address || s})` : t ? `${s} (${t.address})` : s; };
  const parts = (p: string[]) => Object.entries(p.reduce<Record<string, number>>((a, x) => ({ ...a, [x]: (a[x] ?? 0) + 1 }), {}))
    .map(([k, n]) => (n > 1 ? `${n} ${PART[k]}s` : PART[k])).join(", ");
  return (
    <div className="t-stack" style={{ gap: 6 }}>
      {fit.map((f) => (
        <div key={f.server} className={`t-banner ${FIT_BANNER[f.level]}`}>
          <span>
            <b>{name(f.server)}</b>{` · ${parts(f.parts)}: ${f.says}`}
            {f.facts && <span className="t-faint">{` (has ${f.facts.cpus} cores, ${f.facts.mem_gb} GB RAM, ${f.facts.disk_free_gb} GB free; recommended ${f.rec[0]} cores, ${f.rec[1]} GB RAM, ${f.rec[2]} GB disk${f.estimate ? ", the RAN's share estimated" : ""})`}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

function Steps({ steps }: { steps: PlanStep[] }) {
  return (
    <ol className="t-stack" style={{ gap: 6, margin: 0, paddingLeft: 20 }}>
      {steps.map((s) => (
        <li key={s.id}>
          <span>{s.title}</span>{" "}
          {s.state && <Pill tone={TONE[s.state] ?? "idle"} dot={false}>{s.state}</Pill>}
          {s.said && <div className="t-faint" style={{ wordBreak: "break-word" }}>{s.said}</div>}
        </li>
      ))}
    </ol>
  );
}

// ---- take down what the last deploy made (Q143): each part by its own agent, in reverse; asks first ----------------------------
function DestroyBox({ undo, admin, busy, onDone }: { undo: PlanStep[]; admin: boolean; busy: boolean; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const [working, setWorking] = useState(false);
  if (!undo.length) return null;
  const go = async () => {
    setErr("");
    setWorking(true);
    try {
      await destroyPlan("destroy");
      setAsk(false);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
    setWorking(false);
  };
  return (
    <div className="t-stack" style={{ gap: 8 }}>
      {!ask ? (
        <div>
          <button type="button" className="t-btn t-btn--danger" disabled={!admin || busy} title={admin ? undefined : "Only an admin destroys"} onClick={() => setAsk(true)}>
            Destroy what this deploy made
          </button>
        </div>
      ) : (
        <div className="t-banner t-banner--warn t-stack" style={{ gap: 8, display: "grid" }}>
          <b>These are taken down, in this order, each by its own agent:</b>
          <ol style={{ margin: 0, paddingLeft: 20 }}>{undo.map((u) => <li key={u.id}>{u.title}</li>)}</ol>
          <span>What this deploy only kept (it ran already) stays as it is.</span>
          <span className="t-row" style={{ gap: 6 }}>
            <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={working} onClick={go}>{working ? "Starting…" : "Yes, destroy"}</button>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setAsk(false)}>Keep</button>
          </span>
        </div>
      )}
      {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
    </div>
  );
}

// ---- the page -----------------------------------------------------------------------------------------------------------------
const INTERNET = { dnn: "internet", ue_pool: "172.250.0.0/16", five_qi: 9, arp: 6, ambr_dl_mbps: 1000, ambr_ul_mbps: 200 };
/** a strong password for UNMS's admin (16 letters and digits, from the browser's secure random) */
function genPassword(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const r = new Uint32Array(16);
  crypto.getRandomValues(r);
  return Array.from(r, (x) => abc[x % abc.length]).join("");
}
const IMS = { dnn: "ims", ue_pool: "172.251.0.0/16", five_qi: 5, arp: 1, ambr_dl_mbps: 100, ambr_ul_mbps: 100 };
// short names in the grid cells, the full name on hover (the SMO agent's component list)
const SHORT: Record<string, string> = {
  pms: "PMS", ics: "ICS", gateway: "Gateway", kong: "Kong", a1sim: "A1 sim", a1controller: "A1 control", topology: "Topology",
  dmaap: "DMaaP adapter", dme: "DME", rappmanager: "rApp manager", capif: "CAPIF", servicemanager: "Service mgr", ranpm: "RANPM",
  teiv: "TEIV", common: "Common services", onap: "ONAP",
};
const NONRT = ["pms", "ics", "gateway", "kong", "a1sim", "a1controller", "topology", "dmaap", "dme", "rappmanager", "capif", "servicemanager", "ranpm"];

export function NetworkBuilder() {
  const admin = useAuth().user?.role === 1;
  const qc = useQueryClient();
  const tq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30_000 });
  const servers = useMemo(() => (tq.data ?? []).filter((t) => t.host || t.connected), [tq.data]);
  const stacksQ = useRanPoll<{ stacks: Stack[] }>("/api/deploy/stacks", 60_000);
  const choicesQ = useChoices();
  const xq = useXappList(60_000);
  const job = usePlanJob();

  // core
  const [coreAt, setCoreAt] = useState("host");
  const coreHere = (tq.data ?? []).find((t) => t.name === coreAt);
  const was = (coreHere?.answers ?? null) as { upf_type?: string; upf_mode?: string; dnns?: { dnn: string }[] } | null;
  const [upf, setUpf] = useState("bess");
  const [mode, setMode] = useState("af_packet");
  const [dnnPick, setDnnPick] = useState<string[]>(["internet"]);    // internet, IMS or both: one at least
  const [mcx, setMcx] = useState(false);
  const [senf, setSenf] = useState<boolean | null>(null);   // Sensing: null = as it is (on by default), else the choice
  useEffect(() => {                                    // a core that runs: its grid starts from what it runs
    if (!was) return;
    if (was.upf_type) setUpf(was.upf_type);
    if (was.upf_mode) setMode(was.upf_mode);
    const names = (was.dnns ?? []).map((d) => d.dnn).filter((d) => d === "internet" || d === "ims");
    setDnnPick(names.length ? names : ["internet"]);
  }, [coreAt, !!was]); // eslint-disable-line react-hooks/exhaustive-deps
  // ran
  const [ranAt, setRanAt] = useState("host");
  const [stack, setStack] = useState("");
  // smo
  const [smo, setSmo] = useState(false);
  const [smoAt, setSmoAt] = useState("host");
  const [comps, setComps] = useState<Record<string, boolean>>({});
  const [unms, setUnms] = useState(false);
  // UNMS signs in as admin with a password of 8+ characters: no default can work, so it is asked (operator 2026-11-29)
  const [unmsPw, setUnmsPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  // ric + xApps
  const [ric, setRic] = useState(false);
  const [ricAt, setRicAt] = useState("host");
  const [xapps, setXapps] = useState<string[]>([]);
  // E2: the RAN stacks the RIC serves ("here" = this deploy's stack; "server|stack" = one of ours that runs);
  // A1: the RICs the SMO controls ("here" = this deploy's RIC; else a RIC our RIC agent deployed). Only our own stacks:
  // never a stack TOSSI did not deploy (operator 2026-11-29: security)
  const [e2Pick, setE2Pick] = useState<string[]>(["here"]);
  const [a1Pick, setA1Pick] = useState<string[]>(["here"]);

  const [coreEdits, setCoreEdits] = useState<Record<string, string>>({});
  const [sims, setSims] = useState<"keep" | "none" | "preset" | "test" | "block">("keep");
  const [simCount, setSimCount] = useState("4");
  const [simBlock, setSimBlock] = useState({ first_imsi: "", key: "", opc: "" });
  const [k8s, setK8s] = useState(true);
  const [ranSaved, setRanSaved] = useState(false);   // the RAN configs were saved here: a running stack is deployed again       // install Kubernetes on a server that has none (SMO / RIC configs)
  const [ranEdits, setRanEdits] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [preview, setPreview] = useState<PlanStep[]>([]);
  const [fit, setFit] = useState<Fit[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const ranStacks = (stacksQ.data?.stacks ?? []).filter((s) => s.group !== "ISAC" && s.group !== "UE simulator");
  const runningQ = useRanPoll<{ running: { stack: string; server: string; address: string; state: string }[] }>(ric ? "/api/deploy/running" : null, 30_000);
  const a1Q = useQuery({ queryKey: ["smo", "a1"], enabled: smo, retry: false, refetchInterval: 30_000,
    queryFn: () => smoApi<{ rics: { name: string; server: string; address: string; available: boolean; chosen: boolean; held_by: string[] }[] }>("/a1") });
  const flip = (xs: string[], k: string) => (xs.includes(k) ? xs.filter((x) => x !== k) : [...xs, k]);
  const sel = ranStacks.find((s) => s.name === stack);
  const choices = choicesQ.data?.components ?? [];
  const compOn = (k: string) => comps[k] ?? choices.find((c) => c.key === k)?.default ?? false;
  const toggleComp = (k: string) => setComps({ ...comps, [k]: !compOn(k) });
  const chosenComps = Object.fromEntries(choices.map((c) => [c.key, compOn(c.key)]));

  // configs: what is edited per part (the rest stays the deploy agents' defaults)
  const qq = useQuery({ queryKey: ["deploy", "questions"], queryFn: getQuestions, retry: false, staleTime: 300_000 });
  const schema = (((qq.data as { schema?: Question[] } | undefined)?.schema) ?? []).filter((q) => CORE_CFG.includes(q.id) && (q.id !== "pcscf" || dnnPick.includes("ims")));
  const coreRows: Cfg[] = schema.map((q) => ({
    key: q.id, label: q.ask, short: SHORT_CFG[q.id], help: q.help, value: String(q.default ?? ""),
    ...(q.options ? { options: q.options.map((o) => ({ value: String(o.value), label: o.label })) } : {}),
  }));
  const ranAdmin = useRanAdmin();
  const ranCfgQ = useQuery({
    queryKey: ["ran", "cfg", sel?.name], enabled: !!sel?.name, retry: false, staleTime: 60_000,
    queryFn: () => ranApi<{ knobs: RanKnob[]; settings?: Record<string, string> }>(`/api/deploy/stacks/${sel?.name}/configs`),
  });
  const knobVal = (k: RanKnob) => ranEdits[k.key] ?? k.value;
  const ranRows: Cfg[] = (ranCfgQ.data?.knobs ?? [])
    .filter((k) => !k.when || knobVal((ranCfgQ.data?.knobs ?? []).find((x) => x.key === k.when![0]) ?? k) === k.when[1])
    .map((k) => ({ key: k.key, label: k.label || k.key, help: k.help, value: k.value, ...(k.choices?.length ? { options: k.choices.map((c) => ({ value: c, label: c })) } : {}) }));
  const typed = (k: string, v: string) => (["tac", "five_qi", "arp", "ambr_dl_mbps", "ambr_ul_mbps"].includes(k) && /^\d+$/.test(v) ? Number(v) : v);
  const presetId = (((qq.data as { presets?: { id: string; label: string }[] } | undefined)?.presets) ?? [])[0]?.id ?? "";
  const subscribers = sims === "keep" ? null : {
    blocks: sims === "test" ? [{ preset: presetId, count: Number(simCount) || 1 }]
      : sims === "block" ? [{ ...simBlock, count: Number(simCount) || 1 }] : [],
    custom: [], preset: sims === "preset" ? presetId : null,
  };
  const coreAns: Record<string, unknown> = { ...Object.fromEntries(Object.entries(coreEdits).map(([k, v]) => [k, typed(k, v)])), ...(subscribers ? { subscribers } : {}) };

  const ims = dnnPick.includes("ims");
  // internet alone is the core's default data network; IMS alone or both are given as the list
  // an edited pool / QoS goes to the internet data network when the networks are given as a list
  const qos = Object.fromEntries(["ue_pool", "five_qi", "arp", "ambr_dl_mbps", "ambr_ul_mbps"].filter((k) => k in coreAns).map((k) => [k, coreAns[k]]));
  const dnns = ims ? [...(dnnPick.includes("internet") ? [{ ...INTERNET, ...qos }] : []), IMS] : [];
  const wasDnns = (was?.dnns ?? []).map((d) => d.dnn).filter((d) => d === "internet" || d === "ims").sort().join(",") || "internet";
  const same = !!was && was.upf_type === upf && was.upf_mode === mode && wasDnns === [...dnnPick].sort().join(",") && !Object.keys(coreEdits).length && sims === "keep";
  const plan: Plan = useMemo(() => ({
    core: { server: coreAt, answers: coreHere?.deployed && same ? null : { ...coreAns, upf_type: upf, upf_mode: mode, ...(ims ? { dnns, dnn: dnns[0].dnn } : {}) }, mcx, ...(senf !== null ? { senf } : {}) },
    ran: { server: ranAt, stack: sel?.name ?? "", ...(Object.keys(ranEdits).length ? { settings: ranEdits } : {}), ...(ranSaved ? { redeploy: true } : {}) },
    ...(ric ? { ric: { server: ricAt, e2: e2Pick.map((k) => (k === "here" ? { stack: "here", server: "here" } : { server: k.split("|")[0], stack: k.split("|")[1] })) } } : {}),
    ...(smo ? { smo: { server: smoAt, unms, ...(unms ? { unms_password: unmsPw } : {}), components: chosenComps, a1: a1Pick.filter((k) => k !== "here" || ric) } } : {}),
    xapps: ric ? xapps : [],
    install_kubernetes: k8s,
  }), [coreAt, coreHere?.deployed, same, upf, mode, dnnPick.join(), mcx, senf, ranAt, sel?.name, ric, ricAt, smo, smoAt, unms, unmsPw, JSON.stringify(chosenComps), xapps, JSON.stringify(coreAns), JSON.stringify(ranEdits), e2Pick.join(), a1Pick.join(), k8s, ranSaved]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!plan.ran.stack) { setPreview([]); setFit([]); setProblems([]); return; }
    const t = setTimeout(() => {
      checkPlan(plan)
        .then((r) => { setProblems(r.problems ?? []); setPreview(r.steps ?? []); setFit(r.fit ?? []); })
        .catch((e: Error) => { setProblems([e.message]); setPreview([]); setFit([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [plan]);

  // another deploy after one: every choice back to its start (the last deploy's log stays below until a new one starts)
  const startNew = () => {
    setCoreAt("host"); setUpf("bess"); setMode("af_packet"); setDnnPick(["internet"]); setMcx(false); setSenf(null);
    setRanAt("host"); setStack(""); setRanSaved(false); setCoreEdits({}); setRanEdits({}); setSims("keep"); setSimCount("4"); setSimBlock({ first_imsi: "", key: "", opc: "" }); setK8s(true); setSmo(false); setSmoAt("host"); setComps({}); setUnms(false); setUnmsPw(""); setShowPw(false);
    setRic(false); setRicAt("host"); setXapps([]); setE2Pick(["here"]); setA1Pick(["here"]); setErr(""); setProblems([]); setPreview([]); setFit([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const running = job.data?.job?.state === "running";
  const block = !admin ? "Only an admin deploys a network" : running ? "A deploy is running" : !plan.ran.stack ? "Pick a RAN stack on its flowchart" :
    problems.length ? "The choices have problems (see above)" : fit.some((f) => f.level === "no") ? "A server cannot run what is placed on it (see above)" : busy ? "Starting…" : "";
  const deploy = async () => {
    setErr("");
    setBusy(true);
    try {
      await startPlan(plan);
      qc.invalidateQueries({ queryKey: ["deploy", "plan"] });
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  const j = job.data?.job;
  const knownX = xq.data?.xapps ?? [];
  const smoRows = (keys: string[], label: string): Row | null => {
    const opts = keys.filter((k) => choices.some((c) => c.key === k)).map((k) => { const full = choices.find((c) => c.key === k)!.name; return { k, label: SHORT[k] ?? full, hint: full }; });
    return opts.length ? { key: label, label, opts, picked: opts.filter((o) => compOn(o.k)).map((o) => o.k), onPick: toggleComp } : null;
  };
  const otherComps = choices.map((c) => c.key).filter((k) => !NONRT.includes(k));

  return (
    <div className="t-ran-tabs t-stack" style={{ gap: 16 }}>
      <PageHead title="Deploy a network" sub="TossiCore and TossiRAN, with TOSSI SMO, the Near-RT RIC and xApps when you pick them. Each part is deployed by its own agent and they are connected for you."
        actions={<button type="button" className="t-btn" onClick={startNew}><Icon.plus size={15} /> Start a new deploy</button>} />

      <AgentsBox picks={{ smo, ric, xapps }} />

      <Section title="TossiCore" meta="always · pick any choice">
        <Grid rows={[
          { key: "upf", label: "USER PLANE", picked: [upf], onPick: (k) => { setUpf(k); if (k === "eupf" && !["af_packet", "af_xdp"].includes(mode)) setMode("af_packet"); },
            opts: [{ k: "bess", label: "BESS UPF", hint: "four packet-I/O modes" }, { k: "eupf", label: "eUPF", hint: "eBPF/XDP user plane in the kernel" }] },
          // each user plane with its own modes, as TOSSI CORE › Deploy names them
          { key: "mode", label: "UPF MODE", picked: [mode], onPick: setMode,
            opts: upf === "eupf"
              ? [{ k: "af_packet", label: "Generic XDP · any NIC", hint: "works on any server" },
                 { k: "af_xdp", label: "Native XDP · in the NIC driver", hint: "a NIC whose driver runs XDP: faster" }]
              : [{ k: "af_packet", label: "AF_PACKET", hint: "works on any server (recommended)" }, { k: "af_xdp", label: "AF_XDP", hint: "two spare NICs with native XDP" },
                 { k: "dpdk", label: "DPDK", hint: "a spare NIC, IOMMU, vfio-pci, hugepages" }, { k: "cndp", label: "CNDP", hint: "two XDP-capable NICs, hugepages" }] },
          // internet, IMS or both; the last one picked cannot be unpicked
          { key: "dnn", label: "DATA NETWORK", picked: dnnPick,
            onPick: (k) => setDnnPick(dnnPick.includes(k) ? (dnnPick.length > 1 ? dnnPick.filter((x) => x !== k) : dnnPick) : [...dnnPick, k]),
            opts: [{ k: "internet", label: "internet" }, { k: "ims", label: "IMS", hint: "voice over 5G: needs an IMS core" }] },
          { key: "addons", label: "ADD-ONS", picked: [...(mcx ? ["mcx"] : []), ...(senf !== false ? ["senf"] : [])],
            onPick: (k) => (k === "mcx" ? setMcx(!mcx) : setSenf(senf === false)),
            opts: [{ k: "mcx", label: "MCX", hint: "mission-critical push-to-talk, messages and video" },
              { k: "senf", label: "Sensing (SenF)", hint: "the core's sensing function: on by default, untick to deploy without it (or take it away)" }] },
        ]} />
        <ServerPick value={coreAt} onChange={setCoreAt} servers={servers} />
        <Configs title="TossiCore configs" rows={coreRows} edits={coreEdits} onEdit={(e) => { setCoreEdits(e); if (!Object.keys(e).length) setSims("keep"); }}
          note={qq.isError ? "Its configs show when the TossiCore deploy agent answers." : undefined} extraChanged={sims === "keep" ? 0 : 1}
          extra={
            <div className="t-cfgbox__sims">
              <span className="t-field__label">Subscribers (SIMs allowed on this network)</span>
              <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
                {([["keep", "As they are"], ["none", "None (add in the NMS)"], ["preset", "The test SIM"], ["test", "Test SIMs"], ["block", "My SIM block"]] as const).map(([k, l]) => (
                  <button key={k} type="button" className={`t-btn t-btn--sm${sims === k ? " t-btn--primary" : ""}`} aria-pressed={sims === k} onClick={() => setSims(k)}>{l}</button>
                ))}
              </div>
              {(sims === "test" || sims === "block") && (
                <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                  <label className="t-field" style={{ flex: "0 1 120px" }}><span className="t-field__label">How many</span>
                    <input className="t-input t-mono" inputMode="numeric" value={simCount} onChange={(e) => setSimCount(e.target.value.replace(/\D/g, ""))} /></label>
                  {sims === "block" && (<>
                    <label className="t-field" style={{ flex: "1 1 180px" }}><span className="t-field__label">First IMSI</span>
                      <input className="t-input t-mono" value={simBlock.first_imsi} onChange={(e) => setSimBlock({ ...simBlock, first_imsi: e.target.value.trim() })} /></label>
                    <label className="t-field" style={{ flex: "1 1 240px" }}><span className="t-field__label">K</span>
                      <input className="t-input t-mono" type="password" autoComplete="off" value={simBlock.key} onChange={(e) => setSimBlock({ ...simBlock, key: e.target.value.trim() })} /></label>
                    <label className="t-field" style={{ flex: "1 1 240px" }}><span className="t-field__label">OPc</span>
                      <input className="t-input t-mono" type="password" autoComplete="off" value={simBlock.opc} onChange={(e) => setSimBlock({ ...simBlock, opc: e.target.value.trim() })} /></label>
                  </>)}
                </div>
              )}
              <span className="t-faint">{sims === "test" ? "IMSIs counting up from the test SIM, on its keys (the keys stay on the server)." : sims === "block" ? "The IMSI's last digits count up; K and OPc are used for the deploy and never kept." : ""}</span>
            </div>
          } />
        <span className="t-faint">
          {coreHere?.deployed ? (same ? "TossiCore runs there with these choices: it is kept as it is." : "TossiCore runs there: it is deployed again with these choices.") :
            "Subscribers, network code and tracking area: the defaults (change them on TOSSI CORE › Deploy)."}
        </span>
      </Section>

      {stacksQ.isError && !stacksQ.data ? (
        <Section title="TossiRAN" meta="always"><span className="t-faint">Its flowchart shows when the TossiRAN deploy agent runs: turn it on in Deploy agents above.</span></Section>
      ) : (
        <StackPicker stacks={ranStacks} sel={sel} pick={(n) => setStack(n === "__new__" ? "" : n)} details={null}
          actions={<ServerPick value={ranAt} onChange={setRanAt} servers={servers} />} />
      )}
      <Fold title="TossiRAN configs" summary={sel ? `${sel.name}: ${ranSaved ? "settings saved: Deploy deploys it again with them" : "its settings, as on TOSSI RAN › Deploy"}` : "pick a stack on the flowchart above"}>
        {sel ? <RanConfigs stack={sel.name} onSaved={() => setRanSaved(true)} admin={ranAdmin.admin} why={ranAdmin.why} />
          : <span className="t-faint">Its settings show here once a stack is picked.</span>}
      </Fold>

      <Section title="TOSSI SMO" meta="optional">
        <Grid rows={[
          { key: "smo", label: "SMO", picked: [smo ? "on" : "off"], onPick: (k) => setSmo(k === "on"),
            opts: [{ k: "off", label: "Off" }, { k: "on", label: "Deploy the SMO" }] },
          ...(smo ? [smoRows(NONRT.slice(0, 7), "POLICY & DATA"), smoRows(NONRT.slice(7), "RAPPS & PM"), smoRows(otherComps, "PLATFORM")].filter((r): r is Row => !!r) : []),
          ...(smo ? [{ key: "unms", label: "UNMS", picked: [unms ? "on" : "off"], onPick: (k: string) => setUnms(k === "on"),
            opts: [{ k: "off", label: "Off" }, { k: "on", label: "UNMS + AIF" }] }] : []),
          // A1: which of OUR Near-RT RICs this SMO controls (one RIC, one SMO)
          ...(smo && (ric || (a1Q.data?.rics ?? []).length) ? [{ key: "a1", label: "A1 TO", picked: a1Pick.filter((k) => k !== "here" || ric),
            onPick: (k: string) => setA1Pick(flip(a1Pick, k)),
            opts: [...(ric ? [{ k: "here", label: "the RIC of this deploy" }] : []),
              ...(a1Q.data?.rics ?? []).filter((r) => r.server !== ricAt || !ric).map((r) => ({
                k: r.name, label: `${r.name} · ${r.address || r.server}`,
                off: r.held_by.length ? `controlled by the SMO on ${r.held_by.join(", ")}` : !r.available ? "not available" : undefined }))] }] : []),
        ]} />
        {smo && unms && unmsPw.length < 8 && <span className="t-faint">UNMS needs its admin password: set it in SMO configs below.</span>}
        {smo && (
          <Fold title="SMO configs" summary={`${unms ? (unmsPw.length >= 8 ? "UNMS login set" : "UNMS login needed") : "no UNMS"} · Kubernetes ${k8s ? "installed when missing" : "never installed"}`}>
          {unms && <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="t-field" style={{ flex: "0 1 160px" }}>
              <span className="t-field__label">UNMS user</span>
              <input className="t-input t-mono" value="admin" readOnly aria-readonly title="UNMS has one admin user" />
            </label>
            <label className="t-field" style={{ flex: "1 1 260px", maxWidth: 420 }}>
              <span className="t-field__label">UNMS admin password (8 characters or more)</span>
              <input className={`t-input t-mono${unmsPw && unmsPw.length < 8 ? " is-bad" : ""}`} type={showPw ? "text" : "password"} value={unmsPw}
                autoComplete="new-password" onChange={(e) => setUnmsPw(e.target.value)} placeholder="type one, or press Generate" />
            </label>
            <button type="button" className="t-btn t-btn--sm" onClick={() => { setUnmsPw(genPassword()); setShowPw(true); }}>Generate</button>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setShowPw(!showPw)}>{showPw ? "Hide" : "Show"}</button>
          </div>}
          <K8sChoice on={k8s} set={setK8s} />
          </Fold>
        )}
        {smo && !choices.length && <span className="t-faint">Its components show when the TOSSI SMO deploy agent runs: turn it on in Deploy agents above.</span>}
        {smo && <ServerPick value={smoAt} onChange={setSmoAt} servers={servers} />}
      </Section>

      <Section title="TOSSI NRT RIC and xApps" meta="optional · the RAN connects over E2, the SMO over A1">
        <Grid rows={[
          { key: "ric", label: "NRT RIC", picked: [ric ? "m" : "off"], onPick: (k) => setRic(k === "m"),
            opts: [{ k: "off", label: "Off" }, { k: "m", label: "M release" }] },
          // E2: which of OUR RAN stacks connect to this RIC (this deploy's by default)
          ...(ric ? [{ key: "e2", label: "E2 FROM", picked: e2Pick, onPick: (k: string) => setE2Pick(flip(e2Pick, k)),
            opts: [{ k: "here", label: sel ? `${sel.name} (this deploy)` : "this deploy's RAN" },
              ...(runningQ.data?.running ?? []).filter((x) => !(sel && x.stack === sel.name && x.server === ranAt)).map((x) => ({
                k: `${x.server}|${x.stack}`, label: `${x.stack} · ${x.address || x.server}`, hint: "a RAN stack TOSSI deployed, running now" }))] }] : []),
          ...(ric && knownX.length ? [{ key: "xapps", label: "XAPPS", picked: xapps,
            onPick: (k: string) => setXapps(xapps.includes(k) ? xapps.filter((x) => x !== k) : [...xapps, k]),
            opts: knownX.map((x) => ({ k: x.name, label: x.title, hint: x.what })) }] : []),
        ]} />
        {ric && !knownX.length && <span className="t-faint">The xApps show when the xApp deploy agent runs: turn it on in Deploy agents above.</span>}
        {ric && <ServerPick value={ricAt} onChange={setRicAt} servers={servers} />}
        {ric && (
          <Fold title="NRT RIC configs" summary={`M release (O-RAN SC ric-dep) · Kubernetes ${k8s ? "installed when missing" : "never installed"}`}>
            <span className="t-faint">Release: M (O-RAN SC ric-dep, the RIC deploy agent&apos;s pinned release).</span>
            <K8sChoice on={k8s} set={setK8s} />
          </Fold>
        )}
      </Section>

      <Section title="Deploy" meta={preview.length ? `${preview.length} steps` : undefined}>
        {problems.map((p) => <div key={p} className="t-banner t-banner--warn"><span>{p}</span></div>)}
        {fit.length > 0 && <FitRows fit={fit} servers={tq.data ?? []} />}
        {!problems.length && preview.length > 0 && <Steps steps={preview} />}
        {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
        <div>
          <button type="button" className="t-btn t-btn--primary" disabled={!!block} title={block || undefined} onClick={deploy}>
            {busy ? "Starting…" : "Deploy"}
          </button>
        </div>
        <span className="t-faint">
          Deploying again changes only what you changed: TossiCore is deployed again when its choices or configs change, a TossiRAN
          stack when its configs were saved here; an SMO or NRT RIC that runs is kept as it is (changing it means Reinstall on its
          own deploy page, which wipes its data). A part that fails does not undo TossiCore and TossiRAN.
        </span>
      </Section>

      {j && (
        <Section title={j.kind === "destroy" ? "Last destroy" : "Last deploy"} meta={<Pill tone={TONE[j.state] ?? "idle"} dot={false}>{j.state}</Pill>}>
          <Steps steps={j.steps} />
          <DestroyBox undo={job.data?.destroy ?? []} admin={admin} busy={j.state === "running"} onDone={() => qc.invalidateQueries({ queryKey: ["deploy", "plan"] })} />
          <RicTerm title={`deploy ${j.id}`} state={j.state === "running" ? "running" : undefined} text={j.lines.join("\n")} />
        </Section>
      )}
    </div>
  );
}
