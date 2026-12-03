// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
//
// The TOSSI RAN pages' live backend (ran-backend.mjs) as a service of its own, beside the platform (tossi-deploy
// deps/ran): the NMS backend passes the RAN pages' /api/ran/... here as /api/... (TOSSI_RAN_URL) after its own sign-in
// check, with this service's token. `npm run dev:live` keeps answering them inside its own gate, as before.
//   TOSSI_RAN_LIVE_ADDR   where it listens                       127.0.0.1:8102
//   TOSSI_RAN_LIVE_TOKEN  the bearer token the NMS sends          required: without it, it does not start
// With TOSSI_RAN_TARGET_FILE and TOSSI_RAN_VIA_API (ran-backend.mjs) it follows the server picked in the RAN Deploy tab
// and reaches each gNB through that cluster's API.
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { ranApi } from "./ran-backend.mjs";
import { sendFile } from "./ran-ai.mjs";

const [host, port] = (process.env.TOSSI_RAN_LIVE_ADDR || "127.0.0.1:8102").split(/:(?=\d+$)/);
const token = Buffer.from(`Bearer ${process.env.TOSSI_RAN_LIVE_TOKEN || ""}`);
if (!process.env.TOSSI_RAN_LIVE_TOKEN) {
  console.error("TOSSI_RAN_LIVE_TOKEN is not set: the live RAN backend does not start without its token");
  process.exit(2);
}
const allowed = (h) => {
  const got = Buffer.from(h || "");
  return got.length === token.length && timingSafeEqual(got, token);
};

http
  .createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!allowed(req.headers.authorization)) return send(401, { detail: "this service's token is required" });
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      } catch {
        /* not JSON: no body */
      }
      const url = new URL(req.url, "http://ran");
      const [code, out] = await ranApi(req.method, url.pathname, url.searchParams, body);
      if (out?.$file) return await sendFile(res, out);           // a dataset download (ran-ai.mjs)
      send(code, out);
    } catch (e) {
      send(500, { detail: `the live RAN backend failed: ${e?.message ?? e}` });
    }
  })
  .listen(Number(port), host, () => console.log(`TOSSI RAN live backend on http://${host}:${port}`));
