/** @jest-environment jsdom */
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams(), usePathname: () => "/smo/deploy" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));

import { SmoDeploy } from "./SmoDeploy";
import { DeployForm, RedeployBox } from "./UnmsParts";
import { withDefaults } from "./unmsLogic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const run = jest.fn(async () => undefined);
const ACT = { gate: { off: false, why: "" }, run };

function mount(ui: JSX.Element) {
  const el = document.createElement("div");
  act(() => createRoot(el).render(ui));
  return el;
}
function type(input: Element, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const field = (el: HTMLElement, label: string) => Array.from(el.querySelectorAll("label")).find((l) => l.textContent?.startsWith(label))?.querySelector("input");
const fill = (el: HTMLElement, values: Record<string, string>) => act(() => Object.entries(values).forEach(([label, v]) => type(field(el, label)!, v)));
const button = (el: HTMLElement, text: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text)!;
const OWN = { admin: "my-admin.pw_1", provisioner: "my-prov~pw-2" };
const AIF_INSTALLED = { home: "/h", installed: true, expires: null, hours: null, containers: [] };
const aifBox = (el: HTMLElement) => el.querySelector<HTMLInputElement>("input[type=checkbox]")!;

describe("AIF in the UNMS forms", () => {
  beforeEach(() => run.mockClear());
  it("is off in a new deploy, and the request says so", async () => {
    const el = mount(<DeployForm st={withDefaults({})} act={ACT} />);
    expect(aifBox(el).checked).toBe(false);
    act(() => el.querySelectorAll("input[type=password]").forEach((i) => type(i, "long-enough")));
    await act(async () => el.querySelector<HTMLButtonElement>(".t-btn--primary")!.click());
    expect(run).toHaveBeenCalledWith("/unms/deploy", expect.objectContaining({ aif: false, replace_aif: false }));
  });
  it("asks before it replaces an AIF installed outside, once AIF is ticked", () => {
    const el = mount(<DeployForm st={withDefaults({ outside: { unms_units: [], aif: { home: "/srv/old-aif", running: 1, total: 2 } } })} act={ACT} />);
    expect(el.textContent).not.toContain("Replace it");
    act(() => aifBox(el).click());
    expect(el.textContent).toContain("Replace it (its data is backed up first)");
    expect(el.querySelector(".t-btn--primary")!.textContent).toBe("Deploy UNMS + AIF");
  });
  it("offers AIF passwords only while AIF is ticked, and says when an AIF already here keeps its own", () => {
    const el = mount(<DeployForm st={withDefaults({})} act={ACT} />);
    expect(el.textContent).not.toContain("AIF passwords");
    act(() => aifBox(el).click());
    expect(el.querySelector("details")!.open).toBe(false);
    expect(el.textContent).toContain("Leave both empty to use the ones AIF comes with.");
    act(() => aifBox(el).click());
    expect(el.textContent).not.toContain("AIF passwords");
    const kept = mount(<DeployForm st={withDefaults({ aif_info: AIF_INSTALLED })} act={ACT} />);
    act(() => aifBox(kept).click());
    expect(kept.textContent).toContain("An AIF is already on this server and keeps its passwords: leave both empty.");
  });
  it.each([[{}, undefined], [OWN, OWN]])("sends AIF passwords with a deploy only when they are filled in: %j", async (given, sent) => {
    const el = mount(<DeployForm st={withDefaults({})} act={ACT} />);
    act(() => aifBox(el).click());
    fill(el, { "UNMS admin password": "long-enough", "Confirm the admin password": "long-enough", ...("admin" in given ? { "AIF admin password": given.admin, "AIF provisioner password": given.provisioner } : {}) });
    await act(async () => button(el, "Deploy UNMS + AIF").click());
    const body = (run.mock.calls as unknown as [string, { aif_passwords?: unknown }][])[0][1];
    expect(body.aif_passwords).toEqual(sent);
    expect("aif_passwords" in body).toBe(!!sent);
  });
  it.each([
    ["one of the two", { "AIF admin password": OWN.admin }, "Fill in both AIF passwords, or leave both empty"],
    ["a character that is not allowed", { "AIF admin password": "my/admin@pw", "AIF provisioner password": OWN.provisioner }, "An AIF password has 8 to 64 characters: only letters, digits and . _ ~ -"],
    ["one that is too short", { "AIF admin password": "short", "AIF provisioner password": OWN.provisioner }, "An AIF password has 8 to 64 characters: only letters, digits and . _ ~ -"],
  ])("refuses %s, and says why", (_, values, why) => {
    const el = mount(<DeployForm st={withDefaults({})} act={ACT} />);
    act(() => aifBox(el).click());
    fill(el, { "UNMS admin password": "long-enough", "Confirm the admin password": "long-enough" });
    expect(button(el, "Deploy UNMS + AIF").disabled).toBe(false);
    fill(el, values as unknown as Record<string, string>);
    expect(el.querySelector("[role=alert]")!.textContent).toBe(why);
    expect(button(el, "Deploy UNMS + AIF").disabled).toBe(true);
  });
  it("changes AIF passwords with a redeploy, and says what that does", async () => {
    const el = mount(<RedeployBox st={withDefaults({ installed: true, aif: true, aif_info: AIF_INSTALLED })} act={ACT} onClose={() => undefined} />);
    expect(el.textContent).toContain("Leave both empty to keep the ones in use. AIF is built again, and UNMS's agents get new identities.");
    fill(el, { "UNMS admin password": "long-enough", 'Type "redeploy"': "redeploy", "AIF admin password": OWN.admin });
    expect(button(el, "Redeploy UNMS").disabled).toBe(true);
    fill(el, { "AIF provisioner password": OWN.provisioner });
    await act(async () => button(el, "Redeploy UNMS").click());
    expect(run).toHaveBeenCalledWith("/unms/redeploy", expect.objectContaining({ aif: true, aif_passwords: OWN }));
  });
  it("sends no AIF passwords once AIF is unticked", async () => {
    const el = mount(<RedeployBox st={withDefaults({ installed: true, aif: true, aif_info: AIF_INSTALLED })} act={ACT} onClose={() => undefined} />);
    fill(el, { "UNMS admin password": "long-enough", 'Type "redeploy"': "redeploy", "AIF admin password": OWN.admin });
    act(() => aifBox(el).click());
    await act(async () => button(el, "Redeploy UNMS").click());
    expect(run).toHaveBeenCalledWith("/unms/redeploy", { password: "long-enough", aif: false, owner: expect.any(String) });
  });
  it.each([true, false])("starts a redeploy from what is installed (AIF %s)", (aif) => {
    expect(aifBox(mount(<RedeployBox st={withDefaults({ installed: true, aif })} act={ACT} onClose={() => undefined} />)).checked).toBe(aif);
  });
});

describe("AIF passwords in the SMO deploy", () => {
  const sent: [string, { unms?: { aif_passwords?: unknown }; aif_passwords?: unknown }][] = [];
  function smo(deployed: boolean) {
    global.fetch = jest.fn((url: string, o: RequestInit) => {
      if (o.method === "POST") sent.push([url, JSON.parse(String(o.body))]);
      return o.method === "POST" ? Promise.resolve({ ok: true, status: 200, text: async () => '{"id":"j"}' }) : new Promise(() => undefined);
    }) as unknown as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    qc.setQueryData(["smo", "components"], { components: [{ key: "nonrtric", name: "Non-RT RIC", default: true }] });
    qc.setQueryData(["smo", "targets"], { targets: ["host"], selected: "host" });
    qc.setQueryData(["smo", "servers"], { selected: "host", servers: [{ name: "host", host: true, kind: "cluster", fits: true, recommended: false, summary: "", blocks: [] }] });
    qc.setQueryData(["smo", "status", "host"], { target: "host", deployed, phase: deployed ? "degraded" : "idle", namespaces: [], components: [], problems: [] });
    qc.setQueryData(["smo", "jobs"], []);
    qc.setQueryData(["smo", "unms", "host"], { target: "host", installed: false });
    return mount(<QueryClientProvider client={qc}><SmoDeploy /></QueryClientProvider>);
  }
  const press = (el: HTMLElement, text: string) => act(async () => Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!.click());
  it("go with a new SMO and with UNMS next to one, only when they are filled in", async () => {
    const el = smo(false);
    act(() => el.querySelector<HTMLInputElement>(".t-optbox__main input")!.click());
    expect(el.textContent).not.toContain("AIF passwords");
    act(() => el.querySelector<HTMLInputElement>(".t-optbox__fields input[type=checkbox]")!.click());
    fill(el, { "UNMS admin password": "long-enough" });
    await press(el, "Deploy SMO + UNMS");
    expect(sent[0][0]).toBe("/api/smo/deploy");
    expect(sent[0][1].unms).toEqual({ aif: true, password: "long-enough", owner: "" });
    fill(el, { "AIF admin password": OWN.admin });
    expect(el.textContent).toContain("Fill in both AIF passwords, or leave both empty");
    fill(el, { "AIF provisioner password": OWN.provisioner });
    await press(el, "Deploy SMO + UNMS");
    expect(sent[1][1].unms).toEqual({ aif: true, password: "long-enough", owner: "", aif_passwords: OWN });
    await press(smo(true), "Deploy UNMS");
    expect(sent[2]).toEqual(["/api/smo/unms/deploy", { aif: true, password: "long-enough", owner: "", smo: "", aif_passwords: OWN }]);
  });
});
