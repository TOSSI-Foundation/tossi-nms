// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/utils/auth";
import { useAgents } from "@/utils/agents/hooks";
import type { Agent, KpiReading, LanScan, Site } from "@/utils/agents/types";
import { copyText } from "@/utils/copy";
import { agentsGet, isAgentsStack, serverOp } from "@/utils/agents/live";
import { getTargets } from "@/utils/deploy";
import { Card, CardHead, Drawer, Empty, Kv, PageHead, Pill, Term, Toast, ago, stampZ, useNow } from "@/components/tossi/ui";
import { AgentChip, AgentGlyph, CheckMark, HealthMark } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { type ConPartTone } from "@/components/tossi/console/Console";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";

const SUB = "Servers the agents watch, and their health.";

type Json = Record<string, any>;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// The server itself, as the agents' servers listing has it: what it is, how TOSSI reaches it and since when. The
// snapshot keeps only what the pages need, so the drawer reads the listing (it needs the agents operator token).
function HostFacts({ s }: { s: Site }) {
  const q = useQuery({ queryKey: ["agents", "servers-listing"], queryFn: () => agentsGet("servers"), retry: false, refetchInterval: 30000 });
  const l = q.data as Json | undefined;
  const rec: Json | undefined = s.host ? l?.tossi_anaf_server : (l?.servers ?? []).find((r: Json) => (r.address || r.name) === s.address || r.name === s.key);
  const h: Json = rec?.host ?? {};
  const at = (t: unknown) => (typeof t === "number" && t > 0 ? stampZ(t * 1000) : "");
  const rows: [string, ReactNode][] = [["Address", <span key="a" className="t-mono">{s.address || s.name}</span>]];
  if (rec?.user) rows.push(["SSH login", <span key="u" className="t-mono">{`${rec.user}@${s.address}${rec.port && rec.port !== 22 ? `, port ${rec.port}` : ""}`}</span>]);
  if (h.os || h.kernel) rows.push(["System", [h.os, h.kernel && `kernel ${h.kernel}`].filter(Boolean).join(" · ")]);
  if (typeof h.cpus === "number") rows.push(["CPU", `${h.cpus} CPUs`]);
  if (typeof h.mem_gb === "number") rows.push(["Memory", `${h.mem_gb.toFixed(1)} GB`]);
  if (typeof rec?.k8s === "boolean") rows.push(["Kubernetes", rec.k8s ? "Yes" : "No"]);
  if (at(rec?.added_at)) rows.push(["Added", `${at(rec?.added_at)}${rec?.added_by ? ` by ${rec.added_by}` : ""}`]);
  if (at(rec?.connected_at)) rows.push(["Connected", at(rec?.connected_at)]);
  rows.push(["Last checked", s.checkedAt ? `${stampZ(s.checkedAt)} (${ago(s.checkedAt)})` : "Not checked yet"]);
  return (
    <div>
      <div className="t-section-title">Server</div>
      <Kv rows={rows} />
      {!rec && !q.isPending && (
        <div className="t-faint" style={{ fontSize: 14.5, marginTop: 8 }}>
          Its system, CPU and memory show once this NMS has the agents operator token (TOSSI_AGENTS_TOKEN).
        </div>
      )}
    </div>
  );
}

type Health = "ok" | "warn" | "down" | "pending" | "available";

const healthOf = (s: Site): Health =>
  s.state === "offline" ? "down" : s.state === "available" ? "available" : s.state === "not-connected" ? "pending" : (s.causes ?? []).length ? "warn" : "ok";

const stackFailing = (s: Site) => (s.stackChecks ?? []).filter((r) => r.healthy === false).length;

function CheckRow({ r }: { r: KpiReading }) {
  return (
    <div className="t-box" style={{ padding: "8px 12px", borderColor: r.healthy === false ? "var(--danger-solid)" : undefined }}>
      <div className="t-agent__reading" style={{ fontSize: 15.5 }}>
        <CheckMark healthy={r.healthy} />
        <span>{r.name}</span>
        <b style={{ color: r.healthy === false ? "var(--danger-fg)" : undefined }}>{r.healthy === false ? "Failing" : r.healthy ? "OK" : r.value ?? "—"}</b>
      </div>
      {r.detail && <div className="t-muted" style={{ fontSize: 14.5, marginTop: 3, paddingLeft: 23, lineHeight: 1.45 }}>{r.detail}</div>}
    </div>
  );
}

