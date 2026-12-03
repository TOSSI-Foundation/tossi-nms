// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
//
// dApp operations of the dApp DUs (TOSSI-RAN's dApp runtime): pods labelled tossi.org/dapp=true in every namespace the
// target context sees, driven with `kubectl exec <pod> -c <main container> -- ocudu-dappctl <args>` (argv only, never
// a shell; every argument from the allow-list below) and its key=value output parsed into JSON.
//
//   GET  /api/dapps/state                      every dApp DU: packages, instances, health
//   GET  /api/dapps/metrics   ?pod=&ns=&instance=
//   GET  /api/dapps/config    ?pod=&ns=&instance=   values, generation and schema (kinds as config set takes them)
//   GET  /api/dapps/incidents ?pod=&ns=
//   GET  /api/dapps/jobs      ?pod=&ns=
//   GET  /api/dapps/live      ?pod=&ns=        the e3bridge sidecar's /summary (port-forward to the pod's 8110)
//   POST /api/dapps/action    {pod, ns, op, ...} lifecycle | config_set | incidents_clear; the job polled for up to 5 s
const NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;      // a pod or namespace name (DNS-1123)
const KEY = /^[a-z0-9_.]{1,64}$/;
const LIFECYCLE = ["prepare", "arm", "shadow", "activate", "deactivate", "retry", "unload", "probe"];
const BOUNDARIES = ["immediate", "invocation", "slot", "restart"];
const SETTLED = new Set(["succeeded", "failed", "cancelled"]);
// keys whose value is the rest of the line (free text, may hold spaces and '=')
const TAIL = new Set(["description", "detail", "error", "message", "last-error", "incompatibility", "transport-error", "input-error"]);
// a schema kind as config schema prints it -> as config set --set takes it
const SET_KIND = { string: "str", bytes: "hex" };
const BRIDGE_PORT = 8110;

/** an instance (or job) id: 16 bytes in hex, dashes anywhere (as dappctl reads it) */
export const isId = (s) => typeof s === "string" && s.length <= 40 && /^[0-9a-f-]+$/i.test(s) && s.replace(/-/g, "").length === 32;
const under = (k) => k.replace(/-/g, "_");

/** a printed value: numbers (when exact), true/false, a quoted string unescaped; anything else as it is */
export function scalar(v) {
  if (v === "true" || v === "false") return v === "true";
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v)) {
    const n = Number(v);
    if (Number.isFinite(n) && (!/^-?\d+$/.test(v) || Number.isSafeInteger(n))) return n;
    return v;
  }
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"'))
    return v.slice(1, -1).replace(/\\(x[0-9a-f]{2}|.)/gi, (_, c) =>
      c[0] === "x" && c.length === 3 ? String.fromCharCode(parseInt(c.slice(1), 16)) : { n: "\n", r: "\r", t: "\t" }[c] ?? c);
  return v;
}

/** one line's words after its head: positional words, then key=value fields (a word without '=' after a field
 * continues that field's value: `status=dry run ok`); TAIL keys take the rest of the line */
function fieldsOf(rest) {
  const args = [], f = {};
  let last = null;
  for (const { 0: w, index } of rest.matchAll(/\S+/g)) {
    const eq = w.indexOf("=");
    if (eq > 0) {
      last = w.slice(0, eq);
      f[last] = TAIL.has(last) ? rest.slice(index + eq + 1) : w.slice(eq + 1);
      if (TAIL.has(last)) break;
    } else if (last) f[last] += ` ${w}`;
    else args.push(w);
  }
  return { args, f };
}

/** dappctl's output as a tree: { f: top-level fields, kids: [{ head, args, f, kids }] } by indentation. A line of
 * fields only (`  detail=...`) belongs to the record before it at its indentation, else to its parent. */
