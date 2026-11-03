"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/tossi/Icon";
import { Card, Drawer, Empty, Field, PageHead, Seg, Term, zoneOf } from "@/components/tossi/ui";
import { Console, ConLine, ConMeters, ConShare, type ConCounter } from "@/components/tossi/console/Console";
import { CellConfig } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { Bad, CellCharts, cellTiles, latest, lateNeedsLook, reportSlots, Section, Tiles, UeList } from "@/components/tossi/ran/net/RanCharts";
import { alarmsOn, alarmWords, axisOf, cqiOf, cqiParts, cqiPoor, freshness, lastKnown, nciOf, ReplyLine, sdOf, series, useCommand, useField, useSaved, valid, withUnit } from "@/components/tossi/ran/net/common";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { useRanAdmin } from "@/components/tossi/ran/tabs/RanTab";
import { agoS, hex, nciHex, plmnText, useRanState, type Alarm, type Cell, type Ue } from "@/utils/ran/api";

const num = (v: unknown, d = 1) => (typeof v === "number" ? v.toFixed(d) : "—");
const nz = (v: unknown) => (typeof v === "number" ? v : 0);
const idOf = (c: Cell) => `${c.endpoint}/${c.pci}`;
const span = (c: Cell) => {
  const h = c.history;
  if (h.length < 2) return "";
  const s = h[h.length - 1].t - h[0].t;
  return s >= 90 ? ` · ${Math.round(s / 60)} min` : ` · ${Math.round(s)} s`;
};
// the tiles the console already shows (its counters and its PRB meters)
const ON_CONSOLE = new Set(["UEs", "DL", "UL", "DL BLER", "UL BLER", "Average CQI", "DL PRB usage", "UL PRB usage"]);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const prbsOf = (c: Cell) => (typeof c.metrics.nof_prbs === "number" ? c.metrics.nof_prbs : undefined);

/** The selected cell at a glance: its UEs, rates and quality from the latest report. */
function CellConsole({ cell, failing, alarms }: { cell: Cell; failing: boolean; alarms: Alarm[] }) {
  // the active alarms on the cell or on one of its UEs (a UE's BLER alarm can stand while the cell's BLER is under 10 %)
  const on = alarmsOn(cell.pci, alarms);
  const h = cell.history;
  // the latest report's (a cell with no UE has no BLER or CQI now, whatever its UEs had before)
  const last = (k: string) => latest(h, k);
  const stale = cell.stale || failing;
  const dlb = last("dl_bler"), ulb = last("ul_bler"), cqi = last("cqi");
  const blerTone = (b?: number) => (b === undefined ? "none" : b > 0.1 ? "danger" : "ok");
  const counters: ConCounter[] = [
    { key: "ues", label: "UEs connected", value: cell.ues.length, stale },
    { key: "dl", label: "downlink", value: cell.dl_bps / 1e6, decimals: 1, unit: " Mbit/s", stale },
    { key: "ul", label: "uplink", value: cell.ul_bps / 1e6, decimals: 1, unit: " Mbit/s", stale },
    { key: "dlb", label: "DL BLER", value: dlb === undefined ? null : dlb * 100, decimals: 1, unit: " %", tone: blerTone(dlb), stale, title: "Over the cell's UEs. Marked above 10 %, the level of the backend's alarm on one UE" },
    { key: "ulb", label: "UL BLER", value: ulb === undefined ? null : ulb * 100, decimals: 1, unit: " %", tone: blerTone(ulb), stale, title: "Over the cell's UEs. Marked above 10 %, the level of the backend's alarm on one UE" },
    { key: "cqi", label: "average CQI", value: cqiOf(cqi) ?? null, decimals: 1, tone: cqiOf(cqi) === undefined ? "none" : cqiPoor(cqi) ? "warn" : "ok", stale, title: "Marked below 7 (the backend's Low CQI alarm is below 5)" },
  ];
  const dl = series(h, "dl", 1e-6), ul = series(h, "ul", 1e-6);
  const bd = series(h, "dl_bler", 100), bu = series(h, "ul_bler", 100);
  const prb = (["dl_prb", "ul_prb"] as const)
    .filter((k) => last(k) !== undefined)
    .map((k) => {
      const v = last(k) as number;
      return { key: k, label: k === "dl_prb" ? "Downlink" : "Uplink", value: v, unit: " %", tone: v >= 95 ? ("danger" as const) : v >= 80 ? ("warn" as const) : ("teal" as const) };
    });
  const cfg = cell.config;
  const prbs = prbsOf(cell);
  return (
    <Console
      ran
      label={`Cell PCI ${cell.pci} at a glance`}
      // a cell that sends scheduler reports is on air; one that stopped may be locked, down or just unread
      title={lastKnown(`PCI ${cell.pci} · ${cell.stale ? "not reporting" : "on air"}${on.length ? ` · ${alarmWords(on)}` : ""}`, failing)}
      sub={
        <>
          {cfg ? `PLMN ${plmnText(cfg.plmn)} · TAC ${cfg.tac ?? "—"} · n${cfg.band} · ${cfg.bw_mhz} MHz${prbs ? ` (${prbs} PRBs)` : ""} · ${cfg.duplex} · ` : ""}
          <span className="t-mono t-ran-wrap">ws://{cell.endpoint}</span>
          {cell.stale ? ` · last report ${agoS(cell.ts)}` : ""}
        </>
      }
      // the cell's own latest report: one that stopped reporting shows when it last did
      side={freshness(failing, cell.ts)}
      counters={counters}
    >
      {dl.values.length > 0 && (
        <ConLine title="Throughput" series={[{ name: "DL", values: dl.values }, { name: "UL", values: ul.values }]} unit=" Mbit/s" decimals={1} axis={axisOf(dl.times)} />
      )}
      {bd.values.length > 0 && (dlb !== undefined || ulb !== undefined) && (
        <ConLine
          title="BLER"
          series={[{ name: "DL", values: bd.values }, { name: "UL", values: bu.values }]}
          unit=" %"
          decimals={1}
          axis={axisOf(bd.times)}
          mark={{ value: 10, label: "marked above" }}
        />
      )}
      {prb.length > 0 && <ConMeters title="PRB usage, latest report" rows={prb} />}
      {cell.ues.length > 0 && <ConShare title="UEs by CQI" parts={cqiParts(cell.ues)} unit="UEs" />}
    </Console>
  );
}

