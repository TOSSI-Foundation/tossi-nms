// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import type { ConPart } from "@/components/tossi/console/Console";
import { PROC_TONE, severityOf } from "@/components/tossi/ran/charts";
import { State } from "@/components/tossi/Summary";
import { clockS, nciHex, plmnText, ranApi, useRanRefresh, type Alarm, type Proc, type Sample } from "@/utils/ran/api";

/** A form value remembered in this browser, so PLMN / NCI / TAC are typed once per cell. */
export function useSaved(key: string, initial: string): [string, (v: string) => void] {
  const k = `tossi-ran:${key}`;
  const [v, setV] = useState(() => {
    if (typeof window === "undefined") return initial;
    try {
      return localStorage.getItem(k) ?? initial;
    } catch {
      return initial;
    }
  });
  return [
    v,
    (x) => {
      setV(x);
      try {
        localStorage.setItem(k, x);
      } catch {
        /* not kept: a private window */
      }
    },
  ];
}

/**
 * A form value that starts from what the network says (the cell's own PLMN or TAC) and, only when it says nothing,
 * from what this browser remembers; the operator's edits are remembered for that case.
 */
export function useField(key: string, known: string | undefined): [string, (v: string) => void] {
  const [saved, save] = useSaved(key, "");
  const [v, setV] = useState(known ?? saved);
  return [
    v,
    (x) => {
      setV(x);
      if (known === undefined) save(x);
    },
  ];
}

// An NCI is typed in decimal or as 0x hex (logs and operators write it in hex); an SD is hex, as it is written everywhere
// else (6 digits). Both go to the gNB as numbers.
const NCI_HEX = /^0x[0-9a-f]{1,9}$/i;
/** the NCI typed, as a number; NaN when it is not one */
export const nciOf = (v: string) => (NCI_HEX.test(v) ? Number.parseInt(v.slice(2), 16) : /^\d{1,11}$/.test(v) ? Number(v) : NaN);
/** the SD typed in hex ("010203" or "0x010203"), as a number; NaN when it is not one */
export const sdOf = (v: string) => (/^(0x)?[0-9a-f]{1,6}$/i.test(v) ? Number.parseInt(v.replace(/^0x/i, ""), 16) : NaN);

// what the gNB's remote control accepts (3GPP: PLMN is MCC + MNC, NCI 36 bits, PCI 0-1007, TAC 24 bits, SST 8, SD 24)
export const valid = {
  plmn: (v: string) => /^\d{5,6}$/.test(v),
  nci: (v: string) => nciOf(v) < 2 ** 36,
  pci: (v: string) => /^\d{1,4}$/.test(v) && Number(v) <= 1007,
  tac: (v: string) => /^\d{1,8}$/.test(v) && Number(v) < 2 ** 24,
  sst: (v: string) => /^\d{1,3}$/.test(v) && Number(v) <= 255,
  sd: (v: string) => sdOf(v) < 2 ** 24,
  pct: (v: string) => /^\d{1,3}$/.test(v) && Number(v) <= 100,
};

/** The gNB's answer to a command: done (ok), done but not applied (warn: the gNB, or the sample RAN, says so), refused
 *  or failed (down). `result` is what it answered, for a page that checks it (Cells compares a status's PCI). */
export type Reply = { cmd: string; tone: "ok" | "warn" | "down"; text: string; result?: Record<string, unknown> } | null;

// the commands' names in words
const CMD_WORD: Record<string, string> = {
  cell_status: "Status",
  cell_lock: "Lock",
  cell_unlock: "Unlock",
  cell_bar: "Bar",
  cell_unbar: "Unbar",
  rrm_policy_ratio_set: "Slice PRB policy",
  trigger_handover: "Handover",
};

/** A reply in words: a cell's status as its states, "not applied" when it was not, anything else as sent. */
function replyOf(cmd: string, r: { error?: string; result?: unknown }): NonNullable<Reply> {
  const what = CMD_WORD[cmd] ?? cmd;
  if (r.error) return { cmd, tone: "down", text: `${what}: ${r.error}` };
  const res = r.result && typeof r.result === "object" ? (r.result as Record<string, unknown>) : undefined;
  const note = typeof res?.note === "string" ? ` (${res.note})` : "";
  if (res?.applied === false) return { cmd, tone: "warn", text: `${what}: not applied${note}`, result: res };
  if (res && ("administrative_state" in res || "operational_state" in res)) {
    const parts = [
      typeof res.pci === "number" ? `PCI ${res.pci}` : "",
      typeof res.nci === "number" ? `NCI ${res.nci} (${nciHex(res.nci)})` : "",
      typeof res.plmn === "string" ? `PLMN ${plmnText(res.plmn)}` : "",
      res.administrative_state ? `administrative state ${String(res.administrative_state)}` : "",
      res.operational_state ? `operational state ${String(res.operational_state)}` : "",
      typeof res.barred === "boolean" ? (res.barred ? "barred" : "not barred") : "",
    ].filter(Boolean);
    return { cmd, tone: "ok", text: `${what}: ${parts.join(" · ")}${note}`, result: res };
  }
  return { cmd, tone: "ok", text: `${what}: ${r.result === undefined ? "done" : JSON.stringify(r.result)}`, result: res };
}

