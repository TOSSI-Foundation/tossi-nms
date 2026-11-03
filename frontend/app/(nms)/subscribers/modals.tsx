import { apiGetAllDeviceGroupNames, getDeviceGroups } from "@/utils/deviceGroupOperations";
import { Button, Form } from "@canonical/react-components";
import { BodyModal as Modal } from "@/components/tossi/BodyModal";
import { apiGetAllSubscribersIds, createSubscriber, editSubscriber, getSubscriberKeys, type SubscriberRow } from "@/utils/subscriberOperations";
import { generateOpc } from "@/utils/sim_configuration/generateOpc";
import { generateSqn } from "@/utils/sim_configuration/generateSqn";
import { generateUniqueImsi } from "@/utils/sim_configuration/generateImsi";
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { DeviceGroup, NetworkSlice, SubscriberAuthData } from "@/components/types";
import { queryKeys } from "@/utils/queryKeys";
import { useAuth } from "@/utils/auth";
import { useFormik } from "formik";
import { useQueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Field, Kv } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { OperationError, WebconsoleApiError, is401UnauthorizedError } from "@/utils/errors";
import ViewSubscriberRow from "@/components/ViewSubscriberRow";
import { copyText } from "@/utils/copy";

import ErrorNotification from "@/components/ErrorNotification";
import * as Yup from "yup";


interface SubscriberFormValues {
  plmnId: string;
  msin: string;
  opc: string;
  key: string;
  sequenceNumber: string;
  networkSliceName: string;
  deviceGroupName: string;
}

// An IMSI is 15 digits: the PLMN (MCC, 3 digits, and MNC, 2 or 3) and the subscriber number (MSIN) after it, so the
// MSIN is 10 digits with a 2-digit MNC and 9 with a 3-digit one.
const msinLength = (plmnId: string) => 15 - (plmnId.length || 5);

const SubscriberSchema = Yup.object().shape({
  plmnId: Yup.string()
    .matches(/^[0-9]{5,6}$/, "Choose a network slice: its PLMN (MCC and MNC) starts the IMSI.")
    .required("Choose a network slice: its PLMN (MCC and MNC) starts the IMSI."),
  msin: Yup.string()
    .matches(/^[0-9]+$/, "Digits only.")
    .required("The subscriber number (MSIN) is required.")
    .test("imsi-length", "", function (v) {
      const plmn: string = this.parent.plmnId ?? "";
      const want = msinLength(plmn);
      return !v || v.length === want ? true : this.createError({ message: `${want} digits, so that the IMSI is 15 digits after the ${plmn.length || 5}-digit PLMN.` });
    }),
  opc: Yup.string()
    .length(32, "OPc is 32 hexadecimal characters (128 bits).")
    .matches(/^[A-Fa-f0-9]+$/, "Use hexadecimal characters only (0–9, A–F).")
    .required("OPc is required."),
  key: Yup.string()
    .length(32, "Ki is 32 hexadecimal characters (128 bits).")
    .matches(/^[A-Fa-f0-9]+$/, "Use hexadecimal characters only (0–9, A–F).")
    .required("Ki is required."),
  sequenceNumber: Yup.string()
    .length(12, "SQN is 12 hexadecimal characters (48 bits).")
    .matches(/^[A-Fa-f0-9]+$/, "Use hexadecimal characters only (0–9, A–F).")
    .required("SQN is required."),
  networkSliceName: Yup.string().required("Choose a network slice."),
  deviceGroupName: Yup.string().required("Choose a device group."),
});

const plmnOf = (s?: NetworkSlice | null) => (s?.["site-info"]?.plmn ? `${s["site-info"].plmn.mcc}-${s["site-info"].plmn.mnc}` : "");
const snssaiOf = (s?: NetworkSlice | null) => (s?.["slice-id"] ? `${s["slice-id"].sst}${s["slice-id"].sd ? `/${s["slice-id"].sd}` : ""}` : "");

const apiErrorText = (error: unknown) =>
  error instanceof OperationError
    ? error.message
    : error instanceof WebconsoleApiError
      ? `The NMS backend refused the change (${error.status}${error.statusText ? ` ${error.statusText}` : ""}).`
      : "The NMS backend did not answer.";

type createNewSubscriberModalProps = {
  closeFn: () => void
}

