"use client";

// Bring your own xApp (Q205, operator 2026-11-30): an xApp of the user's, from its image in any registry. Shown on the xApps
// page, the NRT RIC page and the Deploy page's NRT RIC configs; once added it is in the xApp list there and deploys like any
// other. Two ways in: the image (a form; the xApp deploy agent writes the standard O-RAN SC descriptor) or its own
// config-file.json. A private image: the registry user and a token, kept by the xApp deploy agent only (a root-only file),
// used as the image pull secret at install, never shown again. The token stays in plain page state (never useDraft).
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Seg } from "@/components/tossi/ui";
import { xappApi } from "@/utils/xapp/api";

type Way = "Image" | "Descriptor";
type Answer = { ok: boolean; why?: string; name?: string; version?: string; image?: string; private?: boolean };

function json(text: string, what: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} is not valid JSON`);
  }
}

function Field({ label, children, grow = 1 }: { label: string; children: React.ReactNode; grow?: number }) {
  return (
    <label className="t-field" style={{ flex: `${grow} 1 200px` }}>
      <span className="t-field__label">{label}</span>
      {children}
    </label>
  );
}

export function ByoXapp({ admin, agentOn, compact = false }: { admin: boolean; agentOn: boolean; compact?: boolean }) {
  const qc = useQueryClient();
  const [way, setWay] = useState<Way>("Image");
  // the image way
  const [name, setName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [image, setImage] = useState("");
  const [http, setHttp] = useState("8080");
  const [rx, setRx] = useState("");
  const [tx, setTx] = useState("");
  const [env, setEnv] = useState("");
  const [rmrData, setRmrData] = useState("4560");
  const [rmrRoute, setRmrRoute] = useState("4561");
  // the descriptor way
  const [desc, setDesc] = useState("");
  const [schema, setSchema] = useState("");
  // both
  const [types, setTypes] = useState("");
  const [priv, setPriv] = useState(false);
  const [user, setUser] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const block = !agentOn ? "The xApp deploy agent is off: turn it on first" : !admin ? "Only admins add xApps" : "";
  const ready = way === "Image" ? !!(name.trim() && version.trim() && image.trim()) : !!desc.trim();
  const add = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const pull = priv ? { private: true, username: user.trim(), token } : { private: false };
      const body = way === "Image"
        ? { form: { name: name.trim(), version: version.trim(), image: image.trim(), http_port: http ? Number(http) : undefined,
            rx_messages: rx, tx_messages: tx, env, rmr_data_port: Number(rmrData) || 4560, rmr_route_port: Number(rmrRoute) || 4561 },
            a1_types: json(types, "The A1 policy types"), pull }
        : { descriptor: json(desc, "config-file.json"), schema: json(schema, "schema.json"), a1_types: json(types, "The A1 policy types"), pull };
      const r = await xappApi<Answer>("/onboard", body);
      if (r.ok) {
        setMsg({ ok: true, text: `${r.name} ${r.version} is added${r.private ? " (private image: its token is kept by the xApp deploy agent)" : ""}. It is in the xApp list now: deploy it from there.` });
        setToken("");
        qc.invalidateQueries({ queryKey: ["xapp"] });
      } else setMsg({ ok: false, text: r.why ?? "Refused" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHead title="Bring your own xApp" meta="your image, from any registry" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {!compact && (
          <span className="t-faint">
            Your xApp runs on the Near-RT RIC like any other: it must speak RMR and register with the RIC&apos;s App Manager (an xApp built on an
            O-RAN SC xApp framework, for Go, Python or C++, does both). Add it here, then deploy it from the xApp list.
          </span>
        )}
        <Seg options={["Image", "Descriptor"] as const} value={way} onChange={setWay} label="How to add the xApp" />

        {way === "Image" ? (
          <>
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
              <Field label="Name"><input className="t-input" value={name} placeholder="my-xapp" onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Version"><input className="t-input" value={version} placeholder="1.0.0" onChange={(e) => setVersion(e.target.value)} /></Field>
              <Field label="Image" grow={2}>
                <input className="t-input t-mono" value={image} placeholder="registry/name:tag, e.g. ghcr.io/you/my-xapp:1.0.0" onChange={(e) => setImage(e.target.value)} />
              </Field>
            </div>
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
              <Field label="HTTP port (health, API)"><input className="t-input" value={http} inputMode="numeric" onChange={(e) => setHttp(e.target.value)} /></Field>
              <Field label="RMR messages it receives" grow={2}>
                <input className="t-input t-mono" value={rx} placeholder="e.g. RIC_SUB_RESP, RIC_INDICATION" onChange={(e) => setRx(e.target.value)} />
              </Field>
              <Field label="RMR messages it sends" grow={2}>
                <input className="t-input t-mono" value={tx} placeholder="e.g. RIC_SUB_REQ" onChange={(e) => setTx(e.target.value)} />
              </Field>
            </div>
            <details>
              <summary className="t-faint">More: its environment and RMR ports</summary>
              <div className="t-row" style={{ gap: 10, flexWrap: "wrap", marginTop: 8 }}>
                <Field label="Environment (one KEY=value a line)" grow={2}>
                  <textarea className="t-input t-mono" rows={3} value={env} placeholder="LOG_LEVEL=info" onChange={(e) => setEnv(e.target.value)} />
                </Field>
                <Field label="RMR data port"><input className="t-input" value={rmrData} inputMode="numeric" onChange={(e) => setRmrData(e.target.value)} /></Field>
                <Field label="RMR route port"><input className="t-input" value={rmrRoute} inputMode="numeric" onChange={(e) => setRmrRoute(e.target.value)} /></Field>
              </div>
            </details>
          </>
        ) : (
          <>
            <span className="t-faint">
              Its O-RAN SC descriptor (<span className="t-mono">config-file.json</span>): name, version, containers with their image, ports and RMR
              messages. The chart is built from it the way the O-RAN SC onboarder builds it.
            </span>
            <textarea className="t-input t-mono" rows={8} value={desc} placeholder='{ "xapp_name": "my-xapp", "version": "1.0.0", "containers": [...], "messaging": {...}, "rmr": {...} }'
              onChange={(e) => setDesc(e.target.value)} aria-label="config-file.json" />
            <label className="t-faint">Or load the file: <input type="file" accept=".json,application/json" onChange={(e) => e.target.files?.[0]?.text().then(setDesc)} /></label>
            <textarea className="t-input t-mono" rows={3} value={schema} placeholder='Optional schema.json, e.g. {"type": "object"}' onChange={(e) => setSchema(e.target.value)} aria-label="schema.json" />
          </>
        )}

        <details>
          <summary className="t-faint">Optional: the A1 policy types it serves</summary>
          <textarea className="t-input t-mono" rows={3} style={{ marginTop: 8, width: "100%" }} value={types}
            placeholder='[{"policy_type_id": 20100, "name": "...", "description": "...", "create_schema": {}}]' onChange={(e) => setTypes(e.target.value)} aria-label="A1 policy types" />
        </details>

        <fieldset className="t-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
          <span className="t-field__label">Image access</span>
          <div className="t-row" style={{ gap: 16, flexWrap: "wrap" }}>
            <label><input type="radio" name="byo-access" checked={!priv} onChange={() => setPriv(false)} /> Public (anyone can pull it)</label>
            <label><input type="radio" name="byo-access" checked={priv} onChange={() => setPriv(true)} /> Private (needs a user and token)</label>
          </div>
          {priv && (
            <>
              <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
                <Field label="Registry user"><input className="t-input" value={user} autoComplete="off" onChange={(e) => setUser(e.target.value)} /></Field>
                <Field label="Token or password">
                  <input className="t-input" type="password" value={token} autoComplete="new-password" onChange={(e) => setToken(e.target.value)} />
                </Field>
              </div>
              <span className="t-faint">
                Docker Hub: a personal access token with read access (Account settings › Personal access tokens). GitHub (ghcr.io): a token with
                read:packages. Other registries: a user with pull rights. The xApp deploy agent keeps it in a root-only file, makes the image pull
                secret from it at install, and never shows it again.
              </span>
            </>
          )}
        </fieldset>

        {msg && <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--warn"}`}><span>{msg.text}</span></div>}
        <div>
          <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={!!block || busy || !ready || (priv && (!user.trim() || !token))}
            title={block || undefined} onClick={add}>
            {busy ? "Checking…" : "Add xApp"}
          </button>
        </div>
      </div>
    </Card>
  );
}
