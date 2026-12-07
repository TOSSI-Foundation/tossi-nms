// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";
// dApps › Catalog and Onboard: the dApp packages the RAN deploy agent knows (the reference ones in its dApp image, the
// ones uploaded here) and the container dApps (E3 clients run beside the DU). Onboard adds either: a native package is
// checked (schema, sha256, SBOM) at once, then preflighted in the dApp image before any DU can load it.
import { useEffect, useState } from "react";
import { Card, CardHead, Empty, Field, Pill } from "@/components/tossi/ui";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { ErrLine, useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { ranApi, useRanPoll, useRanRefresh } from "@/utils/ran/api";
import { type Catalog as Cat, type Container, type Pkg, STATUS_TONE, size } from "./data";

export const useCatalog = () => useRanPoll<Cat>("/api/deploy/dapps/catalog", 10000);

/** The catalog cannot be read, or the deploy agent has no dApp images: what to say instead of the tab. */
export function CatalogGate({ q }: { q: ReturnType<typeof useCatalog> }) {
  if (q.error && !q.data)
    return (
      <Empty icon="info" title="The RAN deploy agent has no dApps">
        {q.error.message}. dApps live in the TOSSI RAN deploy agent (tossi-ran-helm agent): run a build that has /api/deploy/dapps.
      </Empty>
    );
  if (!q.data) return <Empty icon="spinner" title="Reading the dApp catalog" />;
  if (!q.data.supported)
    return (
      <Empty icon="info" title="dApps are not set up on this RAN">
        {q.data.why ?? "The RAN deploy agent has no dApp images configured."} Nothing can be onboarded or deployed until it has.
      </Empty>
    );
  return null;
}

function Checks({ p }: { p: Pkg }) {
  if (!p.checks?.length) return null;
  return (
    <ul className="t-ai-steps">
      {p.checks.map((c) => (
        <li key={c.name}>
          <Pill tone={c.ok ? "ok" : "danger"}>{c.ok ? "ok" : "failed"}</Pill> {c.name} <span className="t-faint">{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

export function Catalog() {
  const { admin, why } = useRanAdmin();
  const q = useCatalog();
  const refresh = useRanRefresh();
  const [drop, setDrop] = useState<{ what: string; path: string } | null>(null);
  if (!q.data) return <Card><CatalogGate q={q} /></Card>;
  const c = q.data;
  return (
    <>
      <Card bar="teal">
        <CardHead
          title="Packages"
          meta={<span className="t-faint">{c.supported ? `dApp images ${c.tag}` : c.why}</span>}
        />
        {!c.packages.length ? (
          <Empty icon="dataset" title="No packages" />
        ) : (
          <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>Package</th>
                  <th>Class</th>
                  <th>Interfaces</th>
                  <th>Placement</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Size</th>
                  <th>sha256</th>
                  <th><span className="u-off-screen">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {c.packages.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.stem} <span className="t-faint">· {p.source}{p.user ? ` by ${p.user}` : ""}{p.uploaded_at ? ` · ${p.uploaded_at}` : ""}</span>
                      <div className="t-faint t-mono" style={{ fontSize: 13 }}>{p.name} {p.version}</div>
                    </td>
                    <td>{p.class}</td>
                    <td className="t-mono" title={p.interfaces.map((i) => `${i.id} (class ${i.class})`).join(", ")}>{p.interfaces.map((i) => i.hex).join(" ")}</td>
                    <td>{p.placements.join(", ").replace(/_/g, "-")} <span className="t-faint">· {p.backends.join(", ")}</span></td>
                    <td>
                      <Pill tone={STATUS_TONE[p.status] ?? "idle"}>{p.status}</Pill>
                      {p.note && <div className="t-faint" style={{ fontSize: 13 }}>{p.note}</div>}
                    </td>
                    <td style={{ textAlign: "right" }} className="t-mono">{size(p.bytes)}</td>
                    <td className="t-mono" title={p.sha256}>{p.sha256.slice(0, 12)}</td>
                    <td className="t-ai-actions">
                      {p.source === "uploaded" && (
                        <button type="button" className="t-btn t-btn--sm t-btn--ghost t-btn--danger" disabled={!admin} title={why}
                          onClick={() => setDrop({ what: `package ${p.stem}`, path: `/api/deploy/dapps/packages/${p.id}` })}>Delete</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
      <Card bar="sea" style={{ marginTop: 16 }}>
        <CardHead title="Container dApps" meta={<span className="t-faint">E3 clients that run beside the DU, chosen per stack on Deploy</span>} />
        {!c.containers.length ? (
          <Empty icon="dataset" title="No container dApps">Register one on Onboard.</Empty>
        ) : (
          <Scroll>
            <table className="t-table">
              <thead>
                <tr><th>Name</th><th>Image</th><th>Args</th><th>Env</th><th>Added</th><th><span className="u-off-screen">Actions</span></th></tr>
              </thead>
              <tbody>
                {c.containers.map((x: Container) => (
                  <tr key={x.id}>
                    <td>{x.name}{x.note && <div className="t-faint" style={{ fontSize: 13 }}>{x.note}</div>}</td>
                    <td className="t-mono">{x.image}</td>
                    <td className="t-mono">{x.args.join(" ") || "—"}</td>
                    <td className="t-mono">{Object.entries(x.env).map(([k, v]) => `${k}=${v}`).join(" ") || "—"}</td>
                    <td>{x.added_at}</td>
                    <td className="t-ai-actions">
                      <button type="button" className="t-btn t-btn--sm t-btn--ghost t-btn--danger" disabled={!admin} title={why}
                        onClick={() => setDrop({ what: `container dApp ${x.name}`, path: `/api/deploy/dapps/containers/${encodeURIComponent(x.id)}` })}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
      {drop && (
        <ConfirmBox question={`Delete ${drop.what}?`} detail="A stack that names it in its settings no longer loads it at its next deploy." yes="Yes, delete it"
          onCancel={() => setDrop(null)}
          onYes={async () => { await ranApi(drop.path, { method: "DELETE" }); setDrop(null); refresh(); }} />
      )}
    </>
  );
}

const CAP = 900 * 1024;
const base64 = (f: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error ?? new Error("cannot read the file"));
    r.readAsDataURL(f);
  });

export function Onboard() {
  const { admin, why } = useRanAdmin();
  const q = useCatalog();
  if (!q.data?.supported) return <Card><CatalogGate q={q} /></Card>;
  return (
    <div className="t-ai-sim">
      <NativeUpload admin={admin} why={why} />
      <ContainerForm admin={admin} why={why} />
    </div>
  );
}

function NativeUpload({ admin, why }: { admin: boolean; why: string }) {
  const refresh = useRanRefresh();
  const [name, setName] = useState("");
  const [art, setArt] = useState<File | null>(null);
  const [man, setMan] = useState<File | null>(null);
  const [sbom, setSbom] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pkg, setPkg] = useState<Pkg | null>(null);
  // the preflight runs as a job in the dApp image: poll the package until it says valid or invalid
  const poll = useRanPoll<Pkg>(pkg?.status === "checking" ? `/api/deploy/dapps/packages/${pkg.id}` : null, 2000);
  useEffect(() => {
    if (!poll.data || !pkg || poll.data.id !== pkg.id || poll.data === pkg) return;
    setPkg(poll.data);
    if (poll.data.status !== "checking") refresh();
  }, [poll.data, pkg, refresh]);
  const stem = art?.name.replace(/\.so$/, "");
  const big = !!art && art.size > CAP;

  const upload = async () => {
    setErr("");
    if (!art || !man || !sbom) return setErr("select all three files");
    setBusy(true);
    try {
      const p = await ranApi<Pkg>("/api/deploy/dapps/packages", {
        method: "POST",
        json: { name: name || stem, artifact_name: art.name, artifact_b64: await base64(art), manifest: await man.text(), sbom: await sbom.text() },
      });
      setPkg(p);
      refresh();
    } catch (e) {
      setErr(`Upload: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card bar="teal">
      <CardHead title="Native package" meta={<span className="t-faint">a .so (in the DU) or an executable (its own process)</span>} />
      <div className="t-ai-form">
        <div className="t-ran-warn">
          A crash in an in-process dApp takes the DU down with it. Deploy a new upload in evaluation mode first (Deploy › dApp mode),
          and go to authority only once its counters look right.
        </div>
        <Field label="Name"><input className="t-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={stem ?? "optional"} /></Field>
        <Field label="Artifact" hint={`the .so or executable, at most ${CAP / 1024} KB${art ? ` · this one ${size(art.size)}` : ""}`}>
          <input type="file" onChange={(e) => setArt(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="Manifest" hint={stem ? `${stem}.manifest.json` : "<stem>.manifest.json"}>
          <input type="file" accept=".json,application/json" onChange={(e) => setMan(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="SBOM" hint={stem ? `${stem}.spdx.json` : "<stem>.spdx.json (SPDX)"}>
          <input type="file" accept=".json,application/json" onChange={(e) => setSbom(e.target.files?.[0] ?? null)} />
        </Field>
        <ErrLine text={big ? `The artifact is ${size(art!.size)}: the limit is ${CAP / 1024} KB.` : err} />
        {pkg && (
          <div>
            <div className="t-row" style={{ gap: 8, marginBottom: 6 }}>
              <b>{pkg.stem}</b>
              <Pill tone={STATUS_TONE[pkg.status] ?? "idle"}>{pkg.status === "checking" ? "checking (preflight)" : pkg.status}</Pill>
              {pkg.note && <span className="t-faint">{pkg.note}</span>}
            </div>
            <Checks p={pkg} />
          </div>
        )}
      </div>
      <div className="t-ai-foot">
        <span className="t-faint">Checked at once (schema, sha256, SBOM), then preflighted before any DU sees it.</span>
        <button type="button" className="t-btn t-btn--primary" disabled={!admin || busy || big || !art || !man || !sbom} title={why} onClick={upload}>
          {busy ? "Uploading…" : "Upload"}
        </button>
      </div>
    </Card>
  );
}

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

function ContainerForm({ admin, why }: { admin: boolean; why: string }) {
  const refresh = useRanRefresh();
  const [f, setF] = useState({ name: "", image: "", args: "", env: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const badEnv = lines(f.env).find((l) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(l));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const add = async () => {
    setErr("");
    setDone("");
    setBusy(true);
    try {
      const env = Object.fromEntries(lines(f.env).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      const c = await ranApi<Container>("/api/deploy/dapps/containers", { method: "POST", json: { name: f.name.trim(), image: f.image.trim(), args: lines(f.args), env, note: f.note } });
      setDone(`Registered ${c.id}. Select it on Deploy (container dApps) for a stack.`);
      setF({ name: "", image: "", args: "", env: "", note: "" });
      refresh();
    } catch (e) {
      setErr(`Register: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card bar="sea">
      <CardHead title="Container dApp" meta={<span className="t-faint">an E3 client, run as a sidecar of the dApp DU</span>} />
      <div className="t-ai-form">
        <Field label="Name"><input className="t-input" value={f.name} onChange={set("name")} placeholder="spectrum-watch" /></Field>
        <Field label="Image"><input className="t-input t-mono" value={f.image} onChange={set("image")} placeholder="docker.io/user/img:tag" /></Field>
        <Field label="Args" hint="one per line"><textarea className="t-input t-mono" rows={3} value={f.args} onChange={set("args")} /></Field>
        <Field label="Env" hint="KEY=value, one per line"><textarea className="t-input t-mono" rows={3} value={f.env} onChange={set("env")} /></Field>
        <Field label="Note"><input className="t-input" value={f.note} onChange={set("note")} placeholder="optional" /></Field>
        <ErrLine text={badEnv ? `Env: "${badEnv}" is not KEY=value` : err} />
        {done && <div role="status">{done}</div>}
      </div>
      <div className="t-ai-foot">
        <span className="t-faint">It runs only on a stack that lists it, from that stack&apos;s next deploy.</span>
        <button type="button" className="t-btn t-btn--primary" disabled={!admin || busy || !f.name.trim() || !f.image.trim() || !!badEnv} title={why} onClick={add}>
          {busy ? "Registering…" : "Register"}
        </button>
      </div>
    </Card>
  );
}
