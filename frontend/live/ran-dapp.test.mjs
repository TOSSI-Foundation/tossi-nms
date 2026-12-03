// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// node --test live/ran-dapp.test.mjs : the dApp backend's ocudu-dappctl parser, argument checks and routes (kubectl faked)
import { test } from "node:test";
import assert from "node:assert/strict";
import { actionArgs, configOf, healthOf, incidentsOf, inventoryOf, isId, jobsOf, makeDapp, metricsOf, parseDappctl, setEntry } from "./ran-dapp.mjs";

const INST = "ce6c6a1c-b220-8235-0100-000000000000";
const JOB = "0a1b2c3d-0000-4000-8000-00000000abcd";
// as apps/tools/dappctl/main.cpp prints them
const INVENTORY = `transaction-id=11111111-2222-3333-4444-555555555555
status=ok
inventory-generation=7
package 8f0d0001-4f9c-4e31-8c00-000000000006 name=org.ocudu.reference.scheduler.cpu vendor=TOSSI Foundation version=1.2.0 compatible=true digest=ab12 manifest=v1 signature=unsigned sbom=verified sbom-digest=cd34
  backends=cpu,cuda
  interface 65542 v1.0 class=B/deadline-bound-decision threading=serialized binding=required binding-state=unbound placement-mask=0x1 capabilities=0x0
instance ${INST} package=8f0d0001-4f9c-4e31-8c00-000000000006 name=org.ocudu.reference.scheduler.cpu state=active placement=in-process backend=cpu generation=5 last-incident=0 management-capabilities=0x3
  interface 65542 v1.0 class=B/deadline-bound-decision threading=serialized binding=required binding-state=bound placement-mask=0x1 capabilities=0x0
instance 0000000a-0000-0000-0000-000000000002 package=8f0d0001-4f9c-4e31-8c00-000000000007 name=org.ocudu.reference.spectrum.cpu state=quarantined-resident placement=supervised-process backend=cpu generation=2 last-incident=12 management-capabilities=0x2
  last-error=deadline missed 8 times: breaker open
  interface 65537 v1.0 class=C/open-loop-analytics threading=per-worker binding=optional binding-state=unavailable placement-mask=0x2 capabilities=0x0
    srs-profile max-rx-ports=4 max-tx-ports=2 max-sequence-length=272 comb-mask=0x3
e3-connection association=3 peer=127.0.0.1:50000 setup=true dapp-id=7 dapp-name=tossi-e3bridge controls=0 subscriptions=1
  subscription 1 ran-function=2 telemetry=1,2
`;
const HEALTH = `transaction-id=11111111-2222-3333-4444-555555555556
status=ok
health total=3 standard-exceptions=0 unknown-exceptions=0 deadline-misses=2 invalid-inputs=0 invalid-outputs=1 device-errors=0 resource-exhaustions=0 quiescence-timeouts=0 breaker-opened=1 fallbacks=2 quarantined=0 history-evictions=0 source-ring-drops=0 last-incident=12
`;
const METRICS = `transaction-id=a
status=ok
metric-schema class_b.policy.invocations kind=u64 unit=calls flags=0x1 description=scheduler calls
metric class_b.policy.invocations=25018 timestamp-ns=900
metric class_b.policy.dapp_time_ns=1.25e+06 timestamp-ns=900
metric host.breaker_state=0 timestamp-ns=900
`;
const CONFIG_GET = `transaction-id=b
status=ok
config-generation=3
config rank_mode="conventional_passthrough"
config enable_prb_avoidance=false
config note="a b=c \\"x\\""
config max_ues=16
`;
const CONFIG_SCHEMA = `transaction-id=c
status=ok
config-generation=3
config-schema rank_mode kind=string flags=0x0 description=UE ranking policy: conventional_passthrough | backlog | pf_lite
  default="conventional_passthrough"
config-schema enable_prb_avoidance kind=bool flags=0x0 description=avoid interfered PRBs
  default=false
config-schema max_ues kind=u64 flags=0x0 description=UEs per slot
  default=8
  minimum=1
  maximum=32
config-schema build kind=string flags=0x4 description=build id
config-schema seed kind=bytes flags=0x0 description=seed
`;
const INCIDENTS = `transaction-id=d
status=ok
incident 12 timestamp-ns=123456 instance=${INST} package=8f0d0001-4f9c-4e31-8c00-000000000006 phase=invoke cause=deadline-miss action=invocation-fallback status=0 recurrence=3 hook=1 worker=0 latency-ns=180000 deadline-ns=100000 breaker-open=false fallback-succeeded=true
  message=late answer, stock decision used
`;
const ACCEPTED = `transaction-id=e
status=accepted
job-id=${JOB}
`;
const job = (state) => `transaction-id=f
status=ok
job ${JOB} transaction=e state=${state} progress=100% submitted-ns=1 started-ns=2 completed-ns=3
  detail=lifecycle done
  operation status=ok state=inactive inventory-generation=8 instance-generation=6 resource-generation=1
  instance-id=${INST}
`;