// Adds one SIM: where it belongs (slice and device group), its IMSI and its keys. The keys are secrets: once saved,
// the NMS shows them only when an operator asks (View, Show keys).
export function CreateSubscriberModal({ closeFn, onDone }: createNewSubscriberModalProps & { onDone?: (text: string) => void }) {
  const auth = useAuth()
  const [apiError, setApiError] = useState<string | null>(null);
  const [imsiError, setImsiError] = useState<string | null>(null);
  const [selectedSlice, selectSlice] = useState<NetworkSlice | null>(null);
  const queryClient = useQueryClient()
  // the SIMs already provisioned (the Overview reads the same list)
  const idsQ = useQuery({
    queryKey: [queryKeys.subscribers, "ids", auth.user?.authToken ?? ""],
    queryFn: () => apiGetAllSubscribersIds(auth.user?.authToken ?? ""),
    enabled: !!auth.user,
    retry: false,
  });
  const provisioned = new Set((idsQ.data ?? []).map((s) => s.ueId.replace(/^imsi-/, "")));

  const formik = useFormik<SubscriberFormValues>({
    initialValues: { plmnId: "", msin: "", opc: "", key: "", sequenceNumber: "", networkSliceName: "", deviceGroupName: "" },
    validationSchema: SubscriberSchema,
    onSubmit: async (values) => {
      if (provisioned.has(values.plmnId + values.msin)) {
        setApiError(`IMSI ${values.plmnId + values.msin} is already provisioned: nothing was added.`);
        return;
      }
      try {
        const subscriberAuthData: SubscriberAuthData = {
          rawImsi: values.plmnId + values.msin,
          opc: values.opc,
          key: values.key,
          sequenceNumber: values.sequenceNumber,
        };
        await createSubscriber({ subscriberData: subscriberAuthData, deviceGroupName: values.deviceGroupName, token: auth.user ? auth.user.authToken : "" });
        onDone?.(`SIM ${subscriberAuthData.rawImsi} added to ${values.deviceGroupName}: it can register now.`);
        closeFn();
        setTimeout(async () => { // Wait 100 ms before invalidating due to a race condition
          await queryClient.invalidateQueries({ queryKey: [queryKeys.deviceGroups] });
          await queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
          await queryClient.invalidateQueries({ queryKey: [queryKeys.networkSlice] });
        }, 100);
      } catch (error) {
        if (is401UnauthorizedError(error)) auth.logout();
        else setApiError(apiErrorText(error));
        // an add that failed half-way may have saved the SIM (the error says so): read the lists again
        void queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
      }
    },
  });

  const networkSlicesQuery = useQuery<NetworkSlice[], Error>({
    queryKey: [queryKeys.networkSlices, auth.user?.authToken],
    queryFn: () => getNetworkSlices(auth.user?.authToken ?? ""),
    enabled: auth.user ? true : false,
  })
  const networkSliceItems = (networkSlicesQuery.data as NetworkSlice[]) || [];

  // worked out on every render: a state set while rendering would loop for as long as the error lasts
  const networkSliceError = networkSlicesQuery.isError
    ? "Could not read the network slices from the NMS backend."
    : networkSlicesQuery.isSuccess && networkSliceItems.length === 0
      ? "No network slice yet: deploy TossiCore from the Deploy page. It creates the slice and its device group."
      : null;

  const deviceGroupQuery = useQuery<string[], Error>({
    queryKey: [queryKeys.deviceGroupNames, auth.user?.authToken],
    queryFn: () => apiGetAllDeviceGroupNames(auth.user?.authToken ?? ""),
    enabled: auth.user ? true : false,
  })

  const deviceGroupNames = (deviceGroupQuery.data as string[]) || [] as string[];
  const deviceGroupError = deviceGroupQuery.isError
    ? "Could not read the device groups from the NMS backend."
    : deviceGroupQuery.isSuccess && deviceGroupNames.length === 0
      ? "No device group yet: deploy TossiCore from the Deploy page. It creates the slice and its device group."
      : null;

  const getFilteredDeviceGroups = (sliceName: string) => {
    const slice = networkSliceItems.find((s) => s["slice-name"] === sliceName);
    return (slice?.["site-device-group"] || []).filter((group) => deviceGroupNames.includes(group));
  };

  const applySlice = (selectedSliceName: string) => {
    const filteredDeviceGroupOptions = getFilteredDeviceGroups(selectedSliceName);
    const slice = networkSliceItems.find((s) => s["slice-name"] === selectedSliceName);
    const mcc = slice?.["site-info"].plmn?.mcc || "";
    const mnc = slice?.["site-info"].plmn?.mnc || "";
    selectSlice(slice ? slice : null)
    setImsiError(null);
    formik.setValues({
      ...formik.values,
      networkSliceName: selectedSliceName,
      deviceGroupName: filteredDeviceGroupOptions.length > 1 ? "" : filteredDeviceGroupOptions[0] || "",
      plmnId: `${mcc}${mnc}`,
    });
  };

  // one slice is no choice: it is picked (with its device group) as soon as the lists arrive
  const onlySlice = networkSliceItems.length === 1 ? networkSliceItems[0]["slice-name"] : "";
  useEffect(() => {
    if (onlySlice && !formik.values.networkSliceName && deviceGroupNames.length) applySlice(onlySlice);
    // only when the lists arrive: applySlice is new on every render, and it and formik are read from this one
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlySlice, deviceGroupNames.length]);

  const handleGenerateImsi = () => {
    if (!formik.values.plmnId) {
      setImsiError("Choose a network slice first: its PLMN starts the IMSI.");
      return;
    }
    const mcc = formik.values.plmnId.substring(0, 3);
    const mnc = formik.values.plmnId.substring(3);
    let imsi = generateUniqueImsi(mcc, mnc);
    for (let i = 0; i < 20 && provisioned.has(imsi); i++) imsi = generateUniqueImsi(mcc, mnc);
    formik.setValues({ ...formik.values, msin: imsi.slice(mcc.length + mnc.length) });
    setImsiError(null);
  };

  const handleGenerateAuthValues = () => {
    const opc = generateOpc();
    const sqn = generateSqn();
    formik.setValues({ ...formik.values, opc: opc.opc, key: opc.ki, sequenceNumber: sqn });
  };

  const want = msinLength(formik.values.plmnId);
  const typed = formik.values.plmnId + formik.values.msin;
  const taken = formik.values.msin.length === want && provisioned.has(typed);
  return (
    <Modal
      title="Add subscriber"
      close={closeFn}
      buttonRow={
        <>
        <Button
          appearance="positive"
          onClick={formik.submitForm}
          disabled={!(formik.isValid && formik.dirty && !imsiError && !taken)}
          loading={formik.isSubmitting}
        >
          Add subscriber
        </Button>
        <Button onClick={closeFn}>Cancel</Button>
        </>
      }>
      {apiError && <ErrorNotification error={apiError} />}
      {networkSliceError && <ErrorNotification error={networkSliceError} />}
      {deviceGroupError && <ErrorNotification error={deviceGroupError} />}
      <Form>
        <div className="t-subform">
          <section className="t-subform__sec">
            <div className="t-subform__head">
              <b>Network</b>
              <span>Where this SIM belongs. The device group gives it its DNN, UE pool and bitrate limits; the slice and its device groups are made when TossiCore is deployed.</span>
            </div>
            <div className="t-subform__row">
              <Field label="Network slice">
                <select id="network-slice" className="t-input" value={formik.values.networkSliceName} onChange={(e) => applySlice(e.target.value)}>
                  <option value="" disabled>{networkSliceItems.length ? "Choose a slice" : "No slice yet"}</option>
                  {networkSliceItems
                    .filter((slice) => slice["slice-name"])
                    .map((slice) => <option key={slice["slice-name"]} value={slice["slice-name"]}>{slice["slice-name"]}</option>)}
                </select>
              </Field>
              <Field label="Device group">
                <select id="device-group" className="t-input" value={formik.values.deviceGroupName}
                        onChange={(event) => formik.setFieldValue("deviceGroupName", event.target.value)}>
                  <option value="" disabled>{selectedSlice ? "Choose a device group" : "Choose a slice first"}</option>
                  {deviceGroupNames
                    .filter((group) => (selectedSlice?.["site-device-group"] || []).includes(group))
                    .map((group) => <option key={group} value={group}>{group}</option>)}
                </select>
              </Field>
            </div>
            {selectedSlice && (
              <div className="t-subform__facts">
                <span>PLMN <b className="t-mono">{plmnOf(selectedSlice)}</b></span>
                <span>S-NSSAI <b className="t-mono">{snssaiOf(selectedSlice)}</b></span>
              </div>
            )}
          </section>

          <section className="t-subform__sec">
            <div className="t-subform__head">
              <b>Identity</b>
              <span>The IMSI is the network&apos;s PLMN (MCC and MNC, from the slice) followed by the subscriber number (MSIN) printed on the SIM: 15 digits in all.</span>
            </div>
            <Field
              label="IMSI"
              hint={
                taken
                  ? `IMSI ${typed} is already provisioned: choose another MSIN. To give that SIM new keys, delete it and add it again.`
                  : formik.touched.msin && formik.errors.msin
                    ? formik.errors.msin
                    : imsiError || `PLMN, then a ${want}-digit MSIN`
              }
            >
              <div className="t-subform__imsi">
                <span className="t-subform__prefix t-mono" title="MCC + MNC, from the network slice">
                  {`${selectedSlice?.["site-info"]?.plmn?.mcc || "---"}${selectedSlice?.["site-info"]?.plmn?.mnc || "--"}`}
                </span>
                <input id="msin" className="t-input t-mono" inputMode="numeric" maxLength={want} aria-label={`MSIN, ${want} digits`}
                       placeholder={`${want} digits, e.g. ${"0000007487".slice(-want)}`} {...formik.getFieldProps("msin")} />
                <button type="button" className="t-btn" onClick={handleGenerateImsi}>Generate</button>
              </div>
            </Field>
          </section>

          <section className="t-subform__sec">
            <div className="t-subform__head">
              <b>Authentication</b>
              <span>From the SIM data sheet, or Generate for a test SIM. Ki and OPc stay hidden after saving.</span>
              <button type="button" className="t-btn t-btn--sm" onClick={handleGenerateAuthValues}>Generate</button>
            </div>
            <Field label="Ki (secret key)" hint={formik.touched.key && formik.errors.key ? formik.errors.key : "32 hexadecimal characters"}>
              <input id="key" className="t-input t-mono" autoComplete="off" spellCheck={false} {...formik.getFieldProps("key")} />
            </Field>
            <Field label="OPc (operator key)" hint={formik.touched.opc && formik.errors.opc ? formik.errors.opc : "32 hexadecimal characters"}>
              <input id="opc" className="t-input t-mono" autoComplete="off" spellCheck={false} {...formik.getFieldProps("opc")} />
            </Field>
            <Field label="SQN (sequence number)" hint={formik.touched.sequenceNumber && formik.errors.sequenceNumber ? formik.errors.sequenceNumber : "12 hexadecimal characters"}>
              <input id="sequence-number" className="t-input t-mono" autoComplete="off" spellCheck={false} {...formik.getFieldProps("sequenceNumber")} />
            </Field>
          </section>
        </div>
      </Form>
    </Modal>
  )
};

