"use client";

// Deploy (Q104, operator 2026-11-29): ONE page that builds a whole network. TossiCore and TossiRAN always; the Near-RT
// RIC, the SMO (with UNMS) and xApps when ticked; a server for each part (this one by default); one Deploy. The core
// deploy agent runs the plan (deploy_agent/plan.py): each part by its own deploy agent, the links (core<->RAN, E2, A1)
// made because both ends are in the plan. One part alone: TOSSI CORE › Deploy, TOSSI RAN › Deploy, SMO and NRT RIC.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, PageHead, Pill } from "@/components/tossi/ui";
import { RicTerm } from "@/components/tossi/ric/common";
import { CoreAgentTile } from "@/components/tossi/smo/AgentSwitch";
import { useAuth } from "@/utils/auth";
import { getTargets, type DeployTarget } from "@/utils/deploy";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import { smoApi, serverLabel as smoLabel, useServers as useSmoServers } from "@/utils/smo/api";
import { ricApi, useServers as useRicServers } from "@/utils/ric/api";
import { RunningCard, type RunRow } from "@/components/tossi/deploy/Running";
import { useXappList } from "@/utils/xapp/api";
import { checkPlan, startPlan, usePlanJob, type Fit, type Plan, type PlanStep } from "@/utils/plan";

type RanStack = { name: string; group: string; desc: string; error?: string };

const TONE: Record<string, "ok" | "warn" | "info" | "idle" | "danger"> = {
  ok: "ok", running: "info", waiting: "idle", skipped: "idle", failed: "danger", interrupted: "warn",
};

