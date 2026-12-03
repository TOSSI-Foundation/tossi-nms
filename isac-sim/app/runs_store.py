# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Recording a Simulation session, so a run can be looked at after it has finished.

Bringing up the stack produced a lot and kept none of it. The DU's metrics scrolled past in
its log, the Sionna channel's samples lived in a 120-deep deque, the receiver walked its path
and left nothing behind, and stopping the run took all of it with it. Two runs of the same
scene could not be compared, because the first one no longer existed.

A run is one session: from bringing the stack up to stopping it, against one scene.

What goes where. SQLite holds the record — what ran, when, against which scene and config,
and the summary you sort a list by — because that is what a list of runs needs to be fast and
consistent. Everything bulky sits beside it as files: logs as text, series as JSON lines,
frames as JPEGs, the movement as an MP4. Neither is served by the other's strengths; a log is
not a row, and a run list is not a directory scan.

Sampling runs in a thread while the run is live, because the DU's log and the channel's
telemetry are both moving and a snapshot taken at the end would only hold the last second of
either.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parents[1]
RUNS_DIR = Path(os.environ.get("SKYLINE_RUNS", Path(os.environ.get("SKYLINE_WORK_DIR", ROOT / "work")) / "_runs"))
DB_PATH = RUNS_DIR / "runs.db"

# One frame a second while a receiver walks is plenty — the tracer publishes at about that
# rate — and the video is played back faster than real time so a lap is watchable.
VIDEO_FPS = 4
SAMPLE_INTERVAL_S = 1.0

# How often a running run keeps a copy of the component logs. These are whole files rewritten
# each time rather than appends, so this is deliberately far slower than the sample interval:
# the point is that an abandoned run holds something, not that it holds the latest line.
LOG_SNAPSHOT_INTERVAL_S = 60.0

_LOCK = threading.Lock()


def _connect() -> sqlite3.Connection:
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    cx = sqlite3.connect(DB_PATH, timeout=10)
    cx.row_factory = sqlite3.Row
    cx.execute("PRAGMA journal_mode=WAL")       # a reader must not block the sampler
    cx.execute(
        """CREATE TABLE IF NOT EXISTS runs (
             id           TEXT PRIMARY KEY,
             scene_id     TEXT,
             scene_name   TEXT,
             label        TEXT,
             started      REAL NOT NULL,
             ended        REAL,
             state        TEXT NOT NULL,
             du_config    TEXT,
             params       TEXT,
             summary      TEXT,
             -- Which part produced this run: 'sim' for a live-stack session, 'sensing' or
             -- 'comm' for an ISAC run. They share no KPIs, so they are listed apart rather
             -- than interleaved by time.
             kind         TEXT NOT NULL DEFAULT 'sim'
           )"""
    )
    # A table created before `kind` existed needs it added. Checked against the table's own
    # schema rather than by catching the error: sqlite reports a duplicate column and a broken
    # statement alike, and swallowing both would hide a real mistake.
    cols = {r["name"] for r in cx.execute("PRAGMA table_info(runs)")}
    if "kind" not in cols:
        cx.execute("ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'sim'")
    cx.execute("CREATE INDEX IF NOT EXISTS runs_started ON runs (started DESC)")
    cx.execute("CREATE INDEX IF NOT EXISTS runs_kind ON runs (kind, started DESC)")
    return cx


# What new_run() mints: 20261012-103000-3fa9c1. Every id the store has issued has this shape.
_RUN_ID = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}")


class BadRunId(ValueError):
    """A run id that is not one this store could have issued."""


def run_dir(run_id: str) -> Path:
    """The run's folder. Refuses anything that is not a run id.

    run_id arrives straight from the URL. Joined unchecked, ".." made RUNS_DIR/.. - the whole
    scene store - and DELETE /api/recordings/.. handed that to rmtree.
    """
    if not isinstance(run_id, str) or not _RUN_ID.fullmatch(run_id):
        raise BadRunId(f"not a run id: {run_id!r}")
    return RUNS_DIR / run_id


