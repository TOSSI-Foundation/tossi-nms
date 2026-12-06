// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
import Link from "next/link";
import { useState } from "react";
import {
  Card,
  CardHead,
  Empty,
  Field,
  PageHead,
  Pill,
  Seg,
  Term,
  type Tone,
} from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { RanProblem } from "@/components/tossi/ran/RanGate";
import {
  agoS,
  hex,
  mbps,
  ranApi,
  useRanPoll,
  useRanRefresh,
  type Ue,
} from "@/utils/ran/api";
import { Check, useDebounced, useStickToBottom } from "./shared";
import { useRanAdmin } from "../tabs/RanTab";
import { DeployAgentCard } from "../tabs/RanDeployAgent";

// The UE simulator: OAI nrUE pods (the deploy agent's ue-sim stack, Helm chart oai-nrue-rfsim) attaching to any running
// rfsim gNB, their radio read from the gNB's cell. Deploy runs the gNBs; UEs are added, watched and diagnosed here.
// Nothing runs on the host.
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
  state:
    | "waiting"
    | "starting"
    | "synced"
    | "connected"
    | "registered"
    | "pdu"
    | "attached"
    | "exited"
    | "rejected";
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
  cell: {
    band?: number;
    channel_bandwidth_MHz?: number;
    pci?: number;
    dl_arfcn?: number;
  };
};
type Job = {
  id: string;
  stack: string;
  action: string;
  state: string;
  started: number;
  ended: number | null;
};
type GnbPod = {
  namespace: string;
  pod: string;
  release: string | null;
  up: boolean;
};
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
type Finding = {
  ue: string;
  namespace: string;
  imsi: string;
  phase: string;
  problem: string | null;
  evidence: string[];
  hint: string | null;
  fix: { id: string; label: string } | null;
};
type Diagnosis = { core: string | null; ues: Finding[]; summary: string };

const STATE: Record<PodUe["state"], [Tone, string]> = {
  waiting: ["idle", "waiting its turn"],
  starting: ["info", "searching cell"],
  synced: ["info", "SIB1 decoded"],
  connected: ["info", "RA succeeded"],
  registered: ["info", "registered"],
  pdu: ["info", "PDU session accepted"],
  attached: ["ok", "attached"],
  exited: ["danger", "exited"],
  rejected: ["danger", "rejected by core"],
};
const cellText = (c: Server["cell"]) =>
  [
    c.band && `n${c.band}`,
    c.channel_bandwidth_MHz && `${c.channel_bandwidth_MHz} MHz`,
    c.pci != null && `PCI ${c.pci}`,
  ]
    .filter(Boolean)
    .join(" · ");
const gnbOf = (servers: Server[], u?: PodUe) => {
  const to = u?.gnb;
  return to
    ? servers.find(
        (x) =>
          `${x.addr}:${x.port}` === to ||
          (x.addr.split(".")[0] === to.split(":")[0] &&
            x.namespace === u.namespace),
      )
    : undefined;
};

/** A pod console with a filter that follows its end. */
function Console({
  path,
  title,
  state,
}: {
  path: string | null;
  title: string;
  state?: string;
}) {
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 400);
  const [follow, setFollow] = useState(true);
  const log = useRanPoll<{ text: string }>(
    path &&
      `${path}${path.includes("?") ? "&" : "?"}lines=500&q=${encodeURIComponent(q)}`,
    2000,
  );
  // the gNB's console has no server-side filter: filtered here
  const raw = log.data?.text;
  const out =
    raw && q
      ? raw
          .split("\n")
          .filter((l) => l.toLowerCase().includes(q.toLowerCase()))
          .join("\n")
      : raw;
  const { ref: box, onScroll } = useStickToBottom<HTMLPreElement>(follow, out);
  return (
    <div className="t-ran-cardstack">
      <div className="t-ran-filters__row">
        <Field label="Filter lines">
          <input
            className="t-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="NAS, RRC, error…"
          />
        </Field>
        <Check checked={follow} onChange={setFollow}>
          Follow
        </Check>
      </div>
      <div className="t-term t-ran-log">
        <div className="t-term__head">
          <span className="t-ran-path">{title}</span>
          {state && <span className="t-term__state">{state}</span>}
        </div>
        <pre
          ref={box}
          onScroll={onScroll}
          className="t-term__body"
          tabIndex={0}
          role="region"
          aria-label={`${title} console`}
        >
          {!path
            ? "Not known."
            : log.isError && !out
              ? `Could not read the log: ${log.error?.message}`
              : out ||
                (log.isPending
                  ? "Reading…"
                  : q
                    ? `No line contains “${q}”.`
                    : "No output yet.")}
        </pre>
      </div>
    </div>
  );
}

