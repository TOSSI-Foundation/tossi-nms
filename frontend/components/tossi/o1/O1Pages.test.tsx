// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Renders each TOSSI O1 page once, on the server, with the query data in the shapes the O1 agent answers (typed with the page's own types,
// so a shape that drifts fails the type check), and reads the words off the page. It proves the pages draw from real data without an
// error; it is not a browser: nothing here is clicked, styled or polled.
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { Hop, Job, O1Config, Ran, Status } from "@/utils/o1/model";

const auth = { role: 1 };
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/smo/o1/setup" }));
jest.mock("@/utils/auth", () => ({ useAuth: () => ({ user: auth }) }));

import { O1Overview } from "./O1Overview";
import { O1Setup } from "./O1Setup";

const CONFIG: O1Config = {
  images: { adapter: "docker.io/tossifoundation/ocudu-o1-adapter:0.1.0-62906ab", netconf: "docker.io/tossifoundation/ocudu-netconf:0.1.0-c3e17d3" },
  namespace: "tossi-o1",
  pm_example: "http://192.168.1.50:8080/pm",
  pm_help: "The address an rApp listens on for the RAN's performance data.",
  needs: ["the RAN's gNB with remote_control enabled"],
};
const SEVEN: Ran = { name: "ran-seven", node_ip: "192.168.1.117", ws_host: "192.168.1.117", ws_port: 8001, pm_target: "http://192.168.1.50:8080/pm", netconf_node_port: 30830, phase: "healthy" };
const LAB: Ran = { name: "ran-lab", node_ip: "192.168.1.150", ws_host: "192.168.1.150", ws_port: 8001, pm_target: "", netconf_node_port: 30831, phase: "failing" };
const hop = (id: Hop["id"], state: Hop["state"], over: Partial<Hop> = {}): Hop => ({ id, title: { ran: "RAN (gNB)", pod: "O1 pod on the RAN", adapter: "O1 adapter", mount: "Registration in SDNC", cm: "Configuration (CM)", fm: "Faults and registration (FM, VES)", pm: "Performance data (PM)" }[id], state, found: `${id} found`, expected: `${id} expected`, evidence: "", note: "", cause: "", fix: "", who: "", ...over });
const GOOD = (["ran", "pod", "adapter", "mount", "cm", "fm", "pm"] as const).map((id) => hop(id, "ok"));
const BROKEN: Hop[] = [
  hop("ran", "problem", { found: "192.168.1.150:8001: connection refused", cause: "Nothing answers on the gNB's remote-control port.", fix: "Start the gNB with remote_control enabled (port 8001).", who: "ran" }),
  hop("pod", "ok"), hop("adapter", "warn"), hop("mount", "ok"), hop("cm", "skipped"), hop("fm", "ok"), hop("pm", "skipped"),
];
const status = (ran: Ran, over: Partial<Status>): Status => ({ ran, phase: "healthy", since: Date.now() / 1000 - 7200, reason: "", fix: "", healthy_once: true, attempts: [], hops: GOOD, hops_at: Date.now() / 1000 - 20, first_problem: null, events: [{ t: 1000, kind: "info", text: "deploy started by admin" }], job: null, images: CONFIG.images, ...over });
const JOB: Job = { id: "20261121101500-ab12cd", action: "deploy", ran: "ran-lab", user: "admin", state: "failed", rc: 1, started: 1000, ended: 1009, steps: [{ label: "Check", state: "done" }, { label: "Verify: every check along the data path", state: "failed" }], log: "== Check\nattempt 1: RAN (gNB): connection refused\n", offset: 60 };

function page(el: ReactElement, rans: Ran[] = [SEVEN, LAB]): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["o1", "config"], CONFIG);
  qc.setQueryData(["o1", "rans"], rans);
  qc.setQueryData(["o1", "status", "ran-seven"], status(SEVEN, {}));
  qc.setQueryData(["o1", "status", "ran-lab"], status(LAB, { phase: "failing", since: null, reason: "RAN (gNB): connection refused", fix: "Start the gNB with remote_control enabled (port 8001).", hops: BROKEN, first_problem: "ran", healthy_once: false }));
  qc.setQueryData(["o1", "jobs"], [JOB]);
  qc.setQueryData(["o1", "job", JOB.id], JOB);
  return renderToString(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/\s+/g, " ");