def _row_to_dict(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in ("params", "summary"):
        try:
            d[k] = json.loads(d[k]) if d[k] else {}
        except (TypeError, ValueError):
            d[k] = {}
    d["duration_s"] = round((d["ended"] or time.time()) - d["started"], 1)
    p = run_dir(d["id"])
    d["has_video"] = (p / "movement.mp4").exists()
    d["frames"] = len(list((p / "frames").glob("*.jpg"))) if (p / "frames").is_dir() else 0
    return d


def _write_log_files(d: Path, logs: Optional[dict]) -> list[str]:
    """Put each component's log in the run directory. Returns the names actually written."""
    out = []
    for name, lines in (logs or {}).items():
        if not lines:
            continue
        try:
            (d / f"{name}.log").write_text("\n".join(lines) + "\n")
            out.append(name)
        except OSError:
            # A log that cannot be written is not a reason to stop recording the run - the
            # numbers are the point and they are still being collected.
            pass
    return out


def write_logs(run_id: str, sources: dict) -> list[str]:
    """Snapshot the component logs of a running run.

    Separate from stop_run because a run is not always stopped. Reading a log can fail or
    hang on a process that is going down, which is exactly when this runs, so nothing here is
    allowed to raise into the recorder loop.
    """
    getter = (sources or {}).get("logs")
    if not getter:
        return []
    try:
        logs = getter()
    except Exception:
        return []
    d = run_dir(run_id)
    if not d.is_dir():
        return []
    return _write_log_files(d, logs)


class Recorder:
    """Samples a live run. One at a time: a run is the whole stack, and there is one stack."""

    def __init__(self) -> None:
        self.run_id: Optional[str] = None
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._sources: dict = {}

    def is_recording(self) -> bool:
        return self.run_id is not None

    def start(self, run_id: str, sources: dict) -> None:
        self.stop()
        self.run_id = run_id
        self._sources = sources
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=3)
        self._thread = None
        self.run_id = None

    def _loop(self) -> None:
        """Append what changed, once a second, until asked to stop.

        Only new KPI samples are written: the DU's log is re-read each time and would
        otherwise be recorded again from the top on every tick.
        """
        rid = self.run_id
        if not rid:
            return
        d = run_dir(rid)
        d.mkdir(parents=True, exist_ok=True)
        seen_kpi: set = set()
        seen_seq: set = set()
        next_logs = 0.0
        while not self._stop.is_set():
            # Before the samples, so a run that has only just started still has the logs
            # covering its own bring-up rather than waiting a minute for the first copy.
            if time.monotonic() >= next_logs:
                next_logs = time.monotonic() + LOG_SNAPSHOT_INTERVAL_S
                write_logs(rid, self._sources)
            # A plain sampler, for a stack whose numbers are not shaped like Simulation's.
            # The three sources below walk per-UE lists and sequence numbers that only the
            # Simulation stack produces; an NTN run passes this instead and nothing else.
            try:
                fn = self._sources.get("sample")
                if fn:
                    s = fn()
                    if s:
                        s["t"] = time.time()
                        with (d / "telemetry.jsonl").open("a") as f:
                            f.write(json.dumps(s) + "\n")
            except Exception:
                pass
            # A run's timeline. The source returns only what is new since it was last asked -
            # that is its job, not the recorder's, because only it knows what it has handed over
            # already. Without it a pass keeps its geometry and loses everything that happened.
            try:
                fn = self._sources.get("events")
                if fn:
                    for e in (fn() or []):
                        with (d / "events.jsonl").open("a") as f:
                            f.write(json.dumps(e) + "\n")
            except Exception:
                pass
            try:
                kpi = (self._sources.get("kpi") or dict)()
                with (d / "kpi.jsonl").open("a") as f:
                    for ue in kpi.get("ues", []):
                        for s in ue.get("samples", []):
                            key = (s.get("ue"), s.get("t"))
                            if key in seen_kpi or not s.get("t"):
                                continue
                            seen_kpi.add(key)
                            f.write(json.dumps(s) + "\n")
            except Exception:
                pass
            # The downlink measurement. Sampled rather than parsed afterwards because the
            # UE log carries no timestamps at all, so a finished run cannot be joined to the
            # channel that produced it. The stamp is when this saw the value, which is late
            # by up to one tick.
            try:
                sample = (self._sources.get("ue_sinr") or dict)()
                if sample:
                    sample["t"] = time.time()
                    with (d / "ue_kpi.jsonl").open("a") as f:
                        f.write(json.dumps(sample) + "\n")
            except Exception:
                pass
            try:
                live = (self._sources.get("live") or dict)()
                with (d / "telemetry.jsonl").open("a") as f:
                    for s in live.get("samples", []):
                        if s.get("seq") in seen_seq:
                            continue
                        seen_seq.add(s["seq"])
                        f.write(json.dumps(s) + "\n")
            except Exception:
                pass
            self._stop.wait(SAMPLE_INTERVAL_S)