/** Pick a running rfsim gNB and how many UEs, deploy or remove them (the ue-sim stack's job). */
function RunUes({
  v,
  admin,
  why,
  onErr,
}: {
  v: UesView;
  admin: boolean;
  why: string;
  onErr: (s: string) => void;
}) {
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
        await ranApi("/api/deploy/ues/settings", {
          method: "PUT",
          json: {
            settings: {
              RFSIM: g,
              UES: total,
              ...(what === "deploy" ? { FIRST_IMSI: first ?? "" } : {}),
            },
          },
        });
      await ranApi(
        `/api/deploy/stacks/ue-sim/${what === "stop" ? "stop" : "deploy"}`,
        { method: "POST" },
      );
      setN(undefined);
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
    refresh();
  };
  if (!v.servers.length)
    return (
      <Card>
        <CardHead title="Run UEs" />
        <Empty icon="phones" title="No rfsim gNB is running">
          Deploy one first on <Link href="/ran/deploy">Deploy</Link> (TossiRAN,
          Simulation): the UEs attach to it over the rfsimulator.
        </Empty>
      </Card>
    );
  const lock = !admin || running || !!busy;
  return (
    <Card>
      <CardHead
        title="Run UEs"
        meta={`${v.core ? `core ${v.core.name === "custom" ? `${v.core.profile} at ${v.core.amf}` : v.core.name} · DNN ${v.dnn ?? "?"}` : "no core"}${v.job ? ` · last: ${v.job.action} ${v.job.state} ${agoS(v.job.started)}` : ""}`}
      />
      <div className="t-card__body" style={{ display: "grid", gap: 12 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns:
              "minmax(0, 2fr) minmax(170px, 1fr) minmax(90px, 120px)",
            gap: 12,
          }}
        >
          <Field label={where ? `gNB (on ${where})` : "gNB"}>
            <select
              className="t-input"
              value={g}
              onChange={(e) => setGnb(e.target.value)}
              disabled={running}
            >
              {v.servers.map((x) => (
                <option key={x.addr} value={x.addr}>
                  {`${x.release ?? x.addr} · ${cellText(x.cell) || x.addr}${x.up ? "" : " · down"}`}
                </option>
              ))}
            </select>
          </Field>
          <Field label="First IMSI">
            <input
              className="t-input t-mono"
              value={first ?? (v.imsis ?? [])[0] ?? ""}
              onChange={(e) => setFirst(e.target.value.trim())}
              disabled={running}
              inputMode="numeric"
              maxLength={15}
              title="the core's first SIM; the next UEs count up from it"
            />
          </Field>
          <Field label={`UEs (1-${MAX_UES})`}>
            <input
              className="t-input"
              type="number"
              min={1}
              max={MAX_UES}
              value={count}
              onChange={(e) => setN(e.target.value)}
              disabled={running}
            />
          </Field>
        </div>
        <div
          className="t-row"
          style={{ flexWrap: "wrap", alignItems: "center", gap: 10 }}
        >
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={lock || !ok(count)}
            title={
              why ||
              (ok(count)
                ? "checks, imports the UE image if needed, installs the UEs"
                : `1 to ${MAX_UES} UEs`)
            }
            onClick={() => go("deploy")}
          >
            {busy === "deploy" || (running && v.job?.action === "deploy")
              ? "Deploying…"
              : v.deployed
                ? `Apply (${count} UEs)`
                : `Deploy ${count} UEs`}
          </button>
          {v.deployed && (
            <>
              <span className="t-faint">or add</span>
              <input
                className="t-input"
                type="number"
                min={1}
                max={MAX_UES - now}
                value={more}
                onChange={(e) => setMore(e.target.value)}
                style={{
                  width: 72,
                  minWidth: 0,
                  flex: "0 0 72px",
                  height: 36,
                  margin: 0,
                  padding: "4px 8px",
                  boxSizing: "border-box",
                }}
                aria-label="UEs to add"
                disabled={running}
              />
              <button
                type="button"
                className="t-btn"
                disabled={lock || !ok(more) || now + +more > MAX_UES}
                title={
                  why ||
                  `the running ${now} UEs stay; ${more} more start after them, with the next IMSIs`
                }
                onClick={() => go("add", String(now + +more))}
              >
                {busy === "add"
                  ? "Adding…"
                  : `+ Add ${more} UE${more === "1" ? "" : "s"}`}
              </button>
              <button
                type="button"
                className="t-btn"
                style={{ marginLeft: "auto" }}
                disabled={lock}
                title={why || "uninstalls the UEs; they deregister first"}
                onClick={() => go("stop")}
              >
                {busy === "stop" || (running && v.job?.action === "stop")
                  ? "Removing…"
                  : "Remove all UEs"}
              </button>
            </>
          )}
        </div>
        <span className="t-faint">
          {(v.imsis ?? []).length
            ? `${v.deployed ? `${now} running` : "Will send"}: IMSI ${(v.imsis ?? [])[0]}${(v.imsis ?? []).length > 1 ? ` to ${v.imsis[(v.imsis ?? []).length - 1]}` : ""}. The core needs these SIMs, with the UE simulator's K and OPc (Config tab). UEs start 3 s apart.`
            : ""}
        </span>
        {v.job?.state === "failed" && (
          <span className="t-faint">
            The last {v.job.action} failed: its log is on{" "}
            <Link href="/ran/deploy">Deploy</Link> (Job log), or ask the agent
            below.
          </span>
        )}
      </div>
    </Card>
  );
}

