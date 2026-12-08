// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { Fragment, Suspense, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGetAllDeviceGroupNames } from "@/utils/deviceGroupOperations";
import { apiGetAllNetworkSlices } from "@/utils/networkSliceOperations";
import { deleteSubscriber, getSubscriberRows, type SubscriberRow } from "@/utils/subscriberOperations";
import { CreateSubscriberModal, MoveSubscriberModal, SimKeys } from "@/app/(nms)/core/subscribers/modals";
import { WebconsoleApiError, is401UnauthorizedError } from "@/utils/errors";
import { queryKeys } from "@/utils/queryKeys";
import { useAuth } from "@/utils/auth";
import { RanUnauthorized, hex, useRanPoll } from "@/utils/ran/api";
import type { UeInfo } from "@/components/tossi/ran/net/UeExplorer";
import { Empty, PageHead, Term, Toast } from "@/components/tossi/ui";
import { Facet } from "@/components/tossi/Facet";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";

import EmptyStatePage from "@/components/EmptyStatePage";
import Loader from "@/components/Loader";

// Subscribers (redesign 2026-12-05, the Alarms page's pattern): the SIMs TOSSI Core serves. A status band with the
// connection counts that filter the list, filters on the left, the list; a SIM opens in place with its network, its
// connection, its keys (read only when an admin asks) and Move / Delete. The list never holds a key. Whether a SIM is
// connected comes from the TOSSI RAN backend, which sees only its own gNB's UEs.

type ModalState = { action: "create" } | { action: "move"; subscriber: SubscriberRow };
type Conn = "all" | "on" | "off" | "nogroup";

/** where each SIM is connected on TOSSI RAN now, by IMSI */
function attachedOf(ues: UeInfo[]) {
  const m = new Map<string, { pci: number; rnti: string }>();
  for (const u of ues) if (u.live && u.imsi) m.set(u.imsi, { pci: u.pci, rnti: hex(u.rnti) });
  return m;
}
type Attached = ReturnType<typeof attachedOf>;
const onAirText = (x: { pci: number; rnti: string }) => `Cell PCI ${x.pci}, RNTI ${x.rnti}`;

