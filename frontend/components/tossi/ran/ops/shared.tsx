// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Field } from "@/components/tossi/ui";
import { hex, stampZS, useRanPoll, type State } from "@/utils/ran/api";

/** A console's side line while the RAN backend does not answer (the RAN overview, Cells and UEs say the same). */
export const RAN_DOWN = "TOSSI RAN not answering";

/** Date, time and zone of an epoch second, for a tooltip (it stands on its own): "31 Oct 2026, 13:40:02 IST". */
export const fullTime = (t: number) => stampZS(t);

/** Where an alarm's or event's object lives in the NMS, from the backend's source text: a UE (by its RNTI), a cell (by
 *  its PCI), a RAN process or a stack's deploy job, a remote-control endpoint, a simulated UE ("ue3"), the agents (their
 *  kill switch). Undefined when the text names none of them. */
export function objectHref(source: string): string | undefined {
  const rnti = source.match(/\bRNTI 0x([0-9a-f]+)\b/i);
  if (rnti) return `/ran/ues?rnti=${Number.parseInt(rnti[1], 16)}`;
  const pci = source.match(/^PCI (\d+)$/);
  if (pci) return `/ran/cells?pci=${pci[1]}`;
  if (/^[a-z_]+ #\d+$/i.test(source) || /^deploy \S+$/.test(source)) return "/deploy?view=ran";
  if (/^[\d.]+:\d+$/.test(source)) return "/ran/overview";
  if (/^ue\d+$/.test(source)) return "/ran/uesim";
  if (source === "agents") return "/agents?view=ran-layers";
  return undefined;
}

/** Saves `text` as a file in this browser's downloads: nothing is sent anywhere. */
export function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A file name's date and time part, in UTC so it sorts the same for everyone: 20261101-1405 */
export const fileStamp = (d = new Date()) => d.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

/** A checkbox with its words beside it. */
export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="t-ran-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** `value` once it has stopped changing for `ms`: a search box asks the RAN backend once, not once per key. */
export function useDebounced<T>(value: T, ms = 400) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Keeps a log box at its end while `on`, as new `content` arrives, unless the reader has scrolled up to read: then it
 * stays where they are until they scroll back to the end. Turning `on` jumps to the end.
 */
export function useStickToBottom<T extends HTMLElement>(on: boolean, content: unknown) {
  const ref = useRef<T>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (on) stick.current = true;
  }, [on]);
  useEffect(() => {
    const el = ref.current;
    if (on && stick.current && el) el.scrollTop = el.scrollHeight;
  }, [on, content]);
  const onScroll = () => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
  };
  return { ref, onScroll };
}

/** Every UE the scheduler reports now, by RNTI and DU UE index, for the UE pickers. */
export function usePickerUes() {
  // the cells' UE lists; every 5 s is enough for a picker (a page that shows the state live polls it faster)
  const s = useRanPoll<State>("/api/state", 5000).data;
  return useMemo(() => {
    const seen = new Map<string, { rnti: number; ue?: number; pci: number }>();
    for (const c of s?.cells ?? []) for (const u of c.ues) seen.set(`${u.rnti}`, { rnti: u.rnti, ue: (u as { ue?: number }).ue, pci: c.pci });
    return Array.from(seen.values());
  }, [s]);
}

/** "rnti:ue" from the picker, as the RAN backend's query parameters */
export function ueQuery(v: string) {
  if (!v) return "";
  const [rnti, ue] = v.split(":");
  return `&rnti=${rnti}${ue ? `&ue=${ue}` : ""}`;
}

export function UeSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ues = usePickerUes();
  return (
    <Field label="UE">
      <select className="t-input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All UEs</option>
        {ues.map((u) => (
          <option key={u.rnti} value={`${u.rnti}:${u.ue ?? ""}`}>
            RNTI {hex(u.rnti)}
            {u.ue != null ? ` · ue ${u.ue}` : ""} · PCI {u.pci}
          </option>
        ))}
        {/* a UE that left keeps its filter until the operator changes it */}
        {value && !ues.some((u) => `${u.rnti}:${u.ue ?? ""}` === value) && <option value={value}>RNTI {hex(Number(value.split(":")[0]))} (not reported now)</option>}
      </select>
    </Field>
  );
}