test("parses inventory: packages, instances, interfaces, unknown keys kept", () => {
  const i = inventoryOf(parseDappctl(INVENTORY));
  assert.equal(i.generation, 7);
  const [p] = i.packages;
  assert.equal(p.package_id, "8f0d0001-4f9c-4e31-8c00-000000000006");
  assert.equal(p.vendor, "TOSSI Foundation");                      // a value with a space
  assert.equal(p.signature, "unsigned");
  assert.equal(p.sbom, "verified");
  assert.equal(p.sbom_digest, "cd34");
  assert.equal(p.compatible, true);
  assert.deepEqual(p.backends, ["cpu", "cuda"]);
  assert.equal(p.interfaces[0].id, 65542);
  assert.equal(p.interfaces[0].class, "B");
  assert.equal(p.interfaces[0].version, "1.0");
  const [a, b] = i.instances;
  assert.equal(a.instance, INST);
  assert.equal(a.state, "active");
  assert.equal(a.generation, 5);
  assert.equal(a.binding, "bound");
  assert.equal(a.last_incident, null);
  assert.equal(a.management_capabilities, "0x3");                  // unknown to the contract, kept
  assert.equal(b.binding, "unavailable");
  assert.equal(b.last_incident, 12);
  assert.equal(b.last_error, "deadline missed 8 times: breaker open");
  assert.equal(b.placement, "supervised-process");
  assert.equal(b.interfaces[0].srs_profile.max_rx_ports, 4);
  assert.equal(i.connections[0].dapp_name, "tossi-e3bridge");
  assert.equal(i.connections[0].subscriptions[0].telemetry, "1,2");
});

test("parses health, metrics, config, incidents, jobs", () => {
  const h = healthOf(parseDappctl(HEALTH));
  assert.equal(h.deadline_misses, 2);
  assert.equal(h.breaker_opened, 1);
  assert.equal(h.last_incident, 12);
  assert.deepEqual(metricsOf(parseDappctl(METRICS)), { "class_b.policy.invocations": 25018, "class_b.policy.dapp_time_ns": 1250000, "host.breaker_state": 0 });
  const c = configOf(parseDappctl(CONFIG_GET), parseDappctl(CONFIG_SCHEMA));
  assert.equal(c.generation, 3);
  assert.deepEqual(c.values, { rank_mode: "conventional_passthrough", enable_prb_avoidance: false, note: 'a b=c "x"', max_ues: 16 });
  const rank = c.schema.find((d) => d.key === "rank_mode");
  assert.equal(rank.kind, "str");
  assert.equal(rank.default, "conventional_passthrough");
  assert.deepEqual(rank.choices, ["conventional_passthrough", "backlog", "pf_lite"]);
  const mx = c.schema.find((d) => d.key === "max_ues");
  assert.deepEqual([mx.kind, mx.default, mx.minimum, mx.maximum, mx.read_only], ["u64", 8, 1, 32, false]);
  assert.equal(c.schema.find((d) => d.key === "build").read_only, true);
  assert.equal(c.schema.find((d) => d.key === "seed").kind, "hex");
  const [inc] = incidentsOf(parseDappctl(INCIDENTS));
  assert.deepEqual([inc.id, inc.timestamp_ns, inc.instance, inc.cause, inc.action, inc.breaker_open], [12, 123456, INST, "deadline-miss", "invocation-fallback", false]);
  assert.equal(inc.detail, "late answer, stock decision used");
  const [j] = jobsOf(parseDappctl(job("succeeded")));
  assert.deepEqual([j.job, j.state, j.progress, j.detail], [JOB, "succeeded", "100%", "lifecycle done"]);
  assert.equal(j.operation.state, "inactive");
  assert.equal(j.operation.instance_id, INST);                     // after the operation line: the operation's
  const t = parseDappctl("transaction-id=x\nstatus=dry run ok\nerror=generation conflict: expected 3, have 4\n");
  assert.equal(t.f.status, "dry run ok");
  assert.equal(t.f.error, "generation conflict: expected 3, have 4");
});