// a counter's label with its meaning on hover
const FACT_TERM: Record<string, string> = {
  PRBs: "PRB",
  "PRACH preambles": "PRACH",
  "2-step PRACH": "PRACH",
  "Msg3 ok / failed": "Msg3",
  "Late DL / UL HARQs": "HARQ",
  "Failed PDCCH DL / UL": "PDCCH",
  "Failed common PDCCH DL / UL": "PDCCH",
  "Failed UCI / fallback UCI": "UCI",
  "PUCCH RB usage avg": "PUCCH",
};

/** The scheduler's own counters from the latest report; a marked one needs a look. */
function CellFacts({ cell }: { cell: Cell }) {
  const m = cell.metrics;
  const facts: [string, string, boolean?][] = [
    ["PRBs", num(m.nof_prbs, 0)],
    ["DL / UL slots per report", `${num(m.nof_dl_slots, 0)} / ${num(m.nof_ul_slots, 0)}`],
    ["PRACH preambles", num(m.total_prach_preambles, 0)],
    ["2-step PRACH", num(m.two_step_prachs_detected, 0)],
    ["PRACH delay avg", withUnit(m.avg_prach_delay, "slots")],
    ["Msg3 ok / failed", `${num(m.msg3_nof_ok, 0)} / ${num(m.msg3_nof_nok, 0)}`, nz(m.msg3_nof_nok) > 0],
    ["Contention resolution timer expired / never acked", `${num(m.nof_conres_timer_expired, 0)} / ${num(m.nof_conres_ce_never_acked, 0)}`, nz(m.nof_conres_timer_expired) > 0],
    ["Scheduler latency avg / max", typeof m.average_latency === "number" || typeof m.max_latency === "number" ? `${num(m.average_latency, 0)} / ${num(m.max_latency, 0)} µs` : "—", nz(m.max_latency) > 400],
    // as the Late HARQs tile and TOSSI Agents' DU agent judge them: 1 % of the report's slots or more
    ["Late DL / UL HARQs", `${num(m.late_dl_harqs, 0)} / ${num(m.late_ul_harqs, 0)}`, lateNeedsLook(nz(m.late_dl_harqs) + nz(m.late_ul_harqs), reportSlots([cell]))],
    ["Failed PDCCH DL / UL", `${num(m.failed_dl_pdcch, 0)} / ${num(m.failed_ul_pdcch, 0)}`, nz(m.failed_dl_pdcch) + nz(m.failed_ul_pdcch) > 0],
    ["Failed common PDCCH DL / UL", `${num(m.failed_common_dl_pdcch, 0)} / ${num(m.failed_common_ul_pdcch, 0)}`],
    ["Failed UCI / fallback UCI", `${num(m.nof_failed_uci_allocs, 0)} / ${num(m.failed_fallback_uci_allocs, 0)}`, nz(m.nof_failed_uci_allocs) > 0],
    ["PUCCH RB usage avg", num(m.pucch_tot_rb_usage_avg, 1)],
    ["Error indications", num(m.error_indication_count, 0), nz(m.error_indication_count) > 0],
  ];
  return (
    <dl className="t-ran-facts t-ran-facts--counters">
      {facts.map(([k, v, bad]) => (
        <div key={k} className={bad ? "is-bad" : undefined}>
          <dt>{FACT_TERM[k] ? <Term t={FACT_TERM[k]}>{k}</Term> : k}</dt>
          <dd>
            <Bad on={!!bad}>{v}</Bad>
          </dd>
        </div>
      ))}
    </dl>
  );
}