/** Sends one remote-control command to a gNB / CU / DU endpoint and keeps its reply (the backend records it in the agent
 *  ledger); `send` returns the reply too, for a page that acts on the answer (Cells keeps what Status said). */
export function useCommand() {
  const [reply, setReply] = useState<Reply>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useRanRefresh();
  const send = async (endpoint: string, cmd: string, args: object): Promise<NonNullable<Reply>> => {
    setBusy(true);
    let out: NonNullable<Reply>;
    try {
      out = replyOf(cmd, await ranApi<{ error?: string; result?: unknown }>("/api/cmd", { method: "POST", json: { endpoint, cmd, args } }));
    } catch (e) {
      out = { cmd, tone: "down", text: `${CMD_WORD[cmd] ?? cmd}: ${(e as Error).message}` };
    }
    setReply(out);
    setBusy(false);
    refresh();
    return out;
  };
  return { reply, busy, send };
}

/** The gNB's answer to the last command. */
export function ReplyLine({ reply }: { reply: Reply }) {
  if (!reply) return null;
  const I = reply.tone === "ok" ? Icon.check : reply.tone === "warn" ? Icon.info : Icon.x;
  return (
    <div role="status" className={`t-banner t-banner--${reply.tone} t-ran-reply`}>
      <I size={16} />
      <span>{reply.text}</span>
    </div>
  );
}

/** The console's freshness line (the console's clock above it names the zone): when the newest scheduler report came
 *  in, `ts`, not when this page last asked (a cell that stopped reporting keeps its old time). */
export function freshness(failing: boolean, ts?: number) {
  if (failing) return "TOSSI RAN not answering";
  return ts ? `Latest report ${clockS(ts)}` : "No cell report yet";
}

/** A console's headline while TOSSI RAN does not answer: what it said last, as last known (its side line says TOSSI RAN
 *  does not answer), never as the state now. "All 2 cells reporting" reads "Last known: all 2 cells reporting"; a name
 *  such as "PCI 1" or "gNB #4" keeps its case. */
export const lastKnown = (title: string, failing: boolean) =>
  failing ? `Last known: ${/^[A-Z][a-z]/.test(title) ? `${title[0].toLowerCase()}${title.slice(1)}` : title}` : title;

const SEV_RANK: Record<string, number> = { critical: 0, major: 1, minor: 2, info: 3 };
/** A cell's active alarms, worst first: those raised on the cell or on one of its UEs ("PCI 2", "PCI 2 · RNTI 0x4604").
 *  The backend names a cell by its PCI alone, so two cells with one PCI on two gNBs both show it. */
export const alarmsOn = (pci: number, alarms: Alarm[]) =>
  alarms
    .filter((a) => a.kind === "alarm" && a.cleared == null && new RegExp(`^PCI ${pci}\\b`).test(a.source))
    .sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9));
/** Those alarms in a few words: "1 major alarm", "2 alarms, worst major" (the backend's info alarm reads as a warning). */
export const alarmWords = (on: Alarm[]) =>
  !on.length ? "" : on.length === 1 ? `1 ${severityOf(on[0]).label.toLowerCase()} alarm` : `${on.length} alarms, worst ${severityOf(on[0]).label.toLowerCase()}`;
/** Their tone, as on the alarm list: critical or major red, minor amber; a warning or none adds nothing. */
export const alarmTone = (on: Alarm[]) => (on.some((a) => a.severity === "critical" || a.severity === "major") ? "danger" : on.some((a) => a.severity === "minor") ? "warn" : null);

/** What a stop takes off the air, in words: these live cells (the ones on the process's remote-control endpoint) and
 *  the UEs on them now, real or simulated. With no cell known, what any stop does. */
