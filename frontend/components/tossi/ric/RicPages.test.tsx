// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Renders each TOSSI NRT RIC page once, on the server, with the query data in the shapes the RIC agent answers (typed with the page's own
// types, so a shape that drifts fails the type check), and reads the words off the page. It proves the pages draw from real data without an
// error; it is not a browser: nothing here is clicked, styled or polled.
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { platformView, type KPod, type PlatformView } from "@/utils/cluster/model";
import type { E2Node } from "@/utils/ric/api";
import type { Flavours, Job, Registrations, ServerLook, Servers, Status, Targets } from "@/utils/ric/model";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/deploy" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));
// a string render runs no effects: the deploy windows start as read (in a browser an effect reads them first), as SmoDeploy.test does
jest.mock("@/components/tossi/deploy/windows", () => {
  const real = jest.requireActual("@/components/tossi/deploy/windows");
  return { ...real, useDeployWindows: (page: string) => ({ ...real.useDeployWindows(page), ready: true }) };
});

const mockE2: { data: unknown; isError: boolean; error: Error | null; errorUpdatedAt: number; dataUpdatedAt: number } = { data: undefined, isError: false, error: null, errorUpdatedAt: 0, dataUpdatedAt: 1 };
const mockCluster: { view: PlatformView | undefined; error: Error | null } = { view: undefined, error: null };
jest.mock("@/utils/cluster/hooks", () => ({ usePlatform: () => mockCluster, useServices: () => ({}), useE2: () => mockE2 }));

import { RicComponents } from "./RicComponents";
import { RicDeploy } from "./RicDeploy";
import { RicE2Nodes } from "./RicE2";
import { RicOverview } from "./RicOverview";
import { StateBanner } from "./RicParts";

const PORTS = { kong_http: 32180, kong_tls: 32543, o1_netconf: 30830, e2term_sctp: 32222 };
const FLAVOURS: Flavours = {
  flavours: [{ name: "m-release", title: "Near-RT RIC, M release", desc: "The O-RAN SC Near-RT RIC platform.", includes: ["infrastructure", "dbaas", "appmgr"] }],
  needs: { cpu: 2, mem_gb: 2, pods: 20, disk_gb: 10, k8s: "1.30", helm_min: "3.0.0", helm_max: "4.0.0" },
  ref: "m-release", sha: "d9298b0865b69847c2ed0885f5077e703e5a6638", ports: PORTS, ingress_class: "ric-kong",
};
const look = (over: Partial<ServerLook>): ServerLook => ({ name: "host", host: true, kind: "shared", fits: true, recommended: false, summary: "A cluster that already runs 82 other pods.", blocks: [], ...over });
const SERVERS: Servers = {
  selected: "host",
  servers: [
    look({ facts: { kubernetes: "v1.32.13", cluster: { exists: true, nodes: 1, ready: 1, cpu: 64, mem_gb: 251, free_cpu: 62, free_mem_gb: 246, shared: true, other_pods: 82, other_namespaces: ["onap", "smo"], adds: ["namespaces ricplt, ricinfra, ricxapp (14 pods)"], leaves: "onap, smo" } } }),
    look({ name: "ran-seven", host: false, address: "192.168.1.117", kind: "has-ran", fits: true, summary: "This server runs the RAN (the RAN deploy agent is installed). The RIC and the SMO are never installed on a RAN server.", blocks: ["No RAN on this server: needs none; found: the RAN deploy agent."] }),
    look({ name: "edge-bare", host: false, address: "192.168.1.130", kind: "empty", recommended: true, summary: "No Kubernetes: the deploy can install it here." }),
  ],
};
const REG = {
  name: "nearrt-ric-m", target: "host", phase: "healthy" as const, available: true, release: "m-release", sha: FLAVOURS.sha, cluster_uid: "uid", cluster_server: "https://192.168.1.114:6443",
  a1: { in_cluster_url: "http://service-ricplt-a1mediator-http.ricplt:10000", external_url: "http://192.168.1.114:32180/a1mediator", adapter_class: "org.onap.ccsdk.oran.a1policymanagementservice.clients.A1MediatorAdapterI$Factory" }, ports: PORTS,
};
const pod = (name: string, state: "running" | "failed" = "running") => ({ name, ready: state === "running" ? "1/1" : "0/1", state, restarts: 0 });
const STATUS: Status = {
  target: "host", host: true, deployed: true, phase: "healthy", flavour: "m-release", since: Date.now() / 1000 - 600, cycle: 1, max_cycles: 2, reason: "", accepted: false, can_accept: false,
  namespaces: [{ name: "ricplt", pods: [pod("deployment-ricplt-appmgr-549d4-gnb7z"), pod("deployment-ricplt-a1mediator-f4888-zxsdp")] }],
  components: [{ name: "deployment-ricplt-appmgr", namespace: "ricplt", up: 1, total: 1, state: "running" }, { name: "deployment-ricplt-a1mediator", namespace: "ricplt", up: 1, total: 1, state: "running" }],
  problems: [], release: "m-release", sha: FLAVOURS.sha, ports: PORTS, a1_ok: true, smo_url: "http://192.168.1.114:8097", registration: REG,
};
const JOB: Job = {
  id: "20261120102417-026dd7", action: "deploy", flavour: "m-release", target: "host", user: "admin", state: "ok", rc: 0, started: 1000, ended: 1281,
  steps: [{ label: "Check host", state: "done" }, { label: "Install the RIC (attempt 1 of 2)", state: "done" }], log: "== Check host\n  ok  Kubernetes\nThe RIC is up\n", offset: 40,
};