RECORDER = Recorder()


def open_run_id() -> Optional[str]:
    """The run the DB thinks is open, if any.

    The page keeps the id in a ref, which a reload or a backend restart loses while the row
    stays open. Asking the store is how the page gets it back.
    """
    with _connect() as cx:
        r = cx.execute(
            "SELECT id FROM runs WHERE state='recording' ORDER BY started DESC LIMIT 1"
        ).fetchone()
    return r[0] if r else None


def close_orphans() -> list[str]:
    """Finalise runs left open by a process that went away.

    A run is closed by stop_run(), which the page calls. If the page is gone - reload, restart,
    a tab closed mid-run - the row stays at 'recording' forever, the summary is never written,
    the video is never built, and the next start is refused with 409. Everything needed to
    finish them is already on disk, so finish them.

    Only orphans: a run the Recorder is actually holding is live and left alone.
    """
    closed = []
    with _connect() as cx:
        rows = cx.execute("SELECT id FROM runs WHERE state='recording'").fetchall()
    for (rid,) in rows:
        if RECORDER.run_id == rid and RECORDER.is_recording():
            continue                      # genuinely live
        try:
            stop_run(rid, {})
            closed.append(rid)
        except Exception:                 # noqa: BLE001 - one bad row must not block the rest
            continue
    return closed




def start_run(scene_id: Optional[str], scene_name: Optional[str], label: Optional[str],
              du_config: Optional[str], params: dict, sources: dict,
              kind: str = "sim") -> dict:
    rid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    d = run_dir(rid)
    (d / "frames").mkdir(parents=True, exist_ok=True)
    with _LOCK, _connect() as cx:
        cx.execute(
            "INSERT INTO runs (id, scene_id, scene_name, label, started, state, du_config,"
            " params, summary, kind) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (rid, scene_id, scene_name, label, time.time(), "recording", du_config,
             json.dumps(params or {}), json.dumps({}), kind),
        )
    RECORDER.start(rid, sources)
    return {"id": rid, "state": "recording"}


def add_frame(run_id: str, data: bytes) -> int:
    """One JPEG from the map. Numbered, so ffmpeg can read them as a sequence."""
    d = run_dir(run_id) / "frames"
    if not d.is_dir():
        raise FileNotFoundError(run_id)
    n = len(list(d.glob("*.jpg")))
    (d / f"{n:05d}.jpg").write_bytes(data)
    return n + 1


def _series(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text(errors="ignore").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def _make_video(d: Path) -> Optional[str]:
    """Frames into one file, if ffmpeg is here. Without it the frames are still the record."""
    frames = sorted((d / "frames").glob("*.jpg"))
    if len(frames) < 2 or not shutil.which("ffmpeg"):
        return None
    out = d / "movement.mp4"
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(VIDEO_FPS),
             "-i", str(d / "frames" / "%05d.jpg"),
             # yuv420p and an even-sided scale, or the file plays everywhere except a browser.
             "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt", "yuv420p",
             str(out)],
            timeout=180, check=True, capture_output=True,
        )
        return out.name
    except Exception:
        return None


