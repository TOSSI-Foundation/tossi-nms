// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI CORE › MCX (operator 2026-11-28: "run MCX only when someone explicitly does, give the path to access it and the
// usernames and passwords"): TossiCore MCX started or stopped here (the core deploy agent runs its step alone), where a
// phone's TOSSI MCX app reaches it, and its users — one per SIM, a password made by the deploy agent and shown once
// (never kept by the NMS). No TOSSI Agents needed.
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useQuery } from "@tanstack/react-query";
import { Card, CardHead, Empty, PageHead, Pill } from "@/components/tossi/ui";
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

function GetApp({ server }: { server?: string }) {
  const q = useQuery<App | null>({
    queryKey: ["mcx", "app"],
    queryFn: async () => {
      const r = await fetch("/mcx/app.json", { cache: "no-store" });
      return r.ok ? ((await r.json()) as App) : null;
    },
    retry: false,
    staleTime: Infinity,
  });
  const app = q.data;
  const url = app && typeof window !== "undefined" ? `${window.location.origin}/mcx/${app.file}` : "";
  const [qr, setQr] = useState("");
  useEffect(() => {
    if (!url) return;
    // dark on white in both themes: a phone camera reads that best
    QRCode.toDataURL(url, { margin: 1, width: 168, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }).then(setQr, () => setQr(""));
  }, [url]);
  return (
    <Card>
      <CardHead title="Get the app" meta={app ? `TOSSI MCX for Android · ${app.version}` : undefined} />
      <div className="t-card__body">
        {q.isPending ? (
          <span className="t-faint">Reading…</span>
        ) : !app ? (
          <span className="t-faint">This NMS was built without the TOSSI MCX app.</span>
        ) : (
          <div className="t-row" style={{ gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
            {qr && <img src={qr} width={168} height={168} alt="QR code of the app's download link" style={{ borderRadius: 6 }} />}
            <div className="t-stack" style={{ gap: 8, minWidth: 0, flex: "1 1 260px" }}>
              <span>On the phone, scan the code with the camera or open the link, then install the app (Android asks once to allow installs from the browser).</span>
              <a className="t-mono" href={`/mcx/${app.file}`} style={{ wordBreak: "break-all" }}>{url}</a>
              <span className="t-faint">{`${(app.size / 1e6).toFixed(1)} MB · sha256 ${app.sha256.slice(0, 16)}…`}</span>
              {server && <span>Then connect the app to this site with its setup code (Connect a phone, below) and sign in with a user from the list.</span>}
              <span className="t-faint">The phone must reach this NMS&apos;s address for the download.</span>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

/** The TOSSI MCX app's setup code for this site (1.0.0: one app for every site): a QR code the phone's camera opens in the
 * app, and the same code to paste. Nothing secret: the server's address and its public CA. The app asks the user to
 * confirm the server before it keeps it. */
function ConnectPhone({ setup }: { setup: { code: string; link: string; server: string } }) {
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // dark on white in both themes; level L: the CA makes the code long, a lower level keeps the QR readable
    QRCode.toDataURL(setup.link, { margin: 1, width: 240, errorCorrectionLevel: "L", color: { dark: "#000000", light: "#ffffff" } }).then(setQr, () => setQr(""));
  }, [setup.link]);
  const copy = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(setup.code);
      else {
        // the NMS on plain http: no clipboard API there, the older copy of a selected text field
        const t = document.createElement("textarea");
        t.value = setup.code; t.style.position = "fixed"; t.style.opacity = "0";
        document.body.appendChild(t); t.select(); document.execCommand("copy"); document.body.removeChild(t);
      }
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { setCopied(false); }
  };
  return (
    <Card>
      <CardHead title="Connect a phone" meta={`setup code for ${setup.server}`} />
      <div className="t-card__body">
        <div className="t-row" style={{ gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
          {qr && <img src={qr} width={240} height={240} alt="QR code of this site's setup code for the TOSSI MCX app" style={{ borderRadius: 6 }} />}
          <div className="t-stack" style={{ gap: 8, minWidth: 0, flex: "1 1 260px" }}>
            <span>With the app installed, scan this code with the phone&apos;s camera: the app opens and asks to connect to <span className="t-mono">{setup.server}</span>.</span>
            <span className="t-faint">Or copy the setup code and paste it in the app (its first screen, or Change server on the sign-in screen).</span>
            <textarea className="t-mono" readOnly value={setup.code} rows={3} style={{ width: "100%", fontSize: 11, resize: "vertical" }} onFocus={(e) => e.currentTarget.select()} />
            <div><button type="button" className="t-btn t-btn--sm" onClick={copy}>{copied ? "Copied" : "Copy setup code"}</button></div>
          </div>
        </div>
      </div>
    </Card>
  );
}

/** "imsi-001010100007488" or "001010100007488" -> the 15 digits */
export const imsiOf = (ueId: string) => ueId.replace(/^imsi-/, "");

export function Mcx() {
  const auth = useAuth();
  const admin = auth.user?.role === 1;
  const q = useQuery<View>({
    queryKey: ["deploy", "mcx"],
    queryFn: async () => {
      const r = await fetch("/api/deploy/mcx", { headers: { Authorization: "Bearer " + token() } });
      if (!r.ok) throw new Error(`the core deploy agent answered ${r.status}`);
      return r.json();
    },
    refetchInterval: (qq) => (qq.state.data?.job?.state === "running" ? 3000 : 20_000),
    retry: false,
  });
  const subs = useQuery({ queryKey: ["mcx", "sims", auth.user?.authToken], queryFn: () => apiGetAllSubscribersIds(auth.user?.authToken ?? ""), enabled: !!auth.user?.authToken });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [made, setMade] = useState<{ username: string; password: string } | null>(null);
  const [name, setName] = useState("");
  const [imsi, setImsi] = useState("");
  const [sure, setSure] = useState("");
  const v = q.data;
  const job = v?.job?.state === "running";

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
  const used = new Set((v?.users ?? []).map((u) => u.mcpttId.replace(/^sip:/, "").split("@")[0]));
  const sims = (subs.data ?? []).map((s) => imsiOf(s.ueId)).filter((x) => !used.has(x));

  return (
    <>
      <PageHead title="MCX" sub="TossiCore MCX: mission-critical push-to-talk, messages, files and video for phones on this core. It runs only when it is turned on here." />
      {q.isError && <div className="t-banner t-banner--warn">{(q.error as Error).message}</div>}
      {v && !v.ok && <div className="t-banner t-banner--warn">{v.why}</div>}
      {err && <div className="t-banner t-banner--warn">{err}</div>}
      <Card>
        <CardHead
          title="Server"
          meta={v?.ok ? <Pill tone={job ? "info" : v.running ? "ok" : "idle"} dot={false}>{job ? (v.job?.want === "on" ? "starting…" : "stopping…") : v.running ? "running" : "off"}</Pill> : undefined}
          actions={v?.ok ? (
            v.running || (job && v.job?.want === "on") ? (
              <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy || job} title={admin ? "Stop MCX; its users and data stay for the next start" : "Only an admin starts or stops MCX"}
                onClick={() => act(() => post("/mcx", { enabled: false }))}>Stop MCX</button>
            ) : (
              <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!admin || busy || job} title={admin ? "Start MCX on this core (about a minute)" : "Only an admin starts or stops MCX"}
                onClick={() => act(() => post("/mcx", { enabled: true }))}>Start MCX</button>
            )
          ) : undefined}
        />
        <div className="t-card__body t-stack" style={{ gap: 8 }}>
          {v?.job?.state === "failed" && <div className="t-banner t-banner--warn">The last {v.job.want === "on" ? "start" : "stop"} did not complete: {v.job.why}</div>}
          {v?.running && v.access ? (
            <table className="t-table">
              <tbody>
                <tr><td>Sign-in (IdMS)</td><td className="t-mono">{v.access.sign_in}</td></tr>
                <tr><td>SIP over TLS</td><td className="t-mono">{v.access.sip_tls}</td></tr>
                <tr><td>SIP over UDP (the IMS path)</td><td className="t-mono">{v.access.sip_udp}</td></tr>
                <tr><td>Domain</td><td className="t-mono">{v.access.domain}</td></tr>
              </tbody>
            </table>
          ) : (
            <div className="t-faint">{v?.ok ? "MCX is off. Start it to give phones push-to-talk, messages and video over this core; it runs on this core's server." : "Reading…"}</div>
          )}
          {v?.running && (
            <div className="t-faint">
              In the TOSSI MCX app on the phone: connect to <span className="t-mono">{v.access?.server}</span> with the setup code (Connect a phone,
              below), then sign in with a user below. The phone must be on this core (its SIM in Subscribers) and reach the server&apos;s address.
            </div>
          )}
        </div>
      </Card>

      <GetApp server={v?.running ? v.access?.server : undefined} />

      {v?.running && v.setup && <ConnectPhone setup={v.setup} />}

      {v?.running && (
        <Card>
          <CardHead title="Users" meta={`${v.users.length} user${v.users.length === 1 ? "" : "s"} · one per SIM`} />
          <div className="t-card__body t-stack" style={{ gap: 10 }}>
            {made && (
              <div className="t-banner">
                <b>{made.username}</b>: password <span className="t-mono" style={{ userSelect: "all" }}>{made.password}</span>. It is shown only this once: give it to the user now.
              </div>
            )}
            {v.users.length === 0 ? (
              <Empty icon="users" title="No user yet">Add one for a SIM below: its MCPTT ID comes from the SIM&apos;s IMSI.</Empty>
            ) : (
              <table className="t-table">
                <thead><tr><th>User</th><th>MCPTT ID</th><th /></tr></thead>
                <tbody>
                  {v.users.map((u) => (
                    <tr key={u.username}>
                      <td className="t-mono">{u.username}</td>
                      <td className="t-mono" style={{ fontSize: 12.5 }}>{u.mcpttId}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} onClick={() => user("passwd", u.username)}>New password</button>{" "}
                        {sure === u.username ? (
                          <>
                            <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={busy} onClick={() => user("remove", u.username)}>Remove it</button>{" "}
                            <button type="button" className="t-btn t-btn--sm" onClick={() => setSure("")}>Keep</button>
                          </>
                        ) : (
                          <button type="button" className="t-btn t-btn--sm" disabled={!admin || busy} onClick={() => setSure(u.username)}>Remove</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {admin && (
              <div className="t-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input className="t-input" style={{ width: 160 }} placeholder="username, e.g. alice" value={name} onChange={(e) => setName(e.target.value)} aria-label="Username" />
                <select className="t-input" style={{ width: 220 }} value={imsi} onChange={(e) => setImsi(e.target.value)} aria-label="SIM">
                  <option value="">its SIM (IMSI)…</option>
                  {sims.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
                <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={busy || !name.trim() || !imsi} onClick={() => user("add", name.trim(), imsi)}>Add user</button>
                {subs.data && !sims.length && <span className="t-faint">Every SIM has a user: add a SIM in Subscribers first.</span>}
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