export function parseDappctl(text) {
  const root = { f: {}, kids: [], depth: -1 };
  const stack = [root];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim()) continue;
    const depth = line.length - line.trimStart().length, body = line.trim();
    while (stack.length > 1 && stack.at(-1).depth >= depth) stack.pop();
    const parent = stack.at(-1);
    const sp = body.indexOf(" "), head = sp < 0 ? body : body.slice(0, sp);
    if (head.includes("=")) {
      const owner = parent.kids.at(-1)?.depth === depth ? parent.kids.at(-1) : parent;
      const { f } = fieldsOf(body);
      Object.assign(owner.f, f);
      continue;
    }
    const rest = sp < 0 ? "" : body.slice(sp + 1);
    let node;
    if (head === "config" || head === "metric") {
      // `config <key>=<value>` (the value may be a string with spaces), `metric <name>=<value> timestamp-ns=<n>`
      const eq = rest.indexOf("=") < 0 ? rest.length : rest.indexOf("=");
      let value = rest.slice(eq + 1);
      const ts = head === "metric" ? / timestamp-ns=(\d+)$/.exec(value) : null;
      if (ts) value = value.slice(0, ts.index);
      node = { head, args: [rest.slice(0, eq)], f: { value, ...(ts ? { "timestamp-ns": ts[1] } : {}) } };
    } else node = { head, ...fieldsOf(rest) };
    Object.assign(node, { kids: [], depth });
    parent.kids.push(node);
    stack.push(node);
  }
  return root;
}

/** a record's fields as JSON: dashes to underscores, values typed */
const plain = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [under(k), scalar(v)]));
const iface = (n) => {
  const x = plain(n.f);
  const [cls, ...role] = String(x.class ?? "").split("/");
  return { ...x, id: scalar(n.args[0] ?? ""), version: (n.args[1] ?? "").replace(/^v/, ""), class: cls || null, class_name: role.join("/") || null,
    ...Object.fromEntries(n.kids.map((k) => [under(k.head), plain(k.f)])) };
};

/** `inventory` -> { generation, packages, instances, connections } */
export function inventoryOf(tree) {
  const kids = (head) => tree.kids.filter((k) => k.head === head);
  return {
    generation: scalar(tree.f["inventory-generation"] ?? "") || null,
    packages: kids("package").map((n) => {
      const x = plain(n.f);
      return { ...x, package_id: n.args[0], backends: x.backends ? String(x.backends).split(",") : [],
        interfaces: n.kids.filter((k) => k.head === "interface").map(iface) };
    }),
    instances: kids("instance").map((n) => {
      const x = plain(n.f), ifs = n.kids.filter((k) => k.head === "interface").map(iface);
      const { package: pkg, last_incident, ...rest } = x;
      return { ...rest, instance: n.args[0], package_id: pkg, last_incident: last_incident || null, last_error: x.last_error ?? null,
        binding: ifs.find((i) => i.binding_state !== "bound")?.binding_state ?? (ifs.length ? "bound" : null), interfaces: ifs };
    }),
    connections: kids("e3-connection").map((n) => ({ ...plain(n.f), subscriptions: n.kids.map((k) => ({ id: scalar(k.args[0] ?? ""), ...plain(k.f) })) })),
  };
}
export const healthOf = (tree) => {
  const h = tree.kids.find((k) => k.head === "health");
  return h ? plain(h.f) : null;
};
export const metricsOf = (tree) => Object.fromEntries(tree.kids.filter((k) => k.head === "metric").map((k) => [k.args[0], scalar(k.f.value)]));
/** `config get` + `config schema` -> the contract's { generation, values, schema } */
export function configOf(get, schema) {
  const choicesOf = (d) => {
    const m = /:\s*([\w.-]+(?:\s*\|\s*[\w.-]+)+)\s*$/.exec(d ?? "");
    return m ? m[1].split("|").map((s) => s.trim()) : null;
  };
  return {
    generation: scalar(get.f["config-generation"] ?? schema.f["config-generation"] ?? "") || null,
    values: Object.fromEntries(get.kids.filter((k) => k.head === "config").map((k) => [k.args[0], scalar(k.f.value)])),
    schema: schema.kids.filter((k) => k.head === "config-schema").map((k) => {
      const flags = parseInt(k.f.flags ?? "0", 16) || 0;
      const val = (name) => (k.f[name] === undefined ? null : scalar(k.f[name]));     // its indented default= ... lines
      return { key: k.args[0], kind: SET_KIND[k.f.kind] ?? k.f.kind, default: val("default"), minimum: val("minimum"), maximum: val("maximum"),
        read_only: Boolean(flags & 4), restart_required: Boolean(flags & 2), secret: Boolean(flags & 1), description: k.f.description ?? "",
        choices: choicesOf(k.f.description) };
    }),
  };
}
export const incidentsOf = (tree) => tree.kids.filter((k) => k.head === "incident").map((k) => {
  const { message, ...x } = plain(k.f);
  return { id: scalar(k.args[0] ?? ""), ...x, detail: message ?? null };
});
export const jobsOf = (tree) => tree.kids.filter((k) => k.head === "job").map((k) => {
  const op = k.kids.find((c) => c.head === "operation");
  return { job: k.args[0], ...plain(k.f), detail: k.f.detail ?? null, operation: op ? plain(op.f) : null };
});