function page(el: ReactElement, data: { status?: Status; targets?: Targets; servers?: Servers | null; jobs?: Job[]; reg?: Registrations; down?: boolean; loading?: boolean; e2?: E2Node[] } = {}): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  qc.setQueryData(["ric", "flavours"], FLAVOURS);
  if (data.down) qc.getQueryCache().build(qc, { queryKey: ["ric", "targets"] }).setState({ status: "error", error: new Error("The RIC agent cannot be reached."), fetchStatus: "idle", errorUpdatedAt: 2 });
  else qc.setQueryData(["ric", "targets"], data.targets ?? { targets: ["host", "ran-seven", "edge-bare"], selected: "host" });
  if (data.servers !== null) qc.setQueryData(["ric", "servers"], data.servers ?? SERVERS);   // null: still being looked at
  if (!data.loading) qc.setQueryData(["ric", "status", "host"], data.status ?? STATUS);
  if (data.e2) qc.setQueryData(["ric", "e2", "nodes"], { ok: true, nodes: data.e2 });
  if (!data.loading) qc.setQueryData(["ric", "status", "ran-seven"], { ...STATUS, target: "ran-seven", phase: "idle", deployed: false, namespaces: [], components: [], registration: null });
  qc.setQueryData(["ric", "jobs"], data.jobs ?? [JOB]);
  if (data.jobs?.length !== 0) qc.setQueryData(["ric", "job", JOB.id], JOB);
  qc.setQueryData(["ric", "registration"], data.reg ?? { rics: [REG] });
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("Deploy", () => {
  it("has the four steps, a card per server, and says what is recommended and what shares with the RAN", () => {
    const t = text(page(<RicDeploy />));
    for (const s of ["Step 1: Where to install it", "Step 2: What it installs", "Step 3: Is the server ready?", "Step 4: Deploy", "Job"]) expect(t).toContain(s);
    expect(t).toContain("this server");
    expect(t).toContain("Shared cluster: allowed, and checked");
    expect(t).toContain("Recommended: a dedicated server; the agent installs Kubernetes");
    expect(t).toContain("Shares with the RAN");
  });
  it("shows what the RIC adds to a shared cluster before anything is deployed", () => {
    const t = text(page(<RicDeploy />));
    expect(t).toContain("This cluster already runs 82 other pods (onap, smo). The RIC would share it.");
    expect(t).toContain("Adds: namespaces ricplt, ricinfra, ricxapp (14 pods)");
  });
  it("offers Deploy, Reinstall and Stop, and the job with its log, once the RIC is running", () => {
    const html = page(<RicDeploy />);
    const t = text(html);
    expect(t).not.toContain("every component is up");
    for (const b of ["Deploy", "Reinstall", "Stop the RIC"]) expect(t).toContain(b);
    expect(t).toContain("A RIC is already here: to install it again, use Reinstall");
    expect(t).toContain("What the SMO reads");
    expect(t).toContain("nearrt-ric-m");
    expect(t).toContain("http://service-ricplt-a1mediator-http.ricplt:10000");
    expect(t).toContain("A1 Mediator: health");
    expect(t).toContain("The RIC is up");
    expect(t).toContain("Done");
  });
  it("lets the RIC go on a RAN server, saying it shares the server (operator 2026-11-29)", () => {
    const html = page(<RicDeploy />, { targets: { targets: ["host", "ran-seven"], selected: "ran-seven" }, status: { ...STATUS, phase: "idle", deployed: false, registration: null } });
    const t = text(html);
    expect(t).toContain("This server runs the RAN.");
    expect(t).toContain("The RIC can go here too");
    expect(t).not.toContain("choose another one");
    // every server card can be chosen: none is marked never
    const cards = html.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
    expect(cards).toHaveLength(3);
    expect(cards.filter((c) => c.includes('aria-disabled="true"'))).toHaveLength(0);
  });
  it("keeps Deploy off while the servers are still being looked at, and on once they are", () => {
    const idle = { ...STATUS, phase: "idle" as const, deployed: false, namespaces: [], components: [], registration: null };
    const deploy = (html: string) => html.match(/<button[^>]*t-btn--primary[^>]*>/)?.[0] ?? "";
    const loading = deploy(page(<RicDeploy />, { servers: null, status: idle }));
    expect(loading).toContain('disabled=""');
    expect(loading).toContain('title="Looking at the servers first (step 1)"');
    expect(deploy(page(<RicDeploy />, { status: idle }))).not.toContain('disabled=""');
  });
  it("puts the page's own tabs under the heading when it is the Deploy page's tab", () => {
    const t = text(page(<RicDeploy tabs={<span>TABS-HERE</span>} />));
    // the heading (and its Start a new deploy button), then the tabs, before anything else on the page
    expect(t).toMatch(/Deploy the Near-RT RIC in four steps\. (Start a new deploy )?TABS-HERE /);
  });
  it("is an empty page, not an error, before anything is deployed", () => {
    const t = text(page(<RicDeploy />, { status: { ...STATUS, phase: "idle", deployed: false, namespaces: [], components: [], registration: null }, jobs: [] }));
    expect(t).toContain("No job yet");
    expect(t).toContain("Not checked yet.");
    expect(t).not.toContain("What the SMO reads");
  });
});

