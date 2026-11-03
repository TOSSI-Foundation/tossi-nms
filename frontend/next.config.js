/** @type {import('next').NextConfig} */
// Theme package: `npm run dev:mock` sets TOSSI_MOCK=1 — the NMS's API paths go to the mock backend (mock/server.mjs)
// with sample data. Without it, this is the NMS's own build config (a static export the NMS backend serves).
const mock = process.env.TOSSI_MOCK === "1";
const backend = process.env.MOCK_URL || "http://127.0.0.1:4010";
const toMock = (source) => ({ source, destination: `${backend}${source}` });
// TOSSI RAN pages: the RAN backend's /api/... under /api/ran/... TOSSI_RAN_URL is a running RAN backend
// (nms/run.sh serve in the OCUDU-RAN tree, e.g. http://10.0.0.5:8100); without it the mock's sample RAN answers.
const ranUrl = (process.env.TOSSI_RAN_URL || "").replace(/\/+$/, "");
const toRan = ranUrl ? { source: "/api/ran/:path*", destination: `${ranUrl}/api/:path*` } : toMock("/api/ran/:path*");

// The account menu shows which build is running: the package version and the day it was built. The top bar says
// when the NMS shows sample data (utils/sample.ts): every page in this preview build, and TOSSI RAN unless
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

module.exports = mock
  ? {
      env,
      async rewrites() {
        return {
          // POST /login (the sign-in call) and the page /login share a path: the call carries a body, the page does not
          beforeFiles: [{ ...toMock("/login"), has: [{ type: "header", key: "content-type" }] }],
          afterFiles: [
            toMock("/status"),
            toMock("/config/:path*"),
            toMock("/api/agents/:path*"),
            toMock("/api/deploy/:path*"),
            toMock("/api/subscriber"),
            toMock("/api/subscriber/:path*"),
            toRan,
          ],
        };
      },
    }
  : { env, output: "export" };
