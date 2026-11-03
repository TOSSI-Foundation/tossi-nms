"use client";

import Link from "next/link";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Empty, Field, PageHead, Pill, Term, Toast, useNow, type Tone } from "@/components/tossi/ui";
import { ConCells, ConShare, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";
import { Icon } from "@/components/tossi/Icon";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { copyText } from "@/utils/copy";
import { agoS, clockS, hex, mbps, pct, ranApi, useRanPoll, useRanRefresh, type Proc, type State, type Ue } from "@/utils/ran/api";
import { useAuth } from "@/utils/auth";
import { queryKeys } from "@/utils/queryKeys";
import { getSubscriberRows, type SubscriberRow } from "@/utils/subscriberOperations";
import { Check, RAN_DOWN, useDebounced, useStickToBottom } from "./shared";
import { ConfirmAction } from "../Confirm";
import { useRanAdmin } from "../tabs/RanTab";
import { cqiOf, lastKnown, offAir } from "../net/common";
import { UeDashboard } from "../net/UeDashboard";

// OAI nrUEs against the gNB's rfsimulator, laid out like rfsim_multi_ue.sh: UE n in netns ue<n>, rfsim server at
// 10.<200+n>.1.100, one pane per UE in the tmux session tossi-ues. The RAN backend runs them; this page adds, starts,
// configures and watches them. Attach progress comes from each nrUE's console.

const SUB =
  "A test tool: software UEs (OAI nrUE) that attach to an rfsim gNB over IP instead of over the air, each in its own network namespace, all in one tmux session (tossi-ues). Add, start and configure them, watch them attach and read each one's log. Each needs a subscriber on the core.";

type SimUe = {
  id: number;
  imsi: string;
  key: string;
  opc: string;
  dnn: string;
  sst: number;
  sd: string;
  cpu: string;
  state: "stopped" | "starting" | "synced" | "connected" | "registered" | "pdu" | "attached" | "exited" | "rejected";
  exit_code: number | null;
  reject: string | null;
  ip: string | null;
  rnti: number | null;
  log: string;
  attach: string;
  metrics: (Ue & { endpoint: string; cell_pci: number }) | null;
};
type Settings = { oai_dir: string; ue_bin: string; prb: number; ssb: number; freq: number; band: number; numerology: number; port: number; dn: string; stagger_s: number };
type SimState = {
  settings: Settings;
  ues: SimUe[];
  rfsim_listening: boolean;
  binary: string;
  binary_ok: boolean;
  candidates: string[];
  amf: string | null;
  gnb: { binaries: string[]; configs: string[]; stale: Record<string, number>; running: Proc[] };
  gnbs: { endpoint: string; pci: number; stale: boolean }[];
};
type Phase = "attached" | "attaching" | "stopped" | "failed";

const PHASE: Record<SimUe["state"], Phase> = {
  attached: "attached",
  stopped: "stopped",
  exited: "failed",
  rejected: "failed",
  starting: "attaching",
  synced: "attaching",
  connected: "attaching",
  registered: "attaching",
  pdu: "attaching",
};
// a UE that exited with code 0 ended cleanly (stopped by hand in its pane): off, not broken; a state this page does not
// know yet is taken as still attaching
const phaseOf = (u: SimUe): Phase => (u.state === "exited" && u.exit_code === 0 ? "stopped" : PHASE[u.state] ?? "attaching");
// attached is fine, attaching is at work, a UE that failed or the core rejected is broken, a stopped one is off
const PHASE_TONE: Record<Phase, Tone> = { attached: "ok", attaching: "info", stopped: "idle", failed: "danger" };
const PHASE_PART: Record<Phase, ConPartTone> = { attached: "ok", attaching: "info", stopped: "idle", failed: "danger" };
// what the backend reads in the nrUE console (uesim.py PHASES): SIB1 decoded, RA procedure succeeded, Registration
// Accept, PDU Session Establishment Accept; attached once the UE has an address on oaitun_ue1
const STATE_LABEL: Record<SimUe["state"], string> = {
  attached: "attached",
  stopped: "stopped",
  exited: "exited",
  rejected: "rejected by core",
  starting: "searching cell",
  synced: "SIB1 decoded",
  connected: "RA succeeded",
  registered: "registered",
  pdu: "PDU session accepted",
};
const UE_FIELDS: { k: keyof SimUe; label: string }[] = [
  { k: "imsi", label: "IMSI" },
  { k: "key", label: "Key (Ki)" },
  { k: "opc", label: "OPc" },
  { k: "dnn", label: "DNN" },
  { k: "sst", label: "SST" },
  { k: "sd", label: "SD (hex, empty = none)" },
  { k: "cpu", label: "Pin to CPU" },
];
// the RAN backend's own rules (uesim.py UE_FIELDS and SETTING_FIELDS), checked here first so a typo is named before
// anything is sent
const UE_RULES: Record<string, { rx: RegExp; hint: string }> = {
  imsi: { rx: /^\d{15}$/, hint: "15 digits" },
  key: { rx: /^[0-9A-Fa-f]{32}$/, hint: "32 hex digits" },
  opc: { rx: /^[0-9A-Fa-f]{32}$/, hint: "32 hex digits" },
  dnn: { rx: /^[A-Za-z0-9.-]{1,63}$/, hint: "letters, digits, dots and dashes" },
  sst: { rx: /^\d{1,3}$/, hint: "1 to 3 digits" },
  sd: { rx: /^((0x)?[0-9A-Fa-f]{1,6})?$/, hint: "up to 6 hex digits, or empty" },
  cpu: { rx: /^(\d{1,3})?$/, hint: "a CPU number, or empty" },
};
const BW = { "40 MHz (106 PRB)": { prb: 106, ssb: 42 }, "100 MHz (273 PRB)": { prb: 273, ssb: 180 } };
const SETTING_LABEL = { prb: "PRBs", ssb: "SSB offset", freq: "Centre frequency (Hz)", band: "Band", port: "rfsim port", dn: "Ping target (DN)", stagger_s: "Seconds between starts" } as const;
const SETTING_RULES: Record<keyof typeof SETTING_LABEL, { rx: RegExp; hint: string }> = {
  prb: { rx: /^\d{1,3}$/, hint: "up to 3 digits" },
  ssb: { rx: /^\d{1,4}$/, hint: "up to 4 digits" },
  freq: { rx: /^\d{9,11}$/, hint: "Hz, 9 to 11 digits" },
  band: { rx: /^\d{1,3}$/, hint: "up to 3 digits" },
  port: { rx: /^\d{1,5}$/, hint: "up to 5 digits" },
  dn: { rx: /^[\d.]{7,15}$/, hint: "an IPv4 address" },
  stagger_s: { rx: /^\d{1,3}$/, hint: "seconds, up to 3 digits" },
};
// the RAN backend's limit (netns addressing is 10.<200+n>.x.x)
const MAX_UES = 55;
// a UE's keys are its SIM's secrets (its subscriber on the core has the same Ki and OPc): hidden until an admin asks, not
// one digit of them, as on Subscribers
const SECRET = new Set(["key", "opc"]);
const HIDDEN = "••••••••••••";

const call = <T,>(path: string, method = "POST", json?: unknown) => ranApi<T>(`/api/uesim${path}`, { method, json });
const isOn = (u: SimUe) => u.state !== "stopped" && u.state !== "exited";
const stateText = (u: SimUe) => (u.reject ? `rejected: ${u.reject}` : (STATE_LABEL[u.state] ?? u.state) + (u.exit_code != null ? `, code ${u.exit_code}` : ""));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const invalid = (hint: string) => <span className="t-ran-invalid">{hint}</span>;

function SimConsole({ s, failing, at }: { s: SimState; failing: boolean; at: number }) {
  const n = (p: Phase) => s.ues.filter((u) => phaseOf(u) === p).length;
  const attached = n("attached"), attaching = n("attaching"), failed = n("failed"), stopped = n("stopped");
  const rejected = s.ues.filter((u) => u.state === "rejected").length;
  const counters: ConCounter[] = [
    { key: "ues", label: s.ues.length === 1 ? "UE" : "UEs", value: s.ues.length, stale: failing, title: "Simulated UEs the RAN backend has, running or not" },
    {
      key: "attached",
      label: "attached",
      value: attached,
      of: s.ues.length,
      tone: s.ues.length && attached === s.ues.length ? "ok" : "none",
      stale: failing,
      title: "UEs with an address on oaitun_ue1: registered, with a PDU session",
    },
    { key: "attaching", label: "attaching", value: attaching, stale: failing, title: "Searching the cell, SIB1, random access, registration or PDU session in progress" },
    {
      key: "failed",
      label: "rejected or exited",
      value: failed,
      tone: failed ? "danger" : "none",
      stale: failing,
      title: `${rejected} rejected by the core, ${failed - rejected} exited with an error`,
    },
    {
      key: "gnb",
      label: `rfsim :${s.settings.port}`,
      value: null,
      text: s.rfsim_listening ? "Listening" : "Not up",
      tone: s.rfsim_listening ? "ok" : "warn",
      stale: failing,
      title: s.rfsim_listening ? "A gNB's rfsimulator server listens for the UEs" : "Nothing listens on the rfsim port: start an rfsim gNB first",
    },
    {
      key: "bin",
      label: "nr-uesoftmodem",
      value: null,
      text: s.binary_ok ? "Found" : "Missing",
      tone: s.binary_ok ? "ok" : "danger",
      stale: failing,
      title: s.binary,
    },
  ];
  const title = !s.ues.length
    ? "No simulated UEs yet"
    : attached === s.ues.length
      ? `All ${s.ues.length} UEs attached`
      : `${attached} of ${s.ues.length} UEs attached`;
  return (
    <Console
      ran
      label="Simulated UEs at a glance"
      title={lastKnown(title, failing)}
      sub={s.amf ? `Core (AMF) ${s.amf}` : "AMF not known yet"}
      side={failing ? RAN_DOWN : at ? `Updated ${clockS(at / 1000)}` : undefined}
      counters={counters}
    >
      <ConCells
        title="UEs"
        wide={s.ues.length > 12}
        empty="No UEs yet: add some, or run 10"
        cells={s.ues.map((u) => ({
          key: String(u.id),
          label: `ue${u.id}`,
          value: 1,
          tone: failing && phaseOf(u) === "attached" ? "idle" : PHASE_PART[phaseOf(u)],
          title: `ue${u.id} · ${u.imsi} · ${stateText(u)}${u.ip ? ` · ${u.ip}` : ""}`,
        }))}
      />
      <ConShare
        title="Attach state"
        parts={[
          { key: "attached", label: "attached", value: attached, tone: "ok" },
          { key: "attaching", label: "attaching", value: attaching, tone: "info" },
          { key: "failed", label: "rejected or exited", value: failed, tone: "danger" },
          { key: "stopped", label: "stopped", value: stopped, tone: "idle" },
        ]}
        unit="UEs"
      />
    </Console>
  );
}

function Diagram({ s, sel, onSel }: { s: SimState; sel: number | null; onSel: (n: number) => void }) {
  const W = 920, rowH = 34;
  const H = Math.max(240, s.ues.length * rowH + 40);
  const gnbs = s.gnbs.length
    ? s.gnbs.map((g) => ({ key: `${g.endpoint}/${g.pci}`, label: `gNB · PCI ${g.pci}`, sub: g.endpoint, up: !g.stale }))
    : [{ key: "rfsim", label: "gNB", sub: `rfsim :${s.settings.port}`, up: s.rfsim_listening }];
  // the core is seen to work once a UE attached through it (registered, with a PDU session); the AMF address in the
  // gNB's config says nothing about whether it is up
  const coreSeen = s.ues.some((u) => phaseOf(u) === "attached");
  const gy = (i: number) => (H / (gnbs.length + 1)) * (i + 1);
  const uy = (i: number) => 30 + i * rowH + (H - 40 - s.ues.length * rowH) / 2;
  const gnbOf = (u: SimUe) => Math.max(0, gnbs.findIndex((g) => g.key === `${u.metrics?.endpoint}/${u.metrics?.cell_pci}`));
  // up: seen working; false: down; null: not known
  const box = (x: number, y: number, w: number, label: string, sub: string, up: boolean | null) => (
    <g className={`t-ran-diag__node${up ? " is-up" : ""}`}>
      <rect x={x} y={y - 22} width={w} height={44} rx={8} />
      <text x={x + w / 2} y={y - 3} textAnchor="middle" className="t-ran-diag__label">
        {label}
      </text>
      <text x={x + w / 2} y={y + 13} textAnchor="middle" className="t-ran-diag__sub">
        {up === false ? `${sub} · down` : sub}
      </text>
    </g>
  );
  const pick = (id: number) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSel(id);
    }
  };
  return (
    <div className="t-ran-diag">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="UE connection diagram: core, gNB cells and every UE">
        <line x1={180} y1={H / 2} x2={330} y2={H / 2} className={`t-ran-diag__n2${coreSeen ? " is-up" : ""}`} />
        <text x={255} y={H / 2 - 7} textAnchor="middle" className="t-ran-diag__sub">
          N2 / N3
        </text>
        {box(20, H / 2, 160, "5G core", s.amf ?? "AMF unknown", coreSeen || null)}
        {s.ues.map((u, i) => (
          <path
            key={u.id}
            d={`M 490 ${gy(gnbOf(u))} C 560 ${gy(gnbOf(u))}, 580 ${uy(i)}, 650 ${uy(i)}`}
            className={`t-ran-diag__link is-${isOn(u) ? phaseOf(u) : "off"}${u.id === sel ? " is-sel" : ""}`}
          />
        ))}
        {gnbs.map((g, i) => (
          <g key={g.key}>{box(330, gy(i), 160, g.label, g.sub, g.up)}</g>
        ))}
        {s.ues.map((u, i) => {
          const y = uy(i), m = u.metrics;
          const phase = phaseOf(u);
          return (
            <g
              key={u.id}
              className={`t-ran-diag__ue is-${phase}${u.id === sel ? " is-sel" : ""}`}
              role="button"
              tabIndex={0}
              aria-pressed={u.id === sel}
              aria-label={`ue${u.id}, ${stateText(u)}${u.ip ? `, ${u.ip}` : ""}`}
              onClick={() => onSel(u.id)}
              onKeyDown={pick(u.id)}
            >
              <rect x={650} y={y - 14} width={250} height={28} rx={6} />
              {/* the state's mark: a tick attached, a cross failed, a bolt attaching, hollow stopped */}
              <circle cx={664} cy={y} r={6} className="t-ran-diag__mark" />
              {phase === "attached" && <path d={`M ${660.5} ${y} l 2.5 2.5 l 4.5 -5`} className="t-ran-diag__glyph" />}
              {phase === "failed" && <path d={`M ${661} ${y - 3} l 6 6 M ${667} ${y - 3} l -6 6`} className="t-ran-diag__glyph" />}
              {phase === "attaching" && <path d={`M ${665} ${y - 4} l -3 4.5 h 3 l -1 4`} className="t-ran-diag__glyph" />}
              <text x={676} y={y + 4} className="t-ran-diag__name">
                ue{u.id}
              </text>
              <text x={712} y={y + 4} className="t-ran-diag__sub">
                {u.ip ?? stateText(u)}
                {m ? `  ↓${mbps(m.dl_brate)} ↑${mbps(m.ul_brate)} Mbit/s` : ""}
              </text>
            </g>
          );
        })}
        {s.ues.length === 0 && (
          <text x={775} y={H / 2} textAnchor="middle" className="t-ran-diag__sub">
            No UEs yet
          </text>
        )}
      </svg>
    </div>
  );
}