def stop_run(run_id: str, logs: dict, extra: Optional[dict] = None,
             kind: str = "sim") -> dict:
    """Close the record: keep the logs as they stand, summarise, and build the video."""
    d = run_dir(run_id)
    if not d.is_dir():
        raise FileNotFoundError(run_id)
    if RECORDER.run_id == run_id:
        RECORDER.stop()

    _write_log_files(d, logs)

    kpi = _series(d / "kpi.jsonl")
    tel = _series(d / "telemetry.jsonl")

    def _stat(vals: list[float]) -> Optional[dict]:
        vals = [v for v in vals if v is not None]
        if not vals:
            return None
        return {"min": round(min(vals), 1), "max": round(max(vals), 1),
                "avg": round(sum(vals) / len(vals), 1), "n": len(vals)}

    n_events = (sum(1 for _ in (d / "events.jsonl").open())
                if (d / "events.jsonl").exists() else 0)

    summary = {
        "kpi_samples": len(kpi),
        "telemetry_samples": len(tel),
        "events": n_events,
        "rsrp_db": _stat([s.get("rsrp_db") for s in kpi]),
        "snr_db": _stat([s.get("snr_db") for s in kpi]),
        "gain_db": _stat([s.get("gain_db") for s in tel]),
        "paths": _stat([s.get("paths") for s in tel]),
        "logs": sorted(p.stem for p in d.glob("*.log")),
    }
    if extra:
        summary.update(extra)
    video = _make_video(d)
    summary["video"] = video
    summary["frames"] = len(list((d / "frames").glob("*.jpg")))

    with _LOCK, _connect() as cx:
        cx.execute("UPDATE runs SET ended=?, state=?, summary=? WHERE id=?",
                   (time.time(), "complete", json.dumps(summary), run_id))
    return {"id": run_id, "state": "complete", "summary": summary}


def record_run(kind: str, scene_id: Optional[str], scene_name: Optional[str], label: Optional[str], started: float,
               ended: Optional[float], state: str, du_config: Optional[str], params: dict, summary: dict,
               run_id: Optional[str] = None) -> str:
    """One finished simulation run (sensing, communication) as a row: settings in `params`, results, ground truth,
    file paths and warnings in `summary`. Bulky results stay in their files; the row records where. The id is
    minted here unless given (an existing result being indexed keeps one derived from its own time stamp)."""
    rid = run_id or (time.strftime("%Y%m%d-%H%M%S", time.localtime(started)) + "-" + uuid.uuid4().hex[:6])
    run_dir(rid)                                    # the id must be one this store could have issued
    with _connect() as cx:
        cx.execute("INSERT OR REPLACE INTO runs (id, scene_id, scene_name, label, started, ended, state, du_config, params, summary, kind) "
                   "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   (rid, scene_id, scene_name, label, started, ended, state, du_config,
                    json.dumps(params, default=str), json.dumps(summary, default=str), kind))
    return rid


def list_runs(limit: int = 50, kind: Optional[str] = None) -> list[dict]:
    """The newest runs, optionally of one kind only. None means every kind."""
    n = max(1, min(500, limit))
    with _connect() as cx:
        if kind:
            rows = cx.execute(
                "SELECT * FROM runs WHERE kind=? ORDER BY started DESC LIMIT ?",
                (kind, n)).fetchall()
        else:
            rows = cx.execute("SELECT * FROM runs ORDER BY started DESC LIMIT ?",
                              (n,)).fetchall()
    return [_row_to_dict(r) for r in rows]


def count_runs() -> dict:
    """How many of each kind, so the page can label its tabs without fetching both lists."""
    with _connect() as cx:
        rows = cx.execute("SELECT kind, COUNT(*) AS n FROM runs GROUP BY kind").fetchall()
    return {r["kind"] or "sim": r["n"] for r in rows}