/** Handover: once the rfsim-ho stack runs (Deploy, TossiRAN, Simulation: two rfsim gNBs with XnAP, one UE), its live
 *  UE is handed between the two gNBs over the serving gNB's remote control. */
function Handover({
  v,
  admin,
  why,
  onErr,
}: {
  v: UesView;
  admin: boolean;
  why: string;
  onErr: (s: string) => void;
}) {
  const on = !!v.ho?.deployed;
  const st = useRanPoll<{
    links: { endpoint: string; up: boolean; release: string; pod: string }[];
    cells: { endpoint: string; pci: number; stale: boolean }[];
  }>(on ? "/api/state" : null, 3000);
  const uq = useRanPoll<{
    ues: { endpoint: string; rnti: number; pci: number; live: boolean }[];
  }>(on ? "/api/ues?within_s=30" : null, 2000);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const running = v.ho?.job?.state === "running";
  // the stack's gNBs and their live cells; its UE is a live UE on one of them
  const mine = new Set(
    (st.data?.links ?? [])
      .filter((l) => (v.ho?.releases ?? []).includes(l.release))
      .map((l) => l.endpoint),
  );
  const cells = (st.data?.cells ?? []).filter(
    (c) => mine.has(c.endpoint) && !c.stale,
  );
  const live = (uq.data?.ues ?? []).filter(
    (u) => u.live && mine.has(u.endpoint),
  );
  const ho = async (
    u: { endpoint: string; rnti: number },
    to: { endpoint: string; pci: number },
  ) => {
    onErr("");
    setMsg("");
    setBusy(`${u.rnti}`);
    try {
      await ranApi("/api/uesim/handover", {
        method: "POST",
        json: {
          endpoint: u.endpoint,
          rnti: u.rnti,
          target_endpoint: to.endpoint,
        },
      });
      setMsg(
        `Handover of ${hex(u.rnti)} to PCI ${to.pci} sent; the UE shows under PCI ${to.pci} once it completes.`,
      );
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
  };
  // Deploy opens on the stack picked last in this browser
  const openStack = () => {
    try {
      localStorage.setItem("tossi-ran-deploy", "rfsim-ho");
    } catch {}
  };
  if (!on && !running)
    return (
      <div className="t-faint">
        Handover test: deploy <b>rfsim-ho</b> on{" "}
        <Link href="/ran/deploy" onClick={openStack}>
          Deploy, TossiRAN
        </Link>{" "}
        (Simulation): two gNBs with XnAP and one UE; it is handed over here.
      </div>
    );
  return (
    <Card>
      <CardHead title="Handover" meta="rfsim-ho: two gNBs with XnAP, one UE" />
      <div className="t-card__body t-ran-diag">
        {!live.length ? (
          <span className="t-faint">
            {running
              ? "Starting: the UE attaches through gNB 1, then gNB 2 comes up…"
              : "No live UE on the handover gNBs yet."}
          </span>
        ) : (
          live.map((u) => (
            <div key={`${u.endpoint}/${u.rnti}`} className="t-row">
              <span>
                UE <b className="t-mono">{hex(u.rnti)}</b> on PCI <b>{u.pci}</b>
              </span>
              {cells
                .filter((c) => c.endpoint !== u.endpoint)
                .map((c) => (
                  <button
                    key={c.endpoint}
                    type="button"
                    className="t-btn t-btn--primary"
                    disabled={!admin || !!busy}
                    title={why || `trigger_handover to PCI ${c.pci}`}
                    onClick={() => ho(u, c)}
                  >
                    {busy === `${u.rnti}`
                      ? "Handing over…"
                      : `Hand over to PCI ${c.pci}`}
                  </button>
                ))}
              {cells.length < 2 && (
                <span className="t-faint">gNB 2 is not up yet</span>
              )}
            </div>
          ))
        )}
        {msg && <span className="t-banner t-banner--ok">{msg}</span>}
      </div>
    </Card>
  );
}

type CfgField = {
  key: string;
  label: string;
  help: string;
  value: string;
  default: string;
  own: boolean;
  secret: boolean;
};
type UeCfg = {
  groups: { title: string; fields: CfgField[] }[];
  choices: Record<string, string[]>;
  imsis: string[];
  core: string | null;
};

/** Config: every setting a UE bring-up takes, its default (the core profile, the gNB's cell) and the operator's own
 *  value. An emptied field goes back to its default; K and OPc are write-only. */
function UeConfig({
  admin,
  why,
  onErr,
}: {
  admin: boolean;
  why: string;
  onErr: (s: string) => void;
}) {
  const refresh = useRanRefresh();
  const cq = useRanPoll<UeCfg>("/api/deploy/ues/config", 15000);
  // Q195: where the UEs run (the RAN deploy agent's server: its gNB's) and whether they run (to remove them here too)
  const tq = useRanPoll<{ targets?: string[]; selected?: string }>("/api/deploy/targets", 30000);
  const where = tq.data?.selected;
  const live = useRanPoll<{ deployed?: boolean }>("/api/deploy/ues", 10000).data?.deployed;
  const [sure, setSure] = useState(false);
  // what the operator changed here: absent = as saved, "" = back to the default
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const c = cq.data;
  if (!c)
    return cq.isError ? (
      <RanProblem error={cq.error} what="the UE settings" />
    ) : (
      <Card>
        <Empty icon="spinner" title="Reading the UE settings…" />
      </Card>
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
      setMsg(`The UEs deploy on ${serverLabel(name)} now (the RAN Deploy page picks the same server).`);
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
      await ranApi("/api/deploy/ues/config", {
        method: "PUT",
        json: { settings: draft },
      });
      setDraft({});
      if (deploy)
        await ranApi("/api/deploy/stacks/ue-sim/deploy", { method: "POST" });
      setMsg(
        deploy
          ? "Saved; the UEs are being deployed with these settings (UEs tab)."
          : "Saved; applies at the next deploy of the UEs.",
      );
      cq.refetch();
      refresh();
    } catch (e) {
      onErr((e as Error).message);
    }
    setBusy("");
  };
  const input = (f: CfgField) => {
    const v = draft[f.key] ?? (f.secret ? "" : f.own ? f.value : "");
    const set = (x: string) => setDraft({ ...draft, [f.key]: x });
    const ph = f.secret
      ? f.own
        ? "•••• yours (type to change)"
        : `•••• ${f.default ? "profile default" : "chart default"}`
      : f.default || "none";
    if (c.choices[f.key]?.length)
      return (
        <select
          className="t-input"
          value={draft[f.key] ?? f.value}
          onChange={(e) => set(e.target.value)}
          disabled={!admin}
        >
          {!c.choices[f.key].includes(f.value) && (
            <option value={f.value}>{f.value || "—"}</option>
          )}
          {c.choices[f.key].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      );
    return (
      <input
        className={`t-input${f.secret || /IMSI|FREQ/.test(f.key) ? "t-mono" : ""}`}
        type={f.secret ? "password" : "text"}
        value={v}
        placeholder={ph}
        onChange={(e) => set(e.target.value.trim())}
        disabled={!admin}
        autoComplete="off"
      />
    );
  };
  return (
    <Card>
      <CardHead
        title="UE bring-up"
        meta={`${where ? `on ${where} · ` : ""}${c.core ? `core ${c.core} · ` : ""}sends IMSI ${(c.imsis ?? [])[0] ?? "—"}${(c.imsis ?? []).length > 1 ? ` to ${c.imsis[(c.imsis ?? []).length - 1]}` : ""}`}
      />
      <div className="t-card__body t-isac-cfg">
        {servers.length > 0 && (
          <div>
            <b>Server</b>
            <div className="t-isac-cfg__grid" style={{ marginTop: 8 }}>
              <label className="t-isac-cfg__f" title="the UEs run on the server of their gNB">
                <span>Run the UEs on</span>
                <select
                  className="t-input"
                  value={where ?? ""}
                  onChange={(e) => moveTo(e.target.value)}
                  disabled={!admin || !!live || !!busy}
                  title={!admin ? why : live ? "UEs run there now: remove them to move them" : undefined}
                >
                  {!where && <option value="">—</option>}
                  {servers.map((x) => (
                    <option key={x} value={x}>
                      {serverLabel(x)}
                    </option>
                  ))}
                </select>
                <small className="t-faint">
                  {live ? "UEs run there now: remove them to move them" : "the server of their gNB; RAN Deploy uses the same choice"}
                </small>
              </label>
            </div>
          </div>
        )}
        {c.groups.map((g) => (
          <div key={g.title}>
            <b>{g.title}</b>
            <div className="t-isac-cfg__grid" style={{ marginTop: 8 }}>
              {g.fields.map((f) => (
                <label
                  key={f.key}
                  className={`t-isac-cfg__f${f.key in draft || f.own ? "is-changed" : ""}`}
                  title={f.help}
                >
                  <span>
                    {f.label}
                    {f.own && !(f.key in draft) && (
                      <button
                        type="button"
                        className="t-btn t-btn--sm"
                        style={{ marginLeft: 6, padding: "0 6px" }}
                        disabled={!admin}
                        title={`back to the default: ${f.secret ? "the profile's" : f.default || "none"}`}
                        onClick={(e) => {
                          e.preventDefault();
                          setDraft({ ...draft, [f.key]: "" });
                        }}
                      >
                        default
                      </button>
                    )}
                  </span>
                  {input(f)}
                  <small className="t-faint">
                    {f.own || f.key in draft
                      ? `default: ${f.secret ? (f.default ? "profile's" : "chart's") : f.default || "none"}`
                      : f.help}
                  </small>
                </label>
              ))}
            </div>
          </div>
        ))}
        <div className="t-row">
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={!admin || !!busy}
            title={why || "save, then deploy the UEs with them"}
            onClick={() => save(true)}
          >
            {busy === "deploy" ? "Deploying…" : "Save and deploy UEs"}
          </button>
          <button
            type="button"
            className="t-btn"
            disabled={!admin || !changed || !!busy}
            title={why || undefined}
            onClick={() => save(false)}
          >
            {busy === "save" ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="t-btn"
            disabled={!changed || !!busy}
            onClick={() => setDraft({})}
          >
            Discard
          </button>
          {live && (
            <button
              type="button"
              className="t-btn t-btn--danger"
              disabled={!admin || !!busy}
              title={why || "every UE of the simulator goes; their subscribers on the core stay"}
              onClick={async () => {
                if (!sure) { setSure(true); return; }
                setSure(false);
                setBusy("stop");
                try {
                  await ranApi("/api/deploy/stacks/ue-sim/stop", { method: "POST" });
                  setMsg("Removing the UEs: their job runs (see Deploy, TossiRAN, Job log).");
                } catch (e) {
                  onErr((e as Error).message);
                }
                setBusy("");
                refresh();
              }}
            >
              {busy === "stop" ? "Removing…" : sure ? "Yes, remove all UEs" : "Remove all UEs"}
            </button>
          )}
        </div>
        {msg && <span className="t-banner t-banner--ok">{msg}</span>}
      </div>
    </Card>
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

/** The deploy agent's diagnosis of the UEs that are not attached, with its safe fixes one click away. */
function Diagnose({
  admin,
  why,
  need,
}: {
  admin: boolean;
  why: string;
  need: boolean;
}) {
  const refresh = useRanRefresh();
  const dq = useRanPoll<Diagnosis>(
    need ? "/api/deploy/ues/diagnose" : null,
    20000,
  );
  const [fixing, setFixing] = useState("");
  const [done, setDone] = useState<string>("");
  const [err, setErr] = useState("");
  if (!need) return null;
  const bad = (dq.data?.ues ?? []).filter((f) => f.problem);
  const fixes = Array.from(
    new Map(bad.filter((f) => f.fix).map((f) => [f.fix!.id, f.fix!])).values(),
  );
  const fix = async (id: string) => {
    setErr("");
    setDone("");
    setFixing(id);
    try {
      const r = await ranApi<{ done: string[] }>("/api/deploy/ues/fix", {
        method: "POST",
        json: { id },
      });
      setDone(r.done.join("; "));
    } catch (e) {
      setErr((e as Error).message);
    }
    setFixing("");
    refresh();
  };
  return (
    <Card>
      <CardHead
        title="Why UEs are not attached"
        meta={
          dq.data
            ? `deploy agent${dq.data.core ? ` · core ${dq.data.core}` : ""}`
            : "the deploy agent is looking"
        }
      />
      <div className="t-card__body t-ran-diag">
        {!dq.data ? (
          <span className="t-faint">
            {dq.isError
              ? `Could not ask the deploy agent: ${dq.error?.message}`
              : "Reading the UEs' consoles, their gNB and the core's log…"}
          </span>
        ) : !bad.length ? (
          <span className="t-faint">
            No problem found yet: {dq.data.summary}.
          </span>
        ) : (
          groupOf(bad).map(({ first, all }) => (
            <div key={first.ue} className="t-ran-diag__row">
              <b>{all.length > 1 ? `${all.length} UEs` : first.ue}</b>{" "}
              <span>
                {all.length > 1
                  ? (first.problem ?? "").replace(
                      /IMSI \d{15}/,
                      `IMSIs ${all.map((x) => x.imsi).join(", ")}`,
                    )
                  : first.problem}
                .
              </span>
              {first.hint && (
                <span className="t-faint">
                  {" "}
                  {all.length > 1
                    ? first.hint.replace(/IMSI \d{15}/, "these IMSIs")
                    : first.hint}
                  .
                </span>
              )}
              {first.evidence.length > 0 && (
                <pre className="t-ran-diag__ev">
                  {first.evidence.join("\n")}
                </pre>
              )}
            </div>
          ))
        )}
        {fixes.length > 0 && (
          <div className="t-row">
            {fixes.map((x) => (
              <button
                key={x.id}
                type="button"
                className="t-btn t-btn--primary"
                disabled={!admin || !!fixing}
                title={why || x.id}
                onClick={() => fix(x.id)}
              >
                {fixing === x.id ? "Fixing…" : x.label}
              </button>
            ))}
          </div>
        )}
        {done && (
          <span className="t-banner t-banner--ok">
            Done: {done}. The UEs attach again within a minute.
          </span>
        )}
        {err && <span className="t-banner t-banner--down">{err}</span>}
      </div>
    </Card>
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
  const auto =
    gnbOf(servers, cur)?.pod ??
    (cur?.gnb?.startsWith("server")
      ? gnbs.find((x) =>
          (vq.data?.ho?.releases ?? []).includes(x.release ?? ""),
        )?.pod
      : undefined) ??
    gnbs[0]?.pod;
  const gp =
    gnbs.find((x) => x.pod === gSel) ?? gnbs.find((x) => x.pod === auto);
  const g = servers.find((x) => x.pod === gp?.pod);
  // the agent is asked (every 20 s) while any UE is not attached
  const stuck = ues.some((u) => u.state !== "attached");
  // the handover test: its UE is the rfsim server of two gNBs, both shown
  const hoGnbs = gnbs.filter((x) =>
    (vq.data?.ho?.releases ?? []).includes(x.release ?? ""),
  );
  const hoView = !!cur?.gnb?.startsWith("server") && hoGnbs.length >= 2;
  // traffic tests from a UE's tunnel: ping the target, iperf3 to the target or to a server pod on the UE's node
  const [target, setTarget] = useState<string>();
  const [server, setServer] = useState<"node" | "target">("node");
  const [secs, setSecs] = useState("5");
  const [dir, setDir] = useState<"down" | "up">("down");
  const [testing, setTesting] = useState("");
  const [results, setResults] = useState<
    Record<number, { ok: boolean; text: string }>
  >({});
  const tgt = target ?? vq.data?.ping_target ?? "";
  type PingR = {
    target: string;
    sent: number;
    received: number;
    rtt_avg_ms: number | null;
  };
  type IperfR = {
    target: string;
    direction: string;
    seconds: number;
    mbps: number;
  };
  const test = async (u: PodUe, kind: "ping" | "iperf") => {
    setTesting(`${u.id}:${kind}`);
    try {
      if (kind === "ping") {
        const r = await ranApi<PingR>(`/api/uesim/ues/${u.id}/ping`, {
          method: "POST",
          json: { target: tgt },
        });
        setResults((x) => ({
          ...x,
          [u.id]: {
            ok: r.received > 0,
            text: `ping ${r.target}: ${r.received}/${r.sent}${r.rtt_avg_ms != null ? `, ${r.rtt_avg_ms} ms` : ""}`,
          },
        }));
      } else {
        const r = await ranApi<IperfR>(`/api/uesim/ues/${u.id}/iperf`, {
          method: "POST",
          json: {
            target: server === "node" ? "node" : tgt,
            seconds: secs,
            direction: dir,
          },
        });
        setResults((x) => ({
          ...x,
          [u.id]: {
            ok: true,
            text: `${r.direction} ${r.mbps} Mbit/s (${r.seconds} s to ${r.target})`,
          },
        }));
      }
    } catch (e) {
      setResults((x) => ({
        ...x,
        [u.id]: { ok: false, text: (e as Error).message },
      }));
    }
    setTesting("");
  };
  const gnbCard = (x: GnbPod | undefined, title: string, pick: boolean) => {
    const sv = servers.find((y) => y.pod === x?.pod);
    return (
      <Card key={x?.pod ?? title}>
        <CardHead
          title={title}
          meta={
            sv && cellText(sv.cell)
              ? cellText(sv.cell)
              : (x?.release ?? undefined)
          }
          actions={
            pick &&
            gnbs.length > 1 && (
              <select
                className="t-input t-input--sm"
                aria-label="gNB"
                value={x?.pod ?? ""}
                onChange={(e) => setGSel(e.target.value)}
              >
                {gnbs.map((y) => (
                  <option key={y.pod} value={y.pod}>
                    {`${y.release ?? y.pod}${y.up ? "" : " · down"}`}
                  </option>
                ))}
              </select>
            )
          }
        />
        <div className="t-card__body">
          <Console
            key={x?.pod ?? "none"}
            path={
              x
                ? `/api/deploy/ues/gnb-log?namespace=${encodeURIComponent(x.namespace)}&pod=${encodeURIComponent(x.pod)}`
                : null
            }
            title={x ? `${x.namespace}/${x.pod}` : "no gNB pod"}
            state={x ? (x.up ? "up" : "down") : undefined}
          />
        </div>
      </Card>
    );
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

  return (
    <>
      <PageHead
        title="UE simulator"
        sub="Simulated OAI UEs attaching to a running rfsim gNB. Each needs a subscriber on the core."
      />
      <div style={{ marginBottom: 16 }}>
        <Seg
          options={["Config", "UEs"] as const}
          value={tab}
          onChange={setTab}
          label="UE simulator view"
        />
      </div>
      <div style={{ display: "grid", gap: 16 }}>{/* Q197: one 16px gap between every box of the view */}
      {tab === "Config" ? (
        <>
          {err && <div className="t-banner t-banner--down">{err}</div>}
          <UeConfig admin={admin} why={why} onErr={setErr} />
        </>
      ) : (
        <>
          {vq.data ? (
            <RunUes v={vq.data} admin={admin} why={why} onErr={setErr} />
          ) : (
            vq.isError && (
              <RanProblem error={vq.error} what="the deploy agent" />
            )
          )}
          {err && <div className="t-banner t-banner--down">{err}</div>}
          <Diagnose admin={admin} why={why} need={stuck} />
          {vq.data && (
            <Handover v={vq.data} admin={admin} why={why} onErr={setErr} />
          )}
          {q.isError && !q.data ? (
            <RanProblem error={q.error} what="simulated UEs" />
          ) : !q.data ? (
            <Card>
              <Empty icon="spinner" title="Reading the UE pods…" />
            </Card>
          ) : (
            <>
              {ues.length > 0 && (
                <Card>
                  <CardHead
                    title="UEs"
                    meta={`${ues.filter((u) => u.state === "attached").length} of ${ues.length} attached`}
                  />
                  <div
                    className="t-card__body t-row"
                    style={{ flexWrap: "wrap", alignItems: "center", gap: 10 }}
                  >
                    <span>Tests</span>
                    <input
                      className="t-input t-mono"
                      style={{
                        width: 160,
                        minWidth: 0,
                        flex: "0 0 160px",
                        height: 34,
                        margin: 0,
                      }}
                      value={tgt}
                      onChange={(e) => setTarget(e.target.value.trim())}
                      placeholder="data network IP"
                      aria-label="Ping target"
                      title="the address the Ping test pings (Config tab: Test target)"
                    />
                    <span className="t-faint">speed to</span>
                    <select
                      className="t-input"
                      style={{
                        width: 170,
                        minWidth: 0,
                        flex: "0 0 170px",
                        height: 34,
                        margin: 0,
                      }}
                      value={server}
                      onChange={(e) =>
                        setServer(e.target.value as "node" | "target")
                      }
                      aria-label="iperf3 server"
                    >
                      <option value="node">node (iperf3 pod)</option>
                      <option value="target">the target</option>
                    </select>
                    <select
                      className="t-input"
                      style={{
                        width: 110,
                        minWidth: 0,
                        flex: "0 0 110px",
                        height: 34,
                        margin: 0,
                      }}
                      value={dir}
                      onChange={(e) => setDir(e.target.value as "down" | "up")}
                      aria-label="direction"
                    >
                      <option value="down">downlink</option>
                      <option value="up">uplink</option>
                    </select>
                    <input
                      className="t-input"
                      type="number"
                      min={1}
                      max={30}
                      style={{
                        width: 70,
                        minWidth: 0,
                        flex: "0 0 70px",
                        height: 34,
                        margin: 0,
                      }}
                      value={secs}
                      onChange={(e) => setSecs(e.target.value)}
                      aria-label="seconds"
                    />
                    <span className="t-faint">s</span>
                  </div>
                  <Scroll>
                    <table className="t-table t-ran-ues">
                      <thead>
                        <tr>
                          <th>UE</th>
                          <th>gNB</th>
                          <th>
                            <Term t="IMSI" />
                          </th>
                          <th>State</th>
                          <th>
                            <Term t="RNTI" />
                          </th>
                          <th>IP</th>
                          <th>DL Mbit/s</th>
                          <th>UL Mbit/s</th>
                          <th>Restarts</th>
                          <th>Test</th>
                          <th>
                            <span className="u-off-screen">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {ues.map((u) => {
                          const [tone, label] = STATE[u.state] ?? [
                            "info",
                            u.state,
                          ];
                          return (
                            <tr
                              key={u.id}
                              className={
                                cur?.id === u.id ? "is-selected" : undefined
                              }
                              onClick={() => setSel(u.id)}
                            >
                              <td
                                className="t-mono"
                                style={{ whiteSpace: "nowrap" }}
                              >
                                {u.name}
                              </td>
                              <td>
                                {gnbOf(servers, u)?.release ??
                                  (u.gnb?.startsWith("server")
                                    ? "handover test"
                                    : u.gnb) ??
                                  "—"}
                              </td>
                              <td className="t-mono">{u.imsi}</td>
                              <td>
                                <Pill tone={tone}>{label}</Pill>
                              </td>
                              <td className="t-mono">
                                {u.rnti != null ? hex(u.rnti) : "—"}
                              </td>
                              <td className="t-mono">{u.ip ?? "—"}</td>
                              <td className="t-num">
                                {mbps(u.metrics?.dl_brate)}
                              </td>
                              <td className="t-num">
                                {mbps(u.metrics?.ul_brate)}
                              </td>
                              <td className="t-num">{u.restarts}</td>
                              <td
                                className={
                                  results[u.id]?.ok === false
                                    ? "t-danger"
                                    : undefined
                                }
                                style={{
                                  minWidth: 200,
                                  maxWidth: 320,
                                  whiteSpace: "normal",
                                  fontSize: 13,
                                }}
                                title={results[u.id]?.text}
                              >
                                {results[u.id]?.text.slice(0, 120) ?? ""}
                              </td>
                              <td
                                onClick={(e) => e.stopPropagation()}
                                style={{ whiteSpace: "nowrap" }}
                              >
                                {u.ip && (
                                  <>
                                    <button
                                      type="button"
                                      className="t-btn t-btn--sm"
                                      disabled={
                                        !!testing ||
                                        !/^(\d{1,3}\.){3}\d{1,3}$/.test(tgt)
                                      }
                                      title={`5 pings to ${tgt || "a target (set it above)"} through the UE's tunnel`}
                                      onClick={() => test(u, "ping")}
                                    >
                                      {testing === `${u.id}:ping`
                                        ? "Pinging…"
                                        : "Ping"}
                                    </button>
                                    <button
                                      type="button"
                                      className="t-btn t-btn--sm"
                                      disabled={
                                        !!testing ||
                                        (server === "target" && !tgt)
                                      }
                                      title={`iperf3 ${dir}link for ${secs} s through the UE's tunnel`}
                                      onClick={() => test(u, "iperf")}
                                    >
                                      {testing === `${u.id}:iperf`
                                        ? "Testing…"
                                        : "Speed"}
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  className="t-btn t-btn--sm"
                                  disabled={busy === u.id || !admin}
                                  title={
                                    why ||
                                    "deletes the pod; a fresh one attaches again"
                                  }
                                  onClick={() => restart(u)}
                                >
                                  {busy === u.id ? "Restarting…" : "Restart"}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </Scroll>
                </Card>
              )}
              {hoView && (
                <>
                  <div className="t-ran-consoles">
                    <Card>
                      <CardHead
                        title="UE console"
                        meta={`${cur?.name} · handover test`}
                      />
                      <div className="t-card__body">
                        <Console
                          key={cur?.id}
                          path={cur ? `/api/uesim/ues/${cur.id}/log` : null}
                          title={cur ? `${cur.namespace}/${cur.name}` : "no UE"}
                          state={cur && STATE[cur.state]?.[1]}
                        />
                      </div>
                    </Card>
                  </div>
                  <div className="t-ran-consoles">
                    {hoGnbs
                      .slice(0, 2)
                      .map((x, i) => gnbCard(x, `gNB ${i + 1} console`, false))}
                  </div>
                </>
              )}
              {!hoView && (cur || gp) && (
                <div className="t-ran-consoles">
                  <Card>
                    <CardHead
                      title="UE console"
                      meta={
                        cur
                          ? `DNN ${cur.dnn} · SST ${cur.sst}${cur.sd ? ` · SD ${cur.sd}` : ""}`
                          : "no UE yet"
                      }
                    />
                    <div className="t-card__body">
                      <Console
                        key={cur?.id ?? "none"}
                        path={cur ? `/api/uesim/ues/${cur.id}/log` : null}
                        title={cur ? `${cur.namespace}/${cur.name}` : "no UE"}
                        state={cur && STATE[cur.state]?.[1]}
                      />
                    </div>
                  </Card>
                  {gnbCard(gp, "gNB console", true)}
                </div>
              )}
            </>
          )}
        </>
      )}
      </div>
      <div style={{ marginTop: 16 }}>{/* Q196: the same gap as the boxes above */}
        <DeployAgentCard stack="ue-sim" admin={admin} why={why} />
      </div>
    </>
  );
}