describe("Overview", () => {
  it("keeps the problem card while a failed agent is asked again", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.getQueryCache().build(qc, { queryKey: ["o1", "rans"] }).setState({ status: "pending", error: null, fetchStatus: "fetching", errorUpdatedAt: 2 });
    const t = text(renderToString(<QueryClientProvider client={qc}><O1Overview /></QueryClientProvider>));
    expect(t).toContain("TOSSI O1 not answering");
  });

  it("shows the RAN that works: connected, every link, and the images", () => {
    const t = text(page(<O1Overview />));
    expect(t).toContain("The RANs connected to the SMO over O1");
    expect(t).toContain("Connected, every check passes");
    expect(t).toContain("7 of 7");
    for (const l of ["gNB", "Pod", "Adapter", "SDNC", "CM", "FM", "PM"]) expect(t).toContain(l);
    expect(t).not.toContain("fix this first");
    expect(t).toContain("ocudu-netconf:0.1.0-c3e17d3");
    expect(t).toContain("192.168.1.117");
  });

  it("says the first broken link, what was found against what was expected, the cause, the fix and who does it", () => {
    const html = page(<O1Overview />, [LAB, SEVEN]);
    const t = text(html);
    expect(t).toContain("Not connected: the first deploy failed");
    expect(t).toContain("gNB Fix this first");
    expect(t).toContain("192.168.1.150:8001: connection refused");
    expect(t).toContain("Nothing answers on the gNB's remote-control port.");
    expect(t).toContain("Start the gNB with remote_control enabled (port 8001).");
    expect(t).toContain("The RAN's operator fixes this");
    expect(t).toContain("Not looked at: an earlier link is broken");
    expect(t).toContain("None: PM is off");
  });

  it("offers to add a RAN when there is none", () => {
    const t = text(page(<O1Overview />, []));
    expect(t).toContain("No RAN is connected to the SMO over O1");
    expect(t).toContain("Add a RAN on the Setup page");
  });
});

describe("Setup", () => {
  it("has the steps, the actions, and the job with its steps and log", () => {
    const t = text(page(<O1Setup />));
    for (const s of ["Step 1: ran-seven", "Step 2: Is it ready?", "Step 3: Deploy and verify", "Step 4: Performance data (PM)", "Job", "Deploy", "Verify (deep)", "Stop", "Remove the RAN", "Add a RAN…"]) expect(t).toContain(s);
    expect(t).toContain("Failed");
    expect(t).toContain("attempt 1: RAN (gNB): connection refused");
  });

  it("never shows a kubeconfig of a RAN that exists: it only says one is set, and the form has no field for it", () => {
    const html = page(<O1Setup />);
    const t = text(html);
    expect(t).toContain("Set");
    expect(t).toContain("It cannot be read back");
    expect(html).not.toContain("<textarea");
    expect(t).not.toContain("apiVersion");
  });

  it("asks for the kubeconfig only to add a RAN, and says it is sent once and never shown again", () => {
    // the page opens on a RAN: with none, the form is the add form
    const t = text(page(<O1Setup />, []));
    expect(t).toContain("Step 1: Add a RAN");
    expect(t).toContain("It is sent once and never shown again");
    expect(page(<O1Setup />, [])).toContain("<textarea");
    expect(t).toContain("Add the RAN");
  });

  it("is for admins: a person who is not one cannot start anything", () => {
    auth.role = 0;
    try {
      const html = page(<O1Setup />);
      expect(text(html)).toContain("Only admins can change what is connected over O1.");
      // every action button is disabled
      for (const label of ["Remove the RAN", "Verify (deep)", "Stop"]) {
        const m = new RegExp(`<button[^>]*disabled[^>]*>(?:(?!</button>).)*${label.replace(/[()]/g, "\\$&")}`).exec(html);
        expect(m).not.toBeNull();
      }
    } finally {
      auth.role = 1;
    }
  });
});