function Stacks({ s }: { s: Site }) {
  if (!s.stacks.length) return <span className="t-faint" style={{ fontSize: 14.5 }}>Nothing watched yet</span>;
  return (
    <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
      {s.stacks.map((k) => (
        <span key={k.name} className={`t-stackchip${k.state === "not-watched" ? " is-off" : ""}`} title={k.why || k.how || undefined}>
          {k.name}
          {k.count ? (
            <span className="t-num" style={{ fontWeight: 600 }}>
              {k.running}/{k.count}
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}

// A compact server box for the row: name, state, stacks, the agents on it and its first problem. The rest is in its
// detail window.
function ServerNode({ s, onOpen }: { s: Site; onOpen: () => void }) {
  const h = healthOf(s);
  const cause = (s.causes ?? [])[0];
  return (
    <button className={`t-srv is-${h === "available" ? "pending" : h}`} onClick={onOpen}>
      <span className="t-srv__top">
        <Icon.servers size={16} />
        <b>{s.name}</b>
      </span>
      <HealthMark state={h} site={s} />
      {s.stacks.length > 0 && (
        <span className="t-srv__stacks">
          {s.stacks.map((k) => (
            <span key={k.name} className={`t-stackchip${k.state === "not-watched" ? " is-off" : ""}`} title={k.state === "not-watched" ? "Found on this server, not watched" : "Watched by TOSSI Agents"}>
              {k.name}
            </span>
          ))}
        </span>
      )}
      {(s.agents ?? []).length > 0 && (
        <span className="t-srv__agents">
          {(s.agents ?? []).map((a) => (
            <span key={a.id} title={a.name}>
              <AgentGlyph domain={a.domain} size={20} />
            </span>
          ))}
        </span>
      )}
      {cause && <span className="t-srv__cause">{cause.what}</span>}
    </button>
  );
}

function HostNode({ s, agents, onOpen }: { s: Site; agents: { id: string; name: string; domain: "core" | "ran" | "infra" | "smo" | "master" }[]; onOpen: () => void }) {
  const h = healthOf(s);
  return (
    <button className={`t-node t-node--host${h === "down" ? " is-down" : ""}`} onClick={onOpen}>
      <div className="t-node__head">
        <span className="t-hostglyph" aria-hidden>
          <Icon.servers size={18} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-node__name">TOSSI Agents host</div>
          <div className="t-node__role">
            <span className="t-mono">{s.address || s.name}</span>
            {s.platform ? ` · ${s.platform}` : ""}
          </div>
        </div>
        <HealthMark state={h} site={s} />
      </div>
      <div className="t-node__body">
        <div>
          <div className="t-node__label">{agents.length} agents run here</div>
          <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
            {agents.map((a) => (
              <span key={a.id} title={a.name}>
                <AgentGlyph domain={a.domain} size={24} />
              </span>
            ))}
          </div>
        </div>
        {(s.causes ?? []).length > 0 && (
          <div className="t-cause" style={{ ["--link" as string]: "var(--warn-solid)" }}>
            <b>{s.causes![0].what}</b>
            {s.causes![0].detail}
          </div>
        )}
      </div>
    </button>
  );
}

function Drop({ s }: { s: Site }) {
  const h = healthOf(s);
  return (
    <div className={`t-topo__drop is-${h === "available" ? "pending" : h}`}>
      {h === "down" && (
        <span className="t-topo__cut">
          <Icon.x size={13} width={3} />
          {s.downSince ? `Down ${ago(s.downSince).replace(/ ago$/, "")}` : "Down"}
        </span>
      )}
    </div>
  );
}

// Which stacks the agents watch on this server: ticked = watched, everything
// else there is ignored. Saved on the agents (admins, with the operator token).
function StackPicker({ s, canSave, why, known, onSaved }: { s: Site; canSave: boolean; why: string; known: boolean; onSaved: (text: string) => void }) {
  const choosable = s.stacks.filter((k) => k.id && !isAgentsStack(k.id));
  // stacks the deploy agent installed here are always watched; the choice is for everything else
  const targets = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false });
  const here = (targets.data ?? []).find((t) => (s.host ? t.host : t.name === (s.key ?? s.id)));
  const locked = new Set(here?.deployed ? choosable.filter((k) => k.id === "tossicore").map((k) => k.id!) : []);
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(choosable.map((k) => [k.id!, k.watched])));
  const [busy, setBusy] = useState(false);
  const changed = choosable.some((k) => !locked.has(k.id!) && !!on[k.id!] !== k.watched);
  const save = async () => {
    setBusy(true);
    const stacks = choosable.filter((k) => on[k.id!] || locked.has(k.id!)).map((k) => k.id!);
    const r = await serverOp(s.host ? { op: "stacks", self: true, stacks } : { op: "stacks", name: s.key, stacks });
    setBusy(false);
    onSaved(r.text);
  };
  return (
    <div>
      <div className="t-section-title">Stacks the agents watch</div>
      <div className="t-muted" style={{ fontSize: 14.5, marginBottom: 8 }}>
        Deployed stacks are always watched. Tick others to watch them too; unticked ones are not fixed.
      </div>
      {choosable.length === 0 ? (
        <div className="t-muted" style={{ fontSize: 15.5 }}>{!known ? "The stacks found on this server show here once this NMS has the agents operator token (TOSSI_AGENTS_TOKEN)." : s.host ? "Only TOSSI Agents run on this server." : "No stacks found on this server yet."}</div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {choosable.map((k) => (
            <label key={k.id} className={`t-pick${on[k.id!] ? " is-on" : ""}`}>
              <input type="checkbox" checked={locked.has(k.id!) || !!on[k.id!]} disabled={!canSave || locked.has(k.id!)} onChange={(e) => setOn({ ...on, [k.id!]: e.target.checked })} />
              {k.domain && <AgentGlyph domain={k.domain} size={30} />}
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 600, fontSize: 15.5 }}>
                  {k.name}
                  {k.count ? <span className="t-faint" style={{ fontWeight: 600 }}> · {k.running}/{k.count} running</span> : null}
                </span>
                {(k.why || k.how) && <span className="t-muted" style={{ fontSize: 14.5 }}>{k.why || k.how}</span>}
              </span>
              {locked.has(k.id!) ? (
                <Pill tone="brand" dot={false}>Deployed by TOSSI</Pill>
              ) : (
                <Pill tone={k.state === "watched" ? "ok" : k.state === "waiting" ? "warn" : "idle"}>
                  {k.state === "watched" ? "Watched" : k.state === "waiting" ? "Waiting" : k.state === "not-supported" ? "No agents yet" : "Not watched"}
                </Pill>
              )}
            </label>
          ))}
          <div className="t-row" style={{ gap: 10, marginTop: 2 }}>
            <button className="t-btn t-btn--primary t-btn--sm" disabled={!canSave || !changed || busy} onClick={save}>
              <Icon.check size={15} /> {busy ? "Saving" : "Save"}
            </button>
            {!canSave && <span className="t-faint" style={{ fontSize: 14.5 }}>{why}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

// What the scan just asked for found, shown for 30 s after it ends: the networks it looked at, the servers it found
// (managed or new), and why other machines are not listed.
function ScanResult({ scan }: { scan: LanScan }) {
  useNow(30_000);
  if (!scan.scannedAt) return null;
  const servers = scan.machines.filter((m) => !m.self);
  const managed = servers.filter((m) => m.managed);
  const fresh = servers.filter((m) => !m.managed);
  const hidden = Object.entries(scan.notShown).filter(([, n]) => n > 0);
  return (
    <div className="t-scanres">
      <div className="t-scanres__head">
        <b>Last LAN scan</b>
        <span className="t-faint" title={stampZ(scan.scannedAt)}>
          {ago(scan.scannedAt)}
          {scan.tookS !== undefined ? ` · took ${Math.round(scan.tookS)} s` : ""}
        </span>
      </div>
      <div className="t-scanres__row">
        <span className="t-scanres__k">Looked at</span>
        <span>
          {scan.networks.length
            ? scan.networks.map((n, i) => (
                <span key={`${n.cidr}-${n.iface}`}>
                  {i > 0 && ", "}
                  <span className="t-mono">{n.cidr}</span>
                  {n.iface && <span className="t-faint"> ({n.iface})</span>}
                </span>
              ))
            : "this server's networks"}
        </span>
      </div>
      <div className="t-scanres__row">
        <span className="t-scanres__k">Found</span>
        <span>
          {servers.length} server{servers.length === 1 ? "" : "s"}
          {managed.length > 0 && (
            <>
              {" "}· managed: <span className="t-mono">{managed.map((m) => m.address).join(", ")}</span>
            </>
          )}
          {fresh.length > 0 && (
            <>
              {" "}· you can add: <span className="t-mono">{fresh.map((m) => m.address).join(", ")}</span> <span className="t-faint">(below, under Found on the LAN)</span>
            </>
          )}
        </span>
      </div>
      {hidden.length > 0 && (
        <div className="t-scanres__row">
          <span className="t-scanres__k">Not listed</span>
          <span>{hidden.map(([why, n]) => `${n} ${why}${n === 1 ? "" : "s"}`).join(" · ")}</span>
        </div>
      )}
    </div>
  );
}

// The LAN scan as the master reports it: asked -> started by the infra agent -> finished (or failed). The bar fills by
// time against how long the previous real scan took; with no earlier scan it only shows that work is going on.
function ScanProgress({ scan, since }: { scan: LanScan; since: number }) {
  const now = Date.now();
  const t = (iso?: string) => (iso ? new Date(iso).getTime() : 0);
  const finished = !scan.pending && t(scan.scannedAt) >= since - 2000;
  const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));
  if (scan.error && (finished || !scan.pending))
    return (
      <div className="t-scan is-bad">
        <div className="t-scan__bar"><span style={{ width: "100%" }} /></div>
        <div className="t-scan__text">The scan did not finish: {scan.error}</div>
      </div>
    );
  if (finished)
    return (
      <div className="t-scan is-done">
        <div className="t-scan__bar"><span style={{ width: "100%" }} /></div>
        <div className="t-scan__text">Scan finished{scan.tookS !== undefined ? ` in ${Math.round(scan.tookS)} s` : ""}</div>
      </div>
    );
  if (!scan.pending) return null;
  if (!scan.startedAt)
    return (
      <div className="t-scan">
        <div className="t-scan__bar is-moving"><span /></div>
        <div className="t-scan__text">Waiting for the infra agent to pick up the scan · {secs(now - (t(scan.askedAt) || since))} s</div>
      </div>
    );
  const ran = (now - t(scan.startedAt)) / 1000;
  const pct = scan.tookS ? Math.min(95, (ran / scan.tookS) * 100) : null;
  return (
    <div className="t-scan">
      <div className={`t-scan__bar${pct === null ? " is-moving" : ""}`}>
        <span style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      <div className="t-scan__text">
        Scanning the LAN · {Math.round(ran)} s{scan.tookS ? ` · the last scan took ${Math.round(scan.tookS)} s` : ""}
      </div>
    </div>
  );
}

// copying works on plain http too (the clipboard API needs https): the text is selected and copied the old way
type Way = "password" | "key";
const portOk = (p: string) => /^\d{1,5}$/.test(p.trim()) && +p > 0 && +p < 65536;

// The SSH login: user and port (22 unless the server's sshd listens elsewhere)
function SshIn({ user, setUser, port, setPort }: { user: string; setUser: (s: string) => void; port: string; setPort: (s: string) => void }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 12 }}>
      <label className="t-field">
        <span className="t-field__label">SSH user</span>
        <input className="t-input" name="ssh-user" autoComplete="off" spellCheck={false} placeholder="the login on that server, e.g. ubuntu" value={user} onChange={(e) => setUser(e.target.value)} />
      </label>
      <label className="t-field">
        <span className="t-field__label">SSH port</span>
        <input className="t-input t-mono" name="ssh-port" autoComplete="off" inputMode="numeric" spellCheck={false} placeholder="22" value={port} onChange={(e) => setPort(e.target.value)} aria-invalid={!portOk(port)} />
        {!portOk(port) && <span className="t-field__hint" style={{ color: "var(--danger-fg)" }}>1 to 65535</span>}
      </label>
    </div>
  );
}

// How TOSSI gets onto a server: the SSH password once (TOSSI installs its own restricted key and forgets the
// password), or the operator puts that key line into the server's authorized_keys and no password is given at all.
function WayIn({ way, setWay, keyLine, pw, setPw }: { way: Way; setWay: (w: Way) => void; keyLine?: string; pw: string; setPw: (s: string) => void }) {
  const [copied, setCopied] = useState(false);
  // this NMS on plain http, opened from another machine: a password typed here crosses the network unencrypted
  const [plain, setPlain] = useState(false);
  useEffect(() => setPlain(window.location.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname)), []);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="t-choices">
        <button type="button" className={`t-choice${way === "password" ? " is-on" : ""}`} onClick={() => setWay("password")}>
          <b>With the SSH password</b>
          <span>TOSSI installs its key with it once, then forgets it.</span>
        </button>
        <button type="button" className={`t-choice${way === "key" ? " is-on" : ""}`} onClick={() => setWay("key")}>
          <b>I add TOSSI&apos;s key myself</b>
          <span>No password: you put TOSSI&apos;s key on the server.</span>
        </button>
      </div>
      {way === "password" ? (
        <label className="t-field">
          <span className="t-field__label">SSH password</span>
          <input className="t-input" type="password" name="ssh-password" autoComplete="new-password" placeholder="Used once, never stored" value={pw} onChange={(e) => setPw(e.target.value)} />
          {plain && (
            <span className="t-field__hint" style={{ color: "var(--warn-fg)" }}>
              Plain http: the password is sent unencrypted. On a shared network, add the key yourself.
            </span>
          )}
        </label>
      ) : keyLine ? (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="t-muted" style={{ fontSize: 14.5, lineHeight: 1.5 }}>
            On the server, as the SSH user, add this one line to <code>~/.ssh/authorized_keys</code>. It only works from the TOSSI Agents host and allows no forwarding.
          </div>
          <textarea className="t-input t-mono" aria-label="TOSSI's key line for ~/.ssh/authorized_keys" readOnly rows={4} value={keyLine} onFocus={(e) => e.target.select()} style={{ fontSize: 13, resize: "none" }} />
          <div className="t-row" style={{ gap: 10 }}>
            <button type="button" className="t-btn t-btn--sm" onClick={() => setCopied(copyText(keyLine))}>
              <Icon.copy size={15} /> {copied ? "Copied" : "Copy the line"}
            </button>
            <span className="t-faint" style={{ fontSize: 13 }}>
              or on the server: <code>echo &apos;…&apos; &gt;&gt; ~/.ssh/authorized_keys</code>
            </span>
          </div>
        </div>
      ) : (
        <div className="t-banner t-banner--warn">TOSSI&apos;s key is not ready yet: the infra agent makes it when it starts.</div>
      )}
    </div>
  );
}

