// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
//
// AI studio's data lake: every file every RAN run left behind, whatever the stack. ran-logs.mjs copies each RAN pod's
// files into TOSSI_RAN_RUNS_DIR/<release>/<start>_<pod>/ (with run.json); this lists them all (the DU's ML loggers'
// CSVs, ISAC recordings, the gNB / CU / DU logs, captures), previews, serves and keeps them.
//
//   GET    /api/ai/datasets                      every file of every run, newest first
//   GET    /api/ai/datasets/preview ?id=&n=20     its columns, first and last rows, row count
//   GET    /api/ai/datasets/file ?id=             the file itself (streamed by the server: { $file, $name })
//   POST   /api/ai/runs/keep {run, keep}          keep a run (pruning skips it) or let it go
//   DELETE /api/ai/runs ?run=<release>/<run>      remove a run and its files
//
// Ids are run:<release>/<run>/<file>, exactly as the Logs page names saved files.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { join, resolve, sep } from "node:path";

// every file of a run but its bookkeeping (run.json, the keep marker, a copy being written)
const listed = (f) => PART.test(f) && f !== "run.json" && f !== "keep" && !f.endsWith(".part");
const BINARY = /\.(npz|npy|pcap|pcapng|bin)$/i;
const PART = /^[\w.:-]+$/;                       // a release, run or file name as ran-logs saves it (safe())
// the file name a DU's ML logger gives -> the AI-RAN feature it is a dataset of (OCUDU lib/scheduler/logging)
const FEATURES = [
  [/^bsr_ml_dataset_/, "bsr"], [/^csi_ml_kpi_/, "csi-kpi"], [/^csi_ml_dataset_/, "csi"], [/^ul_mcs_dataset_/, "mcs"],
  [/^slice_ml_/, "slice"], [/\.npz$|\.npy$/i, "isac"], [/\.(log|txt|out)$/i, "log"], [/\.pcap(ng)?$/i, "pcap"],
];
const CHUNK = 1 << 20;
const EDGE = 64 << 10;                           // a preview reads this much of each end, never the whole file

/** "var__log__tossi-ran__ml__bsr_ml_dataset_1.csv" (ran-logs' saved name: the path, / as __) -> its own name */
export const original = (saved) => saved.split("__").pop();
export const featureOf = (name) => (FEATURES.find(([rx]) => rx.test(name)) || [])[1] || null;

