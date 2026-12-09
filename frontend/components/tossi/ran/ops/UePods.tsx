// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { Empty, PageHead, Seg, Term } from "@/components/tossi/ui";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { RanProblem } from "@/components/tossi/ran/RanGate";
import { agoS, hex, mbps, ranApi, useRanPoll, useRanRefresh, type Ue } from "@/utils/ran/api";
import { notConnected, useDeployTargets } from "@/utils/ran/reach";
import { Check, useDebounced, useStickToBottom } from "./shared";
import { useRanAdmin } from "../tabs/RanTab";
import { DeployAgentCard } from "../tabs/RanDeployAgent";

// The UE simulator: OAI nrUE pods (the deploy agent's ue-sim stack, Helm chart oai-nrue-rfsim) attaching to any running
// rfsim gNB, their radio read from the gNB's cell. Deploy runs the gNBs; UEs are added, watched and diagnosed here.
// Nothing runs on the host. Redesign 2026-12-06 (the Core pages' parts): a summary whose counts pick the UEs, then the
// sections in the order an operator works: run them, see why any is not attached, the list with its tests, consoles.
type PodUe = {
  id: number;
  name: string;
  namespace: string;
  release: string | null;
  imsi: string;
  dnn: string;
  sst: number;
  sd: string;
  gnb: string | null;
  state: "waiting" | "starting" | "synced" | "connected" | "registered" | "pdu" | "attached" | "exited" | "rejected";
  rnti: number | null;
  ip: string | null;
  restarts: number;
  metrics: (Ue & { endpoint: string }) | null;
};
type Server = {
  addr: string;
  port: number;
  namespace: string;
  release: string | null;
  pod: string | null;
  up: boolean;
  cell: { band?: number; channel_bandwidth_MHz?: number; pci?: number; dl_arfcn?: number };
};
type Job = { id: string; stack: string; action: string; state: string; started: number; ended: number | null };
type GnbPod = { namespace: string; pod: string; release: string | null; up: boolean };
const MAX_UES = 64; // OAI's UEs per gNB (the deploy agent's limit too)
type UesView = {
  core: { name: string; profile: string; amf: string | null } | null;
  dnn?: string;
  /** the IMSIs the UEs send now */
  imsis: string[];
  /** the data-network address for the ping and speed tests (the core's, or the operator's) */
  ping_target: string;
  servers: Server[];
  gnbs: GnbPod[];
  rfsim: string;
  ues: string;
  deployed: boolean;
  job: Job | null;
  /** the handover test (rfsim-ho stack) */
  ho: { deployed: boolean; releases: string[]; job: Job | null };
};
type Finding = { ue: string; namespace: string; imsi: string; phase: string; problem: string | null; evidence: string[]; hint: string | null; fix: { id: string; label: string } | null };
type Diagnosis = { core: string | null; ues: Finding[]; summary: string };

type Tone = "ok" | "warn" | "danger" | "idle";
// each attach step in words; what is still on its way reads grey, what failed red
const STATE: Record<PodUe["state"], [Tone, string]> = {
  waiting: ["idle", "Waiting its turn"],
  starting: ["idle", "Searching for the cell"],
  synced: ["idle", "SIB1 decoded"],
  connected: ["idle", "Random access done"],
  registered: ["idle", "Registered"],
  pdu: ["idle", "PDU session accepted"],
  attached: ["ok", "Attached"],
  exited: ["danger", "Exited"],
  rejected: ["danger", "Rejected by the core"],
};
/** what the summary's counts pick */
type Pick = "" | "attached" | "attaching" | "rejected" | "exited";
const PICKS: Record<Exclude<Pick, "">, (u: PodUe) => boolean> = {
  attached: (u) => u.state === "attached",
  attaching: (u) => !["attached", "exited", "rejected"].includes(u.state),
  rejected: (u) => u.state === "rejected",
  exited: (u) => u.state === "exited",
};
const PICK_WORD: Record<Exclude<Pick, "">, string> = { attached: "attached", attaching: "attaching", rejected: "rejected by the core", exited: "exited" };

const cellText = (c: Server["cell"]) =>
  [c.band && `n${c.band}`, c.channel_bandwidth_MHz && `${c.channel_bandwidth_MHz} MHz`, c.pci != null && `PCI ${c.pci}`].filter(Boolean).join(", ");
const gnbOf = (servers: Server[], u?: PodUe) => {
  const to = u?.gnb;
  return to ? servers.find((x) => `${x.addr}:${x.port}` === to || (x.addr.split(".")[0] === to.split(":")[0] && x.namespace === u.namespace)) : undefined;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const imsiRange = (xs: string[]) => (xs.length ? `IMSI ${xs[0]}${xs.length > 1 ? ` to ${xs[xs.length - 1]}` : ""}` : "");

/** a section of the page: its heading, a short note, its actions at the right */
function Sec({ id, title, note, actions, children, className = "" }: { id: string; title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`t-core-sec ${className}`} aria-labelledby={id}>
      <div className="t-core-sec__head">
        <h2 id={id}>{title}</h2>
        {note && <p>{note}</p>}
        {actions && <span className="t-uesim__act">{actions}</span>}
      </div>
      {children}
    </section>
  );
}