function UeForm({
  init,
  submit,
  label,
  extra,
  adding = false,
  blocked,
  keys = false,
}: {
  init: Partial<SimUe>;
  submit: (f: Record<string, string>) => Promise<void>;
  label: string;
  extra?: ReactNode;
  /** adding: an empty field is left out and takes the backend's default (the next free IMSI, its default keys) */
  adding?: boolean;
  /** why the form cannot be sent now (shown at the field it is about) */
  blocked?: string;
  /** whether this operator may show the UE's Ki and OPc: admins only, as a SIM's keys on Subscribers */
  keys?: boolean;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    setF({});
    setReveal(false);
  }, [init.id]);
  // what is sent: the fields changed, trimmed
  const sent = Object.fromEntries(
    Object.entries(f)
      .map(([k, v]) => [k, v.trim()])
      .filter(([, v]) => !(adding && v === "")),
  );
  const bad = Object.keys(sent).filter((k) => !UE_RULES[k]?.rx.test(sent[k]));
  const unchanged = !adding && Object.keys(sent).every((k) => sent[k] === String(init[k as keyof SimUe] ?? ""));
  const go = async () => {
    setErr("");
    setBusy(true);
    try {
      await submit(sent);
      setF({});
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <div className="t-ran-form">
        {extra}
        {UE_FIELDS.map(({ k, label: l }) =>
          SECRET.has(k) && !adding && !(reveal && keys) && f[k] === undefined ? (
            <Field key={k} label={l} hint="Hidden">
              <span className="t-input t-mono t-ran-masked">{init[k] ? HIDDEN : "—"}</span>
            </Field>
          ) : (
            <Field key={k} label={l} hint={bad.includes(k) ? invalid(UE_RULES[k].hint) : undefined}>
              <input
                className="t-input t-mono"
                value={f[k] ?? String(init[k] ?? "")}
                placeholder={k === "imsi" && adding ? "next free" : adding ? "default" : ""}
                aria-invalid={bad.includes(k) || undefined}
                autoComplete="off"
                onChange={(e) => setF({ ...f, [k]: e.target.value })}
              />
            </Field>
          ),
        )}
        {!adding && (
          <div className="t-ran-form__go">
            {keys ? (
              <Check checked={reveal} onChange={setReveal}>
                Show keys
              </Check>
            ) : (
              <span className="t-faint">Only an admin can show a UE&apos;s keys</span>
            )}
          </div>
        )}
        <div className="t-ran-form__go">
          <button
            type="submit"
            className="t-btn t-btn--primary"
            disabled={busy || bad.length > 0 || unchanged || !!blocked}
            title={blocked ?? (bad.length ? "Fix the marked fields first" : unchanged ? "Nothing changed" : undefined)}
          >
            {busy ? "Sending…" : label}
          </button>
        </div>
      </div>
      {err && (
        <div className="t-banner t-banner--down t-ran-gap-top" role="alert">
          {err}
        </div>
      )}
    </form>
  );
}

