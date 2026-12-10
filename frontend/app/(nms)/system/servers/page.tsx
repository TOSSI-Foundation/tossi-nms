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
import { agentsGet, getNmsServers, isAgentsStack, serverOp } from "@/utils/agents/live";
import { getTargets } from "@/utils/deploy";
import { Drawer, Empty, Kv, PageHead, Pill, Toast, ago, stampZ, useNow } from "@/components/tossi/ui";
import { AgentGlyph, DOMAIN_LABEL, HealthMark } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { Fleet, Found, KIND_WORD, ServerArt, kindOf } from "@/components/tossi/servers/Fleet";
import { NmsServers } from "@/components/tossi/servers/NmsServers";
import { lanOf, netsOf } from "@/utils/servers/lan";
import { useNmsHost } from "@/utils/coreStatus";

const SUB = "Servers monitored by TOSSI Agents, and their health.";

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
  if (h.os || h.kernel) rows.push(["System", [h.os, h.kernel && `kernel ${h.kernel}`].filter(Boolean).join(", ")]);
  if (typeof h.cpus === "number") rows.push(["CPU", `${h.cpus} CPUs`]);
  if (typeof h.mem_gb === "number") rows.push(["Memory", `${h.mem_gb.toFixed(1)} GB`]);
  if (typeof rec?.k8s === "boolean") rows.push(["Kubernetes", rec.k8s ? "Yes" : "No"]);
  if (at(rec?.added_at)) rows.push(["Added", `${at(rec?.added_at)}${rec?.added_by ? ` by ${rec.added_by}` : ""}`]);
  if (at(rec?.connected_at)) rows.push(["Connected", at(rec?.connected_at)]);
  rows.push(["Last checked", s.checkedAt ? `${stampZ(s.checkedAt)} (${ago(s.checkedAt)})` : "Not checked yet"]);
  return (
    <Sec title="Server details">
      <Kv rows={rows} />
      {!rec && !q.isPending && <p className="t-srvd-note">Its system, CPU and memory show once this NMS has the agents operator token (TOSSI_AGENTS_TOKEN).</p>}
    </Sec>
  );
}

type Health = "ok" | "warn" | "down" | "pending" | "available";

const healthOf = (s: Site): Health =>
  s.state === "offline" ? "down" : s.state === "available" ? "available" : s.state === "not-connected" ? "pending" : (s.causes ?? []).length ? "warn" : "ok";

const stackFailing = (s: Site) => (s.stackChecks ?? []).filter((r) => r.healthy === false).length;

