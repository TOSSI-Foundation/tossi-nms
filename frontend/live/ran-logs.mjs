// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0
//
// The RAN Logs page's calls and every run's files kept (operator 2026-11-14: "in my logs section nothing is showing:
// add logs, and every run's logs should be saved, including the csv, npz (ISAC) files a stack generates").
//
//   GET /api/logs/telemetry ?layers=phy,mac,..&since_s=&limit=&rnti=|ue=   each layer's metrics the gNBs stream, as records
//   GET /api/logs/sources                                                 the live logs (app log, console) and every saved run's files
//   GET /api/logs/file ?src=&lines=&window_mb=&levels=E,W&layers=        the newest lines of one of them, parsed
//
// Runs: every minute each running RAN pod's files (its app log folder and the folders its environment names for output:
// *.log *.csv *.npz *.npy *.json *.jsonl *.pcap *.txt) are copied to TOSSI_RAN_RUNS_DIR/<release>/<start>_<pod>/; a
// container that restarted has its previous console kept too. The newest KEEP_RUNS runs of each release stay, and the
// runs AI studio keeps (ran-ai.mjs).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const RUNS_DIR = process.env.TOSSI_RAN_RUNS_DIR || "";
const KEEP_RUNS = Number(process.env.TOSSI_RAN_KEEP_RUNS || 30);
const MAX_FILE = 256 << 20;                 // a bigger file: its newest 64 MB (a log) — never more per file
const LOG_TAIL = 64 << 20;
const KEEP = /\.(log|csv|npz|npy|json|jsonl|pcap|txt)$/i;
const BINARY = /\.(npz|npy|pcap)$/i;
const LOGLIKE = /\.(log|txt|out)$/i;        // appended to as they grow; data files (CSV...) are copied whole, atomically
const TEL_MAX = 20000;
const TEL_AGE_S = 3600;
// a metrics report's section -> the page's layer (OCUDU names them by layer: cells = the scheduler, du_low = PHY, ...)
const LAYER_OF = [
  [/^cells$|sched/i, "mac"], [/du_low|upper_phy|lower_phy|^phy/i, "phy"], [/rlc/i, "rlc"], [/pdcp/i, "pdcp"],
  [/rrc|ngap|cu_cp|f1ap|e1ap/i, "rrc"], [/^ru$|^ru_|ofh|fronthaul/i, "ru"], [/app|executor|resource/i, "app"],
];
export const layerOf = (k) => (LAYER_OF.find(([rx]) => rx.test(k)) || [])[1] || null;
const safe = (s) => String(s || "x").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
const mbps = (b) => (b == null ? "-" : `${(b / 1e6).toFixed(1)} Mb/s`);
const short = (v) => {
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}...` : s;
};
const ANSI = /\x1b\[[0-9;]*m/g;

/** The newest `keep` runs of each release stay, every run AI studio was told to keep (its `keep` file): a dataset
 *  someone trains on is never pruned under them, and every run of a pod still running (`active`, run directories). */
export function prune(dir, keep, active = new Set()) {
  if (!existsSync(dir)) return;
  for (const rel of readdirSync(dir)) {
    const rd = join(dir, rel);
    if (!statSync(rd).isDirectory()) continue;
    const runs = readdirSync(rd).filter((r) => !existsSync(join(rd, r, "keep"))).sort().reverse();
    for (const old of runs.slice(keep).filter((r) => !active.has(join(rd, r)))) rmSync(join(rd, old), { recursive: true, force: true });
  }
}

export function makeLogs({ procs, ctx, run, LOG_LINE, say = console.log }) {
  const tel = [];                              // newest last
  const seenLayers = new Set();
  const push = (r) => {
    tel.push(r);
    seenLayers.add(r.layer);
    const old = r.t - TEL_AGE_S;
    while (tel.length > TEL_MAX || (tel.length && tel[0].t < old)) tel.shift();
  };

  /** One metrics report of one gNB, kept as records by layer. */
  function telemetry(endpoint, msg) {
    const t = Date.now() / 1000;
    for (const [k, v] of Object.entries(msg || {})) {
      if (k === "timestamp" || v == null) continue;
      const layer = layerOf(k);
      if (!layer) continue;
      if (k === "cells" && Array.isArray(v)) {
        for (const c of v) {
          const cm = c.cell_metrics || {};
          const ul = c.ue_list || [];
          push({ t, endpoint, layer, kind: "cell", summary: `PCI ${cm.pci}: ${ul.length} UE, PRACH ${cm.total_prach_preambles ?? 0}, `
            + `latency ${cm.average_latency ?? "-"} us`, data: cm });
          for (const u of ul)
            push({ t, endpoint, layer, kind: "ue", rnti: u.rnti, ue: u.ue, data: u,
              summary: `UE 0x${Number(u.rnti).toString(16)}: CQI ${u.cqi ?? "-"}, MCS ${u.dl_mcs ?? "-"}/${u.ul_mcs ?? "-"}, `
                + `DL ${mbps(u.dl_brate)}, UL ${mbps(u.ul_brate)}` });
        }
      } else push({ t, endpoint, layer, kind: "proc", summary: `${k}: ${short(v)}`, data: v });
    }
  }

  // ---- the files ----------------------------------------------------------------------------------------- //
  const kexec = (p, sh, opts = {}) => run("kubectl", [...ctx(), "exec", "-n", p.namespace, p.id, "--", "sh", "-c", sh],
    { maxBuffer: 300 << 20, ...opts });
  // the log the gNB writes now: its dated run directory's `current`, when the chart keeps old logs (as ueLines)
  const nowFile = (f) => `f="${f}"; c="$(dirname "$f")/current/$(basename "$f")"; [ -f "$c" ] && f="$c"`;

  function parse(text, levels, layers) {
    const want = levels ? new Set(levels.split(",").filter(Boolean)) : null;
    const lay = layers ? new Set(layers.split(",").filter(Boolean).map((x) => x.toLowerCase())) : null;
    const counts = {};
    const out = [];
    for (const raw of text.split("\n")) {
      const line = raw.replace(ANSI, "");
      if (!line.trim()) continue;
      const m = LOG_LINE.exec(line);
      const e = m ? { t: m[1], layer: m[2], level: m[3], text: m[4] } : { t: "", layer: "", level: "", text: line };
      if (e.layer) counts[e.layer] = (counts[e.layer] || 0) + 1;
      if (want && !want.has(e.level)) continue;
      if (lay && e.layer && !lay.has(e.layer.toLowerCase())) continue;
      out.push(e);
    }
    return { out, counts };
  }

  function runs() {
    const out = [];
    if (!RUNS_DIR || !existsSync(RUNS_DIR)) return out;
    for (const rel of readdirSync(RUNS_DIR)) {
      const rd = join(RUNS_DIR, rel);
      if (!statSync(rd).isDirectory()) continue;
      for (const r of readdirSync(rd).sort().reverse()) {
        const dir = join(rd, r);
        if (!statSync(dir).isDirectory()) continue;
        for (const f of readdirSync(dir).sort()) {
          if (f === "run.json") continue;
          const st = statSync(join(dir, f));
          out.push({ id: `run:${rel}/${r}/${f}`, label: `${rel} · run ${r.split("_")[0]} · ${f}`, size: st.size,
            path: join(dir, f), proc: `run:${rel}/${r}` });
        }
      }
    }
    return out;
  }

  async function sources() {
    const live = [];
    for (const p of procs.values()) {
      if (p.log_file) {
        const r = await kexec(p, `${nowFile(p.log_file)}; stat -c %s "$f" 2>/dev/null || echo 0`).catch(() => ({ stdout: "0" }));
        live.push({ id: `${p.id}:app log`, label: `${p.release || p.id} · app log (live)`, size: Number(r.stdout.trim()) || 0,
          path: p.log_file, proc: p.id });
      }
      live.push({ id: `${p.id}:console`, label: `${p.release || p.id} · console (live)`, size: 0, proc: p.id });
    }
    return { sources: [...live, ...runs()] };
  }

  function tailLocal(path, bytes) {
    const size = statSync(path).size;
    const n = Math.min(size, bytes);
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(n);
      readSync(fd, buf, 0, n, size - n);
      return { size, text: buf.toString("utf8"), scanned: n };
    } finally {
      closeSync(fd);
    }
  }

  async function file(q) {
    const src = q.get("src") || "";
    const lines = Math.min(Number(q.get("lines") || 500), 5000);
    const bytes = Math.min(Number(q.get("window_mb") || 8), 64) << 20;
    const levels = q.get("levels") || "";
    const layers = q.get("layers") || "";
    const reply = (text, size, scanned, path) => {
      const { out, counts } = parse(text, levels, layers);
      return [200, { entries: out.slice(-lines), matched: out.length, layers: counts, size, scanned, path }];
    };
    if (src.startsWith("run:")) {                        // a saved run's file
      const rel = src.slice(4);
      if (!RUNS_DIR || rel.includes("..")) return [404, { detail: "no such saved file" }];
      const path = join(RUNS_DIR, rel);
      if (!existsSync(path)) return [404, { detail: "no such saved file" }];
      if (BINARY.test(path)) {
        const size = statSync(path).size;
        return [200, { entries: [{ t: "", layer: "", level: "I", text: `binary file (${path.split(".").pop()}), ${size} bytes, `
          + `saved at ${path}` }], matched: 1, layers: {}, size, scanned: 0, path }];
      }
      const { size, text, scanned } = tailLocal(path, bytes);
      return reply(text, size, scanned, path);
    }
    const [pid, kind] = [src.slice(0, src.lastIndexOf(":")), src.slice(src.lastIndexOf(":") + 1)];
    const p = [...procs.values()].find((x) => x.id === pid);
    if (!p) return [404, { detail: `${pid} is not running (its saved runs are listed under run:)` }];
    if (kind === "console") {
      const r = await run("kubectl", [...ctx(), "logs", "-n", p.namespace, p.id, `--tail=${lines * 4}`], { maxBuffer: 64 << 20 })
        .catch((e) => ({ stdout: e.stdout || "" }));
      return reply(r.stdout, r.stdout.length, r.stdout.length, `kubectl logs ${p.id}`);
    }
    if (!p.log_file) return [404, { detail: `${p.id} writes no app log (its config names none)` }];
    // some levels only (the console's error and warning counts, a filtered view): grep them in the pod, so a busy gNB's
    // window of info and debug lines never crosses kubectl exec to be parsed here. The tag counts then cover those lines.
    const lv = levels.split(",").filter((x) => /^[IWED]$/.test(x));
    const pre = lv.length && lv.length < 4 ? ` | grep -E '\\] \\[(${lv.join("|")})\\] '` : "";
    const r = await kexec(p, `${nowFile(p.log_file)}; stat -c %s "$f"; tail -c ${bytes} "$f"${pre}; true`).catch((e) => ({ stdout: e.stdout || "" }));
    const [first, ...rest] = r.stdout.split("\n");
    const text = rest.join("\n");
    return reply(text, Number(first) || 0, text.length, p.log_file);
  }

  // ---- every run's files, saved ---------------------------------------------------------------------------- //
  const copied = new Map();                    // run dir + file -> how much of the pod's file the copy has (bytes)
  const restarts = new Map();                  // pod uid -> restarts seen
  async function ranPods() {
    try {
      const { stdout } = await run("kubectl", [...ctx(), "get", "pods", "-A", "-l", "app.kubernetes.io/name", "-o", "json"],
        { maxBuffer: 64 << 20 });
      return JSON.parse(stdout).items.filter((p) => /tossi-ran|gnb|^du$|isac|sensing|ocudu/i.test(p.metadata.labels?.["app.kubernetes.io/name"] || ""));
    } catch {
      return [];
    }
  }
  async function save() {
    if (!RUNS_DIR) return;
    const live = new Set();                    // the run directories of the pods there now: never pruned
    for (const pod of await ranPods()) {
      const md = pod.metadata;
      const started = pod.status?.startTime;
      if (!started) continue;
      const proc = [...procs.values()].find((x) => x.id === md.name && x.namespace === md.namespace);
      const p = { id: md.name, namespace: md.namespace };
      const rel = safe(md.labels?.["app.kubernetes.io/instance"] || md.name);
      const dir = join(RUNS_DIR, rel, `${started.replace(/[:]/g, "-")}_${safe(md.name)}`);
      live.add(dir);
      mkdirSync(dir, { recursive: true });
      const meta = join(dir, "run.json");
      if (!existsSync(meta))
        writeFileSync(meta, JSON.stringify({ release: rel, pod: md.name, namespace: md.namespace, started,
          image: pod.spec.containers?.[0]?.image, node: pod.spec.nodeName }, null, 1));
      // a container that restarted: its previous console (a crash's last words) is kept
      const rc = (pod.status?.containerStatuses || []).reduce((a, c) => a + (c.restartCount || 0), 0);
      if (rc > (restarts.get(md.uid) ?? 0)) {
        const r = await run("kubectl", [...ctx(), "logs", "-n", md.namespace, md.name, "--previous", "--tail=5000"],
          { maxBuffer: 64 << 20 }).catch((e) => ({ stdout: e.stdout || "" }));
        if (r.stdout) writeFileSync(join(dir, `console-before-restart-${rc}.log`), r.stdout);
      }
      restarts.set(md.uid, rc);
      if (pod.status?.phase !== "Running") continue;
      // its folders: the app log's, and every folder its environment names for output (recordings, data, out)
      const env = (pod.spec.containers || []).flatMap((c) => c.env || []);
      const dirs = new Set([proc?.log_file ? dirname(proc.log_file) : "/var/log/tossi-ran"]);
      for (const e of env)
        if (/DIR|PATH|RECORD|OUTPUT|DATA|LOG/i.test(e.name) && /^\/[\w./-]+$/.test(e.value || "") && !/^\/(usr|bin|lib|etc|proc|sys|dev)\b/.test(e.value))
          dirs.add(e.value);
      const find = [...dirs].map((d) => `[ -d "${d}" ] && find "${d}" -maxdepth 2 -type f -exec stat -c '%s %n' {} + 2>/dev/null`).join("; ");
      const ls = await kexec(p, `${find}; true`).catch(() => ({ stdout: "" }));
      for (const row of ls.stdout.split("\n")) {
        const m = /^(\d+) (\/.+)$/.exec(row.trim());
        if (!m || !KEEP.test(m[2]) || !/^\/[\w.\/-]+$/.test(m[2])) continue;   // plain paths only: they go into a shell
        const [size, path] = [Number(m[1]), m[2]];
        const key = `${dir}|${path}`;
        const dst = join(dir, safe(path.replace(/^\//, "").replace(/\//g, "__")));
        if (copied.get(key) === size && existsSync(dst)) continue;   // copied, and not deleted since
        const have = copied.get(key);
        // a growing log: only its new bytes, appended (a busy gNB writes ~40 MB a minute: copying it whole every round
        // is what loaded this service). A rotated or truncated file, a gap past LOG_TAIL, or a copy past MAX_FILE is
        // copied afresh below.
        if (have != null && size > have && size - have <= LOG_TAIL && LOGLIKE.test(path) && existsSync(dst)
            && statSync(dst).size + (size - have) <= MAX_FILE) {
          const r = await kexec(p, `tail -c +${have + 1} "${path}" | head -c ${size - have}`, { encoding: "buffer" }).catch(() => null);
          if (!r) continue;
          appendFileSync(dst, r.stdout);
          copied.set(key, have + r.stdout.length);
          continue;
        }
        const big = size > MAX_FILE || (have != null && LOGLIKE.test(path) && size > LOG_TAIL);
        if (big && BINARY.test(path)) continue;          // a huge capture is listed by the stack, never copied whole
        // a big CSV keeps its header line above its newest rows (the first, partial line of the tail dropped)
        const sh = !big ? `cat "${path}"` : /\.csv$/i.test(path)
          ? `head -n 1 "${path}"; tail -c ${LOG_TAIL} "${path}" | tail -n +2` : `tail -c ${LOG_TAIL} "${path}"`;
        const r = await kexec(p, sh, { encoding: "buffer" }).catch(() => null);
        if (!r) continue;
        // whole or not at all: a download or a training job reading the copy never sees it half written
        writeFileSync(`${dst}.part`, r.stdout);
        renameSync(`${dst}.part`, dst);
        copied.set(key, size);
      }
    }
    prune(RUNS_DIR, KEEP_RUNS, live);
  }
  if (RUNS_DIR) {
    try {
      mkdirSync(RUNS_DIR, { recursive: true });
      const tick = () => save().catch((e) => say(`runs not saved this round: ${e?.message ?? e}`));
      setTimeout(tick, 10_000).unref();
      setInterval(tick, 60_000).unref();
    } catch (e) {
      say(`runs are not saved: ${RUNS_DIR} cannot be written (${e?.message ?? e})`);
    }
  }

  /** The Logs page's calls; null for any other path. */
  async function api(method, path, q) {
    if (method !== "GET") return null;
    if (path === "/api/logs/telemetry") {
      const layers = new Set((q.get("layers") || "").split(",").filter(Boolean));
      const since = Date.now() / 1000 - Number(q.get("since_s") || 120);
      const limit = Math.min(Number(q.get("limit") || 500), 5000);
      const rq = q.get("rnti");
      const rnti = rq == null || rq === "" ? null : rq.startsWith("0x") ? parseInt(rq, 16) : Number(rq);
      const ue = q.get("ue") == null || q.get("ue") === "" ? null : Number(q.get("ue"));
      const win = tel.filter((r) => r.t >= since);
      const counts = {};
      for (const r of win) counts[r.layer] = (counts[r.layer] || 0) + 1;
      const sel = win.filter((r) => (!layers.size || layers.has(r.layer)) && (rnti == null || r.rnti === rnti)
        && (ue == null || r.ue === ue));
      return [200, { records: sel.slice(-limit), counts, available: [...seenLayers] }];
    }
    if (path === "/api/logs/sources") return [200, await sources()];
    if (path === "/api/logs/file") return file(q);
    return null;
  }

  return { telemetry, api, save, parse };
}