// Moves one SIM to another device group of a slice on its own PLMN. Its keys stay as they are.
export function MoveSubscriberModal({ subscriber, closeFn, onDone }: { subscriber: SubscriberRow; closeFn: () => void; onDone?: (text: string) => void }) {
  const auth = useAuth();
  const token = auth.user?.authToken ?? "";
  const queryClient = useQueryClient();
  const [slice, setSlice] = useState(subscriber.networkSliceName);
  const [group, setGroup] = useState(subscriber.deviceGroupName);
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const slicesQ = useQuery<NetworkSlice[], Error>({ queryKey: [queryKeys.networkSlices, token], queryFn: () => getNetworkSlices(token), enabled: !!token });
  const groupsQ = useQuery<string[], Error>({ queryKey: [queryKeys.deviceGroupNames, token], queryFn: () => apiGetAllDeviceGroupNames(token), enabled: !!token });
  // only the slices of this SIM's PLMN: its IMSI starts with it
  const slices = (slicesQ.data ?? []).filter((s) => s["slice-name"] && subscriber.rawImsi.startsWith(plmnOf(s).replace("-", "")));
  const chosen = slices.find((s) => s["slice-name"] === slice);
  const groups = (chosen?.["site-device-group"] ?? []).filter((g) => (groupsQ.data ?? []).includes(g));
  const changed = !!group && group !== subscriber.deviceGroupName;
  // the old and the new group's DNN, UE pool and bitrate limits, read once another group is picked
  const detailsQ = useQuery<DeviceGroup[], Error>({ queryKey: [queryKeys.deviceGroups, "all", token], queryFn: () => getDeviceGroups(token), enabled: !!token && changed });
  const from = (detailsQ.data ?? []).find((g) => g["group-name"] === subscriber.deviceGroupName)?.["ip-domain-expanded"];
  const to = (detailsQ.data ?? []).find((g) => g["group-name"] === group)?.["ip-domain-expanded"];
  const oldDnn = subscriber.dnn || from?.dnn || "";
  const dnnChanges = !!to && !!oldDnn && to.dnn !== oldDnn;
  const submit = async () => {
    setBusy(true);
    setApiError(null);
    try {
      await editSubscriber({ imsi: subscriber.rawImsi, previousDeviceGroup: subscriber.deviceGroupName, newDeviceGroupName: group, token });
      onDone?.(`SIM ${subscriber.rawImsi} moved to ${group}${to?.dnn ? `: its next session uses DNN ${to.dnn}` : ""}.`);
      closeFn();
      setTimeout(async () => { // Wait 100 ms before invalidating due to a race condition
        await queryClient.invalidateQueries({ queryKey: [queryKeys.deviceGroups] });
        await queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
        await queryClient.invalidateQueries({ queryKey: [queryKeys.networkSlice] });
      }, 100);
    } catch (error) {
      if (is401UnauthorizedError(error)) auth.logout();
      else setApiError(apiErrorText(error));
      // a move that failed half-way may still have changed a group (the error says where the SIM is): read them again
      void queryClient.invalidateQueries({ queryKey: [queryKeys.deviceGroups] });
      void queryClient.invalidateQueries({ queryKey: [queryKeys.subscribers] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Move SIM ${subscriber.rawImsi}`}
      close={closeFn}
      buttonRow={
        <>
          <Button appearance="positive" onClick={submit} disabled={!changed || busy} loading={busy}>
            Move SIM
          </Button>
          <Button onClick={closeFn}>Cancel</Button>
        </>
      }
    >
      {apiError && <ErrorNotification error={apiError} />}
      {slicesQ.isError && <ErrorNotification error="Could not read the network slices from the NMS backend." />}
      <div className="t-subform">
        <section className="t-subform__sec">
          <div className="t-subform__head">
            <b>Device group</b>
            <span>
              Now in {subscriber.deviceGroupName || "no device group"}. Its keys stay as they are: to change them, delete the SIM and add it again.
            </span>
          </div>
          <div className="t-subform__row">
            <Field label="Network slice">
              <select className="t-input" value={slice} onChange={(e) => {
                setSlice(e.target.value);
                const next = (slices.find((s) => s["slice-name"] === e.target.value)?.["site-device-group"] ?? []).filter((g) => (groupsQ.data ?? []).includes(g));
                setGroup(next.length === 1 ? next[0] : "");
              }}>
                <option value="" disabled>{slices.length ? "Choose a slice" : "No slice for this PLMN"}</option>
                {slices.map((s) => <option key={s["slice-name"]} value={s["slice-name"]}>{s["slice-name"]}</option>)}
              </select>
            </Field>
            <Field label="Device group">
              <select className="t-input" value={group} onChange={(e) => setGroup(e.target.value)}>
                <option value="" disabled>{chosen ? "Choose a device group" : "Choose a slice first"}</option>
                {groups.map((g) => <option key={g} value={g}>{g}{g === subscriber.deviceGroupName ? " (now)" : ""}</option>)}
              </select>
            </Field>
          </div>
        </section>
        {changed && (
          <section className="t-subform__sec">
            <div className="t-subform__head">
              <b>What changes</b>
              <span>The SIM&apos;s next session follows {group}. A session open now may keep the old settings until the UE reconnects.</span>
            </div>
            {detailsQ.isPending ? (
              <span className="t-muted" style={{ fontSize: 14.5 }}>Reading {group} from the NMS backend…</span>
            ) : !to ? (
              <span className="t-muted" style={{ fontSize: 14.5 }}>Could not read {group} from the NMS backend: check its DNN and UE pool before you move the SIM.</span>
            ) : (
              <>
                <Kv
                  rows={[
                    ["DNN", <FromTo key="d" a={oldDnn} b={to.dnn} />],
                    ["UE pool", <FromTo key="p" a={subscriber.uePool || from?.["ue-ip-pool"] || ""} b={to["ue-ip-pool"]} note="a new address from the new pool" />],
                    ["Bitrate limit", <FromTo key="b" a={mbrOf(from)} b={mbrOf(to)} />],
                  ]}
                />
                {dnnChanges && (
                  <div className="t-banner t-banner--warn" role="note">
                    <Icon.info size={16} />
                    <span>
                      {group} serves DNN <b className="t-mono">{to.dnn}</b>, not {oldDnn}. The phone needs its APN set to {to.dnn} to keep data.
                    </span>
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}

// a device group's session bitrate limit (its DNN's MBR), "DL 1000 · UL 200 Mbit/s"
const BITRATE_UNIT: Record<string, string> = { bps: "bit/s", kbps: "kbit/s", mbps: "Mbit/s", gbps: "Gbit/s" };
function mbrOf(d?: DeviceGroup["ip-domain-expanded"]): string {
  const q = d?.["ue-dnn-qos"];
  if (!q) return "";
  const unit = BITRATE_UNIT[String(q["bitrate-unit"] ?? "").toLowerCase()] ?? q["bitrate-unit"] ?? "";
  return `DL ${q["dnn-mbr-downlink"]} · UL ${q["dnn-mbr-uplink"]} ${unit}`.trim();
}

// a setting before and after the move; the same value reads "unchanged"
function FromTo({ a, b, note }: { a: string; b: string; note?: string }) {
  if (a === b) return <span><span className="t-mono">{b || "—"}</span> <span className="t-faint">unchanged</span></span>;
  return (
    <span>
      <span className="t-mono">{a || "—"}</span> → <b className="t-mono">{b || "—"}</b>
      {note && <span className="t-faint"> · {note}</span>}
    </span>
  );
}

// the MCC and MNC of a SIM's PLMN as the core lists it ("00101"); without it, a 15-digit IMSI is read with a 2-digit MNC
const mccMnc = (plmn: string, imsi: string): [string, string] => (/^\d{5,6}$/.test(plmn) ? [plmn.slice(0, 3), plmn.slice(3)] : [imsi.slice(0, 3), imsi.slice(3, imsi.length - 10)]);

// the pySim line that writes this SIM, shown whole (it wraps) with one Copy
function PySimCommand({ keys, plmn }: { keys: SubscriberAuthData; plmn: string }) {
  const [copied, setCopied] = useState(false);
  const imsi = keys.rawImsi;
  const [mcc, mnc] = mccMnc(plmn, imsi);
  const cmd = `pySim-prog.py --mcc ${mcc} --mnc ${mnc} --ki ${keys.key} --opc ${keys.opc} --imsi ${imsi} --num 0`;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <pre className="t-pysim">{cmd}</pre>
      <div>
        <button
          type="button"
          className="t-btn t-btn--sm"
          onClick={() => {
            setCopied(copyText(cmd));
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy the command"}
        </button>
      </div>
    </div>
  );
}

const HIDDEN = "•••••••• •••••••• •••••••• ••••••••";

// One SIM: where it belongs, whether it is on the RAN now, and its keys. The keys are read from the core only when the
// operator asks (Show keys), are never kept in the page's cache, and go again with Hide keys or when the window closes.
export function ViewSubscriberModal({
  subscriber,
  attached,
  ranToken = false,
  closeFn,
}: {
  subscriber: SubscriberRow;
  attached: string | null | undefined;
  /** the TOSSI RAN backend refuses this browser's access token (401): it is up, the token is missing */
  ranToken?: boolean;
  closeFn: () => void;
}) {
  const auth = useAuth();
  const token = auth.user?.authToken ?? "";
  const isAdmin = auth.user?.role === 1;
  const [reveal, setReveal] = useState(false);
  // each Show keys reads them afresh under a new key: Hide keys leaves the query that held them with no reader, and the
  // cache drops it at once (gcTime 0)
  const [round, setRound] = useState(0);
  const hide = () => {
    setReveal(false);
    setRound((n) => n + 1);
  };
  const keysQ = useQuery<SubscriberAuthData, Error>({
    queryKey: [queryKeys.subscribers, "keys", subscriber.rawImsi, token, round],
    queryFn: () => getSubscriberKeys(subscriber.rawImsi, token),
    enabled: reveal && !!token && isAdmin,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const imsi = subscriber.rawImsi;
  const keys = reveal && isAdmin ? keysQ.data : undefined;
  return (
    <Modal
      title={`SIM ${imsi}`}
      close={closeFn}
      buttonRow={
        <>
        <Button onClick={closeFn}>Close</Button>
        </>
      }>
      <Form>
        <fieldset><legend>Identity</legend>
          <ViewSubscriberRow fieldName="IMSI" fieldValue={imsi} />
          <Kv rows={[["PLMN", <span key="p" className="t-mono">{mccMnc(subscriber.plmn, imsi).join("-")}</span>]]} />
        </fieldset>
        <fieldset><legend>Network</legend>
          <Kv
            rows={[
              ["Device group", subscriber.deviceGroupName || <span key="g" className="t-faint">None: this SIM gets no session</span>],
              ["Network slice", subscriber.networkSliceName || <span key="s" className="t-faint">None</span>],
              ["DNN", subscriber.dnn ? <span key="d" className="t-mono">{subscriber.dnn}</span> : <span key="d" className="t-faint">—</span>],
              ["UE pool", subscriber.uePool ? <span key="u" className="t-mono">{subscriber.uePool}</span> : <span key="u" className="t-faint">—</span>],
              [
                "On TOSSI RAN now",
                attached === undefined ? (
                  <span key="r" className="t-faint">
                    {ranToken ? "Not measured: the TOSSI RAN backend needs this browser's access token (RAN overview asks for it)" : "Not measured: the TOSSI RAN backend does not answer"}
                  </span>
                ) : attached ? (
                  <span key="r" className="t-mono">{attached}</span>
                ) : (
                  <span key="r" className="t-faint">Not attached (UEs on other gNBs do not show here)</span>
                ),
              ],
            ]}
          />
        </fieldset>
        <fieldset><legend>Authentication</legend>
          {!reveal ? (
            <>
              <ViewSubscriberRowHidden name="Ki" />
              <ViewSubscriberRowHidden name="OPc" />
              <ViewSubscriberRowHidden name="SQN" />
              <p className="t-muted" style={{ fontSize: 14.5, margin: "10px 0" }}>
                Ki and OPc are this SIM&apos;s secrets: anyone who has them can clone it. Show them only to program a SIM, and keep them out of tickets and chats.
              </p>
              <button
                type="button"
                className="t-btn t-btn--sm"
                onClick={() => setReveal(true)}
                disabled={!isAdmin}
                title={isAdmin ? undefined : "Only an admin can show a SIM's keys"}
              >
                Show keys
              </button>
              {!isAdmin && (
                <span className="t-faint" style={{ fontSize: 14.5, marginLeft: 10 }}>
                  Only an admin can show a SIM&apos;s keys.
                </span>
              )}
            </>
          ) : keysQ.isPending ? (
            <p className="t-muted" style={{ fontSize: 14.5 }}>Reading the keys from the core…</p>
          ) : keysQ.isError || !keys ? (
            <>
              <ErrorNotification error="Could not read this SIM's keys from the NMS backend." />
              <button type="button" className="t-btn t-btn--sm" onClick={() => void keysQ.refetch()}>
                Try again
              </button>
            </>
          ) : (
            <>
              <ViewSubscriberRow fieldName="Ki" fieldValue={keys.key} />
              <ViewSubscriberRow fieldName="OPc" fieldValue={keys.opc} />
              <ViewSubscriberRow fieldName="SQN" fieldValue={keys.sequenceNumber} />
              <button type="button" className="t-btn t-btn--sm" style={{ marginTop: 10 }} onClick={hide}>
                Hide keys
              </button>
            </>
          )}
        </fieldset>
        {keys && (
          <fieldset><legend>pySim command</legend>
            <PySimCommand keys={keys} plmn={subscriber.plmn} />
          </fieldset>
        )}
      </Form>
    </Modal>
  )
};

// a secret's row while it is hidden: its name and dots, nothing to copy
function ViewSubscriberRowHidden({ name }: { name: string }) {
  return (
    <div className="t-kvrow">
      <span className="t-kvrow__label">{name}</span>
      <span className="t-kvrow__value t-mono t-faint" aria-label={`${name} hidden`}>{HIDDEN}</span>
      <span />
    </div>
  );
}