export function offAir(cells: { pci: number; ues: number }[]) {
  if (!cells.length) return "Its cells go off the air and their UEs drop.";
  const names = cells.map((c) => `PCI ${c.pci}`);
  const ues = cells.reduce((n, c) => n + c.ues, 0);
  const which = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} go` : `${names[0]} goes`;
  return `${which} off the air${ues ? ` and ${ues === 1 ? "1 UE drops" : `${ues} UEs drop`}` : `; no UE is on ${cells.length > 1 ? "them" : "it"} now`}.`;
}

/** A CQI the scheduler has: 1 to 15. 0 is "none reported yet", as the backend reads it (its Low CQI alarm is 0 < CQI < 5). */
export const cqiOf = (cqi?: number | null) => (typeof cqi === "number" && cqi > 0 ? cqi : undefined);

/** The RAN UI's early mark for channel quality: CQI below 7 (the backend's Low CQI alarm starts below 5). */
export const CQI_POOR = 7;
export const cqiPoor = (cqi?: number | null) => (cqiOf(cqi) ?? CQI_POOR) < CQI_POOR;

/** UEs by channel quality: good, fair, poor (below the RAN UI's mark of 7), and those with no CQI reported yet. */
export function cqiParts(ues: { cqi?: number | null }[]): ConPart[] {
  const c = (f: (q: number) => boolean) => ues.filter((u) => cqiOf(u.cqi) !== undefined && f(u.cqi as number)).length;
  return [
    { key: "good", label: "CQI 10–15", value: c((q) => q >= 10), tone: "ok" },
    { key: "fair", label: "CQI 7–9", value: c((q) => q >= CQI_POOR && q < 10), tone: "info" },
    { key: "poor", label: `CQI 1–${CQI_POOR - 1}`, value: c((q) => q < CQI_POOR), tone: "warn" },
    { key: "none", label: "no CQI yet", value: ues.filter((u) => cqiOf(u.cqi) === undefined).length, tone: "idle" },
  ];
}

/** A UE's slice as the NMS writes an S-NSSAI: "1/010203" (the SST, then the SD in hex), "1" when it has no SD. */
export const sliceText = (u: { sst?: number | null; sd?: number | null }) =>
  u.sst == null ? "—" : u.sd == null ? String(u.sst) : `${u.sst}/${u.sd.toString(16).padStart(6, "0")}`;

/** A number with its unit, or "—" alone when there is none (never "— dB"). */
export const withUnit = (v: unknown, unit: string, d = 1) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(d)} ${unit}` : "—");

/** The latest `max` samples' values of `key` (skipping reports without it), with the clock times of the first, middle and last. */
export function series(h: Sample[], key: string, scale = 1, max = 120) {
  const pts = h.filter((s) => typeof s[key] === "number").slice(-max);
  return { values: pts.map((s) => (s[key] as number) * scale), times: pts.map((s) => s.t) };
}

export function axisOf(times: number[]) {
  if (!times.length) return ["", "", ""];
  return [clockS(times[0]), clockS(times[Math.floor((times.length - 1) / 2)]), clockS(times[times.length - 1])];
}

/** The backend's active alarm on this process's exit, when it holds one ("gnb #4": "Process exited with code 134"). */
export const exitAlarmOf = (p: Proc, alarms: Alarm[]) => {
  const name = `${p.binary.split("/").pop()} #${p.id}`;
  return alarms.find((a) => a.kind === "alarm" && a.cleared == null && a.source === name && /^Process exited/.test(a.text));
};

/** The process that took over from a failed one: the first started after it with the same config or remote-control
 *  endpoint. That failure is history, not an active alarm, whatever became of the one that took over since: stopped, or
 *  crashed in turn (its own crash is then the failure). With the backend's active alarms (`alarms`), the backend has the
 *  last word: a failure it still holds an alarm on was replaced by nothing (a start that failed beside an older process
 *  still running, such as a second gNB on a busy rfsim port, or that older process crashing after it). Without them, a
 *  process that failed itself counts as no replacement. */
export function replacementOf(p: Proc, procs: Proc[], alarms?: Alarm[]) {
  if (alarms && exitAlarmOf(p, alarms)) return undefined;
  return procs
    .filter((q) => q !== p && q.started > p.started && (!!alarms || q.state !== "failed") && (q.config === p.config || (!!p.endpoint && q.endpoint === p.endpoint)))
    .sort((a, b) => a.started - b.started)[0];
}

/** A process's state; a failure something has replaced reads as history (`alarms`: the backend's active ones). */
export function ProcPill({ p, procs, alarms }: { p: Proc; procs: Proc[]; alarms?: Alarm[] }) {
  const by = p.state === "failed" ? replacementOf(p, procs, alarms) : undefined;
  if (by) return <State tone="idle">{`Exited ${p.exit_code ?? "with no code"}, replaced by #${by.id}`}</State>;
  const tone = PROC_TONE[p.state];
  return (
    <State tone={tone === "ok" || tone === "warn" || tone === "danger" ? tone : "idle"}>
      {p.state === "failed" && p.exit_code != null ? `Failed, exit ${p.exit_code}` : p.state.charAt(0).toUpperCase() + p.state.slice(1)}
    </State>
  );
}