type Act = { cmd: string; label: string; confirm?: { title: string; body: string; yes: string } };

/** Lock, unlock, bar and unbar the cell on the CU-CP (by its CGI), or ask its status. */
function CellControl({ cell, endpoints, admin, why }: { cell: Cell; endpoints: string[]; admin: boolean; why: string }) {
  const k = `${cell.endpoint}/${cell.pci}`;
  const [ep, setEp] = useState(cell.endpoint);
  const [plmn, setPlmn] = useField(`plmn/${k}`, cell.config?.plmn);
  const [nci, setNci] = useSaved(`nci/${k}`, "");
  const { reply, busy, send } = useCommand();
  const [doing, setDoing] = useState("");
  // what Status last said about a CGI on a CU-CP: the PCI it named (null: it named none)
  const [said, setSaid] = useState<{ ep: string; plmn: string; nci: number; pci: number | null } | null>(null);
  const nciN = nciOf(nci);
  // The NCI is typed by hand (the RAN backend does not know it), and a wrong one locks another cell. So the changes wait
  // for Status to say which cell this CGI is on this CU-CP: until it has answered, or while it names another PCI, lock,
  // unlock, bar and unbar stay off. Another PLMN, NCI or endpoint needs its own Status; the check holds across commands.
  const seen = said && said.ep === ep && said.plmn === plmn && said.nci === nciN ? said : null;
  const told = seen?.pci ?? null;
  const other = told !== null && told !== cell.pci;
  const checked = !!seen && !other;
  const ok = valid.plmn(plmn) && valid.nci(nci);
  // what the commands still need, in words rather than a row of greyed-out buttons
  const needs = [!valid.plmn(plmn) && "PLMN", !valid.nci(nci) && "NCI"].filter(Boolean).join(" and ");
  const run = async (a: Act) => {
    if (a.cmd !== "cell_status" && (!checked || !admin)) return;
    setDoing(a.cmd);
    const r = await send(ep, a.cmd, { cgi: { plmn, nci: nciN } });
    if (a.cmd === "cell_status") setSaid(r.tone === "down" ? null : { ep, plmn, nci: nciN, pci: typeof r.result?.pci === "number" ? (r.result.pci as number) : null });
    setDoing("");
  };
  const n = cell.ues.length;
  const onIt = cell.stale ? "This cell is not reporting, so how many UEs it serves is not known." : n ? `${plural(n, "UE")} ${n === 1 ? "is" : "are"} on PCI ${cell.pci} now.` : `No UE is on PCI ${cell.pci} now.`;
  // Status answered without naming a cell: the operator vouches for the NCI, and the confirm says so
  const vouch = seen && seen.pci === null ? ` Status did not say which cell NCI ${nciHex(nciN)} is: make sure it is PCI ${cell.pci}.` : "";
  const ACTS: Act[] = [
    { cmd: "cell_status", label: "Status" },
    {
      cmd: "cell_lock",
      label: "Lock",
      confirm: {
        title: `Lock PCI ${cell.pci}?`,
        body: `${onIt} Locking takes the cell out of service: its UEs are released, and it serves nobody until it is unlocked.${vouch}`,
        yes: `Yes, lock PCI ${cell.pci}`,
      },
    },
    { cmd: "cell_unlock", label: "Unlock" },
    {
      cmd: "cell_bar",
      label: "Bar",
      confirm: { title: `Bar PCI ${cell.pci}?`, body: `${onIt} Barring keeps them connected, but no new UE can camp on the cell until it is unbarred.${vouch}`, yes: `Yes, bar PCI ${cell.pci}` },
    },
    { cmd: "cell_unbar", label: "Unbar" },
  ];
  // why a change is off, on its button
  const offWhy = !admin ? why : other ? `This NCI is PCI ${told}, not this cell` : ok && !checked ? `Press Status first: it checks that NCI ${nciHex(nciN)} is PCI ${cell.pci}` : undefined;
  const opts = endpoints.includes(ep) ? endpoints : [ep, ...endpoints];
  const nciHint = nci && !valid.nci(nci) ? "Decimal digits, or 0x and hex digits: at most 36 bits" : valid.nci(nci) ? `= ${nciHex(nciN)} · ${nciN}` : "Decimal or 0x hex";
  return (
    <Section title="Cell administration" meta={<>Sent to the <Term t="CU-CP" /> by the cell&apos;s <Term t="CGI" /></>}>
      <p className="t-ran-hint t-ran-formlead">
        <Term t="Administrative state">Lock</Term> takes the cell out of service; <Term t="Barred">bar</Term> keeps its UEs but turns new ones away; Status asks the CU-CP for the cell&apos;s administrative and{" "}
        <Term t="Operational state">operational state</Term>. The RAN backend does not know cells&apos; NCIs: type it, then press Status; the changes wait until Status says this NCI is this cell.
      </p>
      <div className="t-ran-form">
        <Field label="CU-CP endpoint">
          <select className="t-input" value={ep} onChange={(e) => setEp(e.target.value)}>
            {opts.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
        </Field>
        <Field label="PLMN" hint={plmn && !valid.plmn(plmn) ? "MCC and MNC: 5 or 6 digits" : cell.config?.plmn && plmn === cell.config.plmn ? `From the cell's config: ${plmnText(plmn)}` : undefined}>
          <input className="t-input t-mono" value={plmn} onChange={(e) => setPlmn(e.target.value.trim())} inputMode="numeric" />
        </Field>
        <Field label="NCI" hint={nciHint}>
          <input className="t-input t-mono" value={nci} onChange={(e) => setNci(e.target.value.trim())} placeholder="e.g. 6733825 or 0x66C001" aria-invalid={(!!nci && !valid.nci(nci)) || undefined} />
        </Field>
      </div>
      {other && (
        <div className="t-banner t-banner--down t-ran-reply" role="alert">
          {`NCI ${nci} is PCI ${told} on this CU-CP, not PCI ${cell.pci}: lock and bar would act on PCI ${told}. Correct the NCI first.`}
        </div>
      )}
      {told === cell.pci && <p className="t-ran-formnote is-quiet">{`Checked: NCI ${nciHex(nciN)} is this cell, PCI ${cell.pci}.`}</p>}
      {seen && seen.pci === null && <p className="t-ran-formnote">{`Status did not say which cell NCI ${nciHex(nciN)} is: make sure it is PCI ${cell.pci} before you change it.`}</p>}
      {ok && !seen && (
        <p className="t-ran-formnote is-quiet">{`Press Status first: lock, unlock, bar and unbar act on whichever cell NCI ${nciHex(nciN)} is, so they wait until Status says it is PCI ${cell.pci}.`}</p>
      )}
      <div className="t-row t-ran-actions">
        {/* Status only reads, so anyone may send it; the others change the cell, as Stop does a gNB: admins only, once
            Status has said this NCI is this cell */}
        {ACTS.map((a) =>
          a.confirm ? (
            <ConfirmAction
              key={a.cmd}
              label={a.label}
              className="t-btn"
              disabled={busy || !ok || !checked || !admin}
              title={offWhy}
              question={a.confirm.title}
              detail={a.confirm.body}
              yes={a.confirm.yes}
              onConfirm={() => run(a)}
            />
          ) : (
            <button
              key={a.cmd}
              type="button"
              className="t-btn"
              disabled={busy || !ok || (a.cmd !== "cell_status" && (!checked || !admin))}
              title={a.cmd !== "cell_status" ? offWhy : undefined}
              onClick={() => run(a)}
            >
              {doing === a.cmd ? "Sending…" : a.label}
            </button>
          ),
        )}
      </div>
      {needs && <p className="t-ran-formnote is-quiet">{`These commands need the cell's ${needs}.`}</p>}
      {!admin && <p className="t-ran-formnote is-quiet">Only admins can lock, unlock, bar or unbar a cell; Status is open to everyone.</p>}
      <ReplyLine reply={reply} />
    </Section>
  );
}

/** The slice most of these UEs are on, when their reports say (its SST and SD), for a form to start from. */
function usualSlice(ues: Ue[]) {
  const by = new Map<string, { sst: number; sd?: number; n: number }>();
  for (const u of ues) {
    if (typeof u.sst !== "number") continue;
    const k = `${u.sst}/${u.sd ?? ""}`;
    const x = by.get(k) ?? { sst: u.sst, sd: u.sd, n: 0 };
    x.n += 1;
    by.set(k, x);
  }
  return Array.from(by.values()).sort((a, b) => b.n - a.n)[0];
}

/** One slice's share of the DU's PRBs (the RRM policy ratio). */
function SliceControl({ cell, cells, admin, why }: { cell: Cell; cells: Cell[]; admin: boolean; why: string }) {
  const [plmn, setPlmn] = useField(`plmn/${cell.endpoint}/${cell.pci}`, cell.config?.plmn);
  // the DU's cells (those on its remote-control endpoint) and their UEs: the form starts from the slice they are on
  const du = cells.filter((c) => c.endpoint === cell.endpoint);
  const duUes = du.flatMap((c) => c.ues);
  const [sst, setSst] = useState(() => String(usualSlice(duUes)?.sst ?? 1));
  const [sd, setSd] = useState(() => {
    const x = usualSlice(duUes)?.sd;
    return typeof x === "number" ? x.toString(16).padStart(6, "0") : "";
  });
  const [min, setMin] = useState("0");
  const [max, setMax] = useState("100");
  const [ded, setDed] = useState("0");
  const { reply, busy, send } = useCommand();
  // 3GPP TS 28.541: dedicated <= min <= max, each a percent of the DU's PRBs
  const pctOk = [min, max, ded].every(valid.pct) && Number(ded) <= Number(min) && Number(min) <= Number(max);
  const ok = valid.plmn(plmn) && valid.sst(sst) && (sd === "" || valid.sd(sd)) && pctOk;
  const sdHex = sd ? sdOf(sd).toString(16).padStart(6, "0") : "";
  const what = `SST ${sst}${sdHex ? ` SD ${sdHex}` : ""} on PLMN ${plmnText(plmn)}: dedicated ${ded} %, min ${min} %, max ${max} % of the DU's PRBs`;
  // how many of the DU's UEs that slice holds now, as their reports say: a policy on a slice none of them is on caps or
  // guarantees nothing of theirs
  const n = duUes.length;
  const known = duUes.filter((u) => typeof u.sst === "number");
  const inIt = known.filter((u) => u.sst === Number(sst) && (sd === "" ? u.sd == null : u.sd === sdOf(sd))).length;
  const who = du.some((c) => c.stale)
    ? "A cell of this DU is not reporting, so which UEs are in that slice now is not known."
    : !n
      ? "No UE is on this DU now."
      : known.length < n
        ? "The RAN backend does not say which slice each UE is on, so how many are in that slice is not known."
        : inIt === n
          ? n === 1
            ? "The one UE on this DU is in that slice now."
            : `All ${n} UEs on this DU are in that slice now.`
          : inIt
            ? `${inIt} of the ${n} UEs on this DU ${inIt === 1 ? "is" : "are"} in that slice now.`
            : n === 1
              ? "The one UE on this DU is not in that slice now."
              : `None of the ${n} UEs on this DU is in that slice now.`;
  const apply = () =>
    send(cell.endpoint, "rrm_policy_ratio_set", {
      policies: {
        resourceType: "PRB",
        rRMPolicyMemberList: [{ plmn, sst: Number(sst), ...(sd ? { sd: sdOf(sd) } : {}) }],
        min_prb_policy_ratio: Number(min),
        max_prb_policy_ratio: Number(max),
        dedicated_ratio: Number(ded),
      },
    });
  const f = (lab: string, v: string, set: (x: string) => void, ph = "", bad = false) => (
    <Field label={lab} hint={bad ? "Not valid" : undefined}>
      <input className="t-input t-mono" value={v} onChange={(e) => set(e.target.value.trim())} placeholder={ph} inputMode="numeric" aria-invalid={bad || undefined} />
    </Field>
  );
  return (
    <Section title="Slice PRB policy (RRM ratio)" meta={<span className="t-mono t-ran-wrap">{cell.endpoint}</span>}>
      <p className="t-ran-hint t-ran-formlead">
        A slice&apos;s share of this DU&apos;s <Term t="PRB">PRBs</Term> (<Term t="RRM policy">RRM policy</Term>): dedicated is kept for the slice alone, min is guaranteed when it needs it, max
        caps it. The slice is its <Term t="SST" /> and <Term t="SD" />.
      </p>
      <div className="t-ran-form t-ran-form--narrow">
        {f("PLMN", plmn, setPlmn, "", !!plmn && !valid.plmn(plmn))}
        {f("SST", sst, setSst, "", !valid.sst(sst))}
        {f("SD (hex)", sd, setSd, "none", sd !== "" && !valid.sd(sd))}
        {f("Dedicated %", ded, setDed, "", !valid.pct(ded))}
        {f("Min %", min, setMin, "", !valid.pct(min))}
        {f("Max %", max, setMax, "", !valid.pct(max))}
      </div>
      {!pctOk && <p className="t-ran-formnote">Ratios are whole percents from 0 to 100, with Dedicated no more than Min and Min no more than Max.</p>}
      {ok && <p className="t-ran-formnote is-quiet">{who}</p>}
      {!admin && <p className="t-ran-formnote is-quiet">Only admins can set a slice&apos;s PRB share.</p>}
      <div className="t-row t-ran-actions">
        <ConfirmAction
          label="Apply to DU"
          className="t-btn t-btn--primary"
          disabled={busy || !ok || !admin}
          title={why || undefined}
          question="Set this slice's share of the DU's PRBs?"
          detail={`${what}. ${who} The DU's scheduler applies it at once to every UE in that slice.`}
          yes="Yes, apply to the DU"
          onConfirm={apply}
        />
      </div>
      <ReplyLine reply={reply} />
    </Section>
  );
}

/** Hand one UE over to another cell, through the CU-CP. */
function HandoverDrawer({ cell, cells, ue, endpoints, onClose }: { cell: Cell; cells: Cell[]; ue: Ue; endpoints: string[]; onClose: () => void }) {
  const [ep, setEp] = useState(cell.endpoint);
  const [target, setTarget] = useState("");
  const [plmnIn, setPlmn] = useField(`plmn/${cell.endpoint}/${cell.pci}`, cell.config?.plmn);
  const [tacIn, setTac] = useField(`tac/${cell.endpoint}/${cell.pci}`, cell.config?.tac == null ? undefined : String(cell.config.tac));
  const [own, setOwn] = useState({ plmn: false, tac: false });
  const { reply, busy, send } = useCommand();
  const opts = endpoints.includes(ep) ? endpoints : [ep, ...endpoints];
  const others = cells.filter((c) => c.pci !== cell.pci);
  const to = others.find((c) => String(c.pci) === target);
  // until the operator types one, the target cell's own TAC and PLMN when this backend knows that cell
  const tac = !own.tac && to?.config?.tac != null ? String(to.config.tac) : tacIn;
  const plmn = !own.plmn && to?.config?.plmn ? to.config.plmn : plmnIn;
  const same = target !== "" && Number(target) === cell.pci;
  const ok = valid.pci(target) && !same && valid.tac(tac) && valid.plmn(plmn);
  return (
    <Drawer
      open
      onClose={onClose}
      className="t-ran-net"
      title={
        <>
          Handover <span className="t-mono">{hex(ue.rnti)}</span> from PCI {cell.pci}
        </>
      }
      foot={
        <>
          <button type="button" className="t-btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={busy || !ok}
            onClick={() => send(ep, "trigger_handover", { serving_pci: cell.pci, rnti: ue.rnti, target_pci: Number(target), plmn, tac: Number(tac) })}
            title={same ? "The target is the serving cell" : undefined}
          >
            {busy ? "Sending…" : "Trigger handover"}
          </button>
        </>
      }
    >
      <p className="t-ran-hint t-ran-formlead">
        {`Asks the CU-CP to move UE ${hex(ue.rnti)} from PCI ${cell.pci} to the target cell, keeping its sessions. If the target cell does not take it, the UE stays on PCI ${cell.pci}, or drops and reconnects.`}
      </p>
      <div className="t-ran-form">
        <Field label="CU-CP endpoint">
          <select className="t-input" value={ep} onChange={(e) => setEp(e.target.value)}>
            {opts.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
        </Field>
        <Field
          label="Target PCI"
          hint={same ? "That is the serving cell" : target && !valid.pci(target) ? "0 to 1007" : to ? `A cell of ${to.endpoint}` : others.length ? `Known: ${others.map((c) => c.pci).join(", ")}` : undefined}
        >
          <input className="t-input t-mono" value={target} onChange={(e) => setTarget(e.target.value.trim())} inputMode="numeric" list="t-ran-ho-pcis" />
          <datalist id="t-ran-ho-pcis">
            {others.map((c) => (
              <option key={idOf(c)} value={c.pci}>{`PCI ${c.pci} · ${c.endpoint}`}</option>
            ))}
          </datalist>
        </Field>
        <Field label="Target PLMN" hint={plmn && !valid.plmn(plmn) ? "MCC and MNC: 5 or 6 digits" : own.plmn ? undefined : to?.config?.plmn ? `PCI ${to.pci}'s` : cell.config?.plmn ? "The serving cell's" : undefined}>
          <input
            className="t-input t-mono"
            value={plmn}
            onChange={(e) => {
              setOwn((o) => ({ ...o, plmn: true }));
              setPlmn(e.target.value.trim());
            }}
            inputMode="numeric"
          />
        </Field>
        <Field label="Target TAC" hint={tac && !valid.tac(tac) ? "0 to 16777215" : own.tac ? undefined : to?.config?.tac != null ? `PCI ${to.pci}'s` : cell.config?.tac != null ? "The serving cell's" : undefined}>
          <input
            className="t-input t-mono"
            value={tac}
            onChange={(e) => {
              setOwn((o) => ({ ...o, tac: true }));
              setTac(e.target.value.trim());
            }}
            inputMode="numeric"
          />
        </Field>
      </div>
      <ReplyLine reply={reply} />
    </Drawer>
  );
}

// TOSSI RAN: per-cell configuration, KPIs, scheduler counters and controls (the RAN UI's Cells).
function CellsView() {
  const q = useRanState();
  const s = q.data;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const cells = s?.cells ?? [];
  const endpoints = (s?.links ?? []).map((l) => l.endpoint);
  const [ho, setHo] = useState<Ue | null>(null);
  const { admin, why } = useRanAdmin();
  const wantPci = params.get("pci"), wantEp = params.get("ep");
  const asked = cells.find((c) => String(c.pci) === wantPci && (!wantEp || c.endpoint === wantEp));
  const cell = asked ?? cells[0];
  // asked for a cell this RAN does not report now: shown another, and told so
  const missing = !!wantPci && !asked && cells.length > 0;
  // the endpoint only when the cells are on more than one
  const oneEp = new Set(cells.map((c) => c.endpoint)).size <= 1;
  const name = (c: Cell) => (oneEp ? `PCI ${c.pci}` : `PCI ${c.pci} · ${c.endpoint}`);
  const choose = (id: string) => {
    const c = cells.find((x) => idOf(x) === id);
    if (!c) return;
    setHo(null);
    router.replace(`${pathname}?${oneEp ? "" : `ep=${encodeURIComponent(c.endpoint)}&`}pci=${c.pci}`, { scroll: false });
  };
  const head = (
    <PageHead
      title="Cells"
      sub="Live: each cell's settings, KPIs and controls."
      actions={
        cells.length > 4 ? (
          <label className="t-field t-ran-cellpick">
            <span className="t-field__label">Cell</span>
            <select className="t-input" value={cell ? idOf(cell) : ""} onChange={(e) => choose(e.target.value)}>
              {cells.map((c) => (
                <option key={idOf(c)} value={idOf(c)}>
                  {`${name(c)}${c.stale ? " (not reporting)" : ""}`}
                </option>
              ))}
            </select>
          </label>
        ) : (
          cells.length > 1 && <Seg options={cells.map((c) => ({ value: idOf(c), label: name(c) }))} value={cell ? idOf(cell) : ""} onChange={choose} />
        )
      }
    />
  );

  if (!s)
    return (
      <>
        {head}
        {q.error ? (
          <RanProblem error={q.error} what="cells" />
        ) : (
          <Card>
            <Empty icon="cell" title="Reading TOSSI RAN" />
          </Card>
        )}
      </>
    );

  return (
    <>
      {head}
      {!cell ? (
        <Card>
          <Empty icon="cell" title="No cell metrics yet">
            Start a gNB or DU whose config has <code className="t-mono">remote_control.enabled: true</code> and <code className="t-mono">metrics.enable_json: true</code>.
          </Empty>
        </Card>
      ) : (
        <>
          <CellConsole cell={cell} failing={q.isError} alarms={s.alarms} />
          <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
          {missing && (
            <div className="t-banner t-banner--warn t-ran-stale" role="status">
              <Icon.info size={18} />
              {`PCI ${wantPci}${wantEp ? ` on ${wantEp}` : ""} is not reported now. This is PCI ${cell.pci}.`}
            </div>
          )}
          {cell.stale && !q.isError && (
            <div className="t-banner t-banner--warn t-ran-stale" role="status">
              <Icon.clock size={18} />
              {`PCI ${cell.pci} has not reported for ${agoS(cell.ts).replace(" ago", "")}. Everything below is its last report.`}
            </div>
          )}
          <div className="t-stack">
            {/* the console has the cell's state, UEs, rates, BLER and CQI; these are the rest of its latest report */}
            <Tiles items={cellTiles(cell.history, false, reportSlots([cell])).filter((t) => !ON_CONSOLE.has(t.label))} />

            <Section title="Cell configuration">
              <CellConfig cfg={cell.config} prbs={prbsOf(cell)} />
            </Section>
            <Section title="Cell KPIs" meta={`last ${cell.history.length} scheduler reports${span(cell)} · times ${zoneOf()}`}>
              <CellCharts history={cell.history} cell={cell} />
            </Section>
            <Section title="Scheduler counters" meta="latest report · a marked counter needs a look">
              <CellFacts cell={cell} />
            </Section>

            <Section title={`UEs (${cell.ues.length})`} meta={admin ? "Click a UE to open it on UEs" : "Click a UE to open it on UEs · only admins can hand a UE over"}>
              <UeList
                cells={[cell]}
                onSel={(u) => router.push(`/ran/ues?ep=${encodeURIComponent(cell.endpoint)}&rnti=${u.rnti}`)}
                action={(u) => (
                  <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why || undefined} onClick={() => setHo(u)}>
                    Handover…
                  </button>
                )}
              />
            </Section>

            {ho && <HandoverDrawer key={ho.rnti} cell={cell} cells={cells} ue={ho} endpoints={endpoints} onClose={() => setHo(null)} />}

            <div className="t-ran-pair">
              <CellControl key={`c-${idOf(cell)}`} cell={cell} endpoints={endpoints} admin={admin} why={why} />
              <SliceControl key={`s-${idOf(cell)}`} cell={cell} cells={cells} admin={admin} why={why} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

export default function RanCellsPage() {
  return (
    <div className="t-ran-net">
      <Suspense fallback={null}>
        <CellsView />
      </Suspense>
    </div>
  );
}