export function makeAi({ runsDir = process.env.TOSSI_RAN_RUNS_DIR || "" } = {}) {
  const root = runsDir ? resolve(runsDir) : "";
  let rowsCache = new Map();                     // path -> { key: size:mtime, rows, columns }

  /** a run directory or file inside the runs folder, from its id's parts; null for anything else */
  const inside = (...parts) => {
    if (!root || parts.some((p) => !PART.test(p) || p === "." || p === "..")) return null;
    const p = resolve(root, ...parts);
    return p.startsWith(root + sep) ? p : null;
  };
  const parse = (id) => {
    const m = /^run:([^/]+)\/([^/]+)\/([^/]+)$/.exec(id || "");
    return m && listed(m[3]) ? { rel: m[1], run: m[2], file: m[3], path: inside(m[1], m[2], m[3]) } : null;
  };
  const readAt = (path, pos, n) => {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(n);
      return buf.subarray(0, readSync(fd, buf, 0, n, pos)).toString("utf8");
    } finally {
      closeSync(fd);
    }
  };

  /** rows (lines after the header) and columns of a CSV, counted once per size and mtime; read asynchronously, a
   * chunk at a time, so counting a big dataset never stalls the live backend's other answers */
  async function shape(path, st) {
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = rowsCache.get(path);
    if (hit?.key === key) return hit;
    let lines = 0;
    let last = 10;
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(CHUNK);
      for (let pos = 0, n; (n = (await fh.read(buf, 0, CHUNK, pos)).bytesRead) > 0; pos += n) {
        for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
        last = buf[n - 1];
      }
    } finally {
      await fh.close();
    }
    if (st.size && last !== 10) lines++;           // a last line without its newline still counts
    const head = st.size ? readAt(path, 0, Math.min(st.size, 8192)).split("\n")[0] : "";
    const out = { key, rows: Math.max(0, lines - 1), columns: head ? head.replace(/\r$/, "").split(",") : [] };
    rowsCache.set(path, out);
    return out;
  }

  function runMeta(dir) {
    try {
      return JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    } catch {
      return {};
    }
  }

  async function datasets() {
    const out = [];
    if (!root || !existsSync(root)) return out;
    const seen = new Map();
    for (const rel of readdirSync(root)) {
      const rd = join(root, rel);
      if (!PART.test(rel) || !statSync(rd).isDirectory()) continue;
      for (const run of readdirSync(rd)) {
        const dir = join(rd, run);
        if (!PART.test(run) || !statSync(dir).isDirectory()) continue;
        const files = readdirSync(dir).filter(listed);
        if (!files.length) continue;
        const meta = runMeta(dir);
        const keep = existsSync(join(dir, "keep"));
        for (const f of files) {
          const path = join(dir, f);
          const st = statSync(path);
          const name = original(f);
          const kind = name.split(".").pop().toLowerCase();
          const sh = kind === "csv" ? await shape(path, st).catch(() => ({ rows: null, columns: [] })) : { rows: null, columns: [] };
          if (rowsCache.has(path)) seen.set(path, rowsCache.get(path));
          out.push({ id: `run:${rel}/${run}/${f}`, source: "ran", release: rel, run, pod: meta.pod ?? null,
            node: meta.node ?? null, image: meta.image ?? null, started: meta.started ?? null, file: name, kind,
            feature: featureOf(name), bytes: st.size, mtime: Math.round(st.mtimeMs / 1000), rows: sh.rows,
            columns: sh.columns, keep });
        }
      }
    }
    rowsCache = seen;                            // forget the files that are gone
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  async function preview(q) {
    const d = parse(q.get("id"));
    if (!d?.path || !existsSync(d.path)) return [404, { detail: "no such dataset" }];
    const n = Math.max(1, Math.min(Number(q.get("n") || 20), 200));
    const st = statSync(d.path);
    const name = original(d.file);
    if (BINARY.test(name)) return [200, { id: q.get("id"), file: name, bytes: st.size, binary: true, columns: [], head: [], tail: [], rows: null }];
    // a CSV: its columns and rows; any other text (a log): its first and last lines
    const csv = /\.csv$/i.test(name);
    const { rows, columns } = csv ? await shape(d.path, st) : { rows: null, columns: ["line"] };
    const row = csv ? (l) => l.replace(/\r$/, "").split(",") : (l) => [l.replace(/\r$/, "")];
    const skip = csv ? 1 : 0;
    let head;
    let tail;
    if (st.size <= 2 * EDGE) {
      const lines = readAt(d.path, 0, st.size).split("\n").slice(skip).filter(Boolean);
      head = lines.slice(0, n);
      tail = lines.length > n ? lines.slice(Math.max(n, lines.length - n)) : [];
    } else {
      head = readAt(d.path, 0, EDGE).split("\n").slice(skip, -1).filter(Boolean).slice(0, n);
      tail = readAt(d.path, st.size - EDGE, EDGE).split("\n").slice(1).filter(Boolean).slice(-n);
    }
    // ponytail: commas split cells; the DU loggers never quote. A quoting CSV needs a real parser here
    return [200, { id: q.get("id"), file: name, bytes: st.size, columns, rows, head: head.map(row), tail: tail.map(row) }];
  }

  /** "<release>/<run>" -> its directory, or null */
  const runDir = (s) => {
    const m = /^([^/]+)\/([^/]+)$/.exec(s || "");
    const p = m && inside(m[1], m[2]);
    return p && existsSync(p) && statSync(p).isDirectory() ? p : null;
  };

  async function api(method, path, q, body) {
    if (!path.startsWith("/api/ai/")) return null;
    if (method === "GET" && path === "/api/ai/datasets") return [200, { runs_dir: Boolean(root && existsSync(root)), datasets: await datasets() }];
    if (method === "GET" && path === "/api/ai/datasets/preview") return preview(q);
    if (method === "GET" && path === "/api/ai/datasets/file") {
      const d = parse(q.get("id"));
      if (!d?.path || !existsSync(d.path)) return [404, { detail: "no such dataset" }];
      return [200, { $file: d.path, $name: original(d.file) }];
    }
    if (method === "POST" && path === "/api/ai/runs/keep") {
      const dir = runDir(body?.run);
      if (!dir) return [404, { detail: "no such run" }];
      const marker = join(dir, "keep");
      if (body.keep) writeFileSync(marker, `${new Date().toISOString()}\n`);
      else if (existsSync(marker)) unlinkSync(marker);
      return [200, { run: body.run, keep: Boolean(body.keep) }];
    }
    if (method === "DELETE" && path === "/api/ai/runs") {
      const dir = runDir(q.get("run"));
      if (!dir) return [404, { detail: "no such run" }];
      rmSync(dir, { recursive: true, force: true });
      return [200, { run: q.get("run"), deleted: true }];
    }
    return [404, { detail: `AI studio has no ${method} ${path}` }];
  }

  return { api, datasets };
}

/** a { $file, $name } answer, streamed: the gate (dev.mjs) and the live service (ran-serve.mjs) both send files so.
 * Never throws: a file gone since the listing is a 404, a cancelled download closes the file. */
export async function sendFile(res, out) {
  const fh = await open(out.$file, "r").catch(() => null);
  if (!fh) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ detail: "no such dataset" }));
  }
  const st = await fh.stat();
  const name = String(out.$name).replace(/[^\w.-]/g, "_");
  res.writeHead(200, {
    "Content-Type": /\.csv$/i.test(name) ? "text/csv" : "application/octet-stream",
    "Content-Length": st.size,
    "Content-Disposition": `attachment; filename="${name}"`,
    "Cache-Control": "no-store",
  });
  await pipeline(fh.createReadStream(), res).catch(() => {});
}
