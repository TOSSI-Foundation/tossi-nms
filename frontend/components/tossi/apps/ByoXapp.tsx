// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
"use client";

// Bring your own xApp (Q205, operator 2026-11-30): an xApp of the user's, from its image in any registry. Shown on the xApps
// page, the NRT RIC page and the Deploy page's NRT RIC configs; once added it is in the xApp list there and deploys like any
// other. Two ways in: the image (a form; the xApp deploy agent writes the standard O-RAN SC descriptor) or its own
// config-file.json. A private image: the registry user and a token, kept by the xApp deploy agent only (a root-only file),
// used as the image pull secret at install, never shown again. The token stays in plain page state (never useDraft).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Seg } from "@/components/tossi/ui";
import { xappApi } from "@/utils/xapp/api";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { DEPLOY_HREF } from "@/components/tossi/ric/RicParts";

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

export function descriptorWhy(text: string): string {
  if (!text.trim()) return "";
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return "This is not JSON. The xApp config file is a JSON file (.json), such as config-file.json.";
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return 'The config file must be one JSON object: { "xapp_name": ..., "version": ..., "containers": [...], "messaging": {...} }.';
  const o = v as Record<string, unknown>;
  if (!o.xapp_name && !o.name && ("$schema" in o || "properties" in o || o.type === "object")) return "This looks like schema.json, not the config file: put it in the schema box below.";
  const miss = [
    o.xapp_name || o.name ? "" : "xapp_name",
    o.version ? "" : "version",
    Array.isArray(o.containers) && o.containers.length ? "" : "containers",
    o.messaging && typeof o.messaging === "object" ? "" : "messaging",
  ].filter(Boolean);
  return miss.length ? `This JSON is not an xApp config file: ${miss.join(", ")} ${miss.length > 1 ? "are" : "is"} missing.` : "";
}

const FILE_MAX = 1_000_000;

function Field({ label, children, grow = 1 }: { label: string; children: React.ReactNode; grow?: number }) {
  return (
    <label className="t-field" style={{ flex: `${grow} 1 200px` }}>
      <span className="t-field__label">{label}</span>
      {children}
    </label>
  );
}

/** `ricUp`: a Near-RT RIC runs (a just-added xApp can be deployed at once); `onJob`: its deploy job started (the page shows its log).
 * `inPlan`: on the Deploy page, where the whole-network deploy installs the xApps picked in XAPPS. */