function ServerPick({ value, onChange, servers, label }: { value: string; onChange: (v: string) => void; servers: DeployTarget[]; label: string }) {
  return (
    <label className="t-field" style={{ flex: "1 1 200px" }}>
      <span className="t-field__label">{label}</span>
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

const FIT_BANNER = { ok: "t-banner--ok", low: "t-banner--warn", no: "t-banner--down", unknown: "" } as const;
const PART = { core: "TossiCore", ran: "TossiRAN", ric: "Near-RT RIC", smo: "SMO", xapp: "xApp" } as Record<string, string>;

/** Does each server fit what the plan puts on it (measured needs; never refused for "low", only for what cannot run) */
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

type RanRun = { stack: string; group: string; server: string; address: string; state: string };

/** Everything that runs, on every server (Q128, operator 2026-11-29: "click it and go to the page that deployed it, to
 * stop it"): a row opens that domain's Deploy page with its server (and RAN stack) already selected. */
function RunningAll({ cores }: { cores: DeployTarget[] }) {
  const router = useRouter();
  const ran = useRanPoll<{ running: RanRun[] }>("/api/deploy/running", 15000);
  const smo = useSmoServers();
  const ric = useRicServers();
  const [err, setErr] = useState("");
  const go = (f: () => Promise<unknown>, href: string) => () => {
    setErr("");
    f().then(() => router.push(href)).catch((e: Error) => setErr(e.message));
  };
  const addr = (s: { name: string; address?: string }) => s.address || smoLabel(s.name);
  const up = (xs?: { name: string; address?: string; facts?: { phase?: string } }[]) => (xs ?? []).filter((x) => x.facts?.phase && x.facts.phase !== "idle");
  const rows: RunRow[] = [
    ...cores.filter((t) => t.deployed).map((t) => ({ key: `core/${t.name}`, what: "TossiCore", kind: "Core", where: t.address || t.name, state: "deployed",
      onOpen: () => router.push("/core/deploy") })),
    ...(ran.data?.running ?? []).map((r) => {
      const isac = r.group === "ISAC";
      return { key: `ran/${r.server}/${r.stack}`, what: r.stack, kind: isac ? "ISAC" : "TossiRAN", where: r.address || r.server, state: r.state,
        onOpen: go(async () => {
          await ranApi("/api/deploy/targets", { method: "POST", json: { name: r.server } });
          try { localStorage.setItem("tossi-ran-deploy" + (isac ? "-isac" : ""), r.stack); } catch {}
        }, isac ? "/ran/deploy?view=isac" : "/ran/deploy") };
    }),
    ...up(smo.data?.servers).map((x) => ({ key: `smo/${x.name}`, what: "SMO", kind: "SMO", where: addr(x), state: x.facts?.phase ?? "",
      onOpen: go(() => smoApi("/targets", { name: x.name }), "/smo/deploy") })),
    ...up(ric.data?.servers).map((x) => ({ key: `ric/${x.name}`, what: "Near-RT RIC", kind: "NRT RIC", where: addr(x), state: x.facts?.phase ?? "",
      onOpen: go(() => ricApi("/targets", { name: x.name }), "/ric/deploy") })),
  ];
  return (
    <>
      <RunningCard rows={rows} loading={!ran.data && !ran.isError && !cores.length} empty="Nothing runs yet: build the network below." />
      {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
    </>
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

export function NetworkBuilder() {
  const admin = useAuth().user?.role === 1;
  const qc = useQueryClient();
  const tq = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30_000 });
  const servers = useMemo(() => (tq.data ?? []).filter((t) => t.host || t.connected), [tq.data]);
  const stacksQ = useRanPoll<{ stacks: RanStack[] }>("/api/deploy/stacks", 60_000);
  const xq = useXappList(60_000);
  const job = usePlanJob();

  const [coreAt, setCoreAt] = useState("host");
  const [ranAt, setRanAt] = useState("host");
  const [stack, setStack] = useState("");
  const [ric, setRic] = useState(false);
  const [ricAt, setRicAt] = useState("host");
  const [smo, setSmo] = useState(false);
  const [smoAt, setSmoAt] = useState("host");
  const [unms, setUnms] = useState(true);
  const [xapps, setXapps] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [preview, setPreview] = useState<PlanStep[]>([]);
  const [fit, setFit] = useState<Fit[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const stacks = (stacksQ.data?.stacks ?? []).filter((s) => !s.error);
  const groups = Array.from(new Set(stacks.map((s) => s.group)));
  const pickedStack = stack || stacks[0]?.name || "";
  const coreHere = (tq.data ?? []).find((t) => t.name === coreAt);
  const known = (xq.data?.xapps ?? []).map((x) => x.name);

  const plan: Plan = useMemo(() => ({
    core: { server: coreAt, answers: coreHere?.deployed ? null : {} },
    ran: { server: ranAt, stack: pickedStack },
    ...(ric ? { ric: { server: ricAt } } : {}),
    ...(smo ? { smo: { server: smoAt, unms } } : {}),
    xapps: ric ? xapps : [],
  }), [coreAt, coreHere?.deployed, ranAt, pickedStack, ric, ricAt, smo, smoAt, unms, xapps]);

  // the plan is checked by the core deploy agent as it is changed: its problems and the steps it would take
  useEffect(() => {
    if (!plan.ran.stack) return;
    const t = setTimeout(() => {
      checkPlan(plan)
        .then((r) => { setProblems(r.problems ?? []); setPreview(r.steps ?? []); setFit(r.fit ?? []); })
        .catch((e: Error) => { setProblems([e.message]); setPreview([]); setFit([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [plan]);

  const running = job.data?.job?.state === "running";
  const block = !admin ? "Only an admin deploys a network" : running ? "A plan is running" : !plan.ran.stack ? "Pick a RAN stack" :
    problems.length ? "The plan has problems (see above)" : fit.some((f) => f.level === "no") ? "A server cannot run what is placed on it (see above)" : busy ? "Starting…" : "";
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

  return (
    <>
      <PageHead title="Deploy a network" sub="TossiCore and TossiRAN always; add the Near-RT RIC, the SMO and xApps. Each part is deployed by its own agent and the links between them are made for you." />
      <div className="t-faint" style={{ marginBottom: 12 }}>
        One part alone: <Link href="/core/deploy">TossiCore</Link> · <Link href="/ran/deploy">TossiRAN</Link> · <Link href="/smo/deploy">SMO</Link> · <Link href="/ric/deploy">NRT RIC</Link>
      </div>
      <div className="t-grid t-ov-metrics"><CoreAgentTile /></div>
      <RunningAll cores={tq.data ?? []} />

      <Card>
        <CardHead title="1 · TossiCore" meta="always" />
        <div className="t-card__body t-stack" style={{ gap: 8 }}>
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <ServerPick label="Server" value={coreAt} onChange={setCoreAt} servers={servers} />
          </div>
          <span className="t-faint">
            {coreHere?.deployed
              ? "TossiCore already runs there: it is kept as it is."
              : "TossiCore is deployed there with the defaults. Subscribers, user plane and data networks: TOSSI CORE › Deploy."}
          </span>
        </div>
      </Card>

      <Card>
        <CardHead title="2 · TossiRAN" meta="always · it takes the core's AMF, network code, tracking area and slice" />
        <div className="t-card__body t-stack" style={{ gap: 8 }}>
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
            <label className="t-field" style={{ flex: "2 1 260px" }}>
              <span className="t-field__label">RAN stack</span>
              <select className="t-input" value={pickedStack} onChange={(e) => setStack(e.target.value)} disabled={!stacks.length}>
                {!stacks.length && <option value="">{stacksQ.isError ? "the RAN deploy agent does not answer" : "Reading…"}</option>}
                {groups.map((g) => (
                  <optgroup key={g} label={g}>
                    {stacks.filter((s) => s.group === g).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <ServerPick label="Server" value={ranAt} onChange={setRanAt} servers={servers} />
          </div>
          {stacks.find((s) => s.name === pickedStack)?.desc && <span className="t-faint">{stacks.find((s) => s.name === pickedStack)?.desc}</span>}
        </div>
      </Card>

      <Card>
        <CardHead title="3 · Add" meta="optional" />
        <div className="t-card__body t-stack" style={{ gap: 12 }}>
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="t-row" style={{ gap: 6, flex: "1 1 200px" }}>
              <input type="checkbox" checked={ric} onChange={(e) => setRic(e.target.checked)} /> Near-RT RIC (the RAN connects over E2)
            </label>
            {ric && <ServerPick label="Server" value={ricAt} onChange={setRicAt} servers={servers} />}
          </div>
          <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="t-row" style={{ gap: 6, flex: "1 1 200px" }}>
              <input type="checkbox" checked={smo} onChange={(e) => setSmo(e.target.checked)} /> SMO {ric ? "(the RIC joins its A1)" : ""}
            </label>
            {smo && (
              <>
                <ServerPick label="Server" value={smoAt} onChange={setSmoAt} servers={servers} />
                <label className="t-row" style={{ gap: 6 }}>
                  <input type="checkbox" checked={unms} onChange={(e) => setUnms(e.target.checked)} /> with UNMS
                </label>
              </>
            )}
          </div>
          {ric && (
            <div className="t-stack" style={{ gap: 6 }}>
              <span className="t-field__label">xApps on the RIC</span>
              {!known.length && <span className="t-faint">{xq.isError ? "The xApp deploy agent does not answer: xApps can be added later on the xApps page." : "Reading…"}</span>}
              <div className="t-row" style={{ gap: 14, flexWrap: "wrap" }}>
                {(xq.data?.xapps ?? []).map((x) => (
                  <label key={x.name} className="t-row" style={{ gap: 6 }}>
                    <input type="checkbox" checked={xapps.includes(x.name)}
                      onChange={(e) => setXapps(e.target.checked ? [...xapps, x.name] : xapps.filter((n) => n !== x.name))} />
                    {x.title}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardHead title="4 · Deploy" meta={preview.length ? `${preview.length} steps` : undefined} />
        <div className="t-card__body t-stack" style={{ gap: 10 }}>
          {problems.map((p) => <div key={p} className="t-banner t-banner--warn"><span>{p}</span></div>)}
          {fit.length > 0 && <FitRows fit={fit} servers={tq.data ?? []} />}
          {!problems.length && preview.length > 0 && <Steps steps={preview} />}
          {err && <div className="t-banner t-banner--warn"><span>{err}</span></div>}
          <div>
            <button type="button" className="t-btn t-btn--primary" disabled={!!block} title={block || undefined} onClick={deploy}>
              {busy ? "Starting…" : "Deploy the network"}
            </button>
          </div>
          <span className="t-faint">Running the same plan again skips what already runs. A part that fails does not undo the core and the RAN.</span>
        </div>
      </Card>

      {j && (
        <Card>
          <CardHead title="The last plan" meta={<Pill tone={TONE[j.state] ?? "idle"} dot={false}>{j.state}</Pill>} />
          <div className="t-card__body t-stack" style={{ gap: 10 }}>
            <Steps steps={j.steps} />
            <RicTerm title={`plan ${j.id}`} state={j.state === "running" ? "running" : undefined} text={j.lines.join("\n")} />
          </div>
        </Card>
      )}
    </>
  );
}
