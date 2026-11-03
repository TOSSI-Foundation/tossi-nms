"use client";

import Link from "next/link";
import { Fragment, Suspense, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGetAllDeviceGroupNames } from "@/utils/deviceGroupOperations";
import { apiGetAllNetworkSlices } from "@/utils/networkSliceOperations";
import { deleteSubscriber, getSubscriberRows, type SubscriberRow } from "@/utils/subscriberOperations";
import { CreateSubscriberModal, MoveSubscriberModal, ViewSubscriberModal } from "@/app/(nms)/subscribers/modals";
import { WebconsoleApiError, is401UnauthorizedError } from "@/utils/errors";
import { queryKeys } from "@/utils/queryKeys";
import { useAuth } from "@/utils/auth";
import { RanUnauthorized, hex, useRanPoll } from "@/utils/ran/api";
import type { UeInfo } from "@/components/tossi/ran/net/UeExplorer";
import { Card, CardHead, Empty, PageHead, Term, Toast } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { ConCells, ConShare, Console, type ConPart, type ConPartTone } from "@/components/tossi/console/Console";

import EmptyStatePage from "@/components/EmptyStatePage";
import Loader from "@/components/Loader";

// Subscribers: the SIMs TossiCore serves (configuration management). The list never holds a key: Ki and OPc are read
// one SIM at a time, when an operator asks (View, Show keys). Whether a SIM is on the air now comes from the TOSSI RAN
// backend, which sees only its own gNB's UEs.

type ModalState = { action: "create" } | { action: "view" | "move"; subscriber: SubscriberRow };

// a device group keeps its colour in every chart; a SIM outside any group is amber (the core cannot serve it)
const GROUP_TONES: ConPartTone[] = ["teal", "info", "idle"];

/** where each SIM is attached on TOSSI RAN now, by IMSI: "PCI 1 · RNTI 0x4603" */
function attachedOf(ues: UeInfo[]) {
  const m = new Map<string, string>();
  for (const u of ues) if (u.live && u.imsi) m.set(u.imsi, `PCI ${u.pci} · RNTI ${hex(u.rnti)}`);
  return m;
}