function CopyCmd({ text, onCopied }: { text: string; onCopied: (t: string) => void }) {
  return (
    <button type="button" className="t-btn t-btn--sm t-mono t-ran-copy" title="Copy the tmux attach command" onClick={() => onCopied(copyText(text) ? "Attach command copied" : "Could not copy: select it by hand")}>
      <Icon.copy size={14} />
      <span className="t-ran-copy__text">{text}</span>
    </button>
  );
}

function RfsimGnb({ st, now, onToast, admin, why }: { st: SimState; now: number; onToast: (t: string) => void; admin: boolean; why: string }) {
  const g = st.gnb;
  const refresh = useRanRefresh();
  const [bin, setBin] = useState("");
  const [cfg, setCfg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // the gNB just started, watched for 20 s: one that exits while it starts (a busy rfsim port, a bad config) would
  // otherwise only drop off the running list
  const [watch, setWatch] = useState<{ id: string; at: number } | null>(null);
  const [died, setDied] = useState<Proc | null>(null);
  // the RAN state: every 2 s while a start is watched, else every 5 s, for what a stop takes off the air
  const ran = useRanPoll<State>("/api/state", watch ? 2000 : 5000).data;
  const failed = watch ? ran?.procs.find((p) => p.id === watch.id && p.state === "failed") : undefined;
  // a stop takes off the air the live cells on the gNB's remote-control endpoint and every UE on them, simulated or not
  const offOf = (p: Proc) =>
    offAir((ran?.cells ?? []).filter((c) => !c.stale && !!p.endpoint && c.endpoint === p.endpoint).map((c) => ({ pci: c.pci, ues: c.ues.length })));
  useEffect(() => {
    if (!watch) return;
    if (failed) {
      setDied(failed);
      setWatch(null);
    } else if (now - watch.at > 20_000) setWatch(null);
  }, [watch, failed, now]);
  const b = bin || g.binaries[0] || "";
  const c = cfg || (g.configs.includes("configs/gnb_rfsim.yaml") ? "configs/gnb_rfsim.yaml" : g.configs[0] || "");
  const start = async () => {
    setErr("");
    setDied(null);
    setBusy(true);
    try {
      const p = await ranApi<Proc>("/api/procs", { method: "POST", json: { binary: b, config: c } });
      setWatch({ id: p.id, at: Date.now() });
      onToast(`gNB #${p.id} starting`);
      // the UEs must use the gNB's carrier: the plain rfsim configs are 40 MHz unless named 100mhz
      if (/\/gnb[^/]*rfsim[^/]*$/.test(c)) {
        try {
          await call("/settings", "PUT", BW[c.includes("100mhz") ? "100 MHz (273 PRB)" : "40 MHz (106 PRB)"]);
        } catch (e) {
          setErr(`gNB #${p.id} started, but the UEs' bandwidth was not set to match: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    refresh();
  };
  const stop = (p: Proc) =>
    ranApi(`/api/procs/${p.id}/stop`, { method: "POST" })
      .then(() => onToast(`Stop sent to gNB #${p.id}`))
      .catch((e: Error) => setErr(e.message))
      .finally(refresh);
  return (
    <Card>
      <CardHead
        title="rfsim gNB"
        actions={<Pill tone={st.rfsim_listening ? "ok" : "idle"}>{st.rfsim_listening ? `rfsim listening on :${st.settings.port}` : "No rfsim gNB"}</Pill>}
      />
      <div className="t-card__body t-ran-cardstack">
        {g.running.map((p) => (
          <div key={p.id} className="t-ran-proc">
            <Pill tone="ok">#{p.id} running</Pill>
            <span className="t-mono t-ran-proc__cmd">
              {p.binary} -c {p.config}
            </span>
            <span className="t-faint">{agoS(p.started, now)}</span>
            <CopyCmd text={p.attach} onCopied={onToast} />
            <span className="t-ran-proc__stop">
              <ConfirmAction
                label="Stop gNB"
                disabled={!admin}
                title={why || undefined}
                question={`Stop gNB #${p.id}?`}
                yes={`Yes, stop #${p.id}`}
                detail={`${offOf(p)} The simulated UEs lose their cell until an rfsim gNB runs again.`}
                icon={<Icon.x size={14} />}
                onConfirm={() => stop(p)}
              />
            </span>
          </div>
        ))}
        {!g.binaries.length ? (
          <div className="t-banner t-banner--warn">
            <span>
              No gNB build with rfsim here. Build one with <span className="t-mono">-DENABLE_RFSIM=ON</span> (<Link href="/deploy?view=ran">Deploy → RAN stacks</Link> → rfsim-multi-ue → Build).
            </span>
          </div>
        ) : (
          <div className="t-ran-form t-ran-form--wide">
            <Field label="gNB build (rfsim on)">
              <select className="t-input t-mono" value={b} onChange={(e) => setBin(e.target.value)}>
                {g.binaries.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
            <Field label="Config">
              <select className="t-input t-mono" value={c} onChange={(e) => setCfg(e.target.value)}>
                {g.configs.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
            <div className="t-ran-form__go">
              {g.running.length ? (
                // a second rfsim gNB on this host needs its own rfsim and remote-control ports, or it exits at once
                <ConfirmAction
                  label={busy ? "Starting…" : "Start another gNB"}
                  icon={<Icon.play size={16} />}
                  className="t-btn t-btn--primary"
                  disabled={busy || !b || !c || !admin}
                  title={why || undefined}
                  danger={false}
                  question={`Start another gNB beside ${g.running.map((p) => `#${p.id}`).join(", ")}?`}
                  detail={`${g.running.map((p) => `gNB #${p.id} (${p.config})`).join(", ")} already ${g.running.length === 1 ? "runs" : "run"} here${
                    st.rfsim_listening ? `, listening for the UEs on rfsim :${st.settings.port}` : ""
                  }. A second rfsim gNB exits at once unless its config sets its own rfsim and remote-control ports, and the RAN backend then holds a critical alarm on it.`}
                  yes="Yes, start another"
                  onConfirm={start}
                />
              ) : (
                <button type="button" className="t-btn t-btn--primary" disabled={busy || !b || !c || !admin} title={why || undefined} onClick={start}>
                  <Icon.play size={16} />
                  {busy ? "Starting…" : "Start gNB"}
                </button>
              )}
            </div>
            {g.stale[b] && (
              <div className="t-banner t-banner--warn t-ran-form__full" role="status">
                <span>
                  <span className="t-mono">{b}</span> is older than the source changes from {agoS(g.stale[b], now)}; rebuild it (
                  <span className="t-mono">cmake --build {b.split("/apps/")[0]} --target gnb</span>) or it may not match this tree.
                </span>
              </div>
            )}
          </div>
        )}
        {err && (
          <div className="t-banner t-banner--down" role="alert">
            {err}
          </div>
        )}
        {died && (
          <div className="t-banner t-banner--down" role="alert">
            <span>
              {`gNB #${died.id} exited while starting${died.exit_code != null ? `, code ${died.exit_code}` : ""}. Its console says why: `}
              <Link href="/deploy?view=ran">Deploy, RAN tab</Link>, Components.
            </span>
          </div>
        )}
        <p className="t-ran-hint">Runs like any RAN process (own tmux session, logs, alarms). Start it before the UEs; the 5G core must be up.</p>
      </div>
    </Card>
  );
}

const TREE_OF = (bin: string) => bin.replace(/\/cmake_targets\/ran_build\/build\/nr-uesoftmodem$/, "");

function UePath({ st, admin, why }: { st: SimState; admin: boolean; why: string }) {
  const refresh = useRanRefresh();
  const [tree, setTree] = useState<string | null>(null);
  const [bin, setBin] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const t = tree ?? st.settings.oai_dir, b = bin ?? st.settings.ue_bin;
  const save = () =>
    call("/settings", "PUT", { oai_dir: t.trim(), ue_bin: b.trim() })
      .then(() => {
        setTree(null);
        setBin(null);
        setMsg({ ok: true, text: "Saved; UEs started from now on use it" });
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }))
      .finally(refresh);
  return (
    <Card>
      <CardHead title="OAI UE" actions={<Pill tone={st.binary_ok ? "ok" : "danger"}>{st.binary_ok ? "Found" : "Missing"}</Pill>} />
      <div className="t-card__body t-ran-cardstack">
        <div className="t-ran-form t-ran-form--wide">
          <Field label="Found on this host">
            <select
              className="t-input t-mono"
              value=""
              onChange={(e) => {
                setBin(e.target.value);
                setTree(TREE_OF(e.target.value));
              }}
            >
              <option value="" disabled>
                {st.candidates.length ? `${st.candidates.length} nr-uesoftmodem build${st.candidates.length === 1 ? "" : "s"}…` : "None found under ~"}
              </option>
              {st.candidates.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label="OAI tree (multi-ue.sh, UE capabilities)">
            <input className="t-input t-mono" value={t} onChange={(e) => setTree(e.target.value)} placeholder="/path/to/OAI-RAN" />
          </Field>
          <Field label="nr-uesoftmodem (empty = the tree's build)">
            <input className="t-input t-mono" value={b} onChange={(e) => setBin(e.target.value)} placeholder={`${t}/cmake_targets/ran_build/build/nr-uesoftmodem`} />
          </Field>
          <div className="t-ran-form__go">
            <button type="button" className="t-btn t-btn--primary" disabled={(tree === null && bin === null) || !t.trim() || !admin} title={why || undefined} onClick={save}>
              Save
            </button>
          </div>
        </div>
        <div className="t-mono t-ran-using">using {st.binary}</div>
        {msg && (
          <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--down"}`} role={msg.ok ? "status" : "alert"}>
            {msg.text}
          </div>
        )}
      </div>
    </Card>
  );
}

function SettingsCard({ s, admin, why }: { s: Settings; admin: boolean; why: string }) {
  const refresh = useRanRefresh();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<Partial<Record<keyof Settings, string | number>>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const v = { ...s, ...f } as Settings;
  const keys = Object.keys(SETTING_LABEL) as (keyof typeof SETTING_LABEL)[];
  const bad = keys.filter((k) => k in f && !SETTING_RULES[k].rx.test(String(f[k]).trim()));
  const dirty = (Object.keys(f) as (keyof Settings)[]).some((k) => String(f[k]).trim() !== String(s[k]));
  const save = () =>
    call("/settings", "PUT", Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "string" ? x.trim() : x])))
      .then(() => {
        setF({});
        setMsg({ ok: true, text: "Saved; applies to UEs started from now on" });
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }))
      .finally(refresh);
  const bwOf = (x: Settings) => Object.entries(BW).find(([, b]) => b.prb === Number(x.prb) && b.ssb === Number(x.ssb))?.[0] ?? "custom";
  // the select shows the edit, the summary what is saved
  const bw = bwOf(v);
  return (
    <Card>
      <CardHead
        title="Simulator settings"
        actions={
          <button type="button" className="t-btn t-btn--sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Edit"}
          </button>
        }
      />
      <div className="t-card__body t-ran-cardstack">
        <p className="t-ran-summary">
          {bwOf(s)} · band n{s.band} · {(Number(s.freq) / 1e6).toFixed(2)} MHz · rfsim :{s.port} · ping target {s.dn} · {s.stagger_s} s between launches
        </p>
        {open && (
          <div className="t-ran-form">
            <Field label="Cell bandwidth">
              <select className="t-input" value={bw} onChange={(e) => setF({ ...f, ...BW[e.target.value as keyof typeof BW] })}>
                {Object.keys(BW).map((k) => (
                  <option key={k}>{k}</option>
                ))}
                {bw === "custom" && <option>custom</option>}
              </select>
            </Field>
            {keys.map((k) => (
              <Field key={k} label={SETTING_LABEL[k]} hint={bad.includes(k) ? invalid(SETTING_RULES[k].hint) : undefined}>
                <input className="t-input t-mono" value={String(v[k])} aria-invalid={bad.includes(k) || undefined} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              </Field>
            ))}
            <div className="t-ran-form__go">
              <button type="button" className="t-btn t-btn--primary" disabled={!dirty || bad.length > 0 || !admin} title={!admin ? why : bad.length ? "Fix the marked fields first" : !dirty ? "Nothing changed" : undefined} onClick={save}>
                Save
              </button>
            </div>
          </div>
        )}
        {msg && (
          <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--down"}`} role={msg.ok ? "status" : "alert"}>
            {msg.text}
          </div>
        )}
      </div>
    </Card>
  );
}

function UeLog({ ue }: { ue: SimUe }) {
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 400);
  const [follow, setFollow] = useState(true);
  const log = useRanPoll<{ text: string }>(`/api/uesim/ues/${ue.id}/log?lines=500&q=${encodeURIComponent(q)}`, 2000);
  const out = log.data?.text;
  const { ref: box, onScroll } = useStickToBottom<HTMLPreElement>(follow, out);
  return (
    <div className="t-ran-cardstack">
      <div className="t-ran-filters__row">
        <Field label="Filter lines">
          <input className="t-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="NAS, RRC, error…" />
        </Field>
        <Check checked={follow} onChange={setFollow}>
          Follow
        </Check>
      </div>
      <div className="t-term t-ran-log">
        <div className="t-term__head">
          <span className="t-ran-path">{ue.log}</span>
          <span className="t-term__state">{isOn(ue) ? "running" : stateText(ue)}</span>
        </div>
        <pre ref={box} onScroll={onScroll} className="t-term__body" tabIndex={0} role="region" aria-label={`ue${ue.id} console`}>
          {log.isError && !out
            ? `Could not read the log: ${log.error?.message}`
            : out || (log.isPending ? "Reading…" : q ? `No line contains “${q}”.` : "No output yet.")}
        </pre>
      </div>
    </div>
  );
}

export function RanUeSim() {
  const q = useRanPoll<SimState>("/api/uesim", 2000);
  const s = q.data;
  const refresh = useRanRefresh();
  const now = useNow();
  const [sel, setSel] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [ping, setPing] = useState<{ id: number; ok: boolean; text: string } | null>(null);
  const [startNew, setStartNew] = useState(true);
  const [count, setCount] = useState("1");
  // a page-wide action under way ("Deploy 10", "start", "stop", "provision", "restart"), and one UE's ("3:stop")
  const [busy, setBusy] = useState("");
  const [rowBusy, setRowBusy] = useState("");
  const { admin, why } = useRanAdmin();
  // the NMS core's SIMs (the Subscribers page's list and cache), read while the core rejects a UE: what fixes a reject
  // depends on whether its IMSI is there at all, or there in no device group (no session)
  const token = useAuth().user?.authToken ?? "";
  const simsQ = useQuery<SubscriberRow[], Error>({
    queryKey: [queryKeys.subscribers, "rows", token],
    queryFn: () => getSubscriberRows(token),
    enabled: !!token && !!s?.ues.some((u) => u.reject),
  });
  const cur = s?.ues.find((u) => u.id === sel) ?? s?.ues[0];
  const stagger = s?.settings.stagger_s;

  const act = (id: number, what: string, path: string, method = "POST") => {
    setErr("");
    setRowBusy(`${id}:${what}`);
    return call(path, method)
      .catch((e: Error) => setErr(`ue${id}: ${e.message}`))
      .finally(() => {
        setRowBusy("");
        refresh();
      });
  };
  const doPing = (u: SimUe) => {
    setErr("");
    setRowBusy(`${u.id}:ping`);
    call<{ ok: boolean; text: string }>(`/ues/${u.id}/ping`)
      .then((r) => setPing({ id: u.id, ...r }))
      .catch((e: Error) => setErr(`ue${u.id}: ${e.message}`))
      .finally(() => setRowBusy(""));
  };
  const bulk = async <T,>(key: string, path: string, done: (r: T) => string) => {
    setErr("");
    setBusy(key);
    try {
      setToast(done(await call<T>(path)));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy("");
    refresh();
  };
  // what the backend answers: /fleet {ues, started}; /all/start {count started}; /all/stop {count of UEs}
  const fleet = (n: number) =>
    bulk<{ ues: number; started: number }>(`Deploy ${n}`, `/fleet/${n}`, (r) =>
      r.started ? `${plural(r.ues, "UE")}; ${r.started} started ${stagger} s apart` : `${plural(r.ues, "UE")}; every one was already running`,
    );
  const startAll = () => bulk<{ count: number }>("start", "/all/start", (r) => (r.count ? `${plural(r.count, "UE")} started ${stagger} s apart` : "Every UE was already running"));
  const stopAll = () => bulk<{ count: number }>("stop", "/all/stop", (r) => `Stop sent to every UE (${r.count})`);
  const provision = async () => {
    setErr("");
    setBusy("provision");
    try {
      const r = await call<{ added: string[] }>("/provision");
      setToast(
        r.added.length
          ? `Added ${plural(r.added.length, "subscriber")} to the OAI core: ${r.added[0]}…${r.added[r.added.length - 1]}. Restart the rejected UEs.`
          : "The OAI core already knows every UE",
      );
    } catch (e) {
      setErr(`Not added: ${(e as Error).message}`);
    }
    setBusy("");
    refresh();
  };
  const restartAll = async (ids: number[]) => {
    setErr("");
    setBusy("restart");
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await call(`/ues/${id}/restart`);
      } catch (e) {
        failed.push(`ue${id}: ${(e as Error).message}`);
      }
    }
    if (failed.length) setErr(`Not restarted: ${failed.join("; ")}`);
    else setToast(`Restart sent to ${ids.map((id) => `ue${id}`).join(", ")}`);
    setBusy("");
    refresh();
  };

  const head = (
    <PageHead
      title="UE simulator"
      sub={SUB}
      actions={
        s && (
          <div className="t-ran-actions">
            {[10, 20, 30].map((n) => {
              const extra = s.ues.filter((u) => u.id > n).length;
              const label = busy === `Deploy ${n}` ? "Starting…" : `Run ${n} UEs`;
              const title = `UEs 1-${n}, added if missing, then started ${s.settings.stagger_s} s apart`;
              return extra ? (
                <ConfirmAction
                  key={n}
                  label={label}
                  className="t-btn"
                  title={admin ? title : why}
                  disabled={!!busy || !admin}
                  question={`Run ${n} UEs?`}
                  yes={`Yes, run ${n}`}
                  detail={`This stops and removes ue${n + 1} and up (${plural(extra, "UE")}).`}
                  onConfirm={() => fleet(n)}
                />
              ) : (
                <button key={n} type="button" className="t-btn" disabled={!!busy || !admin} title={admin ? title : why} onClick={() => fleet(n)}>
                  {label}
                </button>
              );
            })}
            <button type="button" className="t-btn t-btn--primary" disabled={!!busy || !s.ues.length || !admin} title={why || undefined} onClick={startAll}>
              <Icon.play size={16} />
              {busy === "start" ? "Starting…" : "Start all"}
            </button>
            <ConfirmAction
              label={busy === "stop" ? "Stopping…" : "Stop all"}
              icon={<Icon.x size={14} />}
              className="t-btn"
              disabled={!!busy || !s.ues.some(isOn) || !admin}
              title={why || undefined}
              question="Stop every UE?"
              detail={`${s.ues.filter(isOn).length === 1 ? "The running UE detaches" : `The ${s.ues.filter(isOn).length} running UEs detach`}. They stay listed, and Start all starts them again.`}
              yes="Yes, stop them"
              onConfirm={stopAll}
            />
          </div>
        )
      }
    />
  );
  if (!s)
    return (
      <>
        {head}
        {q.isError ? <RanProblem error={q.error} what="simulated UEs" /> : <Card><Empty icon="phones" title="Reading the UE simulator…" /></Card>}
      </>
    );

  const rejected = s.ues.filter((u) => u.reject);
  const reasons = Array.from(new Set(rejected.map((u) => u.reject as string)));
  // once the NMS core's list is read: the rejected IMSIs it lacks, those it has in no device group, those it has in one
  const rowOf = (u: SimUe) => simsQ.data?.find((r) => r.rawImsi === u.imsi);
  const known = !!simsQ.data;
  const missing = rejected.filter((u) => !known || !rowOf(u)).map((u) => u.imsi);
  const noGroup = known ? rejected.filter((u) => !!rowOf(u) && !rowOf(u)?.deviceGroupName).map((u) => u.imsi) : [];
  const grouped = known ? rejected.filter((u) => !!rowOf(u)?.deviceGroupName).map((u) => u.imsi) : [];
  const itThem = (xs: string[]) => (xs.length === 1 ? "it" : "them");
  const radioOn = cur && cur.rnti != null && cur.state !== "stopped" && cur.state !== "exited" && cur.state !== "rejected";
  const room = MAX_UES - s.ues.length;
  const nAdd = Number(count);
  const countOk = Number.isInteger(nAdd) && nAdd >= 1 && nAdd <= room;
  const countHint = room > 0 ? `1 to ${room}` : `${MAX_UES} UEs is the most: remove some first`;
  const provisionBtn = (cls: string) => (
    <button
      type="button"
      className={cls}
      disabled={!!busy || !admin}
      onClick={provision}
      title={
        admin
          ? "Inserts the UEs the OAI CN5G tutorial database (the mysql container on the RAN server) lacks. A core this NMS manages keeps its subscribers on Subscribers."
          : why
      }
    >
      {busy === "provision" ? "Adding…" : "Add missing subscribers to the OAI core"}
    </button>
  );
  return (
    <>
      {head}
      <SimConsole s={s} failing={q.isError} at={q.dataUpdatedAt} />
      <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
      <div className="t-stack">
        {!admin && <p className="t-ran-hint">{`${why} You can watch the UEs and read their logs here.`}</p>}
        {!s.rfsim_listening && (
          <div className="t-banner t-banner--warn">
            <span>Nothing listens on rfsim :{s.settings.port}: start an rfsim gNB below before the UEs.</span>
          </div>
        )}
        {!s.binary_ok && (
          <div className="t-banner t-banner--down">
            <span>nr-uesoftmodem is missing: set the OAI UE path below.</span>
          </div>
        )}
        {err && (
          <div className="t-banner t-banner--down t-ran-err" role="alert">
            <span>{err}</span>
            <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setErr("")}>
              Dismiss
            </button>
          </div>
        )}
        {rejected.length > 0 && (
          <div className="t-banner t-banner--down t-ran-reject">
            <div className="t-ran-reject__body">
              <p>
                <b>
                  The core{s.amf ? ` at ${s.amf}` : ""} rejected {plural(rejected.length, "UE")} ({reasons.join(", ")}).
                </b>{" "}
                {reasons.includes("Illegal_UE") ? "Illegal_UE usually means the core has no subscriber for that IMSI. " : ""}A rejected UE stays rejected until it
                restarts: restart it once its subscriber is added.
              </p>
              <ul className="t-ran-reject__ways">
                {missing.length > 0 && (
                  <li>
                    If this NMS manages that core, add {missing.length === 1 ? "this IMSI" : "these IMSIs"} on <Link href="/subscribers">Subscribers</Link>
                    {known ? ` (${missing.length === 1 ? "it is" : "they are"} not there)` : ""}:{" "}
                    <span className="t-mono">{missing.join(", ")}</span>{" "}
                    <button type="button" className="t-btn t-btn--sm" onClick={() => setToast(copyText(missing.join("\n")) ? `${missing.length === 1 ? "IMSI" : "IMSIs"} copied` : "Could not copy: select them by hand")}>
                      <Icon.copy size={14} />
                      Copy
                    </button>
                  </li>
                )}
                {noGroup.length > 0 && (
                  <li>
                    <span className="t-mono">{noGroup.join(", ")}</span>
                    {` ${noGroup.length === 1 ? "is" : "are"} on `}
                    <Link href={noGroup.length === 1 ? `/subscribers?q=${noGroup[0]}` : "/subscribers"}>Subscribers</Link>
                    {` in no device group, so the core gives ${itThem(noGroup)} no session: put ${itThem(noGroup)} in a device group there (Move), then restart the ${noGroup.length === 1 ? "UE" : "UEs"}. Adding ${itThem(noGroup)} again is refused, as ${noGroup.length === 1 ? "it exists" : "they exist"}.`}
                  </li>
                )}
                {grouped.length > 0 && (
                  <li>
                    <span className="t-mono">{grouped.join(", ")}</span>
                    {` ${grouped.length === 1 ? "is" : "are"} on Subscribers in a device group: if ${grouped.length === 1 ? "it was" : "they were"} added after the UE started, restarting the ${grouped.length === 1 ? "UE" : "UEs"} is enough.`}
                  </li>
                )}
                <li>If it is an OAI CN5G core with its tutorial database on the RAN server, the RAN backend can add them: {provisionBtn("t-btn t-btn--sm")}</li>
              </ul>
            </div>
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!!busy || !admin} title={why || undefined} onClick={() => restartAll(rejected.map((u) => u.id))}>
              {busy === "restart" ? "Restarting…" : `Restart the rejected ${rejected.length === 1 ? "UE" : "UEs"}`}
            </button>
          </div>
        )}

        <RfsimGnb st={s} now={now} onToast={setToast} admin={admin} why={why} />

        <Card>
          <CardHead title="Connections" meta="solid: attached, or seen working · dashed: attaching, down or not known · select a UE" />
          <div className="t-card__body">
            <Diagram s={s} sel={cur?.id ?? null} onSel={setSel} />
          </div>
        </Card>

        <div className="t-ran-pair">
          <UePath st={s} admin={admin} why={why} />
          <SettingsCard s={s.settings} admin={admin} why={why} />
        </div>

        <Card>
          <CardHead title="Add UEs" meta={`${s.ues.length} of ${MAX_UES}`} />
          <div className="t-card__body t-ran-cardstack">
            <UeForm
              adding
              init={{}}
              label="Add"
              blocked={!admin ? why : countOk ? undefined : `How many: ${countHint}`}
              submit={async (f) => {
                const r = await call<{ added: number[] }>("/ues", "POST", { ...f, count: nAdd, start: startNew });
                setSel(r.added[0] ?? null);
                const names = r.added.length > 3 ? `ue${r.added[0]}…ue${r.added[r.added.length - 1]}` : r.added.map((n) => `ue${n}`).join(", ");
                setToast(`Added ${names}${startNew ? `, starting ${stagger} s apart` : ""}`);
                refresh();
              }}
              extra={
                <>
                  <Field label="How many" hint={countOk ? undefined : invalid(countHint)}>
                    <input
                      className="t-input"
                      type="number"
                      min={1}
                      max={Math.max(1, room)}
                      value={count}
                      aria-invalid={!countOk || undefined}
                      onChange={(e) => setCount(e.target.value)}
                    />
                  </Field>
                  <div className="t-ran-form__go">
                    <Check checked={startNew} onChange={setStartNew}>
                      Start them
                    </Check>
                  </div>
                </>
              }
            />
            <div className="t-ran-addnote">
              <p className="t-ran-hint">Empty fields take the RAN backend&apos;s defaults; IMSIs count up from the last one used. The core must know each subscriber.</p>
              {provisionBtn("t-btn t-btn--sm")}
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="UEs" meta={`${s.ues.length}`} />
          {!s.ues.length ? (
            <Empty icon="phones" title="No UEs yet">
              Add UEs above, or run 10 at once.
            </Empty>
          ) : (
            <Scroll>
              <table className="t-table t-ran-ues">
                <thead>
                  <tr>
                    <th>UE</th>
                    <th>
                      <Term t="IMSI" />
                    </th>
                    <th>State</th>
                    <th>
                      <Term t="RNTI" />
                    </th>
                    <th>IP</th>
                    <th>
                      <Term t="CQI" />
                    </th>
                    <th>DL Mbit/s</th>
                    <th>UL Mbit/s</th>
                    <th>
                      <Term t="BLER">DL BLER</Term>
                    </th>
                    <th>
                      <span className="u-off-screen">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {s.ues.map((u) => {
                    const on = isOn(u);
                    const locked = rowBusy.startsWith(`${u.id}:`);
                    const doing = (what: string) => rowBusy === `${u.id}:${what}`;
                    return (
                      <tr key={u.id} className={cur?.id === u.id ? "is-selected" : undefined} onClick={() => setSel(u.id)}>
                        <td>
                          <button type="button" className="t-ran-rowbtn t-ran-ues__name" aria-pressed={cur?.id === u.id} onClick={() => setSel(u.id)}>
                            ue{u.id}
                          </button>
                        </td>
                        <td className="t-mono">{u.imsi}</td>
                        <td>
                          <Pill tone={PHASE_TONE[phaseOf(u)]}>{stateText(u)}</Pill>
                        </td>
                        <td className="t-mono">{u.rnti != null ? hex(u.rnti) : "—"}</td>
                        <td className="t-mono">{u.ip ?? "—"}</td>
                        <td className="t-num">{cqiOf(u.metrics?.cqi) ?? "—"}</td>
                        <td className="t-num">{mbps(u.metrics?.dl_brate)}</td>
                        <td className="t-num">{mbps(u.metrics?.ul_brate)}</td>
                        <td className="t-num">{pct(u.metrics?.dl_bler)}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <span className="t-ran-rowacts">
                            {on ? (
                              <>
                                <button type="button" className="t-btn t-btn--sm" disabled={locked || !admin} title={why || undefined} onClick={() => act(u.id, "stop", `/ues/${u.id}/stop`)}>
                                  {doing("stop") ? "Stopping…" : "Stop"}
                                </button>
                                <button type="button" className="t-btn t-btn--sm" disabled={locked || !admin} title={why || undefined} onClick={() => act(u.id, "restart", `/ues/${u.id}/restart`)}>
                                  {doing("restart") ? "Restarting…" : "Restart"}
                                </button>
                                {u.ip && (
                                  <button type="button" className="t-btn t-btn--sm" disabled={locked} onClick={() => doPing(u)}>
                                    {doing("ping") ? "Pinging…" : "Ping"}
                                  </button>
                                )}
                              </>
                            ) : (
                              <button type="button" className="t-btn t-btn--sm" disabled={locked || !admin} title={why || undefined} onClick={() => act(u.id, "start", `/ues/${u.id}/start`)}>
                                {doing("start") ? "Starting…" : "Start"}
                              </button>
                            )}
                            <ConfirmAction
                              label="Remove"
                              className="t-btn t-btn--sm t-btn--danger"
                              disabled={locked || !admin}
                              title={why || undefined}
                              question={`Remove ue${u.id} and its network namespace?`}
                              detail={`${isOn(u) ? `ue${u.id} detaches now. ` : ""}Its settings and its namespace go; its subscriber on the core stays.`}
                              yes={`Yes, remove ue${u.id}`}
                              onConfirm={() => act(u.id, "remove", `/ues/${u.id}`, "DELETE")}
                            />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Scroll>
          )}
          {ping && (
            <div className="t-card__body">
              <div className="t-term">
                <div className="t-term__head">
                  <span>
                    ue{ping.id} → {s.settings.dn}
                  </span>
                  <span className={ping.ok ? "t-ran-ok" : "t-ran-bad"}>{ping.ok ? "reachable" : "no reply"}</span>
                </div>
                <pre className="t-term__body">{ping.text}</pre>
              </div>
            </div>
          )}
        </Card>

        {cur && (
          <Card>
            <CardHead title={`ue${cur.id} · configure and log`} meta={cur.imsi} actions={<CopyCmd text={cur.attach} onCopied={setToast} />} />
            <div className="t-card__body t-ran-cardstack">
              {radioOn && (
                <div className="t-ran-net">
                  <UeDashboard rnti={cur.rnti as number} title={`ue${cur.id} · ${cur.imsi}`} />
                </div>
              )}
              <UeForm
                init={cur}
                label={isOn(cur) ? "Save & restart" : "Save"}
                blocked={admin ? undefined : why}
                keys={admin}
                submit={async (f) => {
                  await call(`/ues/${cur.id}`, "PUT", f);
                  if (isOn(cur)) {
                    try {
                      await call(`/ues/${cur.id}/restart`);
                    } catch (e) {
                      // the change is saved: say so, so it is not sent again
                      refresh();
                      throw new Error(`Saved, but ue${cur.id} did not restart: ${(e as Error).message}`);
                    }
                  }
                  setToast(isOn(cur) ? `ue${cur.id} saved and restarting` : `ue${cur.id} saved`);
                  refresh();
                }}
              />
              <UeLog key={cur.id} ue={cur} />
            </div>
          </Card>
        )}
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
