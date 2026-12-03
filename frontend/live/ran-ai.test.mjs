// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// node --test live/ran-ai.test.mjs : AI studio's data lake over a runs folder as ran-logs.mjs writes it
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeAi, featureOf, original, sendFile } from "./ran-ai.mjs";
import { prune } from "./ran-logs.mjs";

const q = (o = {}) => new URLSearchParams(o);

function lake() {
  const dir = mkdtempSync(join(tmpdir(), "ran-ai-"));
  const run = join(dir, "ai-bsr", "2026-11-15T09-20-01Z_ai-bsr-du-0");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "run.json"), JSON.stringify({ release: "ai-bsr", pod: "ai-bsr-du-0", node: "n1", started: "2026-11-15T09:20:01Z" }));
  const rows = Array.from({ length: 50 }, (_, i) => `${i},0x4601,${i * 10},5,collect`).join("\n");
  writeFileSync(join(run, "var__log__tossi-ran__ml__bsr_ml_dataset_1.csv"), `t,rnti,bsr,per,scenario\n${rows}`);   // no last newline
  writeFileSync(join(run, "var__log__tossi-ran__gnb.log"), "a log, not a dataset\n");
  writeFileSync(join(dir, "outside.csv"), "x\n1\n");
  return { dir, ai: makeAi({ runsDir: dir }), id: "run:ai-bsr/2026-11-15T09-20-01Z_ai-bsr-du-0/var__log__tossi-ran__ml__bsr_ml_dataset_1.csv" };
}

test("names", () => {
  assert.equal(original("var__log__tossi-ran__ml__csi_ml_kpi_2.csv"), "csi_ml_kpi_2.csv");
  assert.equal(featureOf("csi_ml_kpi_2.csv"), "csi-kpi");
  assert.equal(featureOf("csi_ml_dataset_2.csv"), "csi");
  assert.equal(featureOf("ul_mcs_dataset_2.csv"), "mcs");
  assert.equal(featureOf("gnb.log"), "log");
  assert.equal(featureOf("run.pcap"), "pcap");
  assert.equal(featureOf("x.json"), null);
});

test("lists a run's files, the CSV with rows, columns and the run", async () => {
  const { ai, id } = lake();
  const [code, out] = await ai.api("GET", "/api/ai/datasets", q());
  assert.equal(code, 200);
  assert.equal(out.runs_dir, true);
  assert.equal(out.datasets.length, 2);
  const d = out.datasets.find((x) => x.kind === "csv");
  assert.equal(d.id, id);
  assert.equal(d.feature, "bsr");
  assert.equal(d.rows, 50);
  assert.deepEqual(d.columns, ["t", "rnti", "bsr", "per", "scenario"]);
  assert.equal(d.pod, "ai-bsr-du-0");
});

test("preview: head, tail, rows", async () => {
  const { ai, id } = lake();
  const [code, out] = await ai.api("GET", "/api/ai/datasets/preview", q({ id, n: 5 }));
  assert.equal(code, 200);
  assert.equal(out.rows, 50);
  assert.deepEqual(out.head[0], ["0", "0x4601", "0", "5", "collect"]);
  assert.equal(out.tail.length, 5);
  assert.equal(out.tail.at(-1)[0], "49");
});

test("ids outside the runs folder are refused", async () => {
  const { ai } = lake();
  for (const id of ["run:../x/y.csv", "run:ai-bsr/../outside.csv", "run:../../etc/passwd", "/etc/passwd", "run:a/b/c/d.csv", "run:./x/y.csv"]) {
    const [code] = await ai.api("GET", "/api/ai/datasets/file", q({ id }));
    assert.equal(code, 404, id);
  }
  const [code] = await ai.api("DELETE", "/api/ai/runs", q({ run: ".." + "/ai-bsr" }));
  assert.equal(code, 404);
});

test("file answers a path to stream", async () => {
  const { ai, id } = lake();
  const [code, out] = await ai.api("GET", "/api/ai/datasets/file", q({ id }));
  assert.equal(code, 200);
  assert.equal(out.$name, "bsr_ml_dataset_1.csv");
  assert.ok(existsSync(out.$file));
});

test("a kept run survives pruning, others go; delete removes a run", async () => {
  const { dir, ai } = lake();
  for (const r of ["2026-11-15T10-00-00Z_p", "2026-11-15T11-00-00Z_p"]) mkdirSync(join(dir, "ai-bsr", r));
  const kept = "ai-bsr/2026-11-15T09-20-01Z_ai-bsr-du-0";
  assert.equal((await ai.api("POST", "/api/ai/runs/keep", q(), { run: kept, keep: true }))[0], 200);
  prune(dir, 1);
  assert.ok(existsSync(join(dir, kept)), "kept run pruned");
  assert.ok(existsSync(join(dir, "ai-bsr", "2026-11-15T11-00-00Z_p")), "newest run pruned");
  assert.ok(!existsSync(join(dir, "ai-bsr", "2026-11-15T10-00-00Z_p")), "old run kept");
  assert.equal((await ai.api("DELETE", "/api/ai/runs", q({ run: kept })))[0], 200);
  assert.ok(!existsSync(join(dir, kept)));
});

test("other paths are not its own", async () => {
  const { ai } = lake();
  assert.equal(await ai.api("GET", "/api/logs/sources", q()), null);
});

test("a run of a pod still running is never pruned", () => {
  const { dir } = lake();
  for (const r of ["2026-11-15T10-00-00Z_p", "2026-11-15T11-00-00Z_p"]) mkdirSync(join(dir, "ai-bsr", r));
  const live = join(dir, "ai-bsr", "2026-11-15T09-20-01Z_ai-bsr-du-0");
  prune(dir, 1, new Set([live]));
  assert.ok(existsSync(live), "a live pod's run pruned");
  assert.ok(!existsSync(join(dir, "ai-bsr", "2026-11-15T10-00-00Z_p")));
});

test("every file of a run is listed and served (logs too), not its bookkeeping; a file gone is a 404, not a crash", async () => {
  const { ai, id } = lake();
  const log = id.replace("var__log__tossi-ran__ml__bsr_ml_dataset_1.csv", "var__log__tossi-ran__gnb.log");
  const files = (await ai.api("GET", "/api/ai/datasets", q()))[1].datasets;
  assert.deepEqual(files.map((d) => d.file).sort(), ["bsr_ml_dataset_1.csv", "gnb.log"]);
  assert.equal(files.find((d) => d.file === "gnb.log").feature, "log");
  assert.equal((await ai.api("GET", "/api/ai/datasets/file", q({ id: log })))[0], 200);
  const pv = (await ai.api("GET", "/api/ai/datasets/preview", q({ id: log })))[1];
  assert.deepEqual(pv.columns, ["line"]);
  assert.deepEqual(pv.head, [["a log, not a dataset"]]);
  assert.equal((await ai.api("GET", "/api/ai/datasets/file", q({ id: log.replace("var__log__tossi-ran__gnb.log", "run.json") })))[0], 404);
  const res = { code: 0, body: "", writeHead(c) { this.code = c; }, end(b) { this.body = b; } };
  await sendFile(res, { $file: "/nonexistent/x.csv", $name: "x.csv" });
  assert.equal(res.code, 404);
});
