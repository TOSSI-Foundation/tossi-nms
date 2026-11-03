"use client";

import { useState, type ChangeEvent, type ReactNode } from "react";
import { Card, CardHead, Empty, Field, Kv, PageHead, Pill, useNow, type Tone } from "@/components/tossi/ui";
import { ConCells, ConMeters, Console, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { PROC_TONE } from "@/components/tossi/ran/charts";
import { agoS, mbps, ranApi, useRanPoll, useRanRefresh, type Alarm, type Proc, type Server } from "@/utils/ran/api";
import { ErrLine, useRanAdmin } from "./RanTab";
import { ConfirmAction } from "../Confirm";
import { alarmsOn, alarmTone, alarmWords, lastKnown, replacementOf } from "../net/common";

// The RAN tab of Servers: the machines running TOSSI RAN as its backend sees them. Its own host plus the servers added
// here (SSH, key authentication only), probed every 30 s for CPU, load, memory, IPs, GPUs and running RAN processes, and
// a map of each server's processes and cells with the AMF (N2) and the O-RUs / radios (fronthaul) from their configs.

const SUB = "RAN servers and their links.";

type ServersState = {
  servers: Server[];
  procs: Proc[];
  links: { endpoint: string; up: boolean }[];
  cells: { endpoint: string; pci: number; stale: boolean; dl_bps: number; ul_bps: number; ues: number }[];
};

const W = 320, GAP = 70, TOP = 30, ROW = 40, HEAD = 92;

type Item = { key: string; label: string; sub: string; state?: Proc["state"]; proc?: Proc; /** the running process that took over from this failed one */ replaced?: string };

/** What runs on a server: NMS-managed / bare-metal processes on the RAN host, probed RAN processes elsewhere. */
function itemsOf(s: Server, st: ServersState, alarms?: Alarm[]): Item[] {
  if (s.local) {
    return st.procs.map((p) => {
      // the live cells of its endpoint are this process's only while it runs: a crashed one that used the same endpoint shows its configured cells
      const cells = p.state === "running" ? st.cells.filter((c) => c.endpoint === p.endpoint) : [];
      const sub = cells.length
        ? cells.map((c) => `PCI ${c.pci} · ${c.ues} ${c.ues === 1 ? "UE" : "UEs"} · ${mbps(c.dl_bps)}/${mbps(c.ul_bps)} Mbit/s`).join("  ")
        : (p.peers?.cells ?? []).map((c) => `PCI ${c.pci} n${c.band} ${c.bw_mhz} MHz`).join("  ") || p.config;
      return { key: p.id, label: `${p.binary.split("/").pop()} #${p.id}${p.external ? " (bare metal)" : ""}`, sub, state: p.state, proc: p, replaced: p.state === "failed" ? replacementOf(p, st.procs, alarms)?.id : undefined };
    });
  }
  const remote: Item[] = (s.probe?.ran ?? []).map((cmd, i) => {
    const bin = cmd.split(" ")[0].split("/").pop() ?? cmd;
    const cfg = cmd.match(/-c\s+(\S+)/)?.[1]?.split("/").pop() ?? "";
    return { key: `${s.id}-${i}`, label: bin, sub: cfg, state: "running" as const };
  });
  for (const ep of s.endpoints) {
    for (const c of st.cells.filter((x) => x.endpoint === ep))
      remote.push({
        key: `${ep}-${c.pci}`,
        label: `cell PCI ${c.pci}`,
        sub: `${c.ues} ${c.ues === 1 ? "UE" : "UEs"} · ${mbps(c.dl_bps)}/${mbps(c.ul_bps)} Mbit/s`,
        state: c.stale ? "stopped" : "running",
      });
  }
  return remote;
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function NetworkMap({ st, alarms }: { st: ServersState; alarms?: Alarm[] }) {
  const boxes = st.servers.map((s, i) => {
    const items = itemsOf(s, st, alarms);
    return { s, items, x: 30 + i * (W + GAP), y: TOP, h: HEAD + Math.max(1, items.length) * ROW + 16 };
  });
  const allIps = new Map<string, number>();
  boxes.forEach((b, i) => (b.s.probe?.ips ?? []).forEach((ip) => allIps.set(ip, i)));

  // peers from each process's config: the AMF (N2) and the O-RUs / SDRs (fronthaul). A line is solid while its process
  // runs: the RAN backend does not report whether N2 or the fronthaul itself is up, so the map does not claim it is
  const amfs = Array.from(new Set(st.procs.map((p) => p.peers?.amf).filter((a): a is string => !!a)));
  const right = boxes.length ? boxes[boxes.length - 1].x + W + 110 : 400;
  const amfNodes = amfs.map((a, i) => ({ id: a, x: right, y: TOP + 20 + i * 110, host: allIps.get(a.split(":")[0]) }));
  const ruNodes: { id: string; label: string; sub: string; x: number; y: number }[] = [];
  const edges: { x1: number; y1: number; x2: number; y2: number; label: string; up?: boolean }[] = [];

  boxes.forEach((b) => {
    b.items.forEach((it, j) => {
      const py = b.y + HEAD + j * ROW + 14;
      const p = it.proc;
      if (!p?.peers) return;
      const peers = p.peers;
      if (peers.amf) {
        const n = amfNodes.find((a) => a.id === peers.amf);
        if (n) edges.push({ x1: b.x + W - 14, y1: py, x2: n.x, y2: n.y + 30, label: "N2 / NGAP", up: p.state === "running" });
      }
      const fh = [
        ...peers.rus.map((m) => ({ label: "O-RU", sub: m, link: "Open FH 7.2" })),
        ...(peers.sdr ? [{ label: "Radio", sub: peers.sdr, link: "IQ" }] : []),
      ];
      fh.forEach((r, k) => {
        const node = { id: `${p.id}-${k}`, label: r.label, sub: r.sub, x: b.x + 20 + k * 150, y: b.y + b.h + 70 };
        ruNodes.push(node);
        edges.push({ x1: b.x + 40 + k * 150, y1: b.y + b.h, x2: node.x + 60, y2: node.y, label: r.link, up: p.state === "running" });
      });
    });
  });

  const width = Math.max(right + 230, ...boxes.map((b) => b.x + W + 30));
  const height = Math.max(...boxes.map((b) => b.y + b.h), ...amfNodes.map((a) => a.y + 80), ...ruNodes.map((r) => r.y + 70), 220) + 20;

  return (
    <div className="t-ran-map">
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="Map of the RAN servers, their processes and cells, the core and the radio units">
        <defs>
          <marker id="t-ran-map-dot" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6">
            <circle cx="5" cy="5" r="4" className="t-ran-map__end" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const mx = (e.x1 + e.x2) / 2;
          return (
            <g key={i}>
              <path
                d={Math.abs(e.y1 - e.y2) < 4 || e.x2 > e.x1 + 40 ? `M${e.x1},${e.y1} C${mx},${e.y1} ${mx},${e.y2} ${e.x2},${e.y2}` : `M${e.x1},${e.y1} L${e.x2},${e.y2}`}
                className={`t-ran-map__edge${e.up ? " is-up" : ""}`}
                markerEnd="url(#t-ran-map-dot)"
              />
              <text x={mx} y={(e.y1 + e.y2) / 2 - 6} textAnchor="middle" className="t-ran-map__edge-label">
                {e.label}
                {e.up ? "" : " · process not running"}
              </text>
            </g>
          );
        })}

        {boxes.map(({ s, items, x, y, h }) => {
          const pr = s.probe;
          const memPct = pr?.mem_total_mb && pr.mem_avail_mb != null ? 1 - pr.mem_avail_mb / pr.mem_total_mb : null;
          const state = pr?.ok ? "up" : pr ? "unreachable" : "probing";
          return (
            <g key={s.id}>
              <title>{`${s.name} (${s.local ? "the RAN backend's host" : `${s.user}@${s.host}`}): ${state}`}</title>
              <rect x={x} y={y} width={W} height={h} rx={10} className={`t-ran-map__box${s.local ? " is-local" : ""}`} />
              <path d={`M${x},${y + 56} V${y + 10} a10,10 0 0 1 10,-10 H${x + W - 10} a10,10 0 0 1 10,10 V${y + 56} Z`} className="t-ran-map__head" />
              <text x={x + 16} y={y + 25} className="t-ran-map__name">
                {short(s.name, 26)}
              </text>
              <text x={x + 16} y={y + 44} className="t-ran-map__where">
                {short(s.local ? "the RAN backend's host" : `${s.user}@${s.host}${s.role ? ` · ${s.role}` : ""}`, 46)}
              </text>
              <text x={x + W - 16} y={y + 25} textAnchor="end" className={`t-ran-map__state is-${pr?.ok ? "ok" : pr ? "bad" : "idle"}`}>
                {pr?.ok ? "✓ up" : pr ? "✕ unreachable" : "probing"}
              </text>
              <text x={x + 16} y={y + 76} className="t-ran-map__probe">
                {pr?.ok
                  ? `${pr.cpus ?? "—"} cpu · load ${pr.load?.split(" ")[0] ?? "—"} · mem ${memPct != null ? Math.round(memPct * 100) : "—"} %${pr.gpus?.length ? ` · ${pr.gpus.length} GPU` : ""}`
                  : pr
                    ? short(`unreachable: ${pr.error ?? ""}`, 50)
                    : "probing…"}
              </text>
              {items.length === 0 && (
                <text x={x + 16} y={y + HEAD + 22} className="t-ran-map__none">
                  No RAN process running
                </text>
              )}
              {items.map((it, j) => {
                // a failure a running process took over from is history (no alarm), as on the RAN overview
                const tn = it.replaced ? "idle" : PROC_TONE[it.state ?? "stopped"] ?? "idle";
                const iy = y + HEAD + j * ROW;
                return (
                  <g key={it.key}>
                    <rect x={x + 12} y={iy} width={W - 24} height={ROW - 6} rx={6} className={`t-ran-map__item is-${tn}`} />
                    <text x={x + 24} y={iy + 14} className="t-ran-map__item-label">
                      {short(it.label, 28)}
                    </text>
                    <text x={x + W - 22} y={iy + 14} textAnchor="end" className="t-ran-map__item-state">
                      {it.replaced ? `replaced by #${it.replaced}` : it.state ?? "stopped"}
                    </text>
                    <text x={x + 24} y={iy + 28} className="t-ran-map__item-sub">
                      {short(it.sub, 46)}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}

        {amfNodes.map((a) => (
          <g key={a.id}>
            <title>{`5G Core · AMF ${a.id}${a.host != null ? ` on ${boxes[a.host].s.name}` : ""}`}</title>
            <rect x={a.x} y={a.y} width={200} height={60} rx={10} className="t-ran-map__peer is-core" />
            <text x={a.x + 14} y={a.y + 25} className="t-ran-map__peer-name">
              5G Core · AMF
            </text>
            <text x={a.x + 14} y={a.y + 44} className="t-ran-map__peer-sub">
              {short(`${a.id}${a.host != null ? ` (on ${boxes[a.host].s.name})` : ""}`, 27)}
            </text>
          </g>
        ))}
        {ruNodes.map((r) => (
          <g key={r.id}>
            <rect x={r.x} y={r.y} width={140} height={56} rx={10} className="t-ran-map__peer is-radio" />
            <text x={r.x + 12} y={r.y + 23} className="t-ran-map__peer-name">
              {r.label}
            </text>
            <text x={r.x + 12} y={r.y + 41} className="t-ran-map__peer-sub">
              {short(r.sub, 18)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

const NO_SERVER = { name: "", host: "", user: "", port: "22", role: "", endpoints: "" };
// as the RAN backend checks them (backend/app/servers.py)
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.\-:]{0,252}$/;
const USER_RE = /^[a-z_][a-z0-9_.-]{0,31}$/;
const ENDPOINT_RE = /^[A-Za-z0-9.\-]+:\d{1,5}$/;
const listOf = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function AddServer({ onAdded, admin, why }: { onAdded: () => void; admin: boolean; why: string }) {
  const [f, setF] = useState(NO_SERVER);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const port = Number(f.port);
  const bad = {
    host: f.host.trim() && !HOST_RE.test(f.host.trim()) ? "A hostname or IP address" : "",
    user: f.user.trim() && !USER_RE.test(f.user.trim()) ? "A Unix user name: lower case, digits, _ . -" : "",
    port: !Number.isInteger(port) || port < 1 || port > 65535 ? "1 to 65535" : "",
    endpoints: listOf(f.endpoints).some((x) => !ENDPOINT_RE.test(x)) ? "host:port, comma-separated" : "",
  };
  const ready = !!f.host.trim() && !!f.user.trim() && !Object.values(bad).some(Boolean);
  const add = async () => {
    setBusy(true);
    setOk("");
    try {
      await ranApi("/api/servers", {
        method: "POST",
        json: { ...f, host: f.host.trim(), user: f.user.trim(), port, endpoints: listOf(f.endpoints) },
      });
      setF(NO_SERVER);
      setErr("");
      setOk(`Added ${f.name.trim() || f.host.trim()}: its card is above.`);
      onAdded();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <Card>
      <CardHead title="Add a server" />
      <div className="t-card__body t-ran-stack">
        <div className="t-muted">
          The RAN backend reaches it over SSH with key authentication (no password is stored): install its key with{" "}
          <span className="t-mono">ssh-copy-id user@host</span> from the RAN server first. List its remote-control endpoints to get its cells and UEs.
        </div>
        <form
          className="t-ran-fields"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) add();
          }}
        >
          <Field label="Name">
            <input className="t-input" value={f.name} onChange={set("name")} placeholder="du-host-1" disabled={!admin} />
          </Field>
          <Field label="Host / IP" hint={bad.host || undefined}>
            <input className="t-input t-mono" value={f.host} onChange={set("host")} placeholder="192.168.1.50" disabled={!admin} />
          </Field>
          <Field label="SSH user" hint={bad.user || undefined}>
            <input className="t-input" value={f.user} onChange={set("user")} placeholder="ubuntu" disabled={!admin} />
          </Field>
          <Field label="Port" hint={bad.port || undefined}>
            <input className="t-input t-mono" value={f.port} onChange={set("port")} inputMode="numeric" disabled={!admin} />
          </Field>
          <Field label="Role">
            <input className="t-input" value={f.role} onChange={set("role")} placeholder="DU / CU / core" disabled={!admin} />
          </Field>
          <Field label="Remote-control endpoints" hint={bad.endpoints || "comma-separated host:port"}>
            <input className="t-input t-mono" value={f.endpoints} onChange={set("endpoints")} placeholder="192.168.1.50:8001" disabled={!admin} />
          </Field>
          <div className="t-ran-fields__go">
            <button type="submit" className="t-btn t-btn--primary" disabled={!admin || busy || !ready} title={why || undefined}>
              {busy ? "Adding…" : "Add server"}
            </button>
          </div>
        </form>
        {ok && (
          <div className="t-ran-ok" role="status">
            {ok}
          </div>
        )}
        <ErrLine text={err} />
      </div>
    </Card>
  );
}

const upFor = (s?: number | null) =>
  s == null ? "—" : s >= 86400 ? `${Math.floor(s / 86400)} d` : s >= 3600 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 60)} min`;

function ServerCard({ s, onRemoved, admin, why }: { s: Server; onRemoved: () => void; admin: boolean; why: string }) {
  const pr = s.probe;
  const [err, setErr] = useState("");
  const tone: Tone = pr?.ok ? "ok" : pr ? "danger" : "idle";
  return (
    <Card>
      <CardHead
        title={s.name}
        meta={<span className="t-mono t-ran-break">{s.local ? "the RAN backend's host" : `${s.user}@${s.host}:${s.port}`}</span>}
        actions={<Pill tone={tone}>{pr?.ok ? "up" : pr ? "unreachable" : "probing"}</Pill>}
      />
      <div className="t-card__body t-ran-stack">
        {pr?.ok ? (
          <Kv
            rows={[
              ["CPU", `${pr.cpus ?? "—"} cores · load ${pr.load ?? "—"}`],
              [
                "Memory",
                pr.mem_total_mb && pr.mem_avail_mb != null ? `${((pr.mem_total_mb - pr.mem_avail_mb) / 1024).toFixed(1)} / ${(pr.mem_total_mb / 1024).toFixed(1)} GB` : "—",
              ],
              ["Uptime", `${upFor(pr.uptime_s)}${pr.kernel ? ` · ${pr.kernel}` : ""}`],
              ["IPs", <span key="ips" className="t-mono">{pr.ips?.join(" ") || "—"}</span>],
              ["GPUs", pr.gpus?.join(", ") || "none detected"],
              ["RAN", pr.ran?.length ? `${pr.ran.length} ${pr.ran.length > 1 ? "processes" : "process"}` : "none running"],
              ["Probe", pr.rtt_ms != null ? `took ${pr.rtt_ms} ms (${s.local ? "the probe script" : "SSH and the probe script"})` : "—"],
            ]}
          />
        ) : pr ? (
          <>
            <div className="t-ran-err">{pr.error || "No answer over SSH."}</div>
            {!s.local && (
              <div className="t-muted">
                Check that it is up and reachable from the RAN server, and that the RAN server&apos;s SSH key is on it (
                <span className="t-mono">{`ssh-copy-id ${s.port === 22 ? "" : `-p ${s.port} `}${s.user}@${s.host}`}</span> on the RAN server); then Probe now.
              </div>
            )}
          </>
        ) : (
          <div className="t-faint">Waiting for the first probe.</div>
        )}
        {pr && <div className="t-faint">Probed {agoS(pr.t)}</div>}
        {s.endpoints.length > 0 && <div className="t-mono t-muted">watching {s.endpoints.join(", ")}</div>}
        {!s.local && (
          <div>
            <ConfirmAction
              label="Remove"
              yes={`Yes, remove ${s.name}`}
              question={`Remove ${s.name} from the RAN servers?`}
              detail="Nothing on it is stopped; it is only no longer probed or shown."
              disabled={!admin}
              title={why || undefined}
              onConfirm={() =>
                ranApi(`/api/servers/${s.id}`, { method: "DELETE" })
                  .then(onRemoved)
                  .catch((e: Error) => setErr(e.message))
              }
            />
          </div>
        )}
        <ErrLine text={err} />
      </div>
    </Card>
  );
}

const SERVER_TONE = (s: Server): ConPartTone => (s.probe?.ok ? "ok" : s.probe ? "danger" : "idle");

function RanServersConsole({ st, stale, alarms, alarmsRead }: { st: ServersState; stale: boolean; alarms: Alarm[]; alarmsRead: boolean }) {
  const n = st.servers.length;
  const up = st.servers.filter((s) => s.probe?.ok).length;
  const down = st.servers.filter((s) => s.probe && !s.probe.ok).length;
  const local = st.procs.filter((p) => p.state === "running").length;
  const remote = st.servers.filter((s) => !s.local).reduce((k, s) => k + (s.probe?.ran?.length ?? 0), 0);
  const live = st.cells.filter((c) => !c.stale);
  const ues = live.reduce((k, c) => k + c.ues, 0);
  const linksUp = st.links.filter((l) => l.up).length;
  const last = Math.max(0, ...st.servers.map((s) => s.probe?.t ?? 0));
  const counters: ConCounter[] = [
    { key: "up", label: "servers up", value: n ? up : null, of: n || null, tone: down ? "danger" : "none", stale },
    { key: "down", label: "unreachable", value: down, tone: down ? "danger" : "none", stale },
    { key: "procs", label: "RAN processes, all servers", value: local + remote, stale, title: `${local} running on the RAN backend's host, ${remote} found on the other servers` },
    { key: "cells", label: "cells live", value: st.cells.length ? live.length : null, of: st.cells.length || null, tone: live.length < st.cells.length ? "warn" : "none", stale },
    { key: "ues", label: "UEs", value: ues, stale, title: "UEs in the live cells' latest reports" },
    { key: "links", label: "remote-control links up", value: st.links.length ? linksUp : null, of: st.links.length || null, tone: linksUp < st.links.length ? "danger" : "none", stale },
  ];
  const title = !n ? "No RAN server yet" : down ? `${down} of ${n} ${n === 1 ? "server" : "servers"} unreachable` : up === n ? (n === 1 ? "The RAN server is up" : `All ${n} RAN servers up`) : "Probing the RAN servers";
  const mem = st.servers
    .filter((s) => s.probe?.ok && s.probe.mem_total_mb && s.probe.mem_avail_mb != null)
    .map((s) => {
      const pr = s.probe!;
      const used = Math.round(100 * (1 - (pr.mem_avail_mb as number) / (pr.mem_total_mb as number)));
      return { key: s.id, label: s.name, value: used, unit: " %", tone: (used >= 95 ? "danger" : used >= 85 ? "warn" : "teal") as ConPartTone, title: `${s.name}: ${used} % of memory in use` };
    });
  return (
    <Console
      ran
      label="RAN servers at a glance"
      title={lastKnown(title, stale)}
      sub="Checked every 30 s."
      side={stale ? "TOSSI RAN not answering" : last ? `Probed ${agoS(last)}` : undefined}
      counters={counters}
    >
      <ConCells
        title="Servers"
        meta={[`${up} up`, down && `${down} unreachable`].filter(Boolean).join(" · ")}
        cells={st.servers.map((s) => ({ key: s.id, label: s.name, value: 1, tone: stale && s.probe?.ok ? "idle" : SERVER_TONE(s), title: `${s.name}: ${s.probe?.ok ? "up" : s.probe ? "unreachable" : "probing"}` }))}
      />
      <ConCells
        title="Cells"
        empty="No cell reported yet"
        meta={st.cells.length ? `${live.length} live of ${st.cells.length}` : undefined}
        cells={st.cells.map((c) => {
          // its active alarms and its UEs' colour it, as on the RAN overview: a cell with a major alarm on it is not green
          const on = alarmsOn(c.pci, alarms);
          const at = alarmTone(on);
          return {
            key: `${c.endpoint}-${c.pci}`,
            label: `PCI ${c.pci}`,
            value: 1,
            tone: at === "danger" ? "danger" : c.stale || stale || !alarmsRead ? "idle" : at === "warn" ? "warn" : "ok",
            title: `PCI ${c.pci} on ${c.endpoint}${alarmsRead ? "" : " (its alarms are not read yet)"}: ${c.stale ? "no recent report" : `${c.ues} ${c.ues === 1 ? "UE" : "UEs"}, ${mbps(c.dl_bps)}/${mbps(c.ul_bps)} Mbit/s`}${
              on.length ? `; ${alarmWords(on)}: ${on.map((a) => `${a.text} (${a.source})`).join(", ")}` : ""
            }`,
          };
        })}
      />
      <ConMeters title="Memory in use" empty="No server probed yet" rows={mem} />
    </Console>
  );
}

/** The RAN tab of the Servers page. */
function RanServersView({ tabs }: { tabs: ReactNode }) {
  useNow(5000);
  const { admin, why } = useRanAdmin();
  const q = useRanPoll<ServersState>("/api/servers", 3000);
  // the active alarms, to colour the cells as the RAN overview does (the servers' answer carries none)
  const alarmsQ = useRanPoll<{ active: Alarm[] }>("/api/alarms", 5000);
  const refresh = useRanRefresh();
  const [probing, setProbing] = useState(false);
  const [err, setErr] = useState("");
  const probe = async () => {
    setProbing(true);
    await ranApi("/api/servers/probe", { method: "POST" })
      .then(() => setErr(""))
      .catch((e: Error) => setErr(e.message));
    setProbing(false);
    refresh();
  };
  const st = q.data;
  return (
    <>
      <PageHead
        title="Servers"
        sub={SUB}
        actions={
          <button type="button" className="t-btn" disabled={probing || !st || !admin} title={why || undefined} onClick={probe}>
            {probing ? "Probing…" : "Probe now"}
          </button>
        }
      />
      {tabs}
      {!st ? (
        q.isError ? (
          <RanProblem error={q.error} what="RAN servers" />
        ) : (
          <Card>
            <Empty icon="spinner" title="Reading the RAN servers" />
          </Card>
        )
      ) : (
        <>
          <RanServersConsole st={st} stale={q.isError} alarms={alarmsQ.data?.active ?? []} alarmsRead={!!alarmsQ.data} />
          <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
          {!admin && <div className="t-faint">{`${why} You can read the servers and the map here; adding, removing and probing servers are for admins.`}</div>}
          <ErrLine text={err} />
          <div className="t-ran-col">
            <Card>
              <CardHead
                title="Network map"
                meta="Links as each process's config names them; whether N2 or the fronthaul is up is not reported here"
                actions={
                  <span className="t-ran-maplegend">
                    <span>
                      <i className="is-up" /> its process runs
                    </span>
                    <span>
                      <i /> its process is not running
                    </span>
                  </span>
                }
              />
              {st.servers.length ? (
                <NetworkMap st={st} alarms={alarmsQ.data?.active} />
              ) : (
                <Empty icon="servers" title="No RAN server yet">
                  The RAN backend lists its own host first; add more below.
                </Empty>
              )}
            </Card>
            <div className="t-ran-cards">
              {st.servers.map((s) => (
                <ServerCard key={s.id} s={s} onRemoved={refresh} admin={admin} why={why} />
              ))}
            </div>
            <AddServer onAdded={refresh} admin={admin} why={why} />
          </div>
        </>
      )}
    </>
  );
}

export function RanServers({ tabs }: { tabs: ReactNode }) {
  return (
    <div className="t-ran-tabs">
      <RanServersView tabs={tabs} />
    </div>
  );
}