/** one part of the server window: a heading with a short note, then its content */
function Sec({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="t-srvd-sec">
      <div className="t-srvd-sec__head">
        <h3>{title}</h3>
        {note && <p>{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Checks({ list }: { list: KpiReading[] }) {
  return (
    <ul className="t-srvd-checks">
      {list.map((r) => (
        <li key={r.name} className={r.healthy === false ? "is-bad" : undefined}>
          <span className="t-srvd-checks__name">{r.name}</span>
          <State tone={r.healthy === false ? "danger" : r.healthy ? "ok" : "idle"}>{r.healthy === false ? "Failing" : r.healthy ? "OK" : r.value ?? "No reading"}</State>
          {r.detail && <span className="t-srvd-checks__detail">{r.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

const tidy = (t: string) => t.replace(/ · /g, ", ");

function Stacks({ s }: { s: Site }) {
  if (!s.stacks.length) return <span className="t-faint" style={{ fontSize: 14.5 }}>No stacks monitored</span>;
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
    <Sec title="Stacks monitored by TOSSI Agents" note="Deployed stacks are always monitored. Others are monitored and repaired only when selected.">
      {choosable.length === 0 ? (
        <p className="t-srvd-note">{!known ? "The stacks found on this server show here once this NMS has the agents operator token (TOSSI_AGENTS_TOKEN)." : s.host ? "Only TOSSI Agents run on this server." : "No stacks found on this server yet."}</p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {choosable.map((k) => (
            <label key={k.id} className={`t-pick${on[k.id!] ? " is-on" : ""}`}>
              <input type="checkbox" checked={locked.has(k.id!) || !!on[k.id!]} disabled={!canSave || locked.has(k.id!)} onChange={(e) => setOn({ ...on, [k.id!]: e.target.checked })} />
              {k.domain && <AgentGlyph domain={k.domain} size={30} />}
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 600, fontSize: 15.5 }}>
                  {k.name}
                  {k.count ? <span className="t-faint" style={{ fontWeight: 600 }}>{`, ${k.running} of ${k.count} running`}</span> : null}
                </span>
                {(k.why || k.how) && <span className="t-muted" style={{ fontSize: 14.5 }}>{tidy(k.why || k.how)}</span>}
              </span>
              {locked.has(k.id!) ? (
                <Pill tone="brand" dot={false}>Deployed by TOSSI</Pill>
              ) : (
                <Pill tone={k.state === "watched" ? "ok" : k.state === "waiting" ? "warn" : "idle"}>
                  {k.state === "watched" ? "Monitored" : k.state === "waiting" ? "Pending" : k.state === "not-supported" ? "No agents available" : "Not monitored"}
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
    </Sec>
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
          {scan.tookS !== undefined ? `, took ${Math.round(scan.tookS)} s` : ""}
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
              {". Managed: "}<span className="t-mono">{managed.map((m) => m.address).join(", ")}</span>
            </>
          )}
          {fresh.length > 0 && (
            <>
              {". Available to add: "}<span className="t-mono">{fresh.map((m) => m.address).join(", ")}</span> <span className="t-faint">(below, under Found on the LAN)</span>
            </>
          )}
        </span>
      </div>
      {hidden.length > 0 && (
        <div className="t-scanres__row">
          <span className="t-scanres__k">Not listed</span>
          <span>{hidden.map(([why, n]) => `${n} ${why}${n === 1 ? "" : "s"}`).join(", ")}</span>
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
        <div className="t-scan__text">{`Waiting for the infra agent to start the scan, ${secs(now - (t(scan.askedAt) || since))} s`}</div>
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
        {`Scanning the LAN, ${Math.round(ran)} s${scan.tookS ? `. The last scan took ${Math.round(scan.tookS)} s` : ""}`}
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

/** The command that installs TOSSI's key line for the SSH user, run on the server as that user. The line is put in single
 * quotes (a single quote inside it is closed, escaped and reopened), so its double quotes reach the file as they are. */
function keyCommand(keyLine: string): string {
  const q = "'" + keyLine.replace(/'/g, "'\\''") + "'";
  return `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo ${q} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

/** The address TOSSI's key is limited to (from="..."): the TOSSI Agents host. */
const keyFrom = (keyLine: string) => /from="([^"]+)"/.exec(keyLine)?.[1] ?? "";

// The manual way, said step by step (operator 2026-12-10: the bare key line was copied and run in a terminal, where it is
// no command; the dialog must say exactly where it goes and give the command to run)
function KeySteps({ keyLine, user, copied, setCopied }: { keyLine: string; user: string; copied: "" | "cmd" | "line"; setCopied: (c: "" | "cmd" | "line") => void }) {
  const who = user.trim();
  const cmd = keyCommand(keyLine);
  const from = keyFrom(keyLine);
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <ol className="t-muted" style={{ fontSize: 14.5, lineHeight: 1.55, margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>
        <li>
          Log in to the server as <b>{who || "the SSH user above"}</b>{who === "root" ? "" : <> (the key works only for that login{who ? <>: run the command as <code>{who}</code>, not with sudo</> : null})</>}.
        </li>
        <li>Run this command there. It adds TOSSI&apos;s key to <code>~/.ssh/authorized_keys</code>:</li>
      </ol>
      <textarea className="t-input t-mono" aria-label="The command to run on the server" readOnly rows={5} value={cmd} onFocus={(e) => e.target.select()} style={{ fontSize: 13, resize: "none" }} />
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <button type="button" className="t-btn t-btn--sm t-btn--primary" onClick={() => setCopied(copyText(cmd) ? "cmd" : "")}>
          <Icon.copy size={15} /> {copied === "cmd" ? "Copied" : "Copy the command"}
        </button>
        <button type="button" className="t-btn t-btn--sm" title="Only the line itself, to paste into ~/.ssh/authorized_keys with an editor" onClick={() => setCopied(copyText(keyLine) ? "line" : "")}>
          {copied === "line" ? "Copied" : "Copy only the key line"}
        </button>
      </div>
      <ol start={3} className="t-muted" style={{ fontSize: 14.5, lineHeight: 1.55, margin: 0, paddingLeft: 20 }}>
        <li>
          Then add the server here: TOSSI logs in with its key, no password.
          {from ? <> The key is accepted only from the TOSSI Agents host (<code>{from}</code>), so use the server&apos;s address on that same network.</> : null}
        </li>
      </ol>
    </div>
  );
}

// How TOSSI gets onto a server: the SSH password once (TOSSI installs its own restricted key and forgets the
// password), or the operator puts that key line into the server's authorized_keys and no password is given at all.
function WayIn({ way, setWay, keyLine, pw, setPw, user = "" }: { way: Way; setWay: (w: Way) => void; keyLine?: string; pw: string; setPw: (s: string) => void; user?: string }) {
  const [copied, setCopied] = useState<"" | "cmd" | "line">("");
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
          <b>Install the TOSSI key manually</b>
          <span>No password: the operator installs the TOSSI key on the server.</span>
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
        <KeySteps keyLine={keyLine} user={user} copied={copied} setCopied={setCopied} />
      ) : (
        <div className="t-banner t-banner--warn">TOSSI&apos;s key is not ready yet: the infra agent makes it when it starts.</div>
      )}
    </div>
  );
}


// the fleet at a glance, on the page console: how many servers are up, what runs on them and how their checks stand
function ServersView() {
  useNow(1000);
  // one Servers page: the servers TOSSI watches and the machines found on the LAN, no TOSSI/RAN switch (user, 11-03)
  const tabs = null;
  const { data, status: agentsStatus, error: agentsError } = useAgents();
  const nmsServers = useQuery({ queryKey: ["nms", "servers"], queryFn: getNmsServers, retry: false, refetchInterval: 15000 });
  // the machine this NMS runs on, as its backend reports it: marked on that server
  const nmsHost = useNmsHost().data;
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
    if (asked) router.replace("/system/servers", { scroll: false });
  };
  const done = (text: string) => {
    setToast(text);
    qc.invalidateQueries({ queryKey: ["agents"] });
    qc.invalidateQueries({ queryKey: ["nms", "servers"] });
    qc.invalidateQueries({ queryKey: ["deploy", "targets"] });
  };
  // a server added but not connected: its drawer shows the SSH login it was added with, to correct it (live 11-19: a
  // second add kept the first server's user, so the agents tried a login that does not exist there)
  const listing = useQuery({ queryKey: ["agents", "servers-listing"], queryFn: () => agentsGet("servers"), retry: false, refetchInterval: 30000 });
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
    // TOSSI Agents not answering: the servers this NMS keeps in its own database, which can be added, connected and
    // removed without them (main 421383e)
    if (agentsStatus !== "pending") {
      return (
        <>
          <PageHead title="Servers" sub={SUB} />
          {tabs}
          <NmsServers isAdmin={user?.role === 1} why={unlinked ? "not connected to this NMS" : why} />
        </>
      );
    }
    return (
      <>
        <PageHead title="Servers" sub={SUB} />
        {tabs}
        <section className="t-core-sec">
          <Empty icon="servers" title={agentsStatus === "pending" ? "Reading the servers" : unlinked ? "TOSSI Agents not connected" : "The servers cannot be shown now"}>
            {agentsStatus === "pending"
              ? "TOSSI Agents have not answered this NMS yet."
              : unlinked
                ? "This NMS is not connected to TOSSI Agents, which list the servers."
                : `TOSSI Agents are not answering (${why || "no answer"}). Servers show once they do.`}
          </Empty>
        </section>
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
          .map((r): KpiReading => ({ ...r, name: `${a.name}: ${r.name}`, detail: a.state === "unreachable" ? `${r.detail ? `${r.detail}. ` : ""}Last known: ${a.name} is not reporting.` : r.detail })),
      );
      return failing.length ? { ...s, stackChecks: [...(s.stackChecks ?? []), ...failing] } : s;
    })
    .map((s): Site => {
      const rec = s.host ? undefined : (nmsServers.data ?? []).find((n) => n.name === s.key);
      if (!rec || !Array.isArray(rec.watch_stacks)) return s;
      const chosen = rec.watch_stacks;
      return {
        ...s,
        stacks: s.stacks.map((k) => {
          if (!k.id || isAgentsStack(k.id)) return k;
          const on = chosen.includes(k.id);
          if (on && k.state === "not-watched") return { ...k, watched: true, state: "waiting", why: k.why || "Saved: TOSSI Agents take it up within a minute." };
          if (!on && k.watched) return { ...k, watched: false, state: "not-watched" };
          return k;
        }),
      };
    })
    .map((s): Site => {
      // on the NMS's own machine only: the same namespace on another cluster is not this NMS
      const ns = nmsHost?.namespace;
      if (!ns || !nmsHost?.address || s.address !== nmsHost.address) return s;
      const inNs = new RegExp(`namespace ${ns.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
      return s.stacks.some((k) => inNs.test(k.how)) ? { ...s, stacks: s.stacks.map((k) => (inNs.test(k.how) ? { ...k, name: "TOSSI NMS" } : k)) } : s;
    });
  const open = sites.find((s) => s.id === openId) ?? null;
  // where this NMS runs: a server TOSSI Agents know (managed or found), or a machine they do not (then drawn as not
  // managed on its LAN). The stack the agents find in the NMS's namespace is the NMS itself
  const nmsAt = nmsHost?.address || "";
  const nmsSite = nmsAt ? sites.find((s) => s.address === nmsAt) : undefined;
  const nmsLoose: Site | undefined =
    nmsAt && !nmsSite ? { id: "nms-host", name: nmsAt, address: nmsAt, role: "", state: "available", stacks: [] } : undefined;

  const host = sites.find((s) => s.host);
  const servers = sites.filter((s) => !s.host && s.state !== "available");
  const available = sites.filter((s) => s.state === "available");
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
  // the LANs: the networks of the TOSSI Agents host, as the last scan found them
  const hostNets = (scan?.networks ?? []).map((x) => x.cidr);
  const nets = netsOf(hostNets);
  // the head strip of the server window: its size and how it answers, from the live list
  const serverBad = (open?.checks ?? []).filter((r) => r.healthy === false).length;
  const openFacts: [string, string, boolean?][] = !open
    ? []
    : ([
        open.cpu != null ? ["CPUs", String(open.cpu)] : null,
        open.memory != null ? ["Memory", `${Math.round(open.memory)} GB`] : null,
        open.state === "online" && open.rttMs != null ? ["SSH round trip", `${open.rttMs} ms`] : null,
        (open.checks ?? []).length ? ["Server checks", serverBad ? `${serverBad} failing` : `${open.checks!.length} of ${open.checks!.length} pass`, serverBad > 0] : null,
        stackFailing(open) ? ["Stack checks", `${stackFailing(open)} failing`, true] : null,
      ].filter(Boolean) as [string, string, boolean?][]);

  // the summary: how many servers TOSSI manages, how they stand, and what else is on the LAN
  const up = servers.filter((x) => healthOf(x) === "ok").length;
  const pendingN = servers.filter((x) => healthOf(x) === "pending").length;
  const hostDown = !!host && healthOf(host) === "down";
  const fleetTitle = hostDown
    ? "The TOSSI Agents host is down"
    : !servers.length
      ? "No server managed yet"
      : down
        ? `${down} of ${servers.length} ${servers.length === 1 ? "server is" : "servers are"} down`
        : warn
          ? `${warn} of ${servers.length} ${servers.length === 1 ? "server needs" : "servers need"} attention`
          : `${servers.length === 1 ? "The managed server is" : `All ${servers.length} managed servers are`} up`;
  const lans = Array.from(new Set(servers.map((x) => lanOf(x.address, nets)).filter((x): x is string => !!x)));
  const fleetLines = [
    host ? `The TOSSI Agents host is ${host.address || host.name}, with ${data.agents.length} agents.` : "",
    !nmsAt
      ? ""
      : nmsSite?.host
        ? "This NMS runs on the TOSSI Agents host."
        : nmsSite
          ? `This NMS runs on ${nmsAt}${nmsSite.state === "available" ? ", found on the LAN but not managed" : ""}.`
          : `This NMS runs on ${nmsAt}, which TOSSI Agents do not manage.`,
    `${lans.length ? `On ${lans.join(", ")}.` : ""}${available.length ? ` ${available.length} more found on the LAN, not managed.` : ""}`.trim(),
  ];
  const fleetTallies: Tally[] = [
    { k: "managed", label: "Managed", n: servers.length, means: "Besides the host" },
    { k: "up", label: "Up", n: up, means: "Reachable, no problem" },
    { k: "warn", label: "Need attention", n: warn, tone: warn ? "warn" : undefined, means: warn ? "See each server" : "None" },
    { k: "down", label: "Down", n: down, tone: down ? "danger" : undefined, means: down ? "Not reachable" : "None" },
    { k: "pending", label: "Not connected", n: pendingN, means: pendingN ? "Waiting for the TOSSI key" : "None" },
    { k: "found", label: "Found on the LAN", n: available.length, href: available.length ? "#found" : undefined, means: "Not managed" },
  ];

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
      <Summary
        id="srv-head"
        title={fleetTitle}
        lines={fleetLines}
        source={agentsStatus !== "success" ? "TOSSI Agents are not answering. The servers show as last reported." : undefined}
        tallies={fleetTallies}
      />

      <section className="t-core-sec t-fleet-sec" aria-labelledby="srv-fleet-h">
        <div className="t-core-sec__head">
          <h2 id="srv-fleet-h">Fleet</h2>
          <p>The TOSSI Agents host, each LAN, and the servers on it. Select a server for its checks, stacks and connection.</p>
          <span className="t-fleet-sec__act">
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
          </span>
        </div>
        {scan && (scanSince > 0 || scan.pending) && <ScanProgress scan={scan} since={scanSince || Date.now()} />}
        {/* the result of the scan just asked for, for half a minute */}
        {scan && scanSince > 0 && scanDone && <ScanResult scan={scan} />}
        <Fleet
          host={host}
          servers={servers}
          hostAgents={data.agents.length}
          network={data.network?.name}
          networks={hostNets}
          healthOf={healthOf}
          onOpen={setOpenId}
          onAdd={() => setAdding(true)}
          canAdd={isAdmin}
          nmsAt={nmsAt}
          nmsLoose={nmsLoose}
          onAddAt={(a) => {
            setAddr(a);
            setAdding(true);
          }}
        />
        <div className="t-fleet-legend">
          <span><i className="is-up" /> Link up</span>
          <span><i className="is-down" /> Server down</span>
          <span><i className="is-none" /> Not connected yet</span>
          <span className="t-fleet-legend__glow"><b className="is-ok" /> Up</span>
          <span className="t-fleet-legend__glow"><b className="is-warn" /> Needs attention</span>
          <span className="t-fleet-legend__glow"><b className="is-down" /> Down, shown greyed</span>
        </div>
      </section>

      {available.length > 0 && (
        <section id="found" className="t-core-sec" aria-labelledby="srv-found-h">
          <div className="t-core-sec__head">
            <h2 id="srv-found-h">Found on the LAN</h2>
            <p>{`${available.length} ${available.length === 1 ? "server" : "servers"} not managed. Add one to monitor it.`}</p>
          </div>
          <div className="t-fleet-foundgrid">
            {available.map((s) => (
              <Found key={s.id} s={s} onOpen={() => setOpenId(s.id)} nms={s.address === nmsAt} />
            ))}
          </div>
        </section>
      )}

      <Drawer
        open={!!open}
        onClose={closeOpen}
        className="t-srvd"
        tone={open?.host ? "master" : oh === "pending" ? undefined : oh}
        lead={open && <ServerArt s={open} h={oh} />}
        title={open && (open.host ? "TOSSI Agents host" : open.name)}
        head={
          open && (
            <div className="t-srvd-id">
              <span className="t-srvd-id__state">
                {open.state === "available" ? <State tone="idle">Found on the LAN, not managed</State> : <HealthMark state={oh} site={open} />}
                {open.address === nmsAt && <span className="t-fleet__nms">This TOSSI NMS runs here</span>}
              </span>
              <span className="t-srvd-id__meta">
                {open.address && (open.host || open.name !== open.address) && <span className="t-mono">{open.address}</span>}
                <span>{[open.state === "available" || open.host ? "" : KIND_WORD[kindOf(open)], lanOf(open.address, nets) ?? "", open.platform ? tidy(open.platform) : ""].filter(Boolean).join(", ")}</span>
              </span>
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
            {openFacts.length > 0 && (
              <dl className="t-srvd-facts">
                {openFacts.map(([k, v, bad]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className={bad ? "is-bad" : undefined}>{v}</dd>
                  </div>
                ))}
              </dl>
            )}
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
              <Sec title="What is wrong">
                <div style={{ display: "grid", gap: 8 }}>
                  {open.causes!.map((c, k) => (
                    <div key={k} className="t-cause" style={{ ["--link" as string]: oh === "down" && k === 0 ? "var(--danger-solid)" : "var(--warn-solid)" }}>
                      <b>{c.what}</b>
                      <span style={{ whiteSpace: "pre-wrap" }}>{c.detail}</span>
                      <div className="t-row" style={{ gap: 12, marginTop: 5, fontSize: 13 }}>
                        {c.at && (
                          <span className="t-faint">
                            {`Since ${ago(c.at)}, ${stampZ(c.at)}`}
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
              </Sec>
            )}

            {(open.checks ?? []).length > 0 && (
              <Sec title="Server checks" note={serverBad ? `${serverBad} failing` : `All ${open.checks!.length} pass`}>
                <Checks list={open.checks!} />
              </Sec>
            )}

            {((open.stackChecks ?? []).length > 0 || (open.stackIncidents ?? 0) > 0) && (
              <Sec
                title="Stack checks"
                note={
                  <>
                    {stackFailing(open) || open.stackIncidents
                      ? `${stackFailing(open)} failing, ${open.stackIncidents ?? 0} open incident${open.stackIncidents === 1 ? "" : "s"}. These belong to the stacks on this server, not the server itself. `
                      : "All pass. Handled by the agents. "}
                    <Link href="/agents/incidents">Incidents</Link>
                  </>
                }
              >
                {(open.stackChecks ?? []).length > 0 && <Checks list={[...open.stackChecks!].sort((x, y) => Number(x.healthy !== false) - Number(y.healthy !== false))} />}
              </Sec>
            )}

            {open.state !== "available" && open.state !== "not-connected" && <StackPicker key={open.id} s={open} canSave={canChange} why={whyNot} known={!!data.serversFull} onSaved={done} />}

            {(open.agents ?? []).length > 0 && (
              <Sec title={open.host ? "Agents running here" : "Monitored by"} note={`${(open.host ? data.agents : open.agents!).length} agents`}>
                <ul className="t-srvd-agents">
                  {(open.host ? data.agents : open.agents!).map((a) => (
                    <li key={a.id}>
                      <AgentGlyph domain={a.domain} size={22} />
                      <span>{a.name}</span>
                      <span>{DOMAIN_LABEL[a.domain]}</span>
                    </li>
                  ))}
                </ul>
              </Sec>
            )}

            {open.state !== "available" && <HostFacts s={open} />}

            {(open.links ?? []).length > 0 && (
              <Sec title="Links to other servers">
                <Kv rows={open.links!.map((l) => [l.peer, <span key={l.peer} style={{ color: l.loss >= 34 ? "var(--danger-fg)" : undefined, fontWeight: 600 }}>{l.loss} % packet loss{l.rttMs !== null ? `, ${l.rttMs} ms round trip` : ""}</span>])} />
              </Sec>
            )}

            {(open.nics ?? []).length > 0 && (
              <Sec title="Network ports">
                <div className="t-srvd-ports">
                  {open.nics!.map((p) => (
                    <State key={p.name} tone={p.up === false ? "danger" : p.up ? "ok" : "idle"}>
                      <span className="t-mono">{p.name}</span> {p.up === false ? "No link" : p.up ? "Up" : "Unknown"}
                      {p.flaps ? `, ${p.flaps} ${p.flaps === 1 ? "flap" : "flaps"}` : ""}
                    </State>
                  ))}
                </div>
              </Sec>
            )}

            {open.state === "available" && (
              <Sec title="Add it to TOSSI" note="Adding it places it under agent monitoring. TOSSI installs its SSH key once.">
                <Kv rows={[["Address", open.address ?? open.name], ["Found as", open.role ?? "a server on the LAN"]]} />
                {isAdmin ? (
                  <>
                    <SshIn user={sshUser} setUser={setSshUser} port={sshPort} setPort={setSshPort} />
                    <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} user={sshUser} />
                  </>
                ) : (
                  <div className="t-banner">
                    <Icon.shield size={18} />
                    Only admins can add servers.
                  </div>
                )}
                {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
              </Sec>
            )}

            {open.state === "not-connected" && (
              <Sec title="Connect it">
                {open.connectWhy && (
                  <div className="t-banner t-banner--warn" role="status">
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span><b>The last connection attempt failed:</b> {open.connectWhy}</span>
                  </div>
                )}
                {isAdmin ? (
                  <>
                    <SshIn user={sshUser} setUser={setSshUser} port={sshPort} setPort={setSshPort} />
                    <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} user={sshUser} />
                  </>
                ) : (
                  <div className="t-banner">
                    <Icon.shield size={18} />
                    Only admins can connect servers.
                  </div>
                )}
                {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
              </Sec>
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
          <WayIn way={way} setWay={setWay} keyLine={data.serverKey?.line} pw={pw} setPw={setPw} user={sshUser} />
          <div className="t-box" style={{ padding: "10px 14px", fontSize: 14.5, lineHeight: 1.5 }}>
            <b>What adding does.</b> The agents log in over SSH with the TOSSI key (a password is used once and not stored). Then
            select the stacks to monitor.
          </div>
          {err && <div className="t-banner t-banner--down" role="alert">{err}</div>}
          <div className="t-banner">
            <Icon.shield size={18} />
            {way === "key"
              ? "A server that is not yet up can be added: TOSSI connects once it is reachable."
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
