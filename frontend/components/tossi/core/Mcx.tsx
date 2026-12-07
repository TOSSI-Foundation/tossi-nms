// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI CORE › MCX (operator 2026-11-28: "run MCX only when someone explicitly does, give the path to access it and the
// usernames and passwords"): TOSSI Core MCX started or stopped here (the core deploy agent runs its step alone), where a
// phone's TOSSI MCX app reaches it, and its users — one per SIM, a password made by the deploy agent and shown once
// (never kept by the NMS). No TOSSI Agents needed. Redesign 2026-12-05 (tossi-nms-ui-research/CORE-DESIGN.md): the
// summary card, setting up a phone as three numbered steps, the users as a table.
import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { useQuery } from "@tanstack/react-query";
import { Empty, PageHead } from "@/components/tossi/ui";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { useAuth } from "@/utils/auth";
import { apiGetAllSubscribersIds } from "@/utils/subscriberOperations";

type Access = { server: string; sign_in: string; sip_tls: string; sip_udp: string; domain: string };
type View = {
  ok: boolean; why?: string; server?: string; enabled: boolean; running: boolean; access: Access | null;
  users: { username: string; mcpttId: string }[]; job?: { state: string; want?: string; why?: string };
  setup?: { code: string; link: string; server: string } | null;   // the TOSSI MCX app's setup code for this site
};

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

async function post(path: string, body: unknown) {
  const r = await fetch(`/api/deploy${path}`, {
    method: "POST",
    headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.why || `the core deploy agent answered ${r.status}`);
  return j;
}

// the TOSSI MCX Android app, put next to the page by the NMS build (public/mcx/, Q100 operator 2026-11-28): app.json says
// which file, its version, size and sha256. A phone opens the link (or scans the QR) without an NMS sign-in.
type App = { file: string; version: string; size: number; sha256: string };
const useApp = () =>
  useQuery<App | null>({
    queryKey: ["mcx", "app"],
    queryFn: async () => {
      const r = await fetch("/mcx/app.json", { cache: "no-store" });
      return r.ok ? ((await r.json()) as App) : null;
    },
    retry: false,
    staleTime: Infinity,
  });

/** a QR code, dark on white in both themes (a phone camera reads that best) */
function useQr(text: string, width: number, level: "L" | "M") {
  const [qr, setQr] = useState("");
  useEffect(() => {
    if (!text) return;
    QRCode.toDataURL(text, { margin: 1, width, errorCorrectionLevel: level, color: { dark: "#000000", light: "#ffffff" } }).then(setQr, () => setQr(""));
  }, [text, width, level]);
  return qr;
}

/** copies a text: the clipboard API where the page is a secure context, else the older copy of a selected field (the NMS
 * on plain http has no clipboard API) */
async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
  document.body.appendChild(t); t.select(); document.execCommand("copy"); document.body.removeChild(t);
}

function InstallStep({ app, pending }: { app: App | null | undefined; pending: boolean }) {
  const url = app && typeof window !== "undefined" ? `${window.location.origin}/mcx/${app.file}` : "";
  const qr = useQr(url, 144, "M");
  return (
    <li className="t-mcx-step">
      <h3>Install the app</h3>
      {pending ? (
        <p>Checking for the app…</p>
      ) : !app ? (
        <p>This NMS was built without the TOSSI MCX app. Install it on the phone another way, then go to step 2.</p>
      ) : (
        <>
          {qr && <img src={qr} width={144} height={144} alt="QR code of the app's download link" />}
          <p>Scan the code with the phone&apos;s camera, or open the link on the phone. Android asks once to allow installs from the browser.</p>
          <a className="t-mono t-mcx-link" href={`/mcx/${app.file}`}>{url}</a>
          <p className="t-mcx-fine">
            TOSSI MCX for Android {app.version}, {(app.size / 1e6).toFixed(1)} MB. SHA-256 {app.sha256.slice(0, 16)}…
          </p>
          <p className="t-mcx-fine">The phone must reach this NMS&apos;s address to download it.</p>
        </>
      )}
    </li>
  );
}

function ConnectStep({ setup, running }: { setup?: View["setup"]; running: boolean }) {
  const qr = useQr(setup?.link ?? "", 168, "L");   // level L: the CA makes the code long, a lower level keeps it readable
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!setup) return;
    try {
      await copyText(setup.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <li className="t-mcx-step">
      <h3>Connect it to this site</h3>
      {!running || !setup ? (
        <p>{running ? "The setup code is not available yet." : "Available while MCX is running."}</p>
      ) : (
        <>
          {qr && <img src={qr} width={168} height={168} alt="QR code of this site's setup code for the TOSSI MCX app" />}
          <p>
            With the app installed, scan this code with the phone&apos;s camera. The app opens and asks to connect to <span className="t-mono">{setup.server}</span>.
          </p>
          <p>Or copy the setup code and paste it in the app, on its first screen or under Change server.</p>
          <button type="button" className="t-btn t-btn--sm" onClick={copy}>{copied ? "Copied" : "Copy setup code"}</button>
        </>
      )}
    </li>
  );
}