// The list as a CSV file, for another OSS or a spreadsheet: identities and groups only, never a key.
function downloadCsv(rows: SubscriberRow[], attached: Map<string, string> | null) {
  const head = ["IMSI", "PLMN", "Device group", "Network slice", "DNN", "UE pool", ...(attached ? ["On TOSSI RAN now"] : [])];
  // a cell a spreadsheet would run as a formula (=, +, -, @) is kept as text, as on Alarms
  const cell = (v: string) => {
    const s = /^[=+\-@]/.test(v) ? `'${v}` : v;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head, ...rows.map((r) => [r.rawImsi, r.plmn, r.deviceGroupName, r.networkSliceName, r.dnn, r.uePool, ...(attached ? [attached.get(r.rawImsi) ?? ""] : [])])];
  const url = URL.createObjectURL(new Blob([lines.map((l) => l.map(cell).join(",")).join("\n") + "\n"], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  // revoked once the browser has the file: revoked at once, some browsers drop the download
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SubscribersConsole({ rows, slices, groups, attached, ranToken }: { rows: SubscriberRow[]; slices: string[]; groups: string[]; attached: Map<string, string> | null; ranToken: boolean }) {
  const toneOf = (group: string): ConPartTone => (groups.includes(group) ? GROUP_TONES[groups.indexOf(group) % GROUP_TONES.length] : "warn");
  const outside = rows.filter((s) => !groups.includes(s.deviceGroupName)).length;
  const byGroup: ConPart[] = groups.map((g) => ({ key: g, label: g, value: rows.filter((s) => s.deviceGroupName === g).length, tone: toneOf(g) }));
  if (outside) byGroup.push({ key: "", label: "in no group", value: outside, tone: "warn" });
  const bySlice: ConPart[] = slices.map((n, i) => ({ key: n, label: n, value: rows.filter((s) => s.networkSliceName === n).length, tone: GROUP_TONES[i % GROUP_TONES.length] }));
  // a SIM in no device group is on no slice either: both shares account for every SIM
  const noSlice = rows.filter((s) => !slices.includes(s.networkSliceName)).length;
  if (noSlice) bySlice.push({ key: "", label: "on no slice", value: noSlice, tone: "warn" });
  const imsis = rows.map((s) => s.rawImsi).sort();
  const groupsUsed = byGroup.filter((g) => g.key && g.value > 0).length;
  const slicesUsed = bySlice.filter((g) => g.key && g.value > 0).length;
  const onAir = attached ? rows.filter((r) => attached.has(r.rawImsi)).length : null;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  return (
    <Console
      label="Subscribers at a glance"
      title={`${n(rows.length, "SIM")}${outside ? `: ${rows.length - outside}` : ""} in ${n(groupsUsed, "device group")} on ${n(slicesUsed, "slice")}${outside ? `, ${outside} in none` : ""}`}
      sub={imsis.length > 1 ? <>IMSIs <span className="t-mono">{imsis[0]}</span> to <span className="t-mono">{imsis[imsis.length - 1]}</span></> : undefined}
      side={attached ? "On the air: from the TOSSI RAN backend" : ranToken ? "TOSSI RAN needs its access token: on-air state not shown" : "TOSSI RAN not answering: on-air state not shown"}
      counters={[
        { key: "sims", label: "SIMs provisioned", value: rows.length },
        {
          key: "air",
          label: "on TOSSI RAN now",
          value: onAir,
          of: onAir === null ? null : rows.length,
          href: "/ran/ues",
          title:
            onAir === null
              ? ranToken
                ? "Not measured: the TOSSI RAN backend needs this browser's access token (RAN overview asks for it)"
                : "Not measured: the TOSSI RAN backend does not answer"
              : "SIMs the TOSSI RAN backend sees attached now; UEs on other gNBs do not show here",
        },
        { key: "groups", label: "device groups", value: groups.length },
        { key: "outside", label: "SIMs in no device group", value: outside, tone: outside ? "warn" : "none", title: "A SIM outside every device group gets no session" },
      ]}
    >
      <ConShare title="SIMs by device group" parts={byGroup} unit="SIMs" />
      <ConShare title="SIMs by network slice" parts={bySlice} unit="SIMs" />
      <ConCells
        title="Every SIM"
        cells={rows.map((s) => ({
          key: s.rawImsi,
          label: s.rawImsi,
          value: 1,
          tone: toneOf(s.deviceGroupName),
          title: [s.rawImsi, s.deviceGroupName || "no device group", s.networkSliceName, attached ? (attached.get(s.rawImsi) ? `on the air, ${attached.get(s.rawImsi)}` : "not on TOSSI RAN now") : ""].filter(Boolean).join(" · "),
        }))}
        meta="coloured by device group"
        wide
      />
    </Console>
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
  // Find (in the top bar) opens a SIM here as ?q=<IMSI>: the list starts filtered to it, and a link without one (the
  // menu's Subscribers) shows every SIM again
  const [text, setText] = useState(params.get("q") ?? "");
  const q = params.get("q");
  useEffect(() => {
    setText(q ?? "");
  }, [q]);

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

  if (queries.some((qq) => qq.status === "pending")) return <Loader text="Reading the subscribers…" />;

  if (queries.some((qq) => qq.status === "error")) {
    return (
      <>
        <PageHead
          title="Subscribers"
          actions={
            <button type="button" className="t-btn" onClick={refetch}>
              Retry
            </button>
          }
        />
        <div className="t-banner t-banner--down" role="alert">
          <Icon.x size={16} />
          Could not read the subscribers, slices or device groups from the NMS backend. Nothing on this page is current.
        </div>
      </>
    );
  }

  const networkSlices = networkSlicesQuery.data || [];
  if (networkSlices.length === 0) {
    return (
      <EmptyStatePage
        title="No network slice yet"
        message="Deploy TossiCore first: the deploy sets up the network slice and its device group. Then you add SIMs here."
        onClick={() => router.push("/deploy")}
        buttonText="Open Deploy"
      />
    );
  }

  const deviceGroups = deviceGroupQuery.data || [];
  if (deviceGroups.length === 0) {
    return (
      <EmptyStatePage
        title="No device group yet"
        message="A SIM needs a device group, which gives it its DNN, UE pool and bitrate limits. The deploy makes one: run it from Deploy, then add SIMs here."
        onClick={() => router.push("/deploy")}
        buttonText="Open Deploy"
      />
    );
  }

  const rows = rowsQuery.data || [];
  if (rows.length === 0) {
    return (
      <>
        <EmptyStatePage
          title="No SIM yet"
          message="Add each SIM this network serves: its IMSI and its keys (Ki and OPc) from the SIM's data sheet, or Generate them for a test SIM you program yourself."
          onClick={() => setModal({ action: "create" })}
          buttonText="Add subscriber"
        />
        {create}
      </>
    );
  }

  const sorted = [...rows].sort((a, b) => a.rawImsi.localeCompare(b.rawImsi));
  const needle = text.trim().toLowerCase().replace(/^imsi-/, "");
  const shown = needle
    ? sorted.filter((r) => [r.rawImsi, r.deviceGroupName, r.networkSliceName, r.dnn].some((v) => v.toLowerCase().includes(needle)))
    : sorted;
  const cols = attached ? 6 : 5;

  const del = async (imsi: string) => {
    try {
      await deleteSubscriber(imsi, token);
      setToast(`SIM ${imsi} deleted.`);
    } catch (error) {
      if (is401UnauthorizedError(error)) auth.logout();
      else setToast(`${imsi} was not deleted: ${error instanceof WebconsoleApiError ? `the NMS backend refused (${error.status})` : "the NMS backend did not answer"}.`);
    } finally {
      setDeleting(null);
      setTimeout(async () => { // Wait 100 ms before invalidating due to a race condition
        await queryClient.invalidateQueries({ queryKey: [queryKeys.deviceGroups] });
        await queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
      }, 100);
    }
  };

  return (
    <>
      <PageHead
        title="Subscribers"
        sub={
          <>
            The SIMs TossiCore serves.
          </>
        }
        actions={
          <>
            <button type="button" className="t-btn" onClick={refetch} title="Read the list again">
              Refresh
            </button>
            <button type="button" className="t-btn" onClick={() => downloadCsv(sorted, attached)} title="IMSIs, groups and slices; never the keys">
              <Icon.download size={15} />
              Export CSV
            </button>
            <button type="button" className="t-btn t-btn--primary" onClick={() => setModal({ action: "create" })}>
              Add subscriber
            </button>
          </>
        }
      />
      <SubscribersConsole rows={rows} slices={networkSlices} groups={deviceGroups} attached={attached} ranToken={ranToken} />
      <Card>
        <CardHead
          title="SIMs"
          meta={needle ? `${shown.length} of ${rows.length} match` : `${rows.length}, by IMSI`}
          actions={
            <input
              className="t-input t-subs-search"
              type="search"
              placeholder="Find an IMSI, group, slice or DNN"
              aria-label="Find an IMSI, device group, slice or DNN"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          }
        />
        {shown.length === 0 ? (
          <Empty icon="search" title="No SIM matches" action={<button type="button" className="t-btn" onClick={() => setText("")}>Show every SIM</button>}>
            No IMSI, device group, slice or DNN contains “{text.trim()}”.
          </Empty>
        ) : (
          <table className="t-table">
            <thead>
              <tr>
                <th>
                  <Term t="IMSI" />
                </th>
                <th>
                  <Term t="Device group">Device group</Term>
                </th>
                <th>
                  <Term t="Network slice">Slice</Term>
                </th>
                <th>
                  <Term t="DNN" /> · <Term t="UE pool">UE pool</Term>
                </th>
                {attached && <th title="SIMs the TOSSI RAN backend sees attached now; UEs on other gNBs do not show here">On TOSSI RAN now</th>}
                <th>
                  <span className="u-off-screen">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const air = attached?.get(r.rawImsi) ?? null;
                return (
                  <Fragment key={r.rawImsi}>
                    <tr>
                      <td className="t-mono">{r.rawImsi}</td>
                      <td>{r.deviceGroupName || <span className="t-faint" title="A SIM outside every device group gets no session">None: no session</span>}</td>
                      <td>{r.networkSliceName || <span className="t-faint">None</span>}</td>
                      <td>
                        {r.dnn ? (
                          <>
                            {r.dnn} <span className="t-faint t-mono">{r.uePool}</span>
                          </>
                        ) : (
                          <span className="t-faint">—</span>
                        )}
                      </td>
                      {attached && <td>{air ? <span className="t-mono">{air}</span> : <span className="t-faint">Not attached</span>}</td>}
                      <td className="t-subs-acts">
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setModal({ action: "view", subscriber: r })} aria-label={`View SIM ${r.rawImsi}`}>
                          View
                        </button>
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setModal({ action: "move", subscriber: r })} aria-label={`Move SIM ${r.rawImsi} to another device group`}>
                          Move
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn--sm t-btn--danger"
                          aria-expanded={deleting === r.rawImsi}
                          onClick={() => setDeleting(deleting === r.rawImsi ? null : r.rawImsi)}
                          aria-label={`Delete SIM ${r.rawImsi}`}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                    {deleting === r.rawImsi && (
                      <tr className="t-subs-confirm">
                        <td colSpan={cols}>
                          <ConfirmBox
                            question={`Delete SIM ${r.rawImsi}?`}
                            detail={
                              <>
                                It can no longer register or authenticate on this network
                                {air ? `. It is attached now (${air}) and may stay connected until it next registers` : attached === null ? `. Whether it is attached now is not known: TOSSI RAN ${ranToken ? "needs its access token" : "did not say"}` : ""}. You cannot undo this: to bring it back, add it again
                                with the same keys from its data sheet.
                              </>
                            }
                            yes="Yes, delete the SIM"
                            onYes={() => del(r.rawImsi)}
                            onCancel={() => setDeleting(null)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      {attached === null && (
        <p className="t-faint" style={{ fontSize: 14.5, marginTop: 12 }}>
          {ranToken ? "The TOSSI RAN backend needs this browser's access token, so whether a SIM is on the air is not shown. " : "The TOSSI RAN backend does not answer, so whether a SIM is on the air is not shown. "}
          <Link href="/ran/overview">RAN overview</Link> {ranToken ? "asks for it." : "says why."}
        </p>
      )}
      {create}
      {modal?.action === "move" && <MoveSubscriberModal subscriber={modal.subscriber} closeFn={() => setModal(null)} onDone={setToast} />}
      {modal?.action === "view" && (
        <ViewSubscriberModal subscriber={modal.subscriber} attached={attached ? attached.get(modal.subscriber.rawImsi) ?? null : undefined} ranToken={ranToken} closeFn={() => setModal(null)} />
      )}
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

export default function SubscribersPage() {
  return (
    <Suspense fallback={null}>
      <Subscribers />
    </Suspense>
  );
}