/** a JSON value -> config set's `key=kind:value`, by the key's schema; throws Error(why) */
export function setEntry(key, value, d) {
  if (!KEY.test(key)) throw new Error(`config key ${JSON.stringify(key)}: lowercase letters, digits, _ and . only`);
  if (!d) throw new Error(`${key}: not a config key of this dApp`);
  if (d.read_only) throw new Error(`${key}: read-only`);
  const bad = () => new Error(`${key}: expected ${d.kind}, got ${JSON.stringify(value)}`);
  let v;
  switch (d.kind) {
    case "bool":
      if (value !== true && value !== false && value !== "true" && value !== "false") throw bad();
      v = String(value);
      break;
    case "i64":
    case "u64": {
      v = typeof value === "number" ? (Number.isSafeInteger(value) ? String(value) : "") : String(value);
      if (!(d.kind === "i64" ? /^-?\d{1,19}$/ : /^\d{1,20}$/).test(v)) throw bad();
      break;
    }
    case "f64":
      if (typeof value !== "number" && !(typeof value === "string" && value.trim() !== "")) throw bad();
      if (!Number.isFinite(Number(value))) throw bad();
      v = String(Number(value));
      break;
    case "str":
      if (typeof value !== "string" || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw bad();
      if (d.choices && !d.choices.includes(value)) throw new Error(`${key}: one of ${d.choices.join(", ")}`);
      v = value;
      break;
    case "hex":
      v = typeof value === "string" ? value.replace(/^hex:/, "") : null;     // as config get shows it, or bare
      if (v === null || !/^([0-9a-f]{2}){0,512}$/i.test(v)) throw bad();
      break;
    default:
      throw new Error(`${key}: kind ${d.kind} cannot be set`);
  }
  if ((d.kind === "i64" || d.kind === "u64" || d.kind === "f64") && typeof d.minimum === "number" && Number(v) < d.minimum) throw new Error(`${key}: below ${d.minimum}`);
  if ((d.kind === "i64" || d.kind === "u64" || d.kind === "f64") && typeof d.maximum === "number" && Number(v) > d.maximum) throw new Error(`${key}: above ${d.maximum}`);
  return `${key}=${d.kind}:${v}`;
}

/** the action's dappctl argv (all but config set's entries, which need the schema); throws Error(why) */
export function actionArgs(body) {
  const b = body ?? {};
  const dry = b.dry_run === true ? ["--dry-run"] : [];
  if (b.op === "lifecycle") {
    if (!isId(b.instance)) throw new Error("instance: a 16-byte hex id");
    if (!LIFECYCLE.includes(b.action)) throw new Error(`action: one of ${LIFECYCLE.join(", ")}`);
    const t = b.timeout_us == null ? [] : Number.isSafeInteger(b.timeout_us) && b.timeout_us > 0 && b.timeout_us <= 60e6 ? ["--timeout-us", String(b.timeout_us)] : null;
    if (!t) throw new Error("timeout_us: 1..60000000");
    return ["lifecycle", b.action, "--instance", b.instance, ...t, ...dry];
  }
  if (b.op === "config_set") {
    if (!isId(b.instance)) throw new Error("instance: a 16-byte hex id");
    if (b.generation != null && !(Number.isSafeInteger(b.generation) && b.generation > 0)) throw new Error("generation: a positive integer (config get's)");
    if (!b.set || typeof b.set !== "object" || Array.isArray(b.set) || !Object.keys(b.set).length || Object.keys(b.set).length > 32)
      throw new Error("set: an object of 1..32 key: value");
    if (b.boundary != null && !BOUNDARIES.includes(b.boundary)) throw new Error(`boundary: one of ${BOUNDARIES.join(", ")}`);
    return ["config", "set", "--instance", b.instance, ...(b.boundary ? ["--boundary", b.boundary] : []), ...dry];
  }
  if (b.op === "incidents_clear") {
    if (!(Number.isSafeInteger(b.through) && b.through >= 0)) throw new Error("through: the highest incident id to clear");
    return ["incidents", "clear", "--through", String(b.through)];
  }
  throw new Error("op: lifecycle, config_set or incidents_clear");
}

/** pod JSON -> the DU record of /api/dapps/state (no dappctl data yet) */
export function duOf(p) {
  const main = p.spec.containers[0];
  const st = (p.status.containerStatuses ?? []).find((c) => c.name === main.name);
  const l = p.metadata.labels ?? {};
  return { pod: p.metadata.name, ns: p.metadata.namespace, release: l["app.kubernetes.io/instance"] ?? "", stack: l["tossi.org/stack"] ?? null,
    node: p.spec.nodeName ?? null, container: main.name, ready: p.status.phase === "Running" && Boolean(st?.ready),
    bridge: p.spec.containers.some((c) => c.name === "e3bridge") };
}

export function makeDapp({ ctx, run, forward, log = (rec) => console.log(JSON.stringify(rec)), pollMs = 300, settleMs = 5000 }) {
  let cache = { t: 0, v: null };
  async function dus() {
    if (Date.now() - cache.t < 3000 && cache.v) return cache.v;
    const { stdout } = await run("kubectl", [...ctx(), "get", "pods", "-A", "-l", "tossi.org/dapp=true", "-o", "json"], { maxBuffer: 32 << 20 });
    cache = { t: Date.now(), v: JSON.parse(stdout).items.filter((p) => p.spec?.containers?.length).map(duOf) };
    return cache.v;
  }
  /** { code, out, err }: dappctl exits 3 for a refused request, its answer still on stdout */
  async function dappctl(du, args) {
    const r = await run("kubectl", [...ctx(), "exec", "-n", du.ns, du.pod, "-c", du.container, "--", "ocudu-dappctl", ...args], { timeout: 15000, maxBuffer: 8 << 20 })
      .then((x) => ({ code: 0, out: x.stdout, err: x.stderr }))
      .catch((e) => ({ code: typeof e.code === "number" ? e.code : 1, out: e.stdout ?? "", err: e.stderr || e.message }));
    r.tree = parseDappctl(r.out);
    r.error = r.code === 0 ? null : r.tree.f.error || r.tree.f.status || String(r.err).trim().split("\n").pop() || `dappctl exited ${r.code}`;
    return r;
  }
  /** the dApp DU a request names: [error answer] or [null, du]; only discovered dApp pods are reachable */
  async function pick(pod, ns) {
    if (!NAME.test(pod ?? "") || (ns && !NAME.test(ns))) return [[400, { detail: "pod and ns: Kubernetes names" }]];
    const hits = (await dus()).filter((d) => d.pod === pod && (!ns || d.ns === ns));
    if (hits.length !== 1) return [[404, { detail: hits.length ? `${pod} is in several namespaces: give ns` : `no dApp DU pod ${pod}` }]];
    return [null, hits[0]];
  }
  const fail = (r) => [502, { detail: r.error }];

  async function state() {
    const out = await Promise.all((await dus()).map(async (d) => {
      if (!d.ready) return { ...d, packages: [], instances: [], health: null, error: "not ready" };
      const [inv, h] = await Promise.all([dappctl(d, ["inventory"]), dappctl(d, ["health"])]);
      const i = inventoryOf(inv.tree);
      return { ...d, generation: i.generation, packages: i.packages, instances: i.instances, connections: i.connections,
        health: healthOf(h.tree), error: inv.error ?? h.error };
    }));
    return [200, { dus: out }];
  }

  async function action(body) {
    const b = body ?? {};
    const [bad, du] = await pick(b.pod, b.ns);
    if (bad) return bad;
    let args;
    try {
      args = actionArgs(b);
      if (b.op === "config_set") {
        const [g, s] = await Promise.all([dappctl(du, ["config", "get", "--instance", b.instance]), dappctl(du, ["config", "schema", "--instance", b.instance])]);
        if (g.error || s.error) return [200, { ok: false, error: g.error ?? s.error }];
        const cfg = configOf(g.tree, s.tree);
        const byKey = Object.fromEntries(cfg.schema.map((d) => [d.key, d]));
        const gen = b.generation ?? cfg.generation;
        if (!gen) return [200, { ok: false, error: "the dApp reports no config generation" }];
        args.splice(4, 0, "--config-generation", String(gen), ...Object.entries(b.set).flatMap(([k, v]) => ["--set", setEntry(k, v, byKey[k])]));
      }
    } catch (e) {
      return [400, { detail: e.message }];
    }
    const r = await dappctl(du, args);
    const res = { ok: r.code === 0, status: r.tree.f.status ?? null, job: r.tree.f["job-id"] ?? null, output: r.out || r.err, ...(r.error ? { error: r.error } : {}) };
    // a mutation is a job: its outcome, when it settles soon
    if (res.ok && res.job && isId(res.job)) {
      for (const end = Date.now() + settleMs; Date.now() < end; ) {
        await new Promise((x) => setTimeout(x, pollMs));
        const j = await dappctl(du, ["jobs", "get", "--job", res.job]);
        const job = jobsOf(j.tree)[0];
        if (!job) continue;
        res.job_state = job.state;
        res.job_output = j.out;
        if (SETTLED.has(job.state)) {
          res.status = job.state;
          if (job.state !== "succeeded") Object.assign(res, { ok: false, error: job.detail ?? job.operation?.detail ?? job.operation?.status ?? job.state });
          break;
        }
      }
    }
    log({ t: new Date().toISOString(), kind: "dapp-action", user: String(b.user || "admin"), pod: du.pod, ns: du.ns, op: b.op, args, ok: res.ok, status: res.status, job: res.job, error: res.error ?? null });
    return [200, res];
  }

  async function api(method, path, query, body) {
    if (path !== "/api/dapps" && !path.startsWith("/api/dapps/")) return null;
    try {
      if (method === "GET" && path === "/api/dapps/state") return await state();
      if (method === "POST" && path === "/api/dapps/action") return await action(body);
      // ocudu-dappctl's own text for one read command (the NMS's dappctl panel): inventory, health, incidents, jobs
      if (method === "GET" && path === "/api/dapps/raw") {
        const [bad, du] = await pick(query.get("pod"), query.get("ns"));
        if (bad) return bad;
        const RAW = { inventory: ["inventory"], health: ["health"], incidents: ["incidents", "list"], jobs: ["jobs", "list"] };
        const argv = RAW[query.get("cmd") ?? "inventory"];
        if (!argv) return [400, { detail: `cmd: one of ${Object.keys(RAW).join(", ")}` }];
        const r = await dappctl(du, argv);
        return [200, { cmd: `ocudu-dappctl ${argv.join(" ")}`, output: r.out || r.err, exit: r.code, at: Date.now() }];
      }
      const m = /^\/api\/dapps\/(metrics|config|incidents|jobs|live)$/.exec(path);
      if (!m || method !== "GET") return [404, { detail: `the dApp backend has no ${method} ${path}` }];
      const [bad, du] = await pick(query.get("pod"), query.get("ns"));
      if (bad) return bad;
      const inst = query.get("instance");
      if ((m[1] === "metrics" || m[1] === "config") && !isId(inst)) return [400, { detail: "instance: a 16-byte hex id" }];
      if (m[1] === "metrics") {
        const r = await dappctl(du, ["metrics", "get", "--instance", inst]);
        return r.error ? fail(r) : [200, { metrics: metricsOf(r.tree), at: Date.now() }];
      }
      if (m[1] === "config") {
        const [g, s] = await Promise.all([dappctl(du, ["config", "get", "--instance", inst]), dappctl(du, ["config", "schema", "--instance", inst])]);
        return g.error || s.error ? fail(g.error ? g : s) : [200, configOf(g.tree, s.tree)];
      }
      if (m[1] === "incidents") {
        const r = await dappctl(du, ["incidents", "list"]);
        return r.error ? fail(r) : [200, { incidents: incidentsOf(r.tree) }];
      }
      if (m[1] === "jobs") {
        const r = await dappctl(du, ["jobs", "list"]);
        return r.error ? fail(r) : [200, { jobs: jobsOf(r.tree) }];
      }
      if (!du.bridge) return [200, { bridge: false }];
      const at = await forward(du.ns, du.pod, BRIDGE_PORT);
      if (!at) return [502, { detail: `no port-forward to ${du.pod}:${BRIDGE_PORT}` }];
      const r = await fetch(`http://${at}/summary`, { signal: AbortSignal.timeout(5000) }).catch((e) => ({ ok: false, statusText: e.message }));
      return r.ok ? [200, { bridge: true, ...(await r.json()) }] : [502, { detail: `the e3bridge of ${du.pod}: ${r.statusText || r.status}` }];
    } catch (e) {
      return [502, { detail: `dApps: ${e.message}` }];
    }
  }
  return { api, dus, dappctl };
}
