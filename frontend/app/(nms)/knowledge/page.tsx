"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentsGet, agentsPost } from "@/utils/agents/live";
import type { KbMode, KbNow } from "@/utils/agents/types";
import { Card, CardHead, Field, PageHead, Pill, Seg, Toast, ago } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { getKbLocal, runKbLocal, type KbLocalView } from "@/utils/deploy";

const PACK_NAME: Record<string, string> = { base: "Base", core: "5G core", ran: "RAN" };
const PACK_ABOUT: Record<string, string> = {
  base: "TossiKB's database and its code search. TossiKB cannot run without it.",
  core: "3GPP 5G core specs (architecture, NAS, SBI, PFCP, GTP, security) and the 5G cores' source code.",
  ran: "3GPP LTE and NR specs, O-RAN, FAPI and the RANs' source code.",
};
const mb = (b: number | null) => (b == null ? "?" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
// where the packs come from, in words: the Hugging Face dataset, or a copy the site points at (a test, an offline mirror)
const sourceText = (u: string) => {
  const hf = u.match(/huggingface\.co\/datasets\/([^/]+\/[^/]+)/);
  return hf ? `Hugging Face · ${hf[1]}` : "a copy on your own network";
};

/** TossiKB on this server: the operator picks the packs (base is always needed; the 5G core and RAN packs start picked
 *  for what this server runs); the deploy agent downloads them, starts TossiKB here and sets the agents to Local. */
function RunHere({ isAdmin, onDone }: { isAdmin: boolean; onDone: () => void }) {
  const q = useQuery<KbLocalView, Error>({
    queryKey: ["deploy", "kb"],
    queryFn: getKbLocal,
    retry: false,
    refetchInterval: (x) => (x.state.data?.job?.state === "running" ? 2000 : 15000),
  });
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const v = q.data;
  const running = v?.job?.state === "running";
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && v?.job && v.job.state !== "running") onDone();
    wasRunning.current = running;
  }, [running, v?.job, onDone]);
  // the first read picks the packs for what this server runs (or what it already loaded); then the operator decides
  useEffect(() => {
    if (picked || !v?.packs.length) return;
    const loaded = v.packs.filter((p) => p.loaded && p.name !== "base");
    setPicked(new Set((loaded.length ? loaded : v.packs.filter((p) => p.wanted && p.name !== "base")).map((p) => p.name)));
  }, [v, picked]);
  if (q.isError) return <div className="t-banner t-banner--down">TossiKB on this server: the deploy agent did not answer ({q.error.message})</div>;
  if (!v) return null;
  const chosen = picked ?? new Set<string>();
  const isOn = (n: string) => n === "base" || chosen.has(n);
  const toLoad = v.packs.filter((p) => isOn(p.name) && !p.loaded);
  const size = toLoad.reduce((t, p) => t + (p.bytes ?? 0), 0);
  const toggle = (n: string) => {
    if (n === "base" || !isAdmin || running) return;
    const next = new Set(chosen);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    setPicked(next);
  };
  const start = async () => {
    setErr("");
    try {
      await runKbLocal(Array.from(chosen));
    } catch (e) {
      setErr((e as Error).message);
    }
    q.refetch();
  };
  return (
    <Card className="t-kbhere">
      <CardHead
        title="Run TossiKB on this server"
        meta={v.running ? `Runs here · ${v.loaded.pieces?.toLocaleString() ?? "?"} pieces · ${(v.loaded.packs ?? []).filter((n) => n !== "base").map((n) => PACK_NAME[n] ?? n).join(", ")}` : "Not running here"}
        actions={
          isAdmin && (
            <button type="button" className="t-btn t-btn--primary" disabled={running || !!v.manifest_error || chosen.size === 0} onClick={start}>
              <Icon.play size={15} /> {running ? "Setting up…" : v.running ? "Update" : "Run it here"}
            </button>
          )
        }
      />
      <div className="t-card__body" style={{ display: "grid", gap: 12 }}>
        <div className="t-muted" style={{ fontSize: 14.5 }}>
          Pick the knowledge TossiKB holds here: click a pack to add or remove it. Base is always needed. The agents switch to Local by
          themselves when it runs.
        </div>
        {v.manifest_error ? (
          <div className="t-banner t-banner--down">{v.manifest_error}</div>
        ) : (
          <div className="t-kbpacks" role="group" aria-label="Knowledge packs">
            {v.packs.map((p) => (
              <button
                key={p.name}
                type="button"
                className={`t-kbpack${isOn(p.name) ? " is-on" : ""}${p.name === "base" ? " is-locked" : ""}`}
                aria-pressed={isOn(p.name)}
                disabled={p.name === "base" || !isAdmin || running}
                onClick={() => toggle(p.name)}
              >
                <b>
                  {PACK_NAME[p.name] ?? p.name}
                  <span className="t-kbpack__tag">{p.name === "base" ? "Always needed" : p.loaded ? "Loaded" : isOn(p.name) ? "Picked" : "Not picked"}</span>
                </b>
                <span>{PACK_ABOUT[p.name] ?? p.about}</span>
                <span className="t-faint">
                  {mb(p.bytes)}
                  {p.pieces ? ` · ${p.pieces.toLocaleString()} pieces` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
        {!v.manifest_error && (
          <div className="t-faint" title={v.source}>
            From {sourceText(v.source)} · {v.version}
            {toLoad.length ? ` · to download: ${mb(size)}` : ""}
          </div>
        )}
        {err && <div className="t-banner t-banner--down">{err}</div>}
        {v.job && (
          <pre className="t-term" style={{ margin: 0, whiteSpace: "pre-wrap", maxHeight: 260, overflow: "auto" }}>
            {v.job.lines.join("\n")}
          </pre>
        )}
      </div>
    </Card>
  );
}

// what the agents' master answers when it asks a TossiKB (kb_api.probe)
type Probe = { ok: boolean; url?: string; functions?: number; ms?: number; why?: string; note?: string };
type Saved = { ok: boolean; error?: string; note?: string; test?: Probe };

const ABOUT: Record<KbMode, string> = {
  off: "Not used.",
  local: "On your own network. Questions stay inside.",
  online: "Hosted for you. Questions go without subscriber IDs.",
};

export default function KnowledgePage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  const qc = useQueryClient();
  // what the agents use now, from their master
  const now = useQuery({ queryKey: ["agents", "kb"], queryFn: async () => (await agentsGet("kb")) as unknown as KbNow, retry: false, refetchInterval: 5000 });
  const [mode, setMode] = useState<KbMode>("off");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  const [probe, setProbe] = useState<Probe | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current || !now.data?.mode) return;
    loaded.current = true;
    setMode(now.data.mode);
    setAddress(now.data.url ?? "");
  }, [now.data]);

  const used = now.data?.mode ? now.data : undefined;
  // a key is needed unless the agents already keep one for this very address ("100.x:16080" = "http://100.x:16080/")
  const norm = (u: string) => u.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const keyKept = !!used?.keySet && norm(address) !== "" && norm(address) === norm(used.url ?? "");
  const ready = mode === "off" || (!!address.trim() && (!!key.trim() || keyKept));
  const send = async (op: "test" | "save") => {
    setBusy(op);
    const r = (await agentsPost("kb", { op, mode, url: address.trim(), key: key.trim() })) as unknown as Probe & Saved;
    setBusy("");
    if (op === "test") {
      setProbe(r.error && r.ok === false && !r.why ? { ok: false, why: r.error } : r);
      return;
    }
    setProbe(r.test ?? null);
    setToast(r.ok ? r.note || "Saved." : r.error || "Not saved.");
    if (r.ok) {
      setKey("");
      qc.invalidateQueries({ queryKey: ["agents", "kb"] });
    }
  };

  return (
    <>
      <PageHead
        title="Knowledge base"
        sub="Specs and code the agents look things up in."
        actions={
          <>
            <button className="t-btn" disabled={!isAdmin || !ready || mode === "off" || !!busy} onClick={() => send("test")}>
              <Icon.play size={15} /> {busy === "test" ? "Testing…" : "Test connection"}
            </button>
            <button className="t-btn t-btn--primary" disabled={!isAdmin || !ready || !!busy} onClick={() => send("save")}>
              <Icon.check size={16} /> {busy === "save" ? "Saving…" : "Save"}
            </button>
          </>
        }
      />

      <div style={{ marginBottom: 16 }}>
        <RunHere isAdmin={isAdmin} onDone={() => qc.invalidateQueries({ queryKey: ["agents", "kb"] })} />
      </div>

      <div className="t-grid t-grid--2" style={{ alignItems: "start" }}>
        <Card bar="navy">
          <CardHead title="Where it runs" meta="For this site" />
          <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
            <div>
              <Seg<KbMode>
                options={[
                  { value: "off", label: "Off" },
                  { value: "local", label: "Local" },
                  { value: "online", label: "Online" },
                ]}
                value={mode}
                onChange={(m) => {
                  if (!isAdmin) return;
                  setMode(m);
                  setProbe(null);
                }}
              />
              <div className="t-muted" style={{ fontSize: 14.5, marginTop: 8 }}>{ABOUT[mode]}</div>
            </div>
            {mode !== "off" && (
              <>
                <Field label="Address" hint="IP or URL of TossiKB with its port, e.g. its Tailscale IP.">
                  <input className="t-input t-mono" placeholder="100.x.y.z:16080" value={address} onChange={(e) => setAddress(e.target.value)} disabled={!isAdmin} />
                </Field>
                <Field label="Key" hint={keyKept ? "A key is saved for this address. Paste a new one to replace it." : "This site's TossiKB key. Kept by TOSSI Agents and never shown again."}>
                  <input className="t-input" type="password" autoComplete="off" placeholder={keyKept ? "••••••••" : "Paste the key"} value={key} onChange={(e) => setKey(e.target.value)} disabled={!isAdmin} />
                </Field>
              </>
            )}
            {probe && mode !== "off" && (
              <div className={`t-banner${probe.ok ? " t-banner--ok" : " t-banner--down"}`}>
                {probe.ok ? `Answers in ${probe.ms ?? "?"} ms · ${probe.functions ?? "?"} functions · the key is accepted` : probe.why}
              </div>
            )}
          </div>
        </Card>

        <div className="t-stack">
          <Card bar="steel">
            <CardHead title="What TOSSI Agents use now" />
            <div className="t-card__body" style={{ display: "grid", gap: 8, fontSize: 14.5 }}>
              {now.isError ? (
                <Pill tone="danger">TOSSI Agents could not be reached</Pill>
              ) : !used ? (
                <span className="t-muted">Asking TOSSI Agents…</span>
              ) : used.mode === "off" ? (
                <span className="t-muted">Off: the agents work as they do without a knowledge base.</span>
              ) : (
                <>
                  <div>
                    <b>{used.mode === "local" ? "Local" : "Online"}</b> <span className="t-mono">{used.url}</span>
                  </div>
                  <div className="t-muted">{used.keySet ? "Key saved" : "No key saved: the agents do not ask it"}</div>
                  <div>
                    {used.calls === 0
                      ? "No question asked yet: the agents ask when they investigate a fault."
                      : `${used.calls} question${used.calls === 1 ? "" : "s"} since the agents started · ${used.errors} failed`
                        + (used.last_ok ? ` · last answer ${ago(new Date(used.last_ok * 1000).toISOString())}` : "")}
                  </div>
                  {used.paused_s > 0 && <div className="t-banner t-banner--down">Not asked for {Math.ceil(used.paused_s / 60)} min after failures: {used.last_error}</div>}
                  {used.paused_s === 0 && used.last_error && used.errors > 0 && <div className="t-faint">Last failure: {used.last_error}</div>}
                </>
              )}
            </div>
          </Card>
          <Card bar="rose">
            <CardHead title="How the agents use it" />
            <div className="t-card__body t-muted" style={{ display: "grid", gap: 8, fontSize: 15.5 }}>
              <span>The agents look up log lines, protocol messages and specs by themselves.</span>
              <span>Incidents cite them. They never prove a cause or start a repair alone.</span>
            </div>
          </Card>
        </div>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