// The list as a CSV file, for another OSS or a spreadsheet: identities and groups only, never a key.
function downloadCsv(rows: SubscriberRow[], attached: Attached | null) {
  const head = ["IMSI", "PLMN", "Device group", "Network slice", "DNN", "UE pool", ...(attached ? ["Connected now"] : [])];
  // a cell a spreadsheet would run as a formula (=, +, -, @) is kept as text, as on Alarms
  const cell = (v: string) => {
    const s = /^[=+\-@]/.test(v) ? `'${v}` : v;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const on = (r: SubscriberRow) => {
    const x = attached?.get(r.rawImsi);
    return x ? onAirText(x) : "";
  };
  const lines = [head, ...rows.map((r) => [r.rawImsi, r.plmn, r.deviceGroupName, r.networkSliceName, r.dnn, r.uePool, ...(attached ? [on(r)] : [])])];
  const url = URL.createObjectURL(new Blob([lines.map((l) => l.map(cell).join(",")).join("\n") + "\n"], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  // revoked once the browser has the file: revoked at once, some browsers drop the download
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** an IMSI as two parts: the network code (MCC and MNC) faint, the SIM's own number (MSIN) in ink */
function Imsi({ imsi, plmn }: { imsi: string; plmn: string }) {
  const cut = /^\d{5,6}$/.test(plmn) && imsi.startsWith(plmn) ? plmn.length : 5;
  return (
    <span className="t-imsi t-mono" title={`IMSI ${imsi}: network code ${imsi.slice(0, cut)}, SIM number ${imsi.slice(cut)}`}>
      <span className="t-imsi__plmn">{imsi.slice(0, cut)}</span>
      {imsi.slice(cut)}
    </span>
  );
}

function Subscribers() {
  const [modal, setModal] = useState<ModalState | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const auth = useAuth();
  const token = auth.user?.authToken ?? "";
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  // Find (in the top bar) opens a SIM here as ?q=<IMSI>: the list starts filtered to it (and opens it), and a link
  // without one (the menu's Subscribers) shows every SIM again
  const [text, setText] = useState(params.get("q") ?? "");
  const q = params.get("q");
  const [open, setOpen] = useState(q ?? "");
  useEffect(() => {
    setText(q ?? "");
    setOpen(q ?? "");
  }, [q]);
  // the filters are in the address, so a filtered list can be bookmarked or passed on
  const group = params.get("group") ?? "";
  const slice = params.get("slice") ?? "";
  const conn = (["on", "off", "nogroup"].includes(params.get("conn") ?? "") ? params.get("conn") : "all") as Conn;
  const set = (key: string, v: string) => {
    const x = new URLSearchParams(params.toString());
    if (!v || v === "all") x.delete(key);
    else x.set(key, v);
    const str = x.toString();
    router.replace(str ? `/core/subscribers?${str}` : "/core/subscribers", { scroll: false });
  };

  const networkSlicesQuery = useQuery<string[], Error>({
    queryKey: [queryKeys.networkSliceNames, token],
    queryFn: () => apiGetAllNetworkSlices(token),
    enabled: !!token,
    refetchInterval: (q) => (q.state.status === "error" ? 15_000 : 60_000),
  });
  const deviceGroupQuery = useQuery<string[], Error>({
    queryKey: [queryKeys.deviceGroupNames, token],
    queryFn: () => apiGetAllDeviceGroupNames(token),
    enabled: !!token,
    refetchInterval: (q) => (q.state.status === "error" ? 15_000 : 60_000),
  });
  const rowsQuery = useQuery<SubscriberRow[], Error>({
    queryKey: [queryKeys.subscribers, "rows", token],
    queryFn: () => getSubscriberRows(token),
    enabled: !!token,
    refetchInterval: (q) => (q.state.status === "error" ? 15_000 : 60_000),
  });
  // the UEs on the air, as RAN overview reads them (null while the RAN backend does not answer: after a failed read the
  // query keeps its last answer, which is no longer "now")
  const ranUes = useRanPoll<{ ues: UeInfo[] }>("/api/ues", 10_000);
  const attached = ranUes.data && !ranUes.isError ? attachedOf(ranUes.data.ues ?? []) : null;
  // a 401: the RAN backend is up and needs this browser's access token (RAN overview asks for it), never "not answering"
  const ranToken = ranUes.error instanceof RanUnauthorized;

  const queries = [networkSlicesQuery, deviceGroupQuery, rowsQuery];
  // a refused sign-in goes back to the login page, after the render (never while rendering)
  const unauthorized = queries.some((qq) => is401UnauthorizedError(qq.error));
  const logout = useRef(auth.logout);
  logout.current = auth.logout;
  useEffect(() => {
    if (unauthorized) logout.current();
  }, [unauthorized]);

  const refetch = () => queries.forEach((qq) => void qq.refetch());
  const create = modal?.action === "create" && <CreateSubscriberModal closeFn={() => setModal(null)} onDone={setToast} />;

  if (queries.some((qq) => qq.status === "pending")) return <Loader text="Loading SIMs…" />;

  if (queries.some((qq) => qq.status === "error")) {
    return (
      <>
        <PageHead
          title="Subscribers"
          actions={
            <button type="button" className="t-btn" onClick={refetch}>
              Try again
            </button>
          }
        />
        <div className="t-banner t-banner--down" role="alert">
          <Icon.x size={16} />
          Could not load the SIMs from the NMS.
        </div>
      </>
    );
  }

  const networkSlices = networkSlicesQuery.data || [];
  if (networkSlices.length === 0) {
    return (
      <EmptyStatePage
        title="No network slice yet"
        message="Deploy TOSSI Core first. It creates the network slice, and then you can add SIMs here."
        onClick={() => router.push("/core/deploy")}
        buttonText="Go to Deploy"
      />
    );
  }

  const deviceGroups = deviceGroupQuery.data || [];
  if (deviceGroups.length === 0) {
    return (
      <EmptyStatePage
        title="No device group yet"
        message="Every SIM needs a device group. Deploy TOSSI Core to create one."
        onClick={() => router.push("/core/deploy")}
        buttonText="Go to Deploy"
      />
    );
  }

  const rows = rowsQuery.data || [];
  if (rows.length === 0) {
    return (
      <>
        <EmptyStatePage
          title="No SIMs yet"
          message="Add SIMs with their IMSI, Ki and OPc from the SIM data sheet, or generate keys for test SIMs."
          onClick={() => setModal({ action: "create" })}
          buttonText="Add SIMs"
        />
        {create}
      </>
    );
  }

  const sorted = [...rows].sort((a, b) => a.rawImsi.localeCompare(b.rawImsi));
  const needle = text.trim().toLowerCase().replace(/^imsi-/, "");
  const isConn = (r: SubscriberRow, c: Conn) =>
    c === "all" || (c === "nogroup" ? !r.deviceGroupName : attached ? attached.has(r.rawImsi) === (c === "on") : false);
  // every filter but one: the counts beside that filter's values
  const match = (r: SubscriberRow, except?: "group" | "slice" | "conn") =>
    (except === "group" || !group || r.deviceGroupName === (group === "-" ? "" : group)) &&
    (except === "slice" || !slice || r.networkSliceName === (slice === "-" ? "" : slice)) &&
    (except === "conn" || isConn(r, conn)) &&
    (!needle || [r.rawImsi, r.deviceGroupName, r.networkSliceName, r.dnn].some((v) => v.toLowerCase().includes(needle)));
  const shown = sorted.filter((r) => match(r));
  const count = (except: "group" | "slice" | "conn", f: (r: SubscriberRow) => boolean) => sorted.filter((r) => match(r, except) && f(r)).length;
  const filtered = !!(group || slice || conn !== "all" || needle);
  const clear = () => {
    setText("");
    router.replace("/core/subscribers", { scroll: false });
  };

  const outside = rows.filter((r) => !r.deviceGroupName).length;
  const onAir = attached ? rows.filter((r) => attached.has(r.rawImsi)).length : null;
  const imsis = sorted.map((r) => r.rawImsi);
  const COLS = 5;

  const del = async (imsi: string) => {
    try {
      await deleteSubscriber(imsi, token);
      setToast(`SIM ${imsi} deleted.`);
      setOpen("");
    } catch (error) {
      if (is401UnauthorizedError(error)) auth.logout();
      else setToast(`SIM ${imsi} was not deleted: ${error instanceof WebconsoleApiError ? `the NMS rejected it (${error.status})` : "the NMS did not respond"}.`);
    } finally {
      setDeleting(null);
      setTimeout(async () => { // Wait 100 ms before invalidating due to a race condition
        await queryClient.invalidateQueries({ queryKey: [queryKeys.deviceGroups] });
        await queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
      }, 100);
    }
  };

  const ranNote = ranToken
    ? "Connection state needs the TOSSI RAN access token. RAN overview asks for it."
    : "TOSSI RAN is not responding, so connection state is not shown.";
  const tallies: { k: Conn; label: string; n: number | null; means: string }[] = [
    { k: "all", label: "All SIMs", n: rows.length, means: "" },
    { k: "on", label: "Connected", n: onAir, means: "On TOSSI RAN now" },
    { k: "off", label: "Not connected", n: onAir === null ? null : rows.length - onAir, means: "Not seen on TOSSI RAN" },
    { k: "nogroup", label: "No device group", n: outside, means: "Cannot get a data session" },
  ];

  const row = (r: SubscriberRow) => {
    const isOpen = open === r.rawImsi;
    const air = attached?.get(r.rawImsi) ?? null;
    const id = `sim-${r.rawImsi}`;
    return (
      <Fragment key={r.rawImsi}>
        <tr
          className={`t-alm-row${isOpen ? " is-open" : ""}`}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a, button")) return;
            setOpen(isOpen ? "" : r.rawImsi);
          }}
        >
          <td className="t-alm-what">
            <button type="button" className="t-alm-what__btn" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? "" : r.rawImsi)}>
              <Icon.chevronDown size={14} className="t-alm-what__chev" />
              <Imsi imsi={r.rawImsi} plmn={r.plmn} />
            </button>
          </td>
          <td>{r.deviceGroupName || <span className="t-sub-warn">None</span>}</td>
          <td>{r.networkSliceName || <span className="t-faint">None</span>}</td>
          <td>
            {r.dnn ? (
              <>
                {r.dnn} <span className="t-faint t-mono">{r.uePool}</span>
              </>
            ) : (
              <span className="t-faint">None</span>
            )}
          </td>
          <td>
            {attached === null ? (
              <span className="t-faint">Unknown</span>
            ) : air ? (
              <span className="t-sub-conn is-on">
                <i aria-hidden />
                Connected, PCI {air.pci}
              </span>
            ) : (
              <span className="t-sub-conn">
                <i aria-hidden />
                Not connected
              </span>
            )}
          </td>
        </tr>
        {isOpen && (
          <tr className="t-alm-more t-sub-more" id={id}>
            <td colSpan={COLS}>
              <div className="t-sub-more__cols">
                <section>
                  <h3>Network</h3>
                  <dl>
                    <div>
                      <dt>IMSI</dt>
                      <dd className="t-mono">{r.rawImsi}</dd>
                    </div>
                    <div>
                      <dt>Network code (PLMN)</dt>
                      <dd className="t-mono">{(/^\d{5,6}$/.test(r.plmn) ? r.plmn : r.rawImsi.slice(0, 5)).replace(/^(\d{3})/, "$1-")}</dd>
                    </div>
                    <div>
                      <dt>Device group</dt>
                      <dd>{r.deviceGroupName || "None. This SIM cannot get a data session until it is moved to a device group."}</dd>
                    </div>
                    <div>
                      <dt>Network slice</dt>
                      <dd>{r.networkSliceName || "None"}</dd>
                    </div>
                    <div>
                      <dt>Data network (DNN)</dt>
                      <dd className="t-mono">{r.dnn || "None"}</dd>
                    </div>
                    <div>
                      <dt>Address pool</dt>
                      <dd className="t-mono">{r.uePool || "None"}</dd>
                    </div>
                    <div>
                      <dt>Connection</dt>
                      <dd>
                        {attached === null
                          ? ranToken
                            ? "Unknown. TOSSI RAN needs its access token."
                            : "Unknown. TOSSI RAN is not responding."
                          : air
                            ? `Connected now, ${onAirText(air)}`
                            : "Not connected to TOSSI RAN. Phones on other gNBs are not shown here."}
                      </dd>
                    </div>
                  </dl>
                </section>
                <section>
                  <h3>Keys</h3>
                  <SimKeys subscriber={r} />
                </section>
              </div>
              <div className="t-sub-more__act">
                <button type="button" className="t-btn t-btn--sm" onClick={() => setModal({ action: "move", subscriber: r })}>
                  Move to another device group
                </button>
                <button
                  type="button"
                  className="t-btn t-btn--sm t-btn--danger"
                  aria-expanded={deleting === r.rawImsi}
                  onClick={() => setDeleting(deleting === r.rawImsi ? null : r.rawImsi)}
                >
                  Delete SIM
                </button>
              </div>
              {deleting === r.rawImsi && (
                <ConfirmBox
                  question={`Delete SIM ${r.rawImsi}?`}
                  detail={
                    <>
                      It will no longer be able to connect to this network.
                      {air ? ` It is connected now (${onAirText(air)}) and may stay connected until it next registers.` : ""}
                      {attached === null ? ` Whether it is connected now is unknown, because TOSSI RAN ${ranToken ? "needs its access token" : "is not responding"}.` : ""} This
                      cannot be undone. To bring it back, add it again with the same keys from its data sheet.
                    </>
                  }
                  yes="Yes, delete SIM"
                  onYes={() => del(r.rawImsi)}
                  onCancel={() => setDeleting(null)}
                />
              )}
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <>
      <PageHead
        title="Subscribers"
        sub="SIMs that can connect to TOSSI Core. Click a SIM to see its details and keys."
        actions={
          <>
            <button type="button" className="t-btn" onClick={refetch} title="Load the list again">
              Refresh
            </button>
            <button type="button" className="t-btn" onClick={() => downloadCsv(shown, attached)} title="Download the SIMs shown as a CSV file. Keys are never included.">
              <Icon.download size={15} />
              Export CSV
            </button>
            <button type="button" className="t-btn t-btn--primary" onClick={() => setModal({ action: "create" })}>
              Add SIMs
            </button>
          </>
        }
      />

      <section className="t-alm-status t-sub-status is-steel" aria-labelledby="sub-head">
        <div className="t-alm-status__top">
          <div className="t-alm-status__say">
            <h2 id="sub-head">
              {plural(rows.length, "SIM")}
              {onAir !== null ? `, ${onAir} connected now` : ""}
            </h2>
            <p>
              {imsis.length > 1 && (
                <span>
                  IMSIs <span className="t-mono">{imsis[0]}</span> to <span className="t-mono">{imsis[imsis.length - 1]}</span>, in {plural(deviceGroups.length, "device group")} on{" "}
                  {plural(networkSlices.length, "network slice")}.
                </span>
              )}
              {outside > 0 && <span>{outside === 1 ? "1 SIM is" : `${outside} SIMs are`} in no device group and cannot get a data session. Open it to move it to one.</span>}
              {attached === null && <span>{ranNote}</span>}
            </p>
          </div>
          <p className="t-sub-source">
            {attached ? "Connection state from TOSSI RAN, updated every 10 seconds. Phones on other gNBs are not shown." : ranToken ? "TOSSI RAN needs its access token." : "TOSSI RAN is not responding."}{" "}
            {attached === null && <Link href="/ran/overview">Go to RAN overview</Link>}
          </p>
        </div>
        <div className="t-alm-tallies t-sub-tallies" role="group" aria-label="Connection">
          {tallies.map((t) => (
            <button
              key={t.k}
              type="button"
              className={`t-alm-tally is-conn-${t.k}${conn === t.k ? " is-on" : ""}${t.n ? "" : " is-zero"}`}
              aria-pressed={conn === t.k}
              disabled={t.n === null}
              title={t.n === null ? ranNote : undefined}
              onClick={() => set("conn", t.k)}
            >
              <span className="t-alm-tally__k">{t.label}</span>
              <b>{t.n ?? "—"}</b>
              {t.means && <span className="t-alm-tally__m">{t.means}</span>}
            </button>
          ))}
        </div>
      </section>

      <div className="t-alm">
        <nav className="t-alm-facets" aria-label="Filter the SIMs">
          <Facet
            title="Device group"
            value={group || "all"}
            onPick={(v) => set("group", v)}
            options={[
              { value: "all", label: "All groups", n: count("group", () => true) },
              ...deviceGroups.map((g) => ({ value: g, label: g, n: count("group", (r) => r.deviceGroupName === g) })),
              ...(outside ? [{ value: "-", label: "None", n: count("group", (r) => !r.deviceGroupName) }] : []),
            ]}
          />
          <Facet
            title="Network slice"
            value={slice || "all"}
            onPick={(v) => set("slice", v)}
            options={[
              { value: "all", label: "All slices", n: count("slice", () => true) },
              ...networkSlices.map((n) => ({ value: n, label: n, n: count("slice", (r) => r.networkSliceName === n) })),
              ...(rows.some((r) => !networkSlices.includes(r.networkSliceName)) ? [{ value: "-", label: "None", n: count("slice", (r) => !r.networkSliceName) }] : []),
            ]}
          />
          {filtered && (
            <button type="button" className="t-alm-facets__clear" onClick={clear}>
              Clear filters
            </button>
          )}
        </nav>
        <section className="t-alm-list" aria-label="SIM list">
          <div className="t-alm-bar">
            <input
              className="t-input t-alm-bar__search"
              type="search"
              placeholder="Search by IMSI, group, slice or data network"
              aria-label="Search SIMs by IMSI, device group, network slice or data network"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <span className="t-alm-bar__n" aria-live="polite">
              {shown.length === rows.length ? plural(rows.length, "SIM") : `${shown.length} of ${rows.length}`}
            </span>
          </div>
          {shown.length === 0 ? (
            <Empty
              icon="search"
              title="No matching SIMs"
              action={
                <button type="button" className="t-btn" onClick={clear}>
                  Clear filters
                </button>
              }
            >
              {needle ? `No SIM matches “${text.trim()}” with the current filters.` : "No SIMs match the current filters."}
            </Empty>
          ) : (
            <div className="t-alm-scroll">
              <table className="t-alm-table t-sub-table">
                <thead>
                  <tr>
                    <th scope="col">
                      <Term t="IMSI" />
                    </th>
                    <th scope="col">
                      <Term t="Device group">Device group</Term>
                    </th>
                    <th scope="col">
                      <Term t="Network slice">Network slice</Term>
                    </th>
                    <th scope="col">
                      <Term t="DNN">Data network</Term>
                    </th>
                    <th scope="col" title="From TOSSI RAN. Phones on other gNBs are not shown.">
                      Connection
                    </th>
                  </tr>
                </thead>
                <tbody>{shown.map(row)}</tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      {create}
      {modal?.action === "move" && <MoveSubscriberModal subscriber={modal.subscriber} closeFn={() => setModal(null)} onDone={setToast} />}
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

// the filters are read with useSearchParams, which needs a Suspense boundary
export default function SubscribersPage() {
  return (
    <Suspense fallback={null}>
      <Subscribers />
    </Suspense>
  );
}