test("argument checks: ids, ops, typed config entries", () => {
  assert.ok(isId(INST));
  assert.ok(isId(INST.replace(/-/g, "")));
  for (const bad of ["", "x", INST + "0", "ce6c6a1c;rm -rf /", "../../etc", null, 5]) assert.equal(isId(bad), false);
  assert.deepEqual(actionArgs({ op: "lifecycle", instance: INST, action: "deactivate" }), ["lifecycle", "deactivate", "--instance", INST]);
  assert.deepEqual(actionArgs({ op: "lifecycle", instance: INST, action: "shadow", dry_run: true, timeout_us: 500 }), ["lifecycle", "shadow", "--instance", INST, "--timeout-us", "500", "--dry-run"]);
  assert.deepEqual(actionArgs({ op: "incidents_clear", through: 12 }), ["incidents", "clear", "--through", "12"]);
  for (const b of [{ op: "lifecycle", instance: INST, action: "load" }, { op: "lifecycle", instance: "--help", action: "activate" },
    { op: "config_set", instance: INST, set: {} }, { op: "config_set", instance: INST, set: { a: 1 }, boundary: "now" },
    { op: "config_set", instance: INST, set: { a: 1 }, generation: -1 }, { op: "incidents_clear", through: "1; ls" }, { op: "shell" }])
    assert.throws(() => actionArgs(b));
  const c = configOf(parseDappctl(CONFIG_GET), parseDappctl(CONFIG_SCHEMA));
  const d = Object.fromEntries(c.schema.map((x) => [x.key, x]));
  assert.equal(setEntry("rank_mode", "pf_lite", d.rank_mode), "rank_mode=str:pf_lite");
  assert.equal(setEntry("enable_prb_avoidance", true, d.enable_prb_avoidance), "enable_prb_avoidance=bool:true");
  assert.equal(setEntry("max_ues", 16, d.max_ues), "max_ues=u64:16");
  assert.equal(setEntry("seed", "00ff", d.seed), "seed=hex:00ff");
  assert.equal(setEntry("seed", "hex:00ff", d.seed), "seed=hex:00ff");
  assert.throws(() => setEntry("rank_mode", "fastest", d.rank_mode), /one of/);
  assert.throws(() => setEntry("max_ues", 64, d.max_ues), /above/);
  assert.throws(() => setEntry("max_ues", -1, d.max_ues));
  assert.throws(() => setEntry("max_ues", 1.5, d.max_ues));
  assert.throws(() => setEntry("enable_prb_avoidance", "yes", d.enable_prb_avoidance));
  assert.throws(() => setEntry("build", "x", d.build), /read-only/);
  assert.throws(() => setEntry("nope", 1, undefined), /not a config key/);
  assert.throws(() => setEntry("Bad-Key", 1, d.max_ues), /lowercase/);
  assert.throws(() => setEntry("seed", "0g", d.seed));
});