describe("Overview and Components", () => {
  it("shows the state, the registration, the links and the components", () => {
    const t = text(page(<RicOverview />));
    expect(t).toContain("Near-RT RIC");
    expect(t).toContain("The Near-RT RIC is running");
    expect(t).toContain("What the SMO reads");
    expect(t).toContain("http://192.168.1.114:32180/appmgr/ric/v1/health/ready");
    expect(t).toContain("Components");
  });
  it("points to the Deploy tab when nothing is deployed", () => {
    const html = page(<RicOverview />, { status: { ...STATUS, phase: "idle", deployed: false, namespaces: [], components: [], registration: null } });
    expect(text(html)).toContain("No RIC deployed by this agent here");
    expect(html).toContain('href="/ric/deploy"');
  });
  it("lists every component and its pods by namespace", () => {
    const t = text(page(<RicComponents />));
    expect(t).toContain("2 of 2 components up");
    expect(t).toContain("deployment-ricplt-appmgr");
    expect(t).toContain("ricplt");
    expect(t).toContain("2 of 2 pods running");
  });
  it("says what is wrong when the agent has a problem: the failed pod in words and the choices", () => {
    const st: Status = { ...STATUS, phase: "partial", can_accept: true, components: [{ name: "deployment-ricplt-submgr", namespace: "ricplt", up: 0, total: 1, state: "failed" }],
      problems: [{ name: "deployment-ricplt-submgr", why: "submgr: ImagePullBackOff", hint: "Its image does not exist in the registry. A reinstall cannot fix this.", reinstall_helps: false }] };
    const t = text(page(<RicOverview />, { status: st }));
    expect(t).toContain("Up with problems: 0 of 1 components up.");
    expect(t).toContain("A reinstall cannot fix this.");
    expect(t).toContain("Keep it as it is");
    expect(t).toContain("Reinstall");
  });
});

