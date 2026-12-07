// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The radio of a split 7.2 stack's node (operator 2026-11-28: "it should fill these configs itself"): the RAN deploy agent
// hears the radio's own MAC on the fronthaul port and puts it in the gNB's config; the DU MAC the radio sends to is set in
// the radio itself, so it is kept once per node here (GET / POST /api/ran/deploy/radios) and used instead of the site
// file's. 11-24: a site file with another server's MAC pair gave no cell.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ranApi } from "@/utils/ran/api";

type Radio = { du_mac?: string; ru_mac?: string };

export function RadioBox({ needs, admin, why }: { needs?: string[]; admin: boolean; why: string }) {
  const q = useQuery({ queryKey: ["ran", "radios"], queryFn: () => ranApi<{ radios: Record<string, Radio> }>("/deploy/radios"), retry: false });
  const mine = Object.entries(q.data?.radios ?? {});
  const [node, setNode] = useState("");
  const [du, setDu] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (mine.length === 1 && !node) {
      setNode(mine[0][0].split("/").pop() ?? "");
      setDu(mine[0][1].du_mac ?? "");
    }
  }, [mine.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!(needs ?? []).includes("fronthaul")) return null;
  const save = () => {
    setMsg(null);
    ranApi<{ ok: boolean; radio: Radio }>("/deploy/radios", { method: "POST", json: { node: node.trim(), du_mac: du.trim() } })
      .then(() => { setMsg({ ok: true, text: "Kept: this node's next deploy uses it." }); q.refetch(); })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  };
  return (
    <section className="t-corelink" aria-label="The radio's MACs">
      <div className="t-corelink__head"><b>Radio</b></div>
      <div className="t-corelink__note">
        The radio&apos;s own MAC is heard on the fronthaul port at each check and deploy. The DU MAC is the one the radio is set to send to:
        kept here once per node, it replaces the site file&apos;s.
      </div>
      {mine.map(([k, v]) => (
        <div key={k} className="t-mono" style={{ fontSize: 13 }}>
          {k.replace("/", " · node ")} · DU {v.du_mac ?? "—"}{v.ru_mac ? ` · RU ${v.ru_mac}` : ""}
        </div>
      ))}
      <div className="t-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input className="t-input" style={{ width: 150 }} placeholder="node (Readiness shows it)" title="The node of the server selected for TOSSI RAN" value={node} onChange={(e) => setNode(e.target.value)} aria-label="Node" />
        <input className="t-input t-mono" style={{ width: 190 }} placeholder="DU MAC 00:11:22:33:44:55" value={du} onChange={(e) => setDu(e.target.value)} aria-label="DU MAC" />
        <button type="button" className="t-btn t-btn--sm" disabled={!admin || !node.trim() || !du.trim()} title={admin ? "Keep this node's DU MAC" : why} onClick={save}>
          Keep
        </button>
      </div>
      {msg && <div className={msg.ok ? "t-faint" : "t-banner t-banner--warn"}>{msg.text}</div>}
    </section>
  );
}
