"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { agentsGet, agentsPost } from "@/utils/agents/live";
import type { KbMode, KbNow } from "@/utils/agents/types";
import { Card, CardHead, Field, PageHead, Pill, Seg, Toast, ago } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";

// what the agents' master answers when it asks a TossiKB (kb_api.probe)
type Probe = { ok: boolean; url?: string; functions?: number; ms?: number; why?: string; note?: string };
type Saved = { ok: boolean; error?: string; note?: string; test?: Probe };

const ABOUT: Record<KbMode, string> = {
  off: "Not used. TOSSI Agents diagnose and repair exactly as they do without it.",
  local: "TossiKB on your own network, for example reached over Tailscale. Questions stay inside your network.",
  online: "TossiKB run for you, reached over the internet with your key. Questions are sent without subscriber IDs or keys.",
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
              <span>When it is on, the agents use it by themselves for the core and the RAN: what a failing log line means and which code printed it, what each side of a protocol sends and reads, and the specification behind a fault.</span>
              <span>Incidents show those references with how far to trust them. They are background knowledge: they never prove a cause on their own and never start a repair.</span>
            </div>
          </Card>
        </div>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