/** A button that asks before it acts: a second press confirms. */
function Confirm({ label, sure, busy, disabled, title, onYes }: { label: string; sure: string; busy?: boolean; disabled?: boolean; title?: string; onYes: () => void }) {
  const [armed, setArmed] = useState(false);
  if (!armed)
    return (
      <button type="button" className="t-btn t-btn--danger" disabled={disabled} title={title} onClick={() => setArmed(true)}>
        {busy ? "Removing…" : label}
      </button>
    );
  return (
    <span className="t-uesim-confirm" role="group" aria-label={sure}>
      <span>{sure}</span>
      <button
        type="button"
        className="t-btn t-btn--danger t-btn--solid"
        onClick={() => {
          setArmed(false);
          onYes();
        }}
      >
        Yes, remove
      </button>
      <button type="button" className="t-btn" onClick={() => setArmed(false)}>
        Cancel
      </button>
    </span>
  );
}

/** A pod's console: a filter, Follow, and the newest lines on a light, scrolling sheet. */
function Console({ path, title, note, actions }: { path: string | null; title: string; note: ReactNode; actions?: ReactNode }) {
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 400);
  const [follow, setFollow] = useState(true);
  const log = useRanPoll<{ text: string }>(path && `${path}${path.includes("?") ? "&" : "?"}lines=500&q=${encodeURIComponent(q)}`, follow ? 2000 : 60_000);
  // the gNB's console has no server-side filter: filtered here
  const raw = log.data?.text;
  const out = raw && q ? raw.split("\n").filter((l) => l.toLowerCase().includes(q.toLowerCase())).join("\n") : raw;
  const { ref: box, onScroll } = useStickToBottom<HTMLPreElement>(follow, out);
  const id = `uesim-con-${title.replace(/\W+/g, "-")}`;
  return (
    <Sec id={id} title={title} note={note} actions={actions} className="t-uesim-con">
      <div className="t-logs-bar">
        <input className="t-input t-logs-bar__search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter the lines, for example NAS or RRC" aria-label={`Filter ${title}`} />
        <span className="t-logs-bar__end">
          <Check checked={follow} onChange={setFollow}>
            Follow
          </Check>
        </span>
      </div>
      <pre ref={box} onScroll={onScroll} className="t-uesim-term" tabIndex={0} role="log" aria-label={title}>
        {!path
          ? "Nothing to show yet."
          : log.isError && !out
            ? `Could not read the console: ${log.error?.message}`
            : out || (log.isPending ? "Reading the console." : q ? `No line contains "${q}".` : "No output yet.")}
      </pre>
    </Sec>
  );
}

