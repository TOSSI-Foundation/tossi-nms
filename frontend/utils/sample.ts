// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Which data this build shows. The theme package's preview build (TOSSI_MOCK=1) answers every API from the sample
// backend (mock/server.mjs), and TOSSI RAN from a simulated network unless TOSSI_RAN_URL names a real RAN backend.
// next.config.js bakes the answers in at build time; a live build sets neither, and nothing about samples shows.
export const SAMPLE = process.env.NEXT_PUBLIC_TOSSI_SAMPLE === "1";
export const RAN_SAMPLE = process.env.NEXT_PUBLIC_TOSSI_RAN_SAMPLE === "1";
/** the day the recorded part of the sample was taken ("30 Oct 2026") */
export const SAMPLE_FROM = process.env.NEXT_PUBLIC_TOSSI_SAMPLE_FROM ?? "";

/** what each part of the NMS shows in this build, for the top bar's note */
export const SAMPLE_PARTS: { name: string; text: string }[] = SAMPLE
  ? [
      {
        name: "TOSSI Core",
        text: "Subscribers, slices (and the tracking areas on gNB inventory), accounts and Deploy answer from a sample core: Deploy shows it running on 10-10-1-111, and Deploy and Destroy change nothing. Additions and deletions persist until the sample backend restarts.",
      },
      {
        name: "TOSSI Agents",
        text: `Agents, incidents, changes, the journal, servers, the gNBs on N2 and ML training replay a recording${SAMPLE_FROM ? ` taken on ${SAMPLE_FROM}` : ""}, moved to today's times. ${
          RAN_SAMPLE
            ? "Their KPIs follow the simulated RAN, and a recorded problem the simulation no longer shows reads cleared."
            : "Their RAN KPIs, the gNBs on N2 and the UPF's sessions follow a simulated RAN inside the sample backend, not the live TOSSI RAN the RAN pages show."
        } Approvals and requests are not sent to any agent.`,
      },
      RAN_SAMPLE
        ? { name: "TOSSI RAN", text: "A simulated gNB with test UEs (rfsim), running live: its numbers move, and its controls act on the simulation only." }
        : { name: "TOSSI RAN", text: "Live, from the RAN backend this NMS was built for." },
      { name: "TOSSI SMO", text: "A sample SMO agent: its flavours and prerequisites are the docs', its clusters and pods are made up, and a deploy is a timed simulation that installs nothing." },
      { name: "Sign-in", text: "Any username and password opens an admin session." },
    ]
  : [];
