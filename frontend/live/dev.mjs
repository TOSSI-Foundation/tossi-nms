// The NMS UI on live backends, no sample data: port 3005 of every interface (0.0.0.0), with hot reload.
//   TOSSI_NMS_URL          the NMS backend (webconsole): sign-in, TossiCore, agents   default http://127.0.0.1:5000
//   TOSSI_RAN_AGENT_URL    the TOSSI RAN deploy agent (tossi-ran-helm/agent)           default http://127.0.0.1:8096
//   TOSSI_RAN_DEPLOY_TOKEN its bearer token                                            default ~/.local/state/tossi-ran-agent/token
//   TOSSI_RAN_AGENTS_URL   the RAN layer agents (../ran-agents, started here)         default http://127.0.0.1:8100
//   TOSSI_RAN_AGENTS_TOKEN its bearer token                                            default ~/.local/state/tossi-ran-agents/token
// The RAN pages' /api/... is answered behind a gate on 127.0.0.1:4011 that passes only requests with a valid NMS
// session: the Deploy tab's /api/deploy/... goes to the deploy agent (Helm charts and TOSSI RAN images, its LLM chat),
// the RAN agents' /api/agents... to the layer agents, the rest to ran-backend.mjs (live from the deployed gNBs' remote control).
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ranApi } from "./ran-backend.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NMS = (process.env.TOSSI_NMS_URL || "http://127.0.0.1:5000").replace(/\/+$/, "");
const GATE = 4011;
const AGENT = (process.env.TOSSI_RAN_AGENT_URL || "http://127.0.0.1:8096").replace(/\/+$/, "");
const tokenFile = join(homedir(), ".local/state/tossi-ran-agent/token");
const AGENT_TOKEN = process.env.TOSSI_RAN_DEPLOY_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
const LAYERS = (process.env.TOSSI_RAN_AGENTS_URL || "http://127.0.0.1:8100").replace(/\/+$/, "");
const layersTokenFile = join(homedir(), ".local/state/tossi-ran-agents/token");
// read per request: the layer agents make their token on first start, maybe after this gate
const layersToken = () => process.env.TOSSI_RAN_AGENTS_TOKEN || (existsSync(layersTokenFile) ? readFileSync(layersTokenFile, "utf8").trim() : "");
// a service's answer, as [status, body]; its token added here, never the browser's cookie
const proxy = (base, token, name) => async (method, path, query, body) => {
  const tok = token();
  const r = await fetch(`${base}${path}${query.size ? `?${query}` : ""}`, {
    method,
    headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body),
  }).catch((e) => ({ ok: false, status: 503, json: async () => ({ detail: `the ${name} is not answering at ${base}: ${e.cause?.code ?? e.message}` }) }));
  return [r.status, await r.json().catch(() => ({ detail: `the ${name} sent no JSON` }))];
};
const deployApi = proxy(AGENT, () => AGENT_TOKEN, "TOSSI RAN deploy agent");
const layersApi = proxy(LAYERS, layersToken, "RAN layer agents service");
const nmsSession = (req) => /(?:^|;\s*)user_token=([^;]+)/.exec(req.headers.cookie || "")?.[1];

http
  .createServer(async (req, res) => {
    const answer = (code, detail) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail }));
    };
    try {
      const t = nmsSession(req);
      // any signed-in NMS user may read /config/v1: a cheap check that the session is real
      const ok = t && (await fetch(`${NMS}/config/v1/network-slice`, { headers: { Authorization: `Bearer ${decodeURIComponent(t)}` } })).ok;
      if (!ok) return answer(401, "sign in to the NMS first");
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      } catch {
        /* not JSON: no body */
      }
      const url = new URL(req.url, "http://gate");
      const p = url.pathname;
      const api = p.startsWith("/api/deploy/") || p === "/api/deploy" ? deployApi : /^\/api\/agents($|[-/])/.test(p) ? layersApi : ranApi;
      const [code, out] = await api(req.method, url.pathname, url.searchParams, body);
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(out));
    } catch (e) {
      answer(500, `RAN deploy: ${e.message}`);
    }
  })
  .listen(GATE, "127.0.0.1");

const env = { ...process.env, TOSSI_MOCK: "", TOSSI_NMS_URL: NMS, TOSSI_RAN_URL: `http://127.0.0.1:${GATE}`, TOSSI_RAN_DEPLOY_URL: `http://127.0.0.1:${GATE}` };
// the RAN layer agents run with the dashboard, unless TOSSI_RAN_AGENTS_URL points at another one
// next dev (polling) rebuilds the CSS only when app/globals.scss itself changes, not the styles/ partials it imports:
// touch it when one of them does. ponytail: 1 s mtime poll of one folder; drop it once next tracks sass imports here
const styles = join(root, "styles");
const stamp = () => Math.max(...readdirSync(styles).map((f) => statSync(join(styles, f)).mtimeMs));
let styled = stamp();
setInterval(() => {
  const s = stamp();
  if (s === styled) return;
  styled = s;
  const now = new Date();
  utimesSync(join(root, "app", "globals.scss"), now, now);
}, 1000).unref();

const agents = process.env.TOSSI_RAN_AGENTS_URL ? null : spawn(join(root, "..", "ran-agents", "run.sh"), [], { stdio: "inherit", env: process.env });
const next = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "dev", "-H", "0.0.0.0", "-p", process.env.PORT || "3005"], {
  stdio: "inherit",
  env,
  cwd: root,
  shell: process.platform === "win32",
});
const stop = () => {
  next.kill();
  agents?.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
next.on("exit", (code) => {
  agents?.kill();
  process.exit(code ?? 0);
});