// a fake kubectl: the dApp pod list, and dappctl's answers by its arguments
function fake() {
  const calls = [];
  const pod = { metadata: { name: "du-0", namespace: "ran", labels: { "app.kubernetes.io/instance": "dapp1", "tossi.org/stack": "rfsim-dapp" } },
    spec: { nodeName: "n1", containers: [{ name: "tossi-ran-du" }, { name: "e3bridge" }] },
    status: { phase: "Running", containerStatuses: [{ name: "tossi-ran-du", ready: true }] } };
  let jobPolls = 0;
  const run = async (cmd, argv) => {
    calls.push(argv);
    if (argv.includes("get") && argv.includes("pods")) return { stdout: JSON.stringify({ items: [pod] }), stderr: "" };
    const a = argv.slice(argv.indexOf("ocudu-dappctl") + 1).join(" ");
    const out = { inventory: INVENTORY, health: HEALTH, "incidents list": INCIDENTS, [`metrics get --instance ${INST}`]: METRICS,
      [`config get --instance ${INST}`]: CONFIG_GET, [`config schema --instance ${INST}`]: CONFIG_SCHEMA, [`jobs get --job ${JOB}`]: job(++jobPolls < 2 ? "running" : "succeeded") }[a];
    if (out) return { stdout: out, stderr: "" };
    if (a.startsWith("lifecycle") || a.startsWith("config set")) return { stdout: ACCEPTED, stderr: "" };
    throw Object.assign(new Error("exit 2"), { code: 2, stdout: "", stderr: "input-error=bad\n" });
  };
  const logged = [];
  return { calls, logged, d: makeDapp({ ctx: () => ["--context", "c1"], run, forward: async () => null, log: (r) => logged.push(r), pollMs: 1, settleMs: 2000 }) };
}
const q = (o = {}) => new URLSearchParams(o);

test("routes: state, metrics, config, refusals", async () => {
  const { d, calls } = fake();
  assert.equal(await d.api("GET", "/api/state", q(), {}), null);
  const [code, s] = await d.api("GET", "/api/dapps/state", q(), {});
  assert.equal(code, 200);
  const [du] = s.dus;
  assert.deepEqual([du.pod, du.ns, du.container, du.bridge, du.ready, du.stack, du.release], ["du-0", "ran", "tossi-ran-du", true, true, "rfsim-dapp", "dapp1"]);
  assert.equal(du.instances.length, 2);
  assert.equal(du.health.fallbacks, 2);
  assert.equal(du.error, null);
  const exec = calls.find((c) => c.includes("exec"));
  assert.deepEqual(exec.slice(0, 9), ["--context", "c1", "exec", "-n", "ran", "du-0", "-c", "tossi-ran-du", "--"]);
  assert.equal((await d.api("GET", "/api/dapps/metrics", q({ pod: "du-0", ns: "ran", instance: INST }), {}))[1].metrics["class_b.policy.invocations"], 25018);
  assert.equal((await d.api("GET", "/api/dapps/config", q({ pod: "du-0", ns: "ran", instance: INST }), {}))[1].generation, 3);
  assert.equal((await d.api("GET", "/api/dapps/metrics", q({ pod: "du-0", instance: "x" }), {}))[0], 400);
  assert.equal((await d.api("GET", "/api/dapps/metrics", q({ pod: "other", instance: INST }), {}))[0], 404);
  assert.equal((await d.api("GET", "/api/dapps/incidents", q({ pod: "du-0;ls" }), {}))[0], 400);
  assert.equal((await d.api("GET", "/api/dapps/live", q({ pod: "du-0" }), {}))[0], 502);   // no forward in the test
});

test("action: config_set typed from the schema, job polled until it settles, logged with the user", async () => {
  const { d, calls, logged } = fake();
  const [code, r] = await d.api("POST", "/api/dapps/action", q(), { pod: "du-0", ns: "ran", op: "config_set", instance: INST, set: { rank_mode: "pf_lite", max_ues: 4 }, boundary: "slot", user: "alice" });
  assert.equal(code, 200);
  assert.equal(r.ok, true);
  assert.equal(r.status, "succeeded");
  assert.equal(r.job, JOB);
  const set = calls.find((c) => c.includes("set"));
  assert.deepEqual(set.slice(set.indexOf("ocudu-dappctl") + 1),
    ["config", "set", "--instance", INST, "--config-generation", "3", "--set", "rank_mode=str:pf_lite", "--set", "max_ues=u64:4", "--boundary", "slot"]);
  assert.equal(logged[0].user, "alice");
  assert.equal(logged[0].op, "config_set");
  const [c2, r2] = await d.api("POST", "/api/dapps/action", q(), { pod: "du-0", ns: "ran", op: "config_set", instance: INST, set: { rank_mode: "nope" } });
  assert.equal(c2, 400);
  assert.match(r2.detail, /one of/);
  const [, r3] = await d.api("POST", "/api/dapps/action", q(), { pod: "du-0", ns: "ran", op: "lifecycle", instance: INST, action: "deactivate" });
  assert.equal(r3.ok, true);
  assert.equal(logged.at(-1).user, "admin");
});