const CELL: Record<Health, ConPartTone> = { ok: "ok", warn: "warn", down: "danger", pending: "idle", available: "info" };
const workTone = (running: number, count: number): ConPartTone => (running >= count ? "ok" : running ? "warn" : "danger");

// the fleet at a glance, on the page console: how many servers are up, what runs on them and how their checks stand
function ServersView() {
  useNow(1000);
  // one Servers page: the servers TOSSI watches and the machines found on the LAN, no TOSSI/RAN switch (user, 11-03)
  const tabs = null;
  const { data, status: agentsStatus, error: agentsError } = useAgents();
  const { user } = useAuth();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [addr, setAddr] = useState("");
  const [sshUser, setSshUser] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [pw, setPw] = useState("");
  const [way, setWay] = useState<Way>("password");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const qc = useQueryClient();
  // /servers?id=<address> (a server found with Find) opens that server's window; closing it drops the address
  const params = useSearchParams();
  const router = useRouter();
  const asked = params.get("id");
  useEffect(() => {
    if (asked) setOpenId(asked);
  }, [asked]);
  const [scanSince, setScanSince] = useState(0);
  const scan = data?.scan ?? null;
  const scanDone = !!scan && !scan.pending && new Date(scan.scannedAt ?? 0).getTime() >= scanSince - 2000;
  // a scan still not finished after 3 minutes is no longer followed (the page renders every second, so this turns true
  // on time and the effect below sees it)
  const scanLate = !!scanSince && !scanDone && Date.now() - scanSince > 180_000;
  useEffect(() => {
    if (!scanSince) return;
    if (scanDone || scanLate) {
      const t = setTimeout(() => setScanSince(0), 30_000);   // the result stays in view for 30 s, then goes
      return () => clearTimeout(t);
    }
    // while it runs, read the agents' snapshot (it carries the scan) every 3 s for its progress, and only that: a read
    // still on its way is waited for, never dropped and sent again, so slow TOSSI Agents are not sent more and more
    const t = setInterval(() => qc.refetchQueries({ queryKey: ["agents", "snapshot"], type: "active" }, { cancelRefetch: false }), 3000);
    return () => clearInterval(t);
  }, [scanSince, scanDone, scanLate, qc]);
  const closeOpen = () => {
    setOpenId(null);
    setErr("");
    setPw("");
    setSshUser("");
    setSshPort("22");
    setConfirmRemove(false);
    if (asked) router.replace("/servers", { scroll: false });
  };
  const done = (text: string) => {
    setToast(text);
    qc.invalidateQueries({ queryKey: ["agents"] });
    qc.invalidateQueries({ queryKey: ["deploy", "targets"] });
  };
  // a server added but not connected: its drawer shows the SSH login it was added with, to correct it (live 11-19: a
  // second add kept the first server's user, so the agents tried a login that does not exist there)
  const listing = useQuery({ queryKey: ["agents", "servers-listing"], queryFn: () => agentsGet("servers"), retry: false, refetchInterval: 30000 });
  // the servers as the deploy agent knows them: shown when TOSSI Agents do not answer, so the page never goes empty
  // (operator 2026-12-05: "these sections should work without the agents too")
  const deployTargets = useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30000 });
  const recOf = (s: Site | undefined | null): Json | undefined =>
    s ? ((listing.data as Json | undefined)?.servers ?? []).find((r: Json) => (r.address || r.name) === s.address || r.name === s.key) : undefined;
  useEffect(() => {
    const s = data?.sites.find((x) => x.id === openId);
    if (!s || s.state !== "not-connected") return;
    const rec = recOf(s);
    setSshUser(rec?.user ?? "");
    setSshPort(String(rec?.port ?? 22));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, !!listing.data]);
  // add a server (from the form or a machine found on the LAN), or connect one already added: the SSH password is
  // used once by TOSSI Agents to install their key, then forgotten
  const act = async (body: Record<string, unknown>, after: () => void) => {
    setBusy(true);
    setErr("");
    const r = await serverOp(body);
    setBusy(false);
    if (!r.ok) {
      setErr(r.text);
      return;
    }
    setPw("");
    setSshUser("");                       // the next server starts with an empty login, never this one's
    setSshPort("22");
    setConfirmRemove(false);
    after();
    done(r.text);
  };
  // TOSSI Agents have not answered since this page opened: still being read, not linked to this NMS (its backend answers
  // 503), or not answering. They keep the servers and add new ones, so none shows or can be added until they answer;
  // that is never "no servers"
  if (!data) {
    const why = agentsError instanceof Error ? agentsError.message : "";
    const unlinked = /: 503$/.test(why);
    const known = deployTargets.data ?? [];
    if (agentsStatus !== "pending" && known.length > 0) {
      return (
        <>
          <PageHead title="Servers" sub={SUB} />
          {tabs}
          <div className="t-banner" role="status" style={{ marginBottom: 16 }}>
            <span>
              {unlinked ? "This NMS is not connected to TOSSI Agents" : `TOSSI Agents are not answering (${why || "no answer"})`}: the servers below
              are the deploy agent&apos;s. Live checks, adding a server and LAN search come back when the agents answer.
            </span>
          </div>
          <Card bar="steel">
            <CardHead title={`${known.length} server${known.length === 1 ? "" : "s"}`} meta="from the deploy agent" />
            <div className="t-card__body" style={{ overflowX: "auto" }}>
              <table className="t-table">
                <thead>
                  <tr><th>Server</th><th>Address</th><th>Reached</th><th>TossiCore</th></tr>
                </thead>
                <tbody>
                  {known.map((t) => (
                    <tr key={t.name}>
                      <td><b>{t.name}</b>{t.host ? <span className="t-faint"> · this server (NMS)</span> : null}</td>
                      <td className="t-mono">{t.address || "—"}{t.user && !t.host ? <span className="t-faint"> · {t.user}</span> : null}</td>
                      <td>{t.host ? "yes" : t.reachable === null ? "not checked" : t.reachable ? "yes" : "no"}</td>
                      <td>{t.deployed ? `deployed${(t.record as Json | null)?.plmn ? ` · PLMN ${(t.record as Json).plmn}` : ""}` : "not deployed"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      );
    }
    return (
      <>
        <PageHead title="Servers" sub={SUB} />
        {tabs}
        <Card bar="steel">
          <CardHead title={agentsStatus === "pending" ? "Reading TOSSI Agents" : unlinked ? "TOSSI Agents not connected" : "TOSSI Agents not answering"} />
          <Empty icon="servers" title={agentsStatus === "pending" ? "Reading the servers…" : "The servers cannot be shown now"}>
            {agentsStatus === "pending"
              ? "TOSSI Agents have not answered this NMS yet."
              : unlinked
                ? "This NMS is not connected to TOSSI Agents, which list the servers."
                : `TOSSI Agents are not answering (${why || "no answer"}). Servers show once they do.`}
          </Empty>
        </Card>
      </>
    );
  }
  const isAdmin = user?.role === 1;
  // a server whose infra agent stopped reporting (no report for 3 min, the agent Alarms raises): its checks are that
  // agent's last ones, so it never reads "no problem"
  const infraOf = (s: Site) => data.agents.find((a) => a.id === (s.host ? "infra-agent" : `infra-agent-${(s.address || s.name).replace(/\./g, "-")}`));
  // the core and RAN agents that work on a server's stacks (its infra agent's stack checks are in stackChecks already):
  // the ones placed on its address, and on the host any not placed on another managed server
  const stackAgents = (s: Site): Agent[] =>
    data.agents.filter((a) => (a.domain === "core" || a.domain === "ran") && !!a.server && (a.server === s.address || (!!s.host && !data.sites.some((x) => !x.host && x.address === a.server))));
  const sites = data.sites
    .map((s): Site => {
      const a = s.state === "available" ? undefined : infraOf(s);
      if (!a || a.state !== "unreachable" || (s.causes ?? []).some((c) => /infra agent/i.test(c.what))) return s;
      return { ...s, causes: [...(s.causes ?? []), { what: "Its infra agent stopped reporting", detail: `${a.name} sends no report: the server checks below are last known, not the state now.`, at: a.lastSeen }] };
    })
    .map((s): Site => {
      // their failing checks join the server's stack checks, named by agent, so a check Alarms raises on a server's stack
      // never leaves that server reading "no problem on it" (a silent agent's are last known, as Alarms marks them)
      if (s.state === "available" || s.state === "not-connected") return s;
      const failing = stackAgents(s).flatMap((a) =>
        (a.checks ?? [])
          .filter((r) => r.healthy === false)
          .map((r): KpiReading => ({ ...r, name: `${a.name} · ${r.name}`, detail: a.state === "unreachable" ? `${r.detail ? `${r.detail}. ` : ""}Last known: ${a.name} is not reporting.` : r.detail })),
      );
      return failing.length ? { ...s, stackChecks: [...(s.stackChecks ?? []), ...failing] } : s;
    });
  const open = sites.find((s) => s.id === openId) ?? null;

  const host = sites.find((s) => s.host);
  const servers = sites.filter((s) => !s.host && s.state !== "available");
  const available = sites.filter((s) => s.state === "available");
  const n = servers.length + (isAdmin ? 1 : 0);
  const cols = Math.max(1, Math.min(n, 5)); // up to five boxes per line, so the row never runs off the screen
  const canChange = isAdmin && !!data.serversFull;
  const whyNot = !isAdmin ? "Only admins can change this." : "Needs the agents operator token on this NMS (TOSSI_AGENTS_TOKEN).";
  const down = servers.filter((s) => healthOf(s) === "down").length;
  const warn = servers.filter((s) => healthOf(s) === "warn").length;
  const oh = open ? healthOf(open) : "ok";
  // a not-connected server whose login was corrected in its drawer: Connect saves the new login (add on the same address)
  const openRec = open?.state === "not-connected" ? recOf(open) : undefined;
  const loginChanged = !!openRec && (sshUser.trim() !== (openRec.user ?? "") || +sshPort !== (openRec.port ?? 22));
  // remove a server from TOSSI: the agents stop reaching and watching it, nothing on the server changes. A second click
  // confirms (the NMS shows no browser dialogs)
  const removeButton =
    open && !open.host && open.state !== "available" && isAdmin ? (
      <button className={`t-btn ${confirmRemove ? "t-btn--danger" : "t-btn--ghost"}`} style={{ marginRight: "auto" }} disabled={busy} onClick={() => (confirmRemove ? act({ op: "remove", name: open.key ?? open.id }, closeOpen) : setConfirmRemove(true))}>
        <Icon.x size={16} /> {confirmRemove ? (busy ? "Removing" : "Click again to remove") : "Remove"}
      </button>
    ) : null;
  // an agent on the open server's stacks that stopped reporting: what it checks there is last known (Alarms raises it)
  const openSilent = open && open.state !== "available" && open.state !== "not-connected" ? stackAgents(open).filter((a) => a.state === "unreachable") : [];
  // what a scan looks at: the networks of the TOSSI Agents host, as the last scan found them
  const scanNets = (scan?.networks ?? []).map((x) => x.cidr).filter(Boolean).join(", ") || "the networks of the TOSSI Agents host";
  const addrOk = IPV4.test(addr.trim());

  return (
    <>
      <PageHead
        title="Servers"
        sub={SUB}
        actions={
          <button className="t-btn t-btn--primary" onClick={() => setAdding(true)} disabled={!isAdmin} title={isAdmin ? undefined : "Only admins can add servers"}>
            <Icon.plus size={16} /> Add server
          </button>
        }
      />

      {tabs}
      {agentsStatus !== "success" && (
        <div className="t-banner t-banner--warn" role="status" style={{ marginBottom: 16 }}>
          <Icon.info size={18} style={{ flex: "0 0 auto" }} />
          TOSSI Agents not answering: servers show as last reported.
        </div>
      )}

      <Card className="t-topocard">
        <CardHead
          title="Fleet topology"
          meta={`${servers.length} managed${available.length ? ` · ${available.length} available` : ""}${down ? ` · ${down} down` : ""}${warn ? ` · ${warn} need attention` : ""}`}
          actions={
            <ConfirmAction
              label="Scan the LAN"
              icon={<Icon.search size={15} />}
              title={canChange ? "Look for servers on the LAN of the TOSSI Agents host" : whyNot}
              disabled={!canChange || (!!scanSince && !scanDone)}
              danger={false}
              question="Scan the LAN now?"
              detail={`Probes every address on ${scanNets}. Nothing is changed; security tools may notice.${scan?.tookS ? ` Last scan: ${Math.round(scan.tookS)} s.` : ""}`}
              yes="Yes, scan"
              onConfirm={async () => {
                setScanSince(Date.now());
                const r = await serverOp({ op: "scan" });
                if (r.ok) qc.invalidateQueries({ queryKey: ["agents"] }); // the bar below says what happens
                else {
                  setScanSince(0);
                  done(r.text);
                }
              }}
            />
          }
        />
        {scan && (scanSince > 0 || scan.pending) && <ScanProgress scan={scan} since={scanSince || Date.now()} />}
        {/* the result of the scan just asked for, for half a minute */}
        {scan && scanSince > 0 && scanDone && <ScanResult scan={scan} />}
        {/* the host on top, the LAN as a line down the left, each server on its own row */}
        {/* the host on top, the LAN bus, one compact box per server: one screen, no scrolling */}
        <div className="t-topo t-topo--row">
          {host && (
            <>
              <div className="t-topo__host">
                <HostNode s={host} agents={data.agents.map((a) => ({ id: a.id, name: a.name, domain: a.domain }))} onOpen={() => setOpenId(host.id)} />
              </div>
              {n > 0 && <div className="t-topo__trunk" />}
            </>
          )}
          {n > 0 && (
            <>
              <div className="t-topo__bus" style={{ margin: `0 calc((100% - ${(cols - 1) * 14}px) / ${2 * cols})` }}>
                <span className="t-topo__buslabel">
                  <Icon.link size={14} width={2.2} />
                  {data.network?.name ?? "LAN"}
                </span>
              </div>
              <div className="t-topo__row" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
                {servers.map((s, i) => (
                  <div key={s.id} className="t-topo__col">
                    {i < cols ? <Drop s={s} /> : <div className="t-topo__gap" />}
                    <ServerNode s={s} onOpen={() => setOpenId(s.id)} />
                  </div>
                ))}
                {isAdmin && (
                  <div className="t-topo__col">
                    {servers.length < cols ? <div className="t-topo__drop is-pending" /> : <div className="t-topo__gap" />}
                    <button className="t-topo__add" onClick={() => setAdding(true)}>
                      <Icon.plus size={16} /> Add server
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        <div className="t-stacklegend">
          <span className="t-stackchip">Filled</span> the agents watch it
          <span className="t-stackchip is-off">Outline</span> found there, not watched
        </div>
      </Card>

      {available.length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <CardHead title="Found on the LAN" meta={`${available.length} not managed · TOSSI does not watch them until you add one`} />
          <div className="t-found">
            {available.map((s) => (
              <button key={s.id} className="t-found__item" onClick={() => setOpenId(s.id)}>
                <Icon.servers size={16} />
                <b>{s.address ?? s.name}</b>
                <span>{s.role ?? "a server on the LAN"}</span>
                <span className="t-found__add">
                  <Icon.plus size={14} /> Add
                </span>
              </button>
            ))}
          </div>
        </Card>
      )}

      <Drawer
        open={!!open}
        onClose={closeOpen}
        tone={open?.host ? "master" : oh === "pending" ? undefined : oh}
        title={open && (open.host ? "TOSSI Agents host" : open.name)}
        head={
          open && (
            <div className="t-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <HealthMark state={oh} site={open} />
              {open.address && open.host && <span className="t-tag t-mono">{open.address}</span>}
              {open.platform && <span className="t-tag">{open.platform}</span>}
            </div>
          )
        }
        foot={
          <>
          {removeButton}
          {open?.state === "not-connected" ? (
            way === "password" ? (
              <button className="t-btn t-btn--primary" disabled={!isAdmin || !pw || !sshUser.trim() || !portOk(sshPort) || busy} title={isAdmin ? undefined : "Only admins can connect servers"} onClick={() => act(loginChanged ? { op: "add", address: open.address, user: sshUser.trim(), port: +sshPort, password: pw } : { op: "connect", name: open.key ?? open.id, password: pw }, closeOpen)}>
                <Icon.link size={16} /> {busy ? "Connecting" : "Connect"}
              </button>
            ) : (
              <button className="t-btn t-btn--primary" disabled={!isAdmin || !sshUser.trim() || !portOk(sshPort) || busy} title={isAdmin ? undefined : "Only admins can connect servers"} onClick={() => act(loginChanged ? { op: "add", address: open.address, user: sshUser.trim(), port: +sshPort } : { op: "rediscover", name: open.key ?? open.id }, closeOpen)}>
                <Icon.link size={16} /> {busy ? "Checking" : "The key is in: connect"}
              </button>
            )
          ) : open?.state === "available" ? (
            <button className="t-btn t-btn--primary" disabled={!isAdmin || !sshUser.trim() || !portOk(sshPort) || (way === "password" && !pw) || busy} title={isAdmin ? undefined : "Only admins can add servers"} onClick={() => act({ op: "add", address: open.address, user: sshUser.trim(), port: +sshPort, ...(way === "password" ? { password: pw } : {}) }, closeOpen)}>
              <Icon.plus size={16} /> {busy ? "Adding" : "Add and connect"}
            </button>
          ) : undefined}
          </>
        }
      >
        {open && (
          <>
            {agentsStatus !== "success" && (
              <div className="t-banner t-banner--warn">
                <Icon.info size={20} stroke="var(--warn-fg)" />
                <span>
                  <b>TOSSI Agents are not answering.</b> This is the server as they last reported it.
                </span>
              </div>
            )}
            {oh === "down" && (
              <div className="t-banner t-banner--down">
                <Icon.x size={20} stroke="var(--danger-fg)" width={2.6} />
                <span>
                  <b>This server is down.</b> {open.causes?.[0]?.detail}
                </span>
              </div>
            )}
            {oh === "warn" && (
              <div className="t-banner t-banner--warn">
                <Icon.info size={20} stroke="var(--warn-fg)" />
                <span>
                  <b>{open.causes!.length === 1 ? "One problem" : `${open.causes!.length} problems`} on this server.</b> The causes are listed below.
                </span>
              </div>
            )}
            {oh === "ok" && agentsStatus === "success" &&
              (stackFailing(open) || open.stackIncidents || openSilent.length ? (
                <div className="t-banner t-banner--warn">
                  <Icon.info size={20} stroke="var(--warn-fg)" />
                  <span>
                    <b>This server is reachable and its own checks pass, but not everything on it.</b>{" "}
                    {[
                      stackFailing(open) && `${stackFailing(open)} check${stackFailing(open) === 1 ? " of a stack on it is" : "s of the stacks on it are"} failing`,
                      open.stackIncidents && `${open.stackIncidents} incident${open.stackIncidents === 1 ? " is" : "s are"} open on its stacks`,
                      openSilent.length > 0 &&
                        `${openSilent.map((a) => a.name).join(", ")} ${openSilent.length === 1 ? "is" : "are"} not reporting, so what ${openSilent.length === 1 ? "it checks" : "they check"} here is last known`,
                    ]
                      .filter(Boolean)
                      .join(", and ")}
                    {stackFailing(open) || open.stackIncidents ? ": see Stack checks below." : "."}
                  </span>
                </div>
              ) : (
                <div className="t-banner t-banner--ok">
                  <Icon.check size={20} stroke="var(--ok-fg)" />
                  <span>This server is reachable, and TOSSI Agents find no problem on it.</span>
                </div>
              ))}

            {(open.causes ?? []).length > 0 && (
              <div>
                <div className="t-section-title">What is wrong</div>
                <div style={{ display: "grid", gap: 8 }}>
                  {open.causes!.map((c, k) => (
                    <div key={k} className="t-cause" style={{ ["--link" as string]: oh === "down" && k === 0 ? "var(--danger-solid)" : "var(--warn-solid)" }}>
                      <b>{c.what}</b>
                      <span style={{ whiteSpace: "pre-wrap" }}>{c.detail}</span>
                      <div className="t-row" style={{ gap: 12, marginTop: 5, fontSize: 13 }}>
                        {c.at && (
                          <span className="t-faint">
                            since {ago(c.at)} · {stampZ(c.at)}
                          </span>
                        )}
                        {c.href && (
                          <Link href={c.href}>
                            Open the incident
                          </Link>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {open.state !== "available" && <HostFacts s={open} />}

            {open.state !== "available" && open.state !== "not-connected" && <StackPicker key={open.id} s={open} canSave={canChange} why={whyNot} known={!!data.serversFull} onSaved={done} />}

            {(open.agents ?? []).length > 0 && (
              <div>
                <div className="t-section-title">{open.host ? "Agents running here" : "Watched by"}</div>
                <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {(open.host ? data.agents : open.agents!).map((a) => (
                    <AgentChip key={a.id} name={a.name} domain={a.domain} showDomain />
                  ))}
                </div>
              </div>
            )}

            {(open.checks ?? []).length > 0 && (
              <div>
                <div className="t-section-title">Server checks</div>
                <div style={{ display: "grid", gap: 6 }}>
                  {open.checks!.map((r) => (
                    <CheckRow key={r.name} r={r} />
                  ))}
                </div>
              </div>
            )}

            {((open.stackChecks ?? []).length > 0 || (open.stackIncidents ?? 0) > 0) && (
              <div>
                <div className="t-section-title">Stack checks · handled by the agents</div>
                <div className="t-muted" style={{ fontSize: 14.5, marginBottom: 8, lineHeight: 1.5 }}>
                  {stackFailing(open) || open.stackIncidents
                    ? `${stackFailing(open)} failing, ${open.stackIncidents ?? 0} open incident${open.stackIncidents === 1 ? "" : "s"}. These belong to the stacks on this server, not the server itself.`
                    : "All stack checks pass."}{" "}
                  <Link href="/incidents">Incidents</Link>
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  {[...open.stackChecks!].sort((x, y) => Number(x.healthy !== false) - Number(y.healthy !== false)).map((r) => (
                    <CheckRow key={r.name} r={r} />
                  ))}
                </div>
              </div>
            )}

            {(open.links ?? []).length > 0 && (
              <div>
                <div className="t-section-title">Links to other servers</div>
                <Kv rows={open.links!.map((l) => [l.peer, <span key={l.peer} style={{ color: l.loss >= 34 ? "var(--danger-fg)" : undefined, fontWeight: 600 }}>{l.loss} % packet loss{l.rttMs !== null ? ` · ${l.rttMs} ms round trip` : ""}</span>])} />
              </div>
            )}

            {(open.nics ?? []).length > 0 && (
              <div>
                <div className="t-section-title">Network ports</div>
                <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {open.nics!.map((p) => (
                    <span key={p.name} className="t-tag t-mono" style={{ borderColor: p.up === false ? "var(--danger-solid)" : undefined, color: p.up === false ? "var(--danger-fg)" : undefined }}>
                      <CheckMark healthy={p.up} />
                      {p.name} {p.up === false ? "no link" : p.up ? "up" : ""}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {open.state === "available" && (
              <div style={{ display: "grid", gap: 14 }}>
                <Kv rows={[["Address", open.address ?? open.name], ["Found as", open.role ?? "a server on the LAN"]]} />
                <div className="t-muted" style={{ fontSize: 14.5, lineHeight: 1.5 }}>
                  Add it so the agents watch it. TOSSI installs its SSH key once.
                </div>
                {isAdmin ? (
                  <>
                    <SshIn user={sshUser} setUser={setSshUser} port={sshPort} setPort={setSshPort} />
                    <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} />
                  </>
                ) : (
                  <div className="t-banner">
                    <Icon.shield size={18} />
                    Only admins can add servers.
                  </div>
                )}
                {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
              </div>
            )}

            {open.state === "not-connected" && (
              <div style={{ display: "grid", gap: 10 }}>
                <div className="t-section-title" style={{ margin: 0 }}>Connect it</div>
                {open.connectWhy && (
                  <div className="t-banner t-banner--warn" role="status">
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span><b>The last try did not connect:</b> {open.connectWhy}</span>
                  </div>
                )}
                {isAdmin ? (
                  <>
                    <SshIn user={sshUser} setUser={setSshUser} port={sshPort} setPort={setSshPort} />
                    <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} />
                  </>
                ) : (
                  <div className="t-banner">
                    <Icon.shield size={18} />
                    Only admins can connect servers.
                  </div>
                )}
                {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
              </div>
            )}
          </>
        )}
      </Drawer>

      <Drawer
        open={adding}
        onClose={() => { setAdding(false); setErr(""); setPw(""); setSshUser(""); setSshPort("22"); }}
        title="Add a server"
        foot={
          <button className="t-btn t-btn--primary" disabled={!addrOk || !sshUser.trim() || !portOk(sshPort) || (way === "password" && !pw) || busy} onClick={() => act({ op: "add", address: addr.trim(), user: sshUser.trim(), port: +sshPort, ...(way === "password" ? { password: pw } : {}) }, () => { setAdding(false); setAddr(""); })}>
            <Icon.link size={16} /> {busy ? "Adding" : "Add and connect"}
          </button>
        }
      >
        <div style={{ display: "grid", gap: 14 }}>
          <label className="t-field">
            <span className="t-field__label">Address</span>
            <input className="t-input t-mono" name="server-address" autoComplete="off" inputMode="decimal" spellCheck={false} placeholder="IPv4 address on the LAN, e.g. 10.10.1.114" value={addr} onChange={(e) => setAddr(e.target.value)} aria-invalid={!!addr.trim() && !addrOk} />
            {!!addr.trim() && !addrOk && <span className="t-field__hint" style={{ color: "var(--danger-fg)" }}>An IPv4 address, four numbers from 0 to 255 with dots between.</span>}
          </label>
          <SshIn user={sshUser} setUser={setSshUser} port={sshPort} setPort={setSshPort} />
          <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} />
          <div className="t-box" style={{ padding: "10px 14px", fontSize: 14.5, lineHeight: 1.5 }}>
            <b>What adding does.</b> The agents log in over SSH with TOSSI&apos;s key (a password is used once, not kept). Then you
            pick the stacks they watch.
          </div>
          {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
          <div className="t-banner">
            <Icon.shield size={18} />
            {way === "key"
              ? "A server not up yet is fine: TOSSI connects once it is."
              : "The password is not kept, so the server must answer now. Not up yet? Add TOSSI's key yourself."}
          </div>
        </div>
      </Drawer>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

// ?view=ran (the RAN tab) is read with useSearchParams, which needs a Suspense boundary
export default function ServersPage() {
  return (
    <Suspense fallback={null}>
      <ServersView />
    </Suspense>
  );
}
