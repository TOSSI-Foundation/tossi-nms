// Renders each TOSSI NRT RIC page once, on the server, with the query data in the shapes the RIC agent answers (typed with the page's own
// types, so a shape that drifts fails the type check), and reads the words off the page. It proves the pages draw from real data without an
// error; it is not a browser: nothing here is clicked, styled or polled.
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { Flavours, Job, Registrations, ServerLook, Servers, Status, Targets } from "@/utils/ric/model";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/deploy" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: { role: 1 } }) }));

import { RicComponents } from "./RicComponents";
import { RicDeploy } from "./RicDeploy";
import { RicOverview } from "./RicOverview";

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
    look({ name: "ran-seven", host: false, address: "192.168.1.117", kind: "has-ran", fits: false, summary: "This server runs the RAN (the RAN deploy agent is installed). The RIC and the SMO are never installed on a RAN server.", blocks: ["No RAN on this server: needs none; found: the RAN deploy agent."] }),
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
  id: "20261120102417-026dd7", action: "deploy", flavour: "m-release", target: "host", user: "claude", state: "ok", rc: 0, started: 1000, ended: 1281,
  steps: [{ label: "Check host", state: "done" }, { label: "Install the RIC (attempt 1 of 2)", state: "done" }], log: "== Check host\n  ok  Kubernetes\nThe RIC is up\n", offset: 40,
};

function page(el: ReactElement, data: { status?: Status; targets?: Targets; servers?: Servers | null; jobs?: Job[]; reg?: Registrations } = {}): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["ric", "flavours"], FLAVOURS);
  qc.setQueryData(["ric", "targets"], data.targets ?? { targets: ["host", "ran-seven", "edge-bare"], selected: "host" });
  if (data.servers !== null) qc.setQueryData(["ric", "servers"], data.servers ?? SERVERS);   // null: still being looked at
  qc.setQueryData(["ric", "status", "host"], data.status ?? STATUS);
  qc.setQueryData(["ric", "status", "ran-seven"], { ...STATUS, target: "ran-seven", phase: "idle", deployed: false, namespaces: [], components: [], registration: null });
  qc.setQueryData(["ric", "jobs"], data.jobs ?? [JOB]);
  if (data.jobs?.length !== 0) qc.setQueryData(["ric", "job", JOB.id], JOB);
  qc.setQueryData(["ric", "registration"], data.reg ?? { rics: [REG] });
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("Deploy", () => {
  it("has the four steps, a card per server, and says what is recommended and what is never", () => {
    const t = text(page(<RicDeploy />));
    for (const s of ["1 · Where to install it", "2 · What it installs", "3 · Is the server ready?", "4 · Deploy", "Job"]) expect(t).toContain(s);
    expect(t).toContain("this server");
    expect(t).toContain("Shared cluster · allowed, checked");
    expect(t).toContain("Recommended · a dedicated server, the agent installs Kubernetes");
    expect(t).toContain("RAN server · never");
    expect(t).toContain("The RAN never shares a server with the RIC or the SMO.");
  });
  it("shows what the RIC adds to a shared cluster before anything is deployed", () => {
    const t = text(page(<RicDeploy />));
    expect(t).toContain("This cluster already runs 82 other pods (onap, smo). The RIC would share it.");
    expect(t).toContain("Adds: namespaces ricplt, ricinfra, ricxapp (14 pods)");
  });
  it("offers Deploy, Reinstall and Stop, and the job with its log, once the RIC is running", () => {
    const html = page(<RicDeploy />);
    const t = text(html);
    expect(t).toContain("Running: every component is up and the RIC answers through Kong.");
    for (const b of ["Deploy", "Reinstall", "Stop the RIC"]) expect(t).toContain(b);
    expect(t).toContain("A RIC is already here: to install it again, use Reinstall");
    expect(t).toContain("What the SMO reads");
    expect(t).toContain("nearrt-ric-m");
    expect(t).toContain("http://service-ricplt-a1mediator-http.ricplt:10000");
    expect(t).toContain("A1 Mediator: health");
    expect(t).toContain("The RIC is up");
    expect(t).toContain("Done");
  });
  it("says why Deploy is off on a RAN server, and shows the rule in a banner", () => {
    const html = page(<RicDeploy />, { targets: { targets: ["host", "ran-seven"], selected: "ran-seven" }, status: { ...STATUS, phase: "idle", deployed: false, registration: null } });
    const t = text(html);
    expect(t).toContain("This server runs the RAN: choose another one.");
    expect(t).toContain("Choose another server.");
    // the Deploy button itself: disabled, with the reason as its title
    const button = html.match(/<button[^>]*title="The RAN never shares a server with the RIC or the SMO\. This server runs the RAN: choose another one\."[^>]*>/);
    expect(button).not.toBeNull();
    expect(button?.[0]).toContain('disabled=""');
    expect(button?.[0]).toContain("t-btn--primary");
    // and the RAN server's card cannot be chosen: of the server cards, exactly one is marked never, and it is really disabled
    const cards = html.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
    expect(cards).toHaveLength(3);
    const never = cards.filter((c) => c.includes('aria-disabled="true"'));
    expect(never).toHaveLength(1);
    expect(never[0]).toContain('disabled=""');
    expect(never[0]).toContain('title="The RAN never shares a server with the RIC or the SMO."');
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
    expect(t).toContain("Deploy the Near-RT RIC in four steps. TABS-HERE");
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
    expect(t).toContain("Running");
    expect(t).toContain("What the SMO reads");
    expect(t).toContain("http://192.168.1.114:32180/appmgr/ric/v1/health/ready");
    expect(t).toContain("Components");
  });
  it("points to the Deploy tab when nothing is deployed", () => {
    const html = page(<RicOverview />, { status: { ...STATUS, phase: "idle", deployed: false, namespaces: [], components: [], registration: null } });
    expect(text(html)).toContain("No RIC deployed by this agent here");
    expect(html).toContain('href="/deploy?view=ric"');
  });
  it("lists every component and its pods by namespace", () => {
    const t = text(page(<RicComponents />));
    expect(t).toContain("2 of 2 components up");
    expect(t).toContain("deployment-ricplt-appmgr");
    expect(t).toContain("ricplt");
    expect(t).toContain("2 of 2 up");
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
    expect(t).toContain("deployment-ricplt-appmgr");
    expect(t).not.toContain("No RIC deployed by this agent here");
    for (const b of ["Reinstall", "Keep it as it is", "Stop the RIC"]) expect(t).not.toContain(b);
  });
  it("still says nothing runs when nothing runs", () => {
    const t = text(page(<RicComponents />, { status: { ...HAND_MADE, foreign: false, namespaces: [], components: [] } }));
    expect(t).toContain("No RIC components");
    expect(t).not.toContain("did not install");
  });
});