describe("A RIC this agent did not install", () => {
  // what the agent answers for a RIC that was deployed by hand: nothing of its own (idle), the pods that run there, and foreign: true
  const HAND_MADE: Status = {
    ...STATUS, phase: "idle", deployed: false, flavour: null, registration: null, foreign: true,
    namespaces: [{ name: "ricplt", pods: [pod("deployment-ricplt-a1mediator-f4888dfd7-xvvxr"), pod("deployment-ricplt-appmgr-549d488cb8-45tmd")] }],
    components: [{ name: "deployment-ricplt-a1mediator", namespace: "ricplt", up: 1, total: 1, state: "running" }, { name: "deployment-ricplt-appmgr", namespace: "ricplt", up: 1, total: 1, state: "running" }],
  };
  it("lists its components and pods on the Components page, with the words that it is read only and not managed", () => {
    const t = text(page(<RicComponents />, { status: HAND_MADE }));
    expect(t).toContain("A Near-RT RIC runs here that this agent did not install.");
    expect(t).toContain("never takes it over, changes it or removes it");
    expect(t).toContain("deployment-ricplt-a1mediator");
    expect(t).toContain("deployment-ricplt-appmgr-549d488cb8-45tmd");
    expect(t).not.toContain("No RIC components");
    expect(t).not.toContain("Nothing runs in the ricplt");
  });
  it("is told on the Overview too, and does not offer Reinstall, Keep or Stop for what is not its own", () => {
    const html = page(<RicOverview />, { status: HAND_MADE });
    const t = text(html);
    expect(t).toContain("A RIC is here that this agent did not install");
    expect(t).toContain("A Near-RT RIC runs here that this agent did not install.");
    // a tile shows the component's name ("App Manager"); its Kubernetes name is in its tooltip
    expect(t).toContain("App Manager");
    expect(html).toContain("deployment-ricplt-appmgr");
    expect(t).not.toContain("No RIC deployed by this agent here");
    for (const b of ["Reinstall", "Keep it as it is", "Stop the RIC"]) expect(t).not.toContain(b);
  });
  it("still says nothing runs when nothing runs", () => {
    const t = text(page(<RicComponents />, { status: { ...HAND_MADE, foreign: false, namespaces: [], components: [] } }));
    expect(t).toContain("No RIC components");
    expect(t).not.toContain("did not install");
  });
});