def get_run(run_id: str) -> Optional[dict]:
    with _connect() as cx:
        r = cx.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
    if not r:
        return None
    d = _row_to_dict(r)
    p = run_dir(run_id)
    d["kpi"] = _series(p / "kpi.jsonl")
    d["telemetry"] = _series(p / "telemetry.jsonl")
    # What happened, in order. Empty for a run that kept no timeline.
    d["events"] = _series(p / "events.jsonl")
    return d


def read_log(run_id: str, source: str) -> Optional[list[str]]:
    # The name addresses a file in this run's directory and must not address anywhere else.
    if not source.isalnum():
        return None
    p = run_dir(run_id) / f"{source}.log"
    if not p.exists():
        return None
    return p.read_text(errors="ignore").splitlines()


def delete_run(run_id: str) -> bool:
    d = run_dir(run_id)                     # raises BadRunId before anything is touched
    with _connect() as cx:
        cur = cx.execute("DELETE FROM runs WHERE id=?", (run_id,))
        gone = cur.rowcount > 0
    shutil.rmtree(d, ignore_errors=True)
    return gone


# --------------------------------------------------------------------------- #
# The run's own record, in its folder (2026-11-12)
#
# The row is the index; the folder is the run. Each run keeps, in RUNS_DIR/<id>/:
#   run.json       the record: format, id, kind, scene, times, state, settings (params), environment,
#                  results (summary) and the list of the files below - readable without this app
#   result.json    the full result the page showed (sensing, communication, study), copied in so the run
#                  outlives the scene's own history (the scene keeps only its last 20 sensing results)
#   *.log          the logs (the job's own log; for a live run the steps, DU, CU, UE, publisher, ping)
#   events.jsonl   what happened, in order: {"t": epoch s, "msg": ..., "ok": bool}
#   + kind-specific files (a live run's frames, maps and videos; a communication run's channel).
# --------------------------------------------------------------------------- #
RECORD_FORMAT = "tossi-run/1"
_FILE_WHAT = {
    "run.json": "the run's record (settings, environment, results, files)",
    "result.json": "the full result",
    "channel.npz": "the traced channel of each UE position",
    "frames.jsonl": "every range-Doppler map's truth, estimate, tracks and detections",
    "maps.u8": "every range-Doppler map (8 bit, 0.25 dB steps)",
    "meta.json": "the recording's axes, scene and settings",
    "comm.json": "the DU scheduler's UE metrics and the keep-alive ping, over the run",
    "link.json": "the sensing receiver's link and radar parameters",
    "events.jsonl": "what happened, in order",
    "environment.json": "the software (commits) and configuration the run used",
    "job.log": "the job's own log",
    "live_map.mp4": "video: the map with the target", "live_rd.mp4": "video: the range-Doppler map",
    "live_graphs.mp4": "video: range and velocity over the run",
}


def save_record(run_id: str, *, copy: Optional[dict] = None, jsons: Optional[dict] = None,
                logs: Optional[dict] = None, events: Optional[list] = None,
                environment: Optional[dict] = None) -> list[str]:
    """Put a finished run's artifacts in its folder and write run.json. Never raises: the run stands without them."""
    written: list[str] = []
    try:
        d = run_dir(run_id)
        d.mkdir(parents=True, exist_ok=True)
        for name, src in (copy or {}).items():
            try:
                if src and Path(src).exists():
                    shutil.copy2(src, d / name)
                    written.append(name)
            except OSError:
                pass
        for name, obj in (jsons or {}).items():
            try:
                (d / name).write_text(json.dumps(obj, default=str, indent=1))
                written.append(name)
            except (OSError, TypeError, ValueError):
                pass
        written += [f"{n}.log" for n in _write_log_files(d, {k: [str(x) for x in v] for k, v in (logs or {}).items() if v})]
        if environment:
            try:
                (d / "environment.json").write_text(json.dumps(environment, default=str, indent=1))
            except OSError:
                pass
        if events:
            try:
                with open(d / "events.jsonl", "w") as fh:
                    for e in events:
                        fh.write(json.dumps(e, default=str) + "\n")
                written.append("events.jsonl")
            except OSError:
                pass
        write_manifest(run_id, environment=environment)
    except Exception:                                      # noqa: BLE001
        pass
    return written


