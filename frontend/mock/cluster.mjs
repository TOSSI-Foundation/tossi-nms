// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { request } from "node:https";
import { execFileSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { homedir } from "node:os";

const TABLE = "application/json;as=Table;v=v1;g=meta.k8s.io";
const READABLE = [
  /^\/api\/v1\/(namespaces|nodes|events)$/,
  /^\/api\/v1\/namespaces\/[a-z0-9-]{1,63}\/(pods|services|events)$/,
  /^\/apis\/apps\/v1\/namespaces\/tossi-unms\/deployments$/,
];
const SERVICES = {
  "nonrtric/policymanagementservice:8081": [
    "/a1-policy/v2/rics", "/a1-policy/v2/policy-types", "/a1-policy/v2/policies",
    "/a1-policy-management/v1/rics", "/a1-policy-management/v1/policy-types", "/a1-policy-management/v1/policies",
  ],
  "nonrtric/rappmanager:8080": ["/rapps"],
  "nonrtric/informationservice:9082": ["/data-producer/v1/info-types"],
  "ricplt/service-ricplt-e2mgr-http:3800": ["/v1/nodeb/states"],
  "ricplt/service-ricplt-appmgr-http:8080": ["/ric/v1/xapps"],
  "ricplt/service-ricplt-alarmmanager-http:8080": ["/ric/v1/alarms/active"],
  "ricplt/r4-infrastructure-prometheus-server:80": ["/api/v1/query", "/api/v1/query_range"],
};
const PROMETHEUS = "/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/api/v1/";
const CPU = 'sum by (namespace) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))';
const POD_MEM = 'sum by (namespace,pod) (container_memory_working_set_bytes{container!=""})';
const POD_CPU = 'sum by (namespace,pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))';
const INSTANT = new Set([
  CPU,
  'sum by (namespace) (container_memory_working_set_bytes{container!=""})',
  `topk(5, ${POD_MEM})`,
  `${POD_CPU} and on (namespace,pod) topk(5, ${POD_MEM})`,
]);
const PROXIED = new Set(
  Object.entries(SERVICES).flatMap(([svc, paths]) => {
    const [ns, name] = svc.split("/");
    return paths.map((p) => `/api/v1/namespaces/${ns}/services/${name}/proxy${p}`);
  }),
);
const TABLE_ONLY = /^\/(api|apis\/apps)\/v1\/namespaces\/[a-z0-9-]{1,63}\/(pods|services|deployments)$/;
const queryOf = (path, params) => {
  const kind = path.slice(PROMETHEUS.length);
  if (!path.startsWith(PROMETHEUS)) return params;
  const query = params.get("query");
  const out = new URLSearchParams({ query: query ?? "" });
  if (kind === "query") return INSTANT.has(query) ? out : null;
  if (kind !== "query_range" || query !== CPU) return null;
  const n = ["start", "end", "step"].map((k) => {
    const v = params.get(k) ?? "";
    out.set(k, v);
    return v.trim() === "" ? NaN : Number(v);
  });
  const span = n[1] - n[0];
  return span >= 0 && span <= 3600 && n[2] >= 60 ? out : null;
};
const NONE = "the NMS has no access to the cluster: run it in the cluster, or where kubectl works for its user";
const found = { at: 0, conn: null, error: "" };
const send = (res, code, error) => {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error }));
};

const fromEnv = (base) => {
  const tokenFile = process.env.TOSSI_KUBE_TOKEN_FILE;
  const caFile = process.env.TOSSI_KUBE_CA_FILE;
  return {
    base,
    headers: tokenFile ? { Authorization: `Bearer ${readFileSync(tokenFile, "utf8").trim()}` } : {},
    tls: { ca: caFile ? readFileSync(caFile) : undefined },
  };
};

const readable = (p) => {
  try {
    accessSync(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const kubeconfigPath = () => {
  const own = [process.env.TOSSI_KUBECONFIG, (process.env.KUBECONFIG || "").split(":")[0], `${homedir()}/.kube/config`, "/etc/kubernetes/admin.conf"];
  return own.find((p) => p && readable(p));
};

const fromKubeconfig = (path) => {
  let doc;
  try {
    doc = JSON.parse(execFileSync("kubectl", ["config", "view", "--raw", "--minify", "--flatten", "-o", "json", "--kubeconfig", path], { timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    throw new Error(`the kubeconfig ${path} could not be read by kubectl`);
  }
  const c = doc.clusters?.[0]?.cluster || {};
  const u = doc.users?.[0]?.user || {};
  if (u.exec || u["auth-provider"]) throw new Error(`the kubeconfig ${path} needs an exec plugin, which the NMS does not run`);
  const data = (v) => (v ? Buffer.from(v, "base64") : undefined);
  return {
    base: (c.server || "").replace(/\/+$/, ""),
    headers: u.token ? { Authorization: `Bearer ${u.token}` } : {},
    tls: { ca: data(c["certificate-authority-data"]), cert: data(u["client-certificate-data"]), key: data(u["client-key-data"]), rejectUnauthorized: !c["insecure-skip-tls-verify"] },
  };
};

const resolve = () => {
  const base = (process.env.TOSSI_KUBE_URL || "").replace(/\/+$/, "");
  if (base) return fromEnv(base);
  const path = kubeconfigPath();
  if (!path) throw new Error(NONE);
  return fromKubeconfig(path);
};

const connection = () => {
  if (Date.now() - found.at >= 60000) {
    found.at = Date.now();
    try {
      found.conn = resolve();
      found.error = "";
    } catch (e) {
      found.conn = null;
      found.error = e.message;
    }
  }
  if (found.error) throw new Error(found.error);
  return found.conn;
};

export function cluster(req, res, url) {
  if (req.method !== "GET") return send(res, 405, "read only");
  let path = "";
  try {
    path = decodeURIComponent(url.pathname.slice("/api/cluster".length));
  } catch {
    path = "..";
  }
  const params = queryOf(path, new URLSearchParams(url.search));
  if (!params || path.includes("..") || !(PROXIED.has(path) || READABLE.some((re) => re.test(path)))) return send(res, 404, "not readable through the NMS");
  let conn;
  try {
    conn = connection();
  } catch (e) {
    return send(res, 503, e.message);
  }
  if (!conn.base.startsWith("https://")) return send(res, 503, "the cluster connection is not valid: the URL must be https");
  params.delete("watch");
  params.delete("follow");
  let accept = req.headers.accept || "application/json";
  if (TABLE_ONLY.test(path)) {
    params.set("includeObject", "None");
    accept = TABLE;
  }
  const query = params.toString();
  try {
    const up = request(conn.base + path + (query ? `?${query}` : ""), {
      method: "GET",
      ...conn.tls,
      headers: { Accept: accept, ...conn.headers },
      timeout: 15000,
    }, (r) => {
      const headers = { "Cache-Control": "no-store" };
      for (const h of ["content-type", "content-encoding"]) if (r.headers[h]) headers[h] = r.headers[h];
      res.writeHead(r.statusCode, headers);
      r.pipe(res);
    });
    up.on("timeout", () => up.destroy(new Error("timed out")));
    up.on("error", (e) => send(res, 502, `the Kubernetes API is not answering: ${e.code ?? e.message}`));
    up.end();
  } catch (e) {
    send(res, 502, `the Kubernetes API is not answering: ${e.code ?? e.message}`);
  }
}
