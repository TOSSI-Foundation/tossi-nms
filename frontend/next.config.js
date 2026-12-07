// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/** @type {import('next').NextConfig} */
// Theme package: `npm run dev:mock` sets TOSSI_MOCK=1 — the NMS's API paths go to the mock backend (mock/server.mjs)
// with sample data. Without it, this is the NMS's own build config (a static export the NMS backend serves).
// `npm run dev:live` (live/dev.mjs) sets TOSSI_NMS_URL instead: the same paths go to a running NMS backend (the
// webconsole), and nothing shows sample data.
const mock = process.env.TOSSI_MOCK === "1";
const nmsUrl = (process.env.TOSSI_NMS_URL || "").replace(/\/+$/, "");
const live = !mock && !!nmsUrl;
const backend = live ? nmsUrl : process.env.MOCK_URL || "http://127.0.0.1:4010";
const toMock = (source) => ({ source, destination: `${backend}${source}` });
// TOSSI RAN pages: the RAN backend's /api/... under /api/ran/... TOSSI_RAN_URL is a running RAN backend
// (nms/run.sh serve in the OCUDU-RAN tree, e.g. http://10.0.0.5:8100); without it the mock's sample RAN answers.
const ranUrl = (process.env.TOSSI_RAN_URL || "").replace(/\/+$/, "");
const toRan = ranUrl ? [{ source: "/api/ran/:path*", destination: `${ranUrl}/api/:path*` }] : live ? [] : [toMock("/api/ran/:path*")];
// TOSSI_RAN_DEPLOY_URL: the RAN Deploy tab's /api/deploy/... goes to that deploy runner (the automation dashboard
// backend, e.g. http://127.0.0.1:8000) even while the rest of TOSSI RAN answers from the mock.
const ranDeployUrl = (process.env.TOSSI_RAN_DEPLOY_URL || "").replace(/\/+$/, "");
const unmsUrl = (process.env.TOSSI_UNMS_URL || "").replace(/\/+$/, "");
const toUnms = unmsUrl ? [{ source: "/api/unms/:path*", destination: `${unmsUrl}/api/:path*` }] : [];
const toRanDeploy = ranDeployUrl ? [{ source: "/api/ran/deploy/:path*", destination: `${ranDeployUrl}/api/deploy/:path*` }] : [];

// The top bar says when the NMS shows sample data (utils/sample.ts): every page in this preview build, and TOSSI RAN unless
// TOSSI_RAN_URL names a real RAN backend. The day the recorded part was taken comes from the sample itself.
const day = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const sampleFrom = (() => {
  try {
    return day(new Date(require("./mock/fixtures/meta.json").captured_at * 1000));
  } catch {
    return "";
  }
})();
const env = {
  NEXT_PUBLIC_NMS_VERSION: require("./package.json").version,
  NEXT_PUBLIC_NMS_BUILT: day(new Date()),
  NEXT_PUBLIC_TOSSI_SAMPLE: mock ? "1" : "",
  NEXT_PUBLIC_TOSSI_RAN_SAMPLE: mock && !ranUrl ? "1" : "",
  NEXT_PUBLIC_TOSSI_SAMPLE_FROM: mock ? sampleFrom : "",
};

module.exports = mock || live
  ? {
      env,
      // the dev server proxies the rewrites below: a slow answer (the ISAC simulation service's first canopy trees for an
      // area take over a minute) must not end in its default 30 s "Internal Server Error"
      experimental: { proxyTimeout: 600_000 },
      async rewrites() {
        return {
          // POST /login (the sign-in call) and the page /login share a path: the call carries a body, the page does not
          beforeFiles: [{ ...toMock("/login"), has: [{ type: "header", key: "content-type" }] }],
          afterFiles: [
            toMock("/status"),
            toMock("/config/:path*"),
            toMock("/api/agents/:path*"),
            toMock("/api/deploy/:path*"),
            toMock("/api/cluster/:path*"),
            toMock("/api/smo/:path*"),
            toMock("/api/smo-ops/:path*"),
            toMock("/api/services/:path*"),
            toMock("/api/agent-control"),
            toMock("/api/core/:path*"),
            toMock("/api/nms/:path*"),
            toMock("/api/copilot"),
            toMock("/api/copilot/:path*"),
            toMock("/api/sensing/:path*"),
            toMock("/api/ric/:path*"),
            toMock("/api/o1/:path*"),
            toMock("/api/subscriber"),
            toMock("/api/subscriber/:path*"),
            ...toUnms,
            ...toRanDeploy,
            ...toRan,
          ],
        };
      },
    }
  : { env, output: "export" };