/** Pick a running rfsim gNB and how many UEs, deploy or remove them (the ue-sim stack's job). */
function RunUes({ v, admin, why, onErr }: { v: UesView; admin: boolean; why: string; onErr: (s: string) => void }) {
  const refresh = useRanRefresh();
  const [gnb, setGnb] = useState<string>();
  const [n, setN] = useState<string>();
  const [first, setFirst] = useState<string>();
  const [more, setMore] = useState("2");
  const [busy, setBusy] = useState("");
  // the gNB the UEs attach to: the one picked, else the saved one only while it still runs (Q190, live 11-30: a stale saved
  // "rfsim-gnb-rfsim.default" was sent while the list showed the running one), else the first running one
  const g = gnb ?? (v.servers.some((x) => x.addr === v.rfsim) ? v.rfsim : v.servers[0]?.addr) ?? "";
  // where they run: the RAN deploy agent's server, the one the gNB runs on (the UEs reach it inside that cluster)
  const where = useRanPoll<{ selected?: string }>("/api/deploy/targets", 30000).data?.selected;
  const count = n ?? v.ues;
  const running = v.job?.state === "running";
  const now = Number(v.ues) || 0;
  const ok = (x: string) => /^\d+$/.test(x) && +x >= 1 && +x <= MAX_UES;
  // deploy with `total` UEs (an upgrade: running UEs stay, new ones start after them), or remove them all
  const go = async (what: "deploy" | "add" | "stop", total = count) => {
    onErr("");
    setBusy(what);
    try {
      if (what !== "stop")
        await ranApi("/api/deploy/ues/settings", { method: "PUT", json: { settings: { RFSIM: g, UES: total, ...(what === "deploy" ? { FIRST_IMSI: first ?? "" } : {}) } } });
      await ranApi(`/api/deploy/stacks/ue-sim/${what === "stop" ? "stop" : "deploy"}`, { method: "POST" });
      setN(undefined);
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
    refresh();
  };
  const core = v.core ? (v.core.name === "custom" ? `${v.core.profile} at ${v.core.amf}` : v.core.name) : null;
  const note = [core ? `Core: ${core}. DNN: ${v.dnn ?? "not set"}.` : "No core set.", v.job ? `The last ${v.job.action} ${v.job.state === "succeeded" ? "succeeded" : `ended ${v.job.state}`} ${agoS(v.job.started)}.` : ""].filter(Boolean).join(" ");
  if (!v.servers.length)
    return (
      <Sec id="uesim-run" title="Run UEs" note={note}>
        <Empty icon="phones" title="No rfsim gNB is running">
          Deploy one first on <Link href="/ran/deploy">Deploy</Link> (TOSSI RAN, Simulation). The UEs attach to it over the rfsimulator.
        </Empty>
      </Sec>
    );
  const lock = !admin || running || !!busy;
  return (
    <Sec id="uesim-run" title="Run UEs" note={note}>
      <div className="t-core-sec__body t-uesim-run">
        <div className="t-uesim-run__form">
          <label className="t-uesim-f">
            <span>{where ? `gNB, on ${where === "host" ? "this server" : where}` : "gNB"}</span>
            <select className="t-input" value={g} onChange={(e) => setGnb(e.target.value)} disabled={running}>
              {v.servers.map((x) => (
                <option key={x.addr} value={x.addr}>
                  {`${x.release ?? x.addr}, ${cellText(x.cell) || x.addr}${x.up ? "" : ", not running"}`}
                </option>
              ))}
            </select>
          </label>
          <label className="t-uesim-f" title="The core's first SIM; the next UEs count up from it">
            <span>First IMSI</span>
            <input className="t-input t-mono" value={first ?? (v.imsis ?? [])[0] ?? ""} onChange={(e) => setFirst(e.target.value.trim())} disabled={running} inputMode="numeric" maxLength={15} />
          </label>
          <label className="t-uesim-f">
            <span>{`UEs, 1 to ${MAX_UES}`}</span>
            <input className="t-input" type="number" min={1} max={MAX_UES} value={count} onChange={(e) => setN(e.target.value)} disabled={running} />
          </label>
          <button
            type="button"
            className="t-btn t-btn--primary t-uesim-run__go"
            disabled={lock || !ok(count)}
            title={why || (ok(count) ? "Checks, imports the UE image if needed, and installs the UEs" : `1 to ${MAX_UES} UEs`)}
            onClick={() => go("deploy")}
          >
            {busy === "deploy" || (running && v.job?.action === "deploy") ? "Deploying…" : v.deployed ? `Apply, ${plural(+count || 0, "UE")}` : `Deploy ${plural(+count || 0, "UE")}`}
          </button>
        </div>
        {v.deployed && (
          <div className="t-uesim-run__more">
            <span className="t-uesim-run__add">
              <span>Add</span>
              <input className="t-input" type="number" min={1} max={MAX_UES - now} value={more} onChange={(e) => setMore(e.target.value)} aria-label="UEs to add" disabled={running} />
              <button
                type="button"
                className="t-btn"
                disabled={lock || !ok(more) || now + +more > MAX_UES}
                title={why || `The running ${now} UEs stay; ${more} more start after them, with the next IMSIs`}
                onClick={() => go("add", String(now + +more))}
              >
                {busy === "add" ? "Adding…" : `Add ${plural(+more || 0, "UE")}`}
              </button>
            </span>
            <Confirm
              label="Remove all UEs"
              sure="Remove every UE? They deregister first."
              busy={busy === "stop" || (running && v.job?.action === "stop")}
              disabled={lock}
              title={why || "Uninstalls the UEs; they deregister first"}
              onYes={() => go("stop")}
            />
          </div>
        )}
      </div>
      <p className="t-uesim-foot">
        {(v.imsis ?? []).length
          ? `${v.deployed ? `${now} running with` : "Will send"} ${imsiRange(v.imsis ?? [])}. The core needs these SIMs, with the UE simulator's K and OPc (Config tab). UEs start 3 seconds apart.`
          : "The UEs' IMSIs show here once they are set."}
        {v.job?.state === "failed" && (
          <>
            {" "}
            The last {v.job.action} failed: its log is on <Link href="/deploy">Deploy</Link> (Job log), or ask the agent below.
          </>
        )}
      </p>
    </Sec>
  );
}

/** Handover: once the rfsim-ho stack runs (Deploy, TOSSI RAN, Simulation: two rfsim gNBs with XnAP, one UE), its live
 *  UE is handed between the two gNBs over the serving gNB's remote control. */
function Handover({ v, admin, why, onErr }: { v: UesView; admin: boolean; why: string; onErr: (s: string) => void }) {
  const on = !!v.ho?.deployed;
  const st = useRanPoll<{ links: { endpoint: string; up: boolean; release: string; pod: string }[]; cells: { endpoint: string; pci: number; stale: boolean }[] }>(on ? "/api/state" : null, 3000);
  const uq = useRanPoll<{ ues: { endpoint: string; rnti: number; pci: number; live: boolean }[] }>(on ? "/api/ues?within_s=30" : null, 2000);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const running = v.ho?.job?.state === "running";
  // the stack's gNBs and their live cells; its UE is a live UE on one of them
  const mine = new Set((st.data?.links ?? []).filter((l) => (v.ho?.releases ?? []).includes(l.release)).map((l) => l.endpoint));
  const cells = (st.data?.cells ?? []).filter((c) => mine.has(c.endpoint) && !c.stale);
  const live = (uq.data?.ues ?? []).filter((u) => u.live && mine.has(u.endpoint));
  const ho = async (u: { endpoint: string; rnti: number }, to: { endpoint: string; pci: number }) => {
    onErr("");
    setMsg("");
    setBusy(`${u.rnti}`);
    try {
      await ranApi("/api/uesim/handover", { method: "POST", json: { endpoint: u.endpoint, rnti: u.rnti, target_endpoint: to.endpoint } });
      setMsg(`Handover of ${hex(u.rnti)} to PCI ${to.pci} sent. The UE shows under PCI ${to.pci} once it completes.`);
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
  };
  if (!on && !running) return null;
  return (
    <Sec id="uesim-ho" title="Handover" note="The rfsim-ho stack: two gNBs with XnAP and one UE.">
      <div className="t-core-sec__body t-uesim-ho">
        {!live.length ? (
          <p className="t-uesim-quiet">{running ? "Starting: the UE attaches through gNB 1, then gNB 2 comes up." : "No live UE on the handover gNBs yet."}</p>
        ) : (
          live.map((u) => (
            <div key={`${u.endpoint}/${u.rnti}`} className="t-uesim-ho__row">
              <span>
                UE <b className="t-mono">{hex(u.rnti)}</b> on PCI <b>{u.pci}</b>
              </span>
              {cells
                .filter((c) => c.endpoint !== u.endpoint)
                .map((c) => (
                  <button key={c.endpoint} type="button" className="t-btn t-btn--primary" disabled={!admin || !!busy} title={why || `Hands the UE over to PCI ${c.pci}`} onClick={() => ho(u, c)}>
                    {busy === `${u.rnti}` ? "Handing over…" : `Hand over to PCI ${c.pci}`}
                  </button>
                ))}
              {cells.length < 2 && <span className="t-uesim-quiet">gNB 2 is not up yet.</span>}
            </div>
          ))
        )}
        {msg && <div className="t-banner t-banner--ok">{msg}</div>}
      </div>
    </Sec>
  );
}

type CfgField = { key: string; label: string; help: string; value: string; default: string; own: boolean; secret: boolean };
type UeCfg = { groups: { title: string; fields: CfgField[] }[]; choices: Record<string, string[]>; imsis: string[]; core: string | null };

/** Config: every setting a UE bring-up takes, its default (the core profile, the gNB's cell) and the operator's own
 *  value. An emptied field goes back to its default; K and OPc are write-only. */
function UeConfig({ admin, why, onErr }: { admin: boolean; why: string; onErr: (s: string) => void }) {
  const refresh = useRanRefresh();
  const cq = useRanPoll<UeCfg>("/api/deploy/ues/config", 15000);
  // Q195: where the UEs run (the RAN deploy agent's server: its gNB's) and whether they run (to remove them here too)
  const tq = useRanPoll<{ targets?: string[]; selected?: string }>("/api/deploy/targets", 30000);
  const deploy = useDeployTargets().data;
  const where = tq.data?.selected;
  const live = useRanPoll<{ deployed?: boolean }>("/api/deploy/ues", 10000).data?.deployed;
  // what the operator changed here: absent = as saved, "" = back to the default
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const c = cq.data;
  if (!c)
    return cq.isError ? (
      <RanProblem error={cq.error} what="the UE settings" />
    ) : (
      <section className="t-core-sec">
        <Empty icon="spinner" title="Reading the UE settings" />
      </section>
    );
  const changed = Object.keys(draft).length > 0;
  // Q231: the server is picked here too, the same choice as RAN Deploy's (the UEs run beside their gNB, in its cluster)
  const servers = [...(tq.data?.targets ?? [])].sort((x, y) => Number(y === "host") - Number(x === "host") || x.localeCompare(y));
  const serverLabel = (x: string) => (x === "host" ? "This server" : /^\d+-\d+-\d+-\d+$/.test(x) ? x.replace(/-/g, ".") : x);
  const moveTo = async (name: string) => {
    onErr("");
    setMsg("");
    setBusy("server");
    try {
      await ranApi("/api/deploy/targets", { method: "POST", json: { name } });
      await tq.refetch();
      setMsg(`The UEs deploy on ${serverLabel(name)} now. RAN Deploy uses the same server.`);
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
  };
  const save = async (deploy: boolean) => {
    onErr("");
    setMsg("");
    setBusy(deploy ? "deploy" : "save");
    try {
      await ranApi("/api/deploy/ues/config", { method: "PUT", json: { settings: draft } });
      setDraft({});
      if (deploy) await ranApi("/api/deploy/stacks/ue-sim/deploy", { method: "POST" });
      setMsg(deploy ? "Saved. The UEs are being deployed with these settings (UEs tab)." : "Saved. The settings apply at the next deploy of the UEs.");
      cq.refetch();
      refresh();
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
  };
  const stop = async () => {
    setBusy("stop");
    try {
      await ranApi("/api/deploy/stacks/ue-sim/stop", { method: "POST" });
      setMsg("Removing the UEs. Their job runs on Deploy, TOSSI RAN (Job log).");
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
    refresh();
  };
  const input = (f: CfgField) => {
    const v = draft[f.key] ?? (f.secret ? "" : f.own ? f.value : "");
    const set = (x: string) => setDraft({ ...draft, [f.key]: x });
    const ph = f.secret ? (f.own ? "Your own value is set. Type to change it" : `The ${f.default ? "profile's" : "chart's"} default`) : f.default || "None";
    if (c.choices[f.key]?.length)
      return (
        <select className="t-input" value={draft[f.key] ?? f.value} onChange={(e) => set(e.target.value)} disabled={!admin}>
          {!c.choices[f.key].includes(f.value) && <option value={f.value}>{f.value || "Not set"}</option>}
          {c.choices[f.key].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      );
    return (
      <input
        className={`t-input${f.secret || /IMSI|FREQ/.test(f.key) ? " t-mono" : ""}`}
        type={f.secret ? "password" : "text"}
        value={v}
        placeholder={ph}
        onChange={(e) => set(e.target.value.trim())}
        disabled={!admin}
        autoComplete="off"
      />
    );
  };
  const note = [where ? `They run on ${serverLabel(where).replace(/^This/, "this")}.` : "", c.core ? `Core: ${c.core}.` : "", (c.imsis ?? []).length ? `They send ${imsiRange(c.imsis ?? [])}.` : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <Sec id="uesim-cfg" title="UE bring-up" note={note}>
      <div className="t-core-sec__body t-uesim-cfg">
        {servers.length > 0 && (
          <fieldset>
            <legend>Server</legend>
            <div className="t-uesim-cfg__grid">
              <label className="t-uesim-f">
                <span>Run the UEs on</span>
                <select
                  className="t-input"
                  value={where ?? ""}
                  onChange={(e) => moveTo(e.target.value)}
                  disabled={!admin || !!live || !!busy}
                  title={!admin ? why : live ? "UEs run there now: remove them to move them" : undefined}
                >
                  {!where && <option value="">Not set</option>}
                  {servers.map((x) => (
                    <option key={x} value={x} disabled={!!notConnected(x, deploy) && x !== where}>
                      {notConnected(x, deploy) ? `${serverLabel(x)} (${notConnected(x, deploy).toLowerCase()})` : serverLabel(x)}
                    </option>
                  ))}
                </select>
                <small>{live ? "UEs run there now. Remove them to move them." : "The server of their gNB. RAN Deploy uses the same choice."}</small>
              </label>
            </div>
          </fieldset>
        )}
        {c.groups.map((g) => (
          <fieldset key={g.title}>
            <legend>{g.title}</legend>
            <div className="t-uesim-cfg__grid">
              {g.fields.map((f) => (
                <label key={f.key} className={`t-uesim-f${f.key in draft || f.own ? " is-changed" : ""}`} title={f.help}>
                  <span>
                    {f.label}
                    {f.own && !(f.key in draft) && (
                      <button
                        type="button"
                        className="t-uesim-f__reset"
                        disabled={!admin}
                        title={`Back to the default: ${f.secret ? "the profile's" : f.default || "none"}`}
                        onClick={(e) => {
                          e.preventDefault();
                          setDraft({ ...draft, [f.key]: "" });
                        }}
                      >
                        Use the default
                      </button>
                    )}
                  </span>
                  {input(f)}
                  <small>{f.own || f.key in draft ? `Default: ${f.secret ? (f.default ? "the profile's" : "the chart's") : f.default || "none"}` : f.help}</small>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {msg && <div className="t-banner t-banner--ok">{msg}</div>}
      </div>
      <div className="t-uesim-bar">
        <button type="button" className="t-btn t-btn--primary" disabled={!admin || !!busy} title={why || "Saves, then deploys the UEs with these settings"} onClick={() => save(true)}>
          {busy === "deploy" ? "Deploying…" : "Save and deploy UEs"}
        </button>
        <button type="button" className="t-btn" disabled={!admin || !changed || !!busy} title={why || undefined} onClick={() => save(false)}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        <button type="button" className="t-btn" disabled={!changed || !!busy} onClick={() => setDraft({})}>
          Discard changes
        </button>
        {live && (
          <span className="t-uesim-bar__end">
            <Confirm
              label="Remove all UEs"
              sure="Remove every UE? Their subscribers on the core stay."
              busy={busy === "stop"}
              disabled={!admin || !!busy}
              title={why || "Every UE of the simulator goes; their subscribers on the core stay"}
              onYes={stop}
            />
          </span>
        )}
      </div>
    </Sec>
  );
}

/** Findings that say the same but for the UE's IMSI, as one: the first one's words and every UE it covers. */
const groupOf = (fs: Finding[]) => {
  const m = new Map<string, { first: Finding; all: Finding[] }>();
  for (const f of fs) {
    const k = `${f.phase}|${(f.problem ?? "").replace(/\d{15}/g, "#")}`;
    const g = m.get(k);
    if (g) g.all.push(f);
    else m.set(k, { first: f, all: [f] });
  }
  return Array.from(m.values());
};

/** The deploy agent's diagnosis of the UEs that are not attached, as a checklist: what is wrong, what to do, the
 *  evidence, and its safe fixes one click away. */
function Diagnose({ admin, why, need }: { admin: boolean; why: string; need: boolean }) {
  const refresh = useRanRefresh();
  const dq = useRanPoll<Diagnosis>(need ? "/api/deploy/ues/diagnose" : null, 20000);
  const [fixing, setFixing] = useState("");
  const [done, setDone] = useState("");
  const [err, setErr] = useState("");
  if (!need) return null;
  const bad = (dq.data?.ues ?? []).filter((f) => f.problem);
  const fixes = Array.from(new Map(bad.filter((f) => f.fix).map((f) => [f.fix!.id, f.fix!])).values());
  const fix = async (id: string) => {
    setErr("");
    setDone("");
    setFixing(id);
    try {
      const r = await ranApi<{ done: string[] }>("/api/deploy/ues/fix", { method: "POST", json: { id } });
      setDone(r.done.join(". "));
    } catch (e) {
      setErr((e as Error).message);
    }
    setFixing("");
    refresh();
  };
  return (
    <Sec
      id="uesim-why"
      title="Why some UEs are not attached"
      note={dq.data ? `The deploy agent read the UEs' consoles, their gNB${dq.data.core ? ` and ${dq.data.core}` : " and the core"}.` : "The deploy agent is looking."}
      actions={fixes.map((x) => (
        <button key={x.id} type="button" className="t-btn t-btn--primary" disabled={!admin || !!fixing} title={why || undefined} onClick={() => fix(x.id)}>
          {fixing === x.id ? "Fixing…" : x.label}
        </button>
      ))}
    >
      {!dq.data ? (
        <p className="t-uesim-quiet t-uesim-pad">{dq.isError ? `Could not ask the deploy agent: ${dq.error?.message}` : "Reading the UEs' consoles, their gNB and the core's log."}</p>
      ) : !bad.length ? (
        <p className="t-uesim-quiet t-uesim-pad">{`No problem found yet: ${dq.data.summary}.`}</p>
      ) : (
        <ul className="t-uesim-why">
          {groupOf(bad).map(({ first, all }) => (
            <li key={first.ue}>
              <span className="t-uesim-why__mark" aria-hidden />
              <div>
                <b>{all.length > 1 ? (first.problem ?? "").replace(/IMSI \d{15}/, `IMSIs ${all.map((x) => x.imsi).join(", ")}`) : first.problem}.</b>
                <span className="t-uesim-why__who">{all.length > 1 ? `${all.length} UEs: ${all.map((x) => x.ue).join(", ")}` : first.ue}</span>
                {first.hint && <p>{`What to do: ${all.length > 1 ? first.hint.replace(/IMSI \d{15}/, "these IMSIs") : first.hint}.`}</p>}
                {first.evidence.length > 0 && (
                  <details>
                    <summary>{`Evidence, ${plural(first.evidence.length, "line")}`}</summary>
                    <pre>{first.evidence.join("\n")}</pre>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {done && <div className="t-banner t-banner--ok t-uesim-pad">{`Done: ${done}. The UEs attach again within a minute.`}</div>}
      {err && <div className="t-banner t-banner--down t-uesim-pad">{err}</div>}
    </Sec>
  );
}

export function RanUePods() {
  const q = useRanPoll<{ ues: PodUe[] }>("/api/uesim", 3000);
  const vq = useRanPoll<UesView>("/api/deploy/ues", 4000);
  const refresh = useRanRefresh();
  const { admin, why } = useRanAdmin();
  const [sel, setSel] = useState<number | null>(null);
  // Config first (Q191, operator 2026-11-30: "people neglect it"): it opens on Config until UEs run, then on UEs
  const [picked, setTab] = useState<"UEs" | "Config">();
  const [pick, setPick] = useState<Pick>("");
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const ues = q.data?.ues ?? [];
  const tab = picked ?? (vq.data?.deployed ? "UEs" : "Config");
  const servers = vq.data?.servers ?? [];
  const cur = ues.find((u) => u.id === sel) ?? ues[0];
  const gnbs = vq.data?.gnbs ?? [];
  const [gSel, setGSel] = useState("");
  // the selected UE's gNB: its rfsim server's pod; a UE that is the rfsim server itself (the handover test) dials no
  // gNB, so its first gNB of the handover test
  const auto = gnbOf(servers, cur)?.pod ?? (cur?.gnb?.startsWith("server") ? gnbs.find((x) => (vq.data?.ho?.releases ?? []).includes(x.release ?? ""))?.pod : undefined) ?? gnbs[0]?.pod;
  const gp = gnbs.find((x) => x.pod === gSel) ?? gnbs.find((x) => x.pod === auto);
  // the agent is asked (every 20 s) while any UE is not attached
  const stuck = ues.some((u) => u.state !== "attached");
  // the handover test: its UE is the rfsim server of two gNBs, both shown
  const hoGnbs = gnbs.filter((x) => (vq.data?.ho?.releases ?? []).includes(x.release ?? ""));
  const hoView = !!cur?.gnb?.startsWith("server") && hoGnbs.length >= 2;
  // traffic tests from a UE's tunnel: ping the target, iperf3 to the target or to a server pod on the UE's node
  const [target, setTarget] = useState<string>();
  const [server, setServer] = useState<"node" | "target">("node");
  const [secs, setSecs] = useState("5");
  const [dir, setDir] = useState<"down" | "up">("down");
  const [testing, setTesting] = useState("");
  const [results, setResults] = useState<Record<number, { ok: boolean; text: string }>>({});
  const tgt = target ?? vq.data?.ping_target ?? "";
  const tgtOk = /^(\d{1,3}\.){3}\d{1,3}$/.test(tgt);
  type PingR = { target: string; sent: number; received: number; rtt_avg_ms: number | null };
  type IperfR = { target: string; direction: string; seconds: number; mbps: number };
  const test = async (u: PodUe, kind: "ping" | "iperf") => {
    setTesting(`${u.id}:${kind}`);
    try {
      if (kind === "ping") {
        const r = await ranApi<PingR>(`/api/uesim/ues/${u.id}/ping`, { method: "POST", json: { target: tgt } });
        setResults((x) => ({ ...x, [u.id]: { ok: r.received > 0, text: `Ping ${r.target}: ${r.received} of ${r.sent}${r.rtt_avg_ms != null ? `, ${r.rtt_avg_ms} ms` : ""}` } }));
      } else {
        const r = await ranApi<IperfR>(`/api/uesim/ues/${u.id}/iperf`, { method: "POST", json: { target: server === "node" ? "node" : tgt, seconds: secs, direction: dir } });
        setResults((x) => ({ ...x, [u.id]: { ok: true, text: `${r.direction.charAt(0).toUpperCase()}${r.direction.slice(1)} ${r.mbps} Mbit/s, ${r.seconds} s to ${r.target}` } }));
      }
    } catch (e) {
      setResults((x) => ({ ...x, [u.id]: { ok: false, text: (e as Error).message } }));
    }
    setTesting("");
  };
  const restart = (u: PodUe) => {
    setErr("");
    setBusy(u.id);
    ranApi(`/api/uesim/ues/${u.id}/restart`, { method: "POST" })
      .catch((e: Error) => setErr(`${u.name}: ${e.message}`))
      .finally(() => {
        setBusy(null);
        refresh();
      });
  };
  const gnbConsole = (x: GnbPod | undefined, title: string, choose: boolean) => {
    const sv = servers.find((y) => y.pod === x?.pod);
    return (
      <Console
        key={x?.pod ?? title}
        path={x ? `/api/deploy/ues/gnb-log?namespace=${encodeURIComponent(x.namespace)}&pod=${encodeURIComponent(x.pod)}` : null}
        title={title}
        note={x ? `${sv && cellText(sv.cell) ? `${cellText(sv.cell)}. ` : ""}${x.up ? "Running" : "Not running"}, pod ${x.namespace}/${x.pod}.` : "No gNB pod."}
        actions={
          choose &&
          gnbs.length > 1 && (
            <select className="t-input t-input--sm" aria-label="gNB" value={x?.pod ?? ""} onChange={(e) => setGSel(e.target.value)}>
              {gnbs.map((y) => (
                <option key={y.pod} value={y.pod}>
                  {`${y.release ?? y.pod}${y.up ? "" : ", not running"}`}
                </option>
              ))}
            </select>
          )
        }
      />
    );
  };

  // the summary: how many are attached, what is wrong with the rest, and where they attach
  const n = (k: Exclude<Pick, "">) => ues.filter(PICKS[k]).length;
  const attached = n("attached");
  const g0 = gnbOf(servers, cur) ?? servers[0];
  const title = !q.data ? "Reading the UEs" : ues.length ? `${attached} of ${plural(ues.length, "UE")} attached` : vq.data?.deployed ? "UEs deployed, none reported yet" : "No UEs running";
  const wrong = [n("rejected") ? `${n("rejected")} rejected by the core` : "", n("exited") ? `${n("exited")} exited` : "", n("attaching") ? `${n("attaching")} still attaching` : ""].filter(Boolean);
  const lines = [
    wrong.length ? `${wrong.join(", ").replace(/^./, (x) => x.toUpperCase())}.` : ues.length ? "Every UE has a PDU session." : "",
    g0 ? `They attach to ${g0.release ?? g0.addr}${cellText(g0.cell) ? ` (${cellText(g0.cell)})` : ""}${vq.data?.core ? `, with ${vq.data.core.name === "custom" ? vq.data.core.profile : vq.data.core.name} as the core` : ""}${vq.data?.dnn ? ` and DNN ${vq.data.dnn}` : ""}.` : "",
  ];
  const tallies: Tally[] = [
    { k: "attached", label: "Attached", n: q.data ? attached : null, means: "With a PDU session" },
    { k: "attaching", label: "Attaching", n: q.data ? n("attaching") : null, means: "Cell search to PDU session" },
    { k: "rejected", label: "Rejected", n: q.data ? n("rejected") : null, tone: n("rejected") ? "danger" : undefined, means: "By the core" },
    { k: "exited", label: "Exited", n: q.data ? n("exited") : null, tone: n("exited") ? "danger" : undefined, means: "Kubernetes restarts them" },
    { k: "total", label: "UEs", n: q.data ? ues.length : null, means: `Up to ${MAX_UES} on one gNB` },
  ];
  const shown = pick ? ues.filter(PICKS[pick]) : ues;
  // a gNB column only when the UEs attach to more than one
  const manyGnbs = new Set(ues.map((u) => gnbOf(servers, u)?.release ?? u.gnb)).size > 1;

  return (
    <>
      <PageHead title="UE simulator" sub="Simulated UEs that attach to a running rfsim gNB. Each UE needs a subscriber on the core." />
      <Summary
        id="uesim-head"
        title={title}
        lines={lines}
        tallies={tallies}
        value={pick}
        onPick={(k) => {
          setTab("UEs");
          setPick(k === pick || k === "total" ? "" : (k as Pick));
        }}
        label="Show these UEs"
      />
      <div className="t-ran-tabswitch t-logs-tabs">
        <Seg label="UE simulator view" options={["Config", "UEs"] as const} value={tab} onChange={setTab} />
      </div>
      {err && (
        <div className="t-banner t-banner--down t-uesim-err" role="alert">
          <span>{err}</span>
          <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setErr("")}>
            Dismiss
          </button>
        </div>
      )}
      <div className="t-uesim">
        {tab === "Config" ? (
          <UeConfig admin={admin} why={why} onErr={setErr} />
        ) : (
          <>
            {vq.data ? <RunUes v={vq.data} admin={admin} why={why} onErr={setErr} /> : vq.isError && <RanProblem error={vq.error} what="the deploy agent" />}
            <Diagnose admin={admin} why={why} need={stuck} />
            {vq.data && <Handover v={vq.data} admin={admin} why={why} onErr={setErr} />}
            {q.isError && !q.data ? (
              <RanProblem error={q.error} what="simulated UEs" />
            ) : !q.data ? (
              <section className="t-core-sec">
                <Empty icon="spinner" title="Reading the UE pods" />
              </section>
            ) : (
              ues.length > 0 && (
                <Sec id="uesim-ues" title={pick ? `UEs ${PICK_WORD[pick]}` : "UEs"} note={pick ? `${shown.length} of ${ues.length}. Select the count again to show every UE.` : "Select a UE to read its console below."}>
                  <div className="t-logs-bar is-second t-uesim-tests">
                    <span className="t-uesim-tests__k">Tests through each UE&apos;s tunnel</span>
                    <label className="t-logs-ctl" title="The address the ping test reaches (Config tab: Test target)">
                      <span>Target</span>
                      <input className="t-input t-mono" value={tgt} onChange={(e) => setTarget(e.target.value.trim())} placeholder="Data network address" />
                    </label>
                    <label className="t-logs-ctl">
                      <span>Speed test to</span>
                      <select className="t-input" value={server} onChange={(e) => setServer(e.target.value as "node" | "target")}>
                        <option value="node">The iperf3 pod on its node</option>
                        <option value="target">The target</option>
                      </select>
                    </label>
                    <select className="t-input" value={dir} onChange={(e) => setDir(e.target.value as "down" | "up")} aria-label="Direction">
                      <option value="down">Downlink</option>
                      <option value="up">Uplink</option>
                    </select>
                    <label className="t-logs-ctl">
                      <span>For</span>
                      <input className="t-input t-uesim-tests__s" type="number" min={1} max={30} value={secs} onChange={(e) => setSecs(e.target.value)} aria-label="Seconds" />
                      <span>s</span>
                    </label>
                  </div>
                  {shown.length ? (
                    <div className="t-alm-scroll">
                      <table className="t-alm-table t-uesim-table">
                        <thead>
                          <tr>
                            <th scope="col">UE</th>
                            {manyGnbs && <th scope="col">gNB</th>}
                            <th scope="col">
                              <Term t="IMSI" />
                            </th>
                            <th scope="col">State</th>
                            <th scope="col">
                              <Term t="RNTI" />
                            </th>
                            <th scope="col">Address</th>
                            <th scope="col" className="is-num">
                              Down, Mbit/s
                            </th>
                            <th scope="col" className="is-num">
                              Up, Mbit/s
                            </th>
                            <th scope="col" className="is-num">
                              Restarts
                            </th>
                            <th scope="col">Last test</th>
                            <th scope="col">
                              <span className="u-off-screen">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {shown.map((u) => {
                            const [tone, word] = STATE[u.state] ?? ["idle", u.state];
                            const r = results[u.id];
                            return (
                              <tr key={u.id} className={`t-alm-row${cur?.id === u.id ? " is-open" : ""}`} onClick={() => setSel(u.id)} aria-selected={cur?.id === u.id}>
                                <td className="t-mono t-uesim-table__name">{u.name}</td>
                                {manyGnbs && <td>{gnbOf(servers, u)?.release ?? (u.gnb?.startsWith("server") ? "Handover test" : u.gnb) ?? "—"}</td>}
                                <td className="t-mono">{u.imsi}</td>
                                <td>
                                  <State tone={tone}>{word}</State>
                                </td>
                                <td className="t-mono">{u.rnti != null ? hex(u.rnti) : "—"}</td>
                                <td className="t-mono">{u.ip ?? "—"}</td>
                                <td className="t-num is-num">{mbps(u.metrics?.dl_brate)}</td>
                                <td className="t-num is-num">{mbps(u.metrics?.ul_brate)}</td>
                                <td className="t-num is-num">{u.restarts || ""}</td>
                                <td className={`t-uesim-table__test${r && !r.ok ? " is-bad" : ""}`} title={r?.text}>
                                  {r?.text ?? ""}
                                </td>
                                <td className="t-uesim-table__act" onClick={(e) => e.stopPropagation()}>
                                  {u.ip && (
                                    <>
                                      <button type="button" className="t-btn t-btn--sm" disabled={!!testing || !tgtOk} title={`Five pings to ${tgt || "the target (set it above)"} through the UE's tunnel`} onClick={() => test(u, "ping")}>
                                        {testing === `${u.id}:ping` ? "Pinging…" : "Ping"}
                                      </button>
                                      <button type="button" className="t-btn t-btn--sm" disabled={!!testing || (server === "target" && !tgt)} title={`iperf3, ${dir}link for ${secs} s, through the UE's tunnel`} onClick={() => test(u, "iperf")}>
                                        {testing === `${u.id}:iperf` ? "Testing…" : "Speed"}
                                      </button>
                                    </>
                                  )}
                                  <button type="button" className="t-btn t-btn--sm" disabled={busy === u.id || !admin} title={why || "Deletes the pod; a new one attaches again"} onClick={() => restart(u)}>
                                    {busy === u.id ? "Restarting…" : "Restart"}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty icon="check" title={`No UE ${pick ? PICK_WORD[pick as Exclude<Pick, "">] : ""}`}>
                      Select the count again to show every UE.
                    </Empty>
                  )}
                </Sec>
              )
            )}
            {hoView ? (
              <>
                <Console key={cur?.id} path={cur ? `/api/uesim/ues/${cur.id}/log` : null} title={`UE console, ${cur?.name ?? ""}`} note={`The handover test. ${cur ? STATE[cur.state]?.[1] ?? cur.state : ""}.`} />
                <div className="t-uesim-cons">
                  {hoGnbs.slice(0, 2).map((x, i) => (
                    <Fragment key={x.pod}>{gnbConsole(x, `gNB ${i + 1} console`, false)}</Fragment>
                  ))}
                </div>
              </>
            ) : (
              (cur || gp) && (
                <div className="t-uesim-cons">
                  <Console
                    key={cur?.id ?? "none"}
                    path={cur ? `/api/uesim/ues/${cur.id}/log` : null}
                    title={cur ? `UE console, ${cur.name}` : "UE console"}
                    note={cur ? `${STATE[cur.state]?.[1] ?? cur.state}. DNN ${cur.dnn}, SST ${cur.sst}${cur.sd ? `, SD ${cur.sd}` : ""}.` : "No UE yet."}
                  />
                  {gnbConsole(gp, gp ? `gNB console, ${gp.release ?? gp.pod}` : "gNB console", true)}
                </div>
              )
            )}
            {vq.data && !vq.data.ho?.deployed && vq.data.ho?.job?.state !== "running" && (
              <p className="t-uesim-aside">
                For a handover test, deploy the <b>rfsim-ho</b> stack on{" "}
                <Link
                  href="/deploy?view=ran"
                  onClick={() => {
                    try {
                      localStorage.setItem("tossi-ran-deploy", "rfsim-ho");
                    } catch {}
                  }}
                >
                  Deploy, TOSSI RAN
                </Link>{" "}
                (Simulation): two gNBs with XnAP and one UE. It is handed over here.
              </p>
            )}
          </>
        )}
        <DeployAgentCard stack="ue-sim" admin={admin} why={why} />
      </div>
    </>
  );
}