describe("Without the deploy agent", () => {
  const kpod = (name: string, state: KPod["state"] = "running"): KPod => ({ name, ready: "1/1", state, restarts: 0, namespace: "ricplt", status: "Running" });
  const view = platformView({ ricplt: [kpod("deployment-ricplt-e2term-alpha-5d7f8c9b6d-x2x4k"), kpod("deployment-ricplt-rtmgr-7c9f6b5d8-abcde")] });
  beforeEach(() => {
    mockCluster.view = view;
    mockCluster.error = null;
  });
  afterEach(() => {
    mockCluster.view = undefined;
  });
  it("reads the components from the cluster and says so, with the agent's cards left out", () => {
    const html = page(<RicOverview />, { down: true });
    const t = text(html);
    expect(t).toContain("Live from the cluster");
    expect(html).toContain('aria-label="Read from the cluster. The Near-RT RIC deploy agent is not answering');
    expect(html).toContain("t-src t-src--cluster");
    expect(t).toContain("The Near-RT RIC is running");
    expect(t).toContain("2 of 2");
    expect(t).not.toContain("What the SMO reads");
    expect(html).not.toContain("<select");
  });
  it("lists the namespaces present on the Components page", () => {
    const t = text(page(<RicComponents />, { down: true }));
    expect(t).toContain("deployment-ricplt-e2term-alpha");
    expect(t).toContain("2 of 2 pods running");
  });
  it("shows no state section when everything is up, and one that says what is wrong otherwise", () => {
    const banner = (st: Status) => renderToString(<QueryClientProvider client={new QueryClient()}><StateBanner status={st} /></QueryClientProvider>);
    expect(banner({ ...STATUS, phase: "healthy" })).toBe("");
    const html = banner({ ...STATUS, phase: "failing", reason: "boom" });
    expect(html).toContain("t-smo-state is-failing");
    expect(html).toContain("Failing: boom");
  });
  it("shows the agent's data, not the cluster's, when the agent answers", () => {
    const t = text(page(<RicOverview />));
    expect(t).not.toContain("Live from the cluster");
    expect(t).toContain("What the SMO reads");
  });
  it("hides the agent's banners and cards while the agent loads", () => {
    mockCluster.view = platformView({ ricplt: [kpod("deployment-ricplt-e2term-alpha-5d7f8c9b6d-x2x4k", "failed")] });
    const t = text(page(<RicOverview />, { loading: true }));
    expect(t).toContain("deployment-ricplt-e2term-alpha");
    expect(t).toContain("Read from the cluster");
    expect(t).not.toContain("Reinstall");
    expect(t).not.toContain("Not registered");
    expect(t).not.toContain("What the SMO reads");
  });
  it("shows nothing of this cluster for a remote RIC while its agent loads", () => {
    const targets = { targets: ["host", "ran-seven"], selected: "ran-seven" };
    const t = text(page(<RicComponents />, { targets, loading: true }));
    expect(t).toContain("Reading…");
    expect(t).not.toContain("deployment-ricplt-e2term-alpha");
  });
  it("shows the problem card when the agent and the cluster both fail", () => {
    mockCluster.view = undefined;
    mockCluster.error = new Error("cluster down");
    const t = text(page(<RicOverview />, { down: true }));
    expect(t).toContain("TOSSI NRT RIC not answering");
  });
});

describe("E2 nodes", () => {
  const agent = [{ name: "gnb_001_001_00019b", status: "CONNECTED", part: "CU-CP", gnb: "001-001/00019b" }, { name: "gnbd_001_001_00019b_0", status: "CONNECTED", part: "DU", gnb: "001-001/00019b" }];
  const local = [{ name: "gnb_002_002_0000aa", part: "CU-CP", gnb: "002-002/0000aa", status: "CONNECTED", connected: true }];
  afterEach(() => {
    mockE2.data = undefined;
    mockE2.isError = false;
    mockE2.errorUpdatedAt = 0;
  });
  it("lists the agent's gNBs for a remote RIC, not the local cluster's", () => {
    mockE2.data = local;
    const t = text(page(<RicE2Nodes />, { targets: { targets: ["host", "ran-seven"], selected: "ran-seven" }, e2: agent }));
    expect(t).toContain("gNB 001-001/00019b");
    expect(t).toContain("CU-CP: connected");
    expect(t).not.toContain("002-002/0000aa");
  });
  it("uses the agent's answer when the local cluster has no E2 manager or fails", () => {
    expect(text(page(<RicE2Nodes />, { e2: agent }))).toContain("gNB 001-001/00019b");
    mockE2.data = local;
    mockE2.isError = true;
    mockE2.errorUpdatedAt = 2;
    expect(text(page(<RicE2Nodes />, { e2: agent }))).toContain("gNB 001-001/00019b");
  });
  it("reads the local cluster when it answers", () => {
    mockE2.data = local;
    const t = text(page(<RicE2Nodes />, { e2: agent }));
    expect(t).toContain("gNB 002-002/0000aa");
    expect(t).not.toContain("001-001/00019b");
  });
});

// operator 2026-12-09: an agent job the page had no word for stopped the page. The RIC agent runs xApp jobs too.
describe("Deploy with an xApp job or an unknown job running", () => {
  it.each([["xapp-install", "xapp install"], ["xapp-remove", "xapp removal"], ["made-up-later", "made up later"]])("renders a running %s job", (action, words) => {
    const t = text(page(<RicDeploy />, { jobs: [{ ...JOB, action, state: "running", rc: null, ended: null }] })).toLowerCase();
    expect(t).toContain(`a ${words} job is running.`);
  });
});