def _read_json(p: Path) -> Optional[dict]:
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def run_files(run_id: str) -> list[dict]:
    d = run_dir(run_id)
    if not d.is_dir():
        return []
    out = []
    for p in sorted(d.iterdir()):
        if p.is_file() and not p.name.startswith(".") and p.name not in ("render.out",):
            what = _FILE_WHAT.get(p.name) or (f"log: {p.stem}" if p.suffix == ".log" else "")
            out.append({"name": p.name, "bytes": p.stat().st_size, "what": what})
    return out


def write_manifest(run_id: str, environment: Optional[dict] = None) -> Optional[dict]:
    """run.json: the row as a self-describing record, plus the folder's files. Keeps an earlier environment."""
    try:
        d = run_dir(run_id)
        r = get_run(run_id)
        if not r:
            return None
        d.mkdir(parents=True, exist_ok=True)
        old = {}
        if (d / "run.json").exists():
            try:
                old = json.loads((d / "run.json").read_text())
            except ValueError:
                old = {}
        rec = {"format": RECORD_FORMAT, "id": run_id, "kind": r.get("kind"),
               "scene": {"id": r.get("scene_id"), "name": r.get("scene_name")},
               "started": r.get("started"), "ended": r.get("ended"), "duration_s": r.get("duration_s"),
               "state": r.get("state"), "du_config": r.get("du_config"),
               "settings": r.get("params") or {}, "environment": environment or _read_json(d / "environment.json") or old.get("environment") or {},
               "results": r.get("summary") or {}, "files": run_files(run_id)}
        (d / "run.json").write_text(json.dumps(rec, default=str, indent=1))
        rec["files"] = run_files(run_id)                    # run.json itself now listed
        (d / "run.json").write_text(json.dumps(rec, default=str, indent=1))
        return rec
    except Exception:                                      # noqa: BLE001
        return None


def zip_run(run_id: str) -> Optional[Path]:
    """The run's folder as one zip (written to a temp file), for download."""
    import tempfile, zipfile
    d = run_dir(run_id)
    if not d.is_dir():
        return None
    write_manifest(run_id)
    fd, tmp = tempfile.mkstemp(suffix=".zip", prefix=f"run-{run_id}-")
    os.close(fd)
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(d.iterdir()):
            if p.is_file() and p.name not in ("render.out",):
                z.write(p, arcname=f"{run_id}/{p.name}")
    return Path(tmp)


def software_versions() -> dict:
    """Commit and branch of each software tree a run uses (skyline, the RAN, the UE, the ISAC receiver)."""
    home = Path.home()
    trees = {"tossi_isac_testbed": ROOT, "ocudu_ran": home / "madhav/rfsim_stack/OCUDU-RAN",
             "oai_ran": home / "madhav/rfsim_stack/OAI-RAN", "isac_node_nrue": home / "ISAC_node_nrUE"}
    out = {}
    for name, path in trees.items():
        try:
            c = subprocess.run(["git", "-C", str(path), "log", "-1", "--format=%h %cs"], capture_output=True, text=True, timeout=5)
            b = subprocess.run(["git", "-C", str(path), "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True, timeout=5)
            dirty = subprocess.run(["git", "-C", str(path), "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, timeout=10)
            if c.returncode == 0:
                h, day = (c.stdout.strip().split(" ") + [""])[:2]
                out[name] = {"commit": h, "date": day, "branch": b.stdout.strip(), "modified": bool(dirty.stdout.strip())}
        except Exception:                                  # noqa: BLE001
            continue
    return out
