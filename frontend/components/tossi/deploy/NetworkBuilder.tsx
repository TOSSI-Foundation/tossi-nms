"use client";

// Deploy (Q104, operator 2026-11-29): THE integrated deploy. TossiCore + TossiRAN always; TOSSI SMO, the Near-RT RIC and
// xApps when picked. Every stack is chosen on a grid like the RAN flowchart (the RAN's own flowchart here); one box runs
// the deploy agents these choices need; one Deploy. The core deploy agent runs the plan (deploy_agent/plan.py): each part
// by its own deploy agent, the links (core<->RAN, E2, A1) made because both ends are picked.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import { RicTerm } from "@/components/tossi/ric/common";
import { StackPicker, type Stack } from "@/components/tossi/ran/tabs/RanStacks";
import { useAuth } from "@/utils/auth";
import { getTargets, type DeployTarget } from "@/utils/deploy";
import { useRanPoll } from "@/utils/ran/api";
import { useChoices } from "@/utils/smo/api";
import { serviceAction, useServices } from "@/utils/services";
import { failed } from "@/utils/cluster/view";
import { useXappList } from "@/utils/xapp/api";
import { checkPlan, startPlan, usePlanJob, type Fit, type Plan, type PlanStep } from "@/utils/plan";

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
  const off = need.filter((a) => a.unit !== "tossi-deploy" && stateOf(a.unit) !== "active");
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
        {down && <div className="t-banner t-banner--down"><span>The deploy agents cannot be reached: on the server run <span className="t-mono">sudo systemctl restart tossi-deploy</span>.</span></div>}
        <div className="t-agentlist">
          {need.map((a) => {
            const st = stateOf(a.unit);
            const on = st === "active" || st === "activating";
            const locked = a.unit === "tossi-deploy";
            const word = down ? "Unknown" : !q.data ? "—" : !st ? "Not installed" : on ? "Running" : st === "failed" ? "Failed" : "Off";
            return (
              <div key={a.unit} className={`t-agentlist__row is-${on ? "on" : st === "failed" ? "bad" : "off"}`}>
                <span className="t-agentlist__name">{a.name}</span>
                <span className="t-agentlist__state">{busy.includes(a.unit) ? (on ? "Stopping…" : "Starting…") : word}</span>
                <button type="button" role="switch" aria-checked={on} aria-label={`${a.name} deploy agent`}
                  className={`t-switch${on ? " is-on" : ""}`} disabled={!admin || down || !st || locked || !!busy}
                  title={locked ? "This page deploys through it" : !admin ? "Only an admin turns agents on and off" : on ? "Turn off" : "Turn on"}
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

// ---- the page -----------------------------------------------------------------------------------------------------------------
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
  const [ims, setIms] = useState(false);
  const [mcx, setMcx] = useState(false);
  useEffect(() => {                                    // a core that runs: its grid starts from what it runs
    if (!was) return;
    if (was.upf_type) setUpf(was.upf_type);
    if (was.upf_mode) setMode(was.upf_mode);
    setIms(!!was.dnns?.some((d) => d.dnn === "ims"));
  }, [coreAt, !!was]); // eslint-disable-line react-hooks/exhaustive-deps
  // ran
  const [ranAt, setRanAt] = useState("host");
  const [stack, setStack] = useState("");
  // smo
  const [smo, setSmo] = useState(false);
  const [smoAt, setSmoAt] = useState("host");
  const [comps, setComps] = useState<Record<string, boolean>>({});
  const [unms, setUnms] = useState(false);
  // ric + xApps
  const [ric, setRic] = useState(false);
  const [ricAt, setRicAt] = useState("host");
  const [xapps, setXapps] = useState<string[]>([]);

  const [problems, setProblems] = useState<string[]>([]);
  const [preview, setPreview] = useState<PlanStep[]>([]);
  const [fit, setFit] = useState<Fit[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const ranStacks = (stacksQ.data?.stacks ?? []).filter((s) => s.group !== "ISAC" && s.group !== "UE simulator");
  const sel = ranStacks.find((s) => s.name === stack);
  const choices = choicesQ.data?.components ?? [];
  const compOn = (k: string) => comps[k] ?? choices.find((c) => c.key === k)?.default ?? false;
  const toggleComp = (k: string) => setComps({ ...comps, [k]: !compOn(k) });
  const chosenComps = Object.fromEntries(choices.map((c) => [c.key, compOn(c.key)]));

  const dnns = ims ? [{ dnn: "internet", ue_pool: "172.250.0.0/16", five_qi: 9, arp: 6, ambr_dl_mbps: 1000, ambr_ul_mbps: 200 }, IMS] : [];
  const same = !!was && was.upf_type === upf && was.upf_mode === mode && !!was.dnns?.some((d) => d.dnn === "ims") === ims;
  const plan: Plan = useMemo(() => ({
    core: { server: coreAt, answers: coreHere?.deployed && same ? null : { upf_type: upf, upf_mode: mode, ...(ims ? { dnns } : {}) }, mcx },
    ran: { server: ranAt, stack: sel?.name ?? "" },
    ...(ric ? { ric: { server: ricAt } } : {}),
    ...(smo ? { smo: { server: smoAt, unms, components: chosenComps } } : {}),
    xapps: ric ? xapps : [],
  }), [coreAt, coreHere?.deployed, same, upf, mode, ims, mcx, ranAt, sel?.name, ric, ricAt, smo, smoAt, unms, JSON.stringify(chosenComps), xapps]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!plan.ran.stack) { setPreview([]); setFit([]); setProblems([]); return; }
    const t = setTimeout(() => {
      checkPlan(plan)
        .then((r) => { setProblems(r.problems ?? []); setPreview(r.steps ?? []); setFit(r.fit ?? []); })
        .catch((e: Error) => { setProblems([e.message]); setPreview([]); setFit([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [plan]);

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
      <PageHead title="Deploy a network" sub="TossiCore and TossiRAN, with TOSSI SMO, the Near-RT RIC and xApps when you pick them. Each part is deployed by its own agent and they are connected for you." />

      <AgentsBox picks={{ smo, ric, xapps }} />

      <Section title="TossiCore" meta="always · pick any choice">
        <Grid rows={[
          { key: "upf", label: "USER PLANE", picked: [upf], onPick: (k) => { setUpf(k); if (k === "eupf" && !["af_packet", "af_xdp"].includes(mode)) setMode("af_packet"); },
            opts: [{ k: "bess", label: "BESS UPF", hint: "four packet-I/O modes" }, { k: "eupf", label: "eUPF", hint: "eBPF/XDP user plane in the kernel" }] },
          { key: "mode", label: "UPF MODE", picked: [mode], onPick: setMode,
            opts: [{ k: "af_packet", label: "AF_PACKET", hint: "works on any server (recommended)" }, { k: "af_xdp", label: "AF_XDP", hint: "two spare NICs with native XDP" },
              { k: "dpdk", label: "DPDK", hint: "a spare NIC, IOMMU, vfio-pci, hugepages", off: upf === "eupf" ? "BESS only" : undefined },
              { k: "cndp", label: "CNDP", hint: "two XDP-capable NICs, hugepages", off: upf === "eupf" ? "BESS only" : undefined }] },
          { key: "dnn", label: "DATA NETWORK", picked: [ims ? "ims" : "internet"], onPick: (k) => setIms(k === "ims"),
            opts: [{ k: "internet", label: "internet" }, { k: "ims", label: "internet + IMS", hint: "voice over 5G: needs an IMS core" }] },
          { key: "addons", label: "ADD-ONS", picked: [...(mcx ? ["mcx"] : []), "senf"], onPick: (k) => k === "mcx" && setMcx(!mcx),
            opts: [{ k: "mcx", label: "MCX", hint: "mission-critical push-to-talk, messages and video" },
              { k: "senf", label: "Sensing (SenF)", hint: "comes with every TossiCore in this release" }] },
        ]} />
        <ServerPick value={coreAt} onChange={setCoreAt} servers={servers} />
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

      <Section title="TOSSI SMO" meta="optional">
        <Grid rows={[
          { key: "smo", label: "SMO", picked: [smo ? "on" : "off"], onPick: (k) => setSmo(k === "on"),
            opts: [{ k: "off", label: "Off" }, { k: "on", label: "Deploy the SMO" }] },
          ...(smo ? [smoRows(NONRT.slice(0, 7), "POLICY & DATA"), smoRows(NONRT.slice(7), "RAPPS & PM"), smoRows(otherComps, "PLATFORM")].filter((r): r is Row => !!r) : []),
          ...(smo ? [{ key: "unms", label: "UNMS", picked: [unms ? "on" : "off"], onPick: (k: string) => setUnms(k === "on"),
            opts: [{ k: "off", label: "Off" }, { k: "on", label: "UNMS + AIF" }] }] : []),
        ]} />
        {smo && !choices.length && <span className="t-faint">Its components show when the TOSSI SMO deploy agent runs: turn it on in Deploy agents above.</span>}
        {smo && <ServerPick value={smoAt} onChange={setSmoAt} servers={servers} />}
      </Section>

      <Section title="TOSSI NRT RIC and xApps" meta="optional · the RAN connects over E2, the SMO over A1">
        <Grid rows={[
          { key: "ric", label: "NRT RIC", picked: [ric ? "m" : "off"], onPick: (k) => setRic(k === "m"),
            opts: [{ k: "off", label: "Off" }, { k: "m", label: "M release" }] },
          ...(ric && knownX.length ? [{ key: "xapps", label: "XAPPS", picked: xapps,
            onPick: (k: string) => setXapps(xapps.includes(k) ? xapps.filter((x) => x !== k) : [...xapps, k]),
            opts: knownX.map((x) => ({ k: x.name, label: x.title, hint: x.what })) }] : []),
        ]} />
        {ric && !knownX.length && <span className="t-faint">The xApps show when the xApp deploy agent runs: turn it on in Deploy agents above.</span>}
        {ric && <ServerPick value={ricAt} onChange={setRicAt} servers={servers} />}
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
        <span className="t-faint">Deploying the same choices again skips what already runs. A part that fails does not undo TossiCore and TossiRAN.</span>
      </Section>

      {j && (
        <Section title="Last deploy" meta={<Pill tone={TONE[j.state] ?? "idle"} dot={false}>{j.state}</Pill>}>
          <Steps steps={j.steps} />
          <RicTerm title={`deploy ${j.id}`} state={j.state === "running" ? "running" : undefined} text={j.lines.join("\n")} />
        </Section>
      )}
    </div>
  );
}