/** "imsi-001010100007488" or "001010100007488" -> the 15 digits */
export const imsiOf = (ueId: string) => ueId.replace(/^imsi-/, "");
const simOf = (mcpttId: string) => mcpttId.replace(/^sip:/, "").split("@")[0];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Mcx() {
  const auth = useAuth();
  const admin = auth.user?.role === 1;
  const q = useQuery<View>({
    queryKey: ["deploy", "mcx"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/mcx", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`The core deploy agent answered ${r.status}.`);
      return r.json();
    },
    refetchInterval: (qq) => (qq.state.data?.job?.state === "running" ? 3000 : 20_000),
    retry: false,
  });
  const subs = useQuery({ queryKey: ["mcx", "sims", auth.user?.authToken], queryFn: () => apiGetAllSubscribersIds(auth.user?.authToken ?? ""), enabled: !!auth.user?.authToken });
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [made, setMade] = useState<{ username: string; password: string } | null>(null);
  const [name, setName] = useState("");
  const [imsi, setImsi] = useState("");
  const [sure, setSure] = useState("");
  const [stopping, setStopping] = useState(false);
  const v = q.data;
  const job = v?.job?.state === "running";
  const running = !!v?.running;

  const act = async (f: () => Promise<unknown>) => {
    setErr("");
    setBusy(true);
    try {
      await f();
      await q.refetch();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const user = (action: "add" | "passwd" | "remove", username: string, sim = "") =>
    act(async () => {
      const r = await post("/mcx/users", { action, username, imsi: sim });
      setMade(r.password ? { username: r.username, password: r.password } : null);
      setSure("");
      if (action === "add") { setName(""); setImsi(""); }
    });
  const users = v?.users ?? [];
  const used = new Set(users.map((u) => simOf(u.mcpttId)));
  const sims = (subs.data ?? []).map((s) => imsiOf(s.ueId)).filter((x) => !used.has(x));

  const title = q.isPending
    ? "Reading MCX…"
    : !v?.ok
      ? "MCX state unknown"
      : job
        ? v.job?.want === "on" ? `MCX is starting on ${v.server}` : "MCX is stopping"
        : running
          ? `MCX is running on ${v.server}`
          : "MCX is off";
  const lines = [
    q.isError && `The core deploy agent is not responding. ${(q.error as Error).message}`,
    v && !v.ok && (v.why || "The core deploy agent did not say why."),
    err && `The last action failed: ${err}`,
    v?.job?.state === "failed" && `The last ${v.job.want === "on" ? "start" : "stop"} did not finish: ${v.job.why}`,
    job && "This takes about a minute.",
    running && v?.access && <>Phones sign in at <span className="t-mono">{v.access.sign_in}</span>.</>,
    v?.ok && !running && !job && "Start MCX to give phones push-to-talk, messages and video over this core. It runs on the core's server. Its users and data are kept while it is off.",
  ];
  const tallies: Tally[] = v?.ok
    ? [
        { k: "users", label: "Users", n: users.length, means: "One per SIM" },
        { k: "sims", label: "SIMs without a user", n: subs.data ? sims.length : null, means: "Can be given a user" },
        { k: "app", label: "App for Android", n: null, text: app.data ? app.data.version : app.isPending ? "…" : "Not included", means: app.data ? "Download it below" : "In this NMS build" },
      ]
    : [];

  const toggle = !v?.ok ? undefined : running || (job && v.job?.want === "on") ? (
    <button type="button" className="t-btn" disabled={!admin || busy || job} aria-expanded={stopping} title={admin ? undefined : "Only an admin can start or stop MCX"} onClick={() => setStopping(!stopping)}>
      Stop MCX
    </button>
  ) : (
    <button type="button" className="t-btn t-btn--primary" disabled={!admin || busy || job} title={admin ? "Start MCX on this core. This takes about a minute." : "Only an admin can start or stop MCX"}
      onClick={() => act(() => post("/mcx", { enabled: true }))}>
      Start MCX
    </button>
  );

  return (
    <>
      <PageHead
        title="MCX"
        sub="Push-to-talk, messages, files and video for phones on TOSSI Core. MCX runs only while it is turned on here."
        actions={
          <>
            <button type="button" className="t-btn" onClick={() => q.refetch()}>Refresh</button>
            {toggle}
          </>
        }
      />
      {stopping && (
        <ConfirmBox
          question="Stop MCX?"
          detail="Phones lose push-to-talk, messages and video until it is started again. Its users and data are kept."
          yes="Yes, stop MCX"
          onYes={() => { setStopping(false); act(() => post("/mcx", { enabled: false })); }}
          onCancel={() => setStopping(false)}
        />
      )}
      <Summary id="mcx-head" title={title} lines={lines} source="From the core deploy agent, every 20 seconds." tallies={tallies} />

      <section className="t-core-sec" aria-labelledby="mcx-phone">
        <div className="t-core-sec__head">
          <h2 id="mcx-phone">Set up a phone</h2>
          <p>Three steps on the phone. Its SIM must be in <Link href="/core/subscribers">Subscribers</Link>.</p>
        </div>
        <ol className="t-mcx-steps">
          <InstallStep app={app.data} pending={app.isPending} />
          <ConnectStep setup={v?.setup} running={running} />
          <li className="t-mcx-step">
            <h3>Sign in</h3>
            {running ? (
              <p>
                Sign in with a user from the list below. The phone must reach <span className="t-mono">{v?.access?.server}</span>.
              </p>
            ) : (
              <p>Available while MCX is running.</p>
            )}
          </li>
        </ol>
      </section>

      {running && (
        <section className="t-alm-list t-core-sec" aria-labelledby="mcx-users">
          <div className="t-core-sec__head">
            <h2 id="mcx-users">Users</h2>
            <p>One user per SIM. The user&apos;s MCPTT ID comes from the SIM&apos;s IMSI.</p>
          </div>
          {made && (
            <div className="t-banner" role="status">
              Password for <b>{made.username}</b>: <span className="t-mono t-mcx-pw">{made.password}</span>. It is shown only this once, so give it to the user now.
            </div>
          )}
          {users.length === 0 ? (
            <Empty icon="users" title="No users yet">Add a user for a SIM below.</Empty>
          ) : (
            <div className="t-alm-scroll">
              <table className="t-alm-table">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">SIM (IMSI)</th>
                    <th scope="col">MCPTT ID</th>
                    <th scope="col"><span className="u-off-screen">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <Fragment key={u.username}>
                      <tr>
                        <td className="t-mono">{u.username}</td>
                        <td className="t-mono">{simOf(u.mcpttId)}</td>
                        <td className="t-mono">{u.mcpttId}</td>
                        <td className="t-mcx-acts">
                          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} onClick={() => user("passwd", u.username)} title="Make a new password. The old one stops working.">
                            New password
                          </button>
                          <button type="button" className="t-btn t-btn--sm t-btn--danger" disabled={!admin || busy} aria-expanded={sure === u.username} onClick={() => setSure(sure === u.username ? "" : u.username)}>
                            Remove
                          </button>
                        </td>
                      </tr>
                      {sure === u.username && (
                        <tr className="t-mcx-confirm">
                          <td colSpan={4}>
                            <ConfirmBox
                              question={`Remove ${u.username}?`}
                              detail="The user can no longer sign in to MCX. The SIM stays in Subscribers and can be given a new user."
                              yes="Yes, remove user"
                              onYes={() => user("remove", u.username)}
                              onCancel={() => setSure("")}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {admin && (
            <form className="t-core-sec__foot t-mcx-add" onSubmit={(e) => { e.preventDefault(); if (name.trim() && imsi) user("add", name.trim(), imsi); }}>
              <label>
                Username
                <input className="t-input" placeholder="For example, alice" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                SIM
                <select className="t-input" value={imsi} onChange={(e) => setImsi(e.target.value)}>
                  <option value="">Choose a SIM</option>
                  {sims.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
              <button type="submit" className="t-btn t-btn--primary" disabled={busy || !name.trim() || !imsi}>Add user</button>
              {subs.data && !sims.length && <span>Every SIM has a user. Add a SIM in <Link href="/core/subscribers">Subscribers</Link> first.</span>}
            </form>
          )}
        </section>
      )}

      {running && v?.access && (
        <section className="t-core-sec" aria-labelledby="mcx-addr">
          <div className="t-core-sec__head">
            <h2 id="mcx-addr">Addresses</h2>
            <p>Where phones reach MCX on this core.</p>
          </div>
          <dl className="t-core-sec__body t-mcx-addr">
            <div><dt>Sign-in (IdMS)</dt><dd className="t-mono">{v.access.sign_in}</dd></div>
            <div><dt>SIP over TLS</dt><dd className="t-mono">{v.access.sip_tls}</dd></div>
            <div><dt>SIP over UDP (the IMS path)</dt><dd className="t-mono">{v.access.sip_udp}</dd></div>
            <div><dt>Domain</dt><dd className="t-mono">{v.access.domain}</dd></div>
          </dl>
        </section>
      )}
    </>
  );
}