export function ByoXapp({ admin, agentOn, compact = false, ricUp = false, onJob, inPlan = false }: { admin: boolean; agentOn: boolean;
  compact?: boolean; ricUp?: boolean; onJob?: (job: { id: string; state: string }, label: string) => void; inPlan?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);                  // folded by default: the form opens on demand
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
  const [fileErr, setFileErr] = useState("");
  // both
  const [types, setTypes] = useState("");
  const [priv, setPriv] = useState(false);
  const [user, setUser] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [added, setAdded] = useState("");                    // the xApp just added: offered to deploy at once
  const [deploying, setDeploying] = useState(false);
  // which Near-RT RIC: each server with a RIC is one choice; the xApp joins only the RIC it is deployed on
  const srv = useQuery({ queryKey: ["xapp", "targets"], enabled: !!added && agentOn, retry: false,
    queryFn: () => xappApi<{ selected?: string; servers?: { name: string; address?: string; host?: boolean }[] }>("/targets") });
  const [where, setWhere] = useState("");
  const servers = srv.data?.servers ?? [];
  const target = where || srv.data?.selected || "host";
  const [versionTouched, setVersionTouched] = useState(false);

  const block = !agentOn ? "The xApp deploy agent is off: turn it on first" : !admin ? "Only admins add xApps" : "";
  // the name and version follow the image until the user changes them: ghcr.io/you/kpi-watch:1.2.0 -> kpi-watch, 1.2.0
  const fromImage = (ref: string) => {
    const m = ref.trim().match(/([^/:]+):([^/:]+)$/);
    if (!m) return;
    // the version is the x.y.z part of the tag only (v1.2.0 -> 1.2.0); a tag without one gives 1.0.0 (More options changes it)
    const sv = m[2].match(/^v?(\d+\.\d+\.\d+)/);
    if (!versionTouched) setVersion(sv ? sv[1] : "1.0.0");
  };
  const ready = way === "Image" ? !!(name.trim() && version.trim() && image.trim()) : !!desc.trim() && !descriptorWhy(desc);
  const loadFile = async (f?: File) => {
    setFileErr("");
    if (!f) return;
    if (!/\.json$/i.test(f.name)) return setFileErr(`${f.name} is not a .json file. Load the xApp's config file: a JSON file such as config-file.json.`);
    if (f.size > FILE_MAX) return setFileErr(`${f.name} is ${Math.round(f.size / 1024)} KB: an xApp config file is a few KB. Is it the right file?`);
    setDesc(await f.text());
  };
  const deployNow = async () => {
    setDeploying(true);
    try {
      const j = await xappApi<{ id?: string; state?: string; ok?: boolean; why?: string }>(`/xapps/${added}/install`, { target });
      if (j.id) {
        onJob?.({ id: j.id, state: j.state ?? "running" }, `${added} install`);
        setMsg({ ok: true, text: `Deploying ${added}: its log shows ${onJob ? "below" : "on the xApps page"}.` });
        setAdded("");
      } else setMsg({ ok: false, text: j.why ?? "Refused" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setDeploying(false);
      qc.invalidateQueries({ queryKey: ["xapp"] });
    }
  };
  const add = async () => {
    setMsg(null);
    setAdded("");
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
        setMsg({ ok: true, text: `${r.name} ${r.version} is added${r.private ? " (private image)" : ""}.` });
        setAdded(r.name ?? "");
        setToken("");
        qc.invalidateQueries({ queryKey: ["xapp"] });
      } else setMsg({ ok: false, text: r.why ?? "Refused" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <Card>
        <CardHead title="Custom xApps" meta="optional" />
        <div className="t-card__body t-row" style={{ gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="t-faint" style={{ flex: "1 1 260px" }}>A custom xApp image, from any public or private registry.</span>
          <button type="button" className="t-btn t-btn--sm" onClick={() => setOpen(true)}>Add custom xApp</button>
        </div>
      </Card>
    );
  return (
    <Card>
      <CardHead title="Custom xApps" meta="optional"
        actions={<button type="button" className="t-btn t-btn--sm" onClick={() => setOpen(false)}>Close</button>} />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {!compact && (
          <span className="t-faint">
            Add the xApp, then deploy it from the xApp list. It is connected like any other xApp: RMR routes, App Manager, A1 policy types.
            It must be built on an xApp framework for the TOSSI Near-RT RIC (Go, Python or C++).
          </span>
        )}
        <Seg options={["Image", "Descriptor"] as const} value={way} onChange={setWay} label="How to add the xApp" />

        {way === "Image" ? (
          <>
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
              <Field label="Image *" grow={2}>
                <input className="t-input t-mono" value={image} placeholder="e.g. ghcr.io/example/my-xapp:1.0.0"
                  onChange={(e) => { setImage(e.target.value); fromImage(e.target.value); }} />
              </Field>
              <Field label="Name *">
                <input className="t-input" value={name} placeholder="the xApp's own name, e.g. hw-go" onChange={(e) => setName(e.target.value)} />
                <span className="t-faint" style={{ fontSize: 13 }}>The name the xApp uses for itself (xapp_name in its config-file.json), not the image name: else it cannot register.</span>
              </Field>
            </div>
            <details>
              <summary className="t-faint">More options (version, ports, RMR messages, environment)</summary>
              <div className="t-row" style={{ gap: 10, flexWrap: "wrap", marginTop: 8, alignItems: "flex-start" }}>
                <Field label="Version"><input className="t-input" value={version} onChange={(e) => { setVersion(e.target.value); setVersionTouched(true); }} /></Field>
                <Field label="HTTP port"><input className="t-input" value={http} inputMode="numeric" onChange={(e) => setHttp(e.target.value)} /></Field>
                <Field label="RMR messages it receives" grow={2}>
                  <input className="t-input t-mono" value={rx} placeholder="e.g. RIC_SUB_RESP, RIC_INDICATION" onChange={(e) => setRx(e.target.value)} />
                </Field>
                <Field label="RMR messages it sends" grow={2}>
                  <input className="t-input t-mono" value={tx} placeholder="e.g. RIC_SUB_REQ" onChange={(e) => setTx(e.target.value)} />
                </Field>
              </div>
              <div className="t-row" style={{ gap: 10, flexWrap: "wrap", marginTop: 8, alignItems: "flex-start" }}>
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
              The xApp&apos;s config file: <b>a JSON file (.json)</b>, usually <span className="t-mono">config-file.json</span>, with
              <span className="t-mono"> xapp_name</span>, <span className="t-mono">version</span>, <span className="t-mono">containers</span> (each with its
              image) and <span className="t-mono">messaging</span> (its ports and RMR messages). TOSSI builds the xApp&apos;s chart from it.
            </span>
            <textarea className="t-input t-mono" rows={8} value={desc} placeholder='{ "xapp_name": "my-xapp", "version": "1.0.0", "containers": [...], "messaging": {...}, "rmr": {...} }'
              onChange={(e) => { setDesc(e.target.value); setFileErr(""); }} aria-label="config-file.json" />
            <label className="t-faint">Or load the config file (.json): <input type="file" accept=".json,application/json" onChange={(e) => loadFile(e.target.files?.[0])} /></label>
            <ErrLine text={fileErr || descriptorWhy(desc)} />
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
              <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
                <Field label="Registry user *"><input className="t-input" value={user} autoComplete="off" onChange={(e) => setUser(e.target.value)} /></Field>
                <Field label="Token or password *">
                  <input className="t-input" type="password" value={token} autoComplete="new-password" onChange={(e) => setToken(e.target.value)} />
                </Field>
              </div>
              <span className="t-faint">
                Docker Hub: a personal access token (read). GitHub: a token with read:packages. Kept by the agent only, never shown again.
              </span>
            </>
          )}
        </fieldset>

        {msg && <div className={`t-banner ${msg.ok ? "t-banner--ok" : "t-banner--warn"}`}><span>{msg.text}</span></div>}
        {added && (inPlan ? (
          <span className="t-faint">{`Select ${added} in XAPPS above: this deploy installs it on the Near-RT RIC.`}</span>
        ) : ricUp ? (
          <div className="t-row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="t-btn t-btn--primary t-btn--sm" disabled={deploying || !!block} onClick={deployNow}>
              {deploying ? "Starting…" : `Deploy ${added} now`}
            </button>
            {servers.length > 1 && (
              <select className="t-input" style={{ width: "auto" }} value={target} onChange={(e) => setWhere(e.target.value)} aria-label="Which Near-RT RIC">
                {servers.map((x) => <option key={x.name} value={x.name}>{`RIC on ${x.host ? `${x.address || x.name} (this server)` : x.address || x.name}`}</option>)}
              </select>
            )}
            <span className="t-faint">or later from the xApp list</span>
          </div>
        ) : (
          <span className="t-faint">
            {`${added} is kept. No Near-RT RIC is running: `}<a href={DEPLOY_HREF}>deploy the Near-RT RIC</a>{` first, then deploy ${added} from the xApp list.`}
          </span>
        ))}
        <span className="t-faint">* needed</span>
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
