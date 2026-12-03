# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""
Skyline ↔ sionna-map integration.

Drives the whole sionna-map pipeline from the web app, out-of-process in the Sionna
environment (~/sionna-rt-env), where shapely/trimesh/sionna live — those are NOT in
Skyline's own venv on purpose. The frontend only ever sees web-friendly outputs
(build stats, link budgets, a coverage overlay, live telemetry), never Mitsuba/PLY
files, honouring the platform rule that the ray tracer's native scene stays server-side.

Pipeline stages, each a step the UI can drive:

    Scene Package  --build-->  scene.xml + meshes     (build_scene.py)
                   --trace-->  per-UE link budget     (run_scene.py --json)
                --coverage-->  RadioMapSolver overlay (coverage.py)
                    --live-->  CIR streamed to the DU (live_channel.py)

Long stages run as JOBS on a single serialized worker (one Sionna process at a time,
so concurrent requests cannot exhaust VRAM). Endpoints return a job_id immediately and
the UI polls; pass {"wait": true} to block instead, which is what curl/scripts want.

Every built scene is a directory under backend/work/<scene_id>/ holding package.json,
meta.json, scene/ and (once computed) coverage.json — so scenes survive a restart and
can be listed, reopened and deleted.

Endpoints
  GET    /api/map/health                 -> env + module availability
  GET    /api/map/scenes                 -> [scene meta]
  GET    /api/map/scenes/{id}            -> one scene's meta
  GET    /api/map/scenes/{id}/package    -> the Scene Package it was built from
  GET    /api/map/scenes/{id}/coverage   -> the persisted coverage overlay
  DELETE /api/map/scenes/{id}            -> remove a scene
  POST   /api/map/build     {package, min_area?, ground_material?, terrain?,
                             fetch_overture?, wait?}
  POST   /api/map/trace     {scene_id, srate?|du_config?, max_depth?, tx?, wait?}
  POST   /api/map/coverage  {scene_id, samples?, cell_size?, max_depth?, vmin?, vmax?, wait?}
  GET    /api/map/jobs                   -> recent jobs
  GET    /api/map/jobs/{id}              -> one job (state, log, result)
  POST   /api/map/jobs/{id}/cancel       -> stop a queued or running stage
  GET    /api/map/du-configs             -> O-DU configs + the srate/carrier/bind each expects
  GET    /api/map/models                 -> uploaded meshes
  POST   /api/map/models                 -> upload a mesh (multipart)
  DELETE /api/map/models/{name}          -> remove one
  POST   /api/map/live/start {scene_id, mode?, du_config?, tx?, bind?, srate?, interval?, ...}
  GET    /api/map/live/status            -> running? + parsed per-step telemetry
  POST   /api/map/live/stop
"""
from __future__ import annotations

import base64
import json
import bisect
import math
import os
import queue
import re
import shutil
import subprocess
import signal
import threading
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Depends, APIRouter, File, Request, UploadFile
from fastapi.responses import JSONResponse, Response

# An endpoint the publisher can bind. Checked because these are passed to a subprocess.
_ZMQ_BIND = re.compile(r"^tcp://[\w.\-]+:\d{1,5}$")

from .auth import require_user  # noqa: E402

router = APIRouter(prefix="/api/map", tags=["sionna-map"],
                   dependencies=[Depends(require_user)])

# --------------------------------------------------------------------------- #
# Paths — resolved once, tolerant of either repo layout
# --------------------------------------------------------------------------- #
# isac-sim/app/sionna_bridge.py -> parents[1] == isac-sim/ (the TOSSI NMS port of skyline)
SKYLINE = Path(__file__).resolve().parents[1]
REPO = SKYLINE.parent


def _resolve_module_dir() -> Path:
    """The sionna-map module, vendored at skyline/sionna-map; falls back to a repo-level
    checkout one directory up so a bare clone of just this repo still resolves correctly."""
    env = os.environ.get("SKYLINE_SIONNA_MAP")
    candidates = [Path(env)] if env else []
    candidates += [SKYLINE / "sionna-map", REPO / "sionna-map"]
    for c in candidates:
        if (c / "scene_builder" / "build_scene.py").exists():
            return c.resolve()
    return (SKYLINE / "sionna-map").resolve()


MODULE = _resolve_module_dir()
SCENE_BUILDER = MODULE / "scene_builder"
WORK = Path(os.environ.get("SKYLINE_WORK_DIR", SKYLINE / "work"))
WORK.mkdir(parents=True, exist_ok=True)


def _resolve_live_channel() -> Optional[Path]:
    """OCUDU's live channel publisher — the last stage of the pipeline."""
    env = os.environ.get("SKYLINE_LIVE_CHANNEL")
    candidates = [Path(env)] if env else []
    candidates += [REPO / "OCUDU-RAN" / "utils" / "sionna" / "live_channel.py"]
    for c in candidates:
        if c.exists():
            return c.resolve()
    return None


LIVE_CHANNEL = _resolve_live_channel()

# Publishes one flat tap so a stopped channel does not leave the DU in a fade. It sits
# beside live_channel.py and shares its wire format.
FLATTEN_CHANNEL = (LIVE_CHANNEL.parent / "flatten_channel.py") if LIVE_CHANNEL else None

# Where O-DU YAML configs are looked for. The DU is the authority on sampling rate,
# carrier and the ZMQ endpoint the channel must publish to — guessing any of those
# means the DU discards every update without saying why.
# The RAN runs from its own checkout since the move to rfsimulator, so its configs are
# listed first and the old tree stays readable - reproducing a recorded run means reading
# the config that recorded it.
_DEFAULT_DU_DIRS = os.pathsep.join([
    str(REPO.parent / "rfsim_stack" / "OCUDU-RAN" / "configs"),
    str(REPO / "OCUDU-RAN" / "configs"),
])
DU_CONFIG_DIRS = [Path(p) for p in os.environ.get(
    "SKYLINE_DU_CONFIG_DIRS", _DEFAULT_DU_DIRS).split(os.pathsep) if p]

# User-uploaded meshes referenced by building_edits/custom_models. Kept outside the
# module tree so an upload never mutates the checked-out source.
MODELS_DIR = Path(os.environ.get("SKYLINE_MODELS_DIR", WORK / "_models"))
MODELS_DIR.mkdir(parents=True, exist_ok=True)
# Everything scene_builder/meshload.py can open — IFC included, via ifcopenshell.
MODEL_SUFFIXES = {".ply", ".obj", ".glb", ".gltf", ".stl", ".dae", ".zae",
                  ".off", ".3mf", ".step", ".stp", ".ifc"}
# Not models themselves: a .gltf keeps its vertices in separate .bin files, and without
# them the .gltf is an index to nothing. They are accepted so both halves can be uploaded
# together, but they are never listed or placed as buildings in their own right.
COMPANION_SUFFIXES = {".bin", ".png", ".jpg", ".jpeg", ".webp", ".ktx2"}
MAX_MODEL_BYTES = int(os.environ.get("SKYLINE_MAX_MODEL_MB", "64")) * 1024 * 1024

# The Python that has sionna-rt + shapely + trimesh. Overridable for other setups.
SIONNA_PY = os.environ.get("SKYLINE_SIONNA_PYTHON", os.path.expanduser("~/sionna-rt-env/bin/python3"))

BUILD_TIMEOUT = int(os.environ.get("SKYLINE_BUILD_TIMEOUT", "600"))
TRACE_TIMEOUT = int(os.environ.get("SKYLINE_TRACE_TIMEOUT", "900"))
COVERAGE_TIMEOUT = int(os.environ.get("SKYLINE_COVERAGE_TIMEOUT", "1800"))


def _sionna_ready() -> bool:
    return os.path.exists(SIONNA_PY) and (SCENE_BUILDER / "build_scene.py").exists()


# --------------------------------------------------------------------------- #
# Jobs — one worker, so only one Sionna process runs at a time
# --------------------------------------------------------------------------- #
MAX_LOG_LINES = 400
MAX_JOBS = 100


class Job:
    """A unit of pipeline work. Thread-safe for the fields the API reads."""

    def __init__(self, kind: str, scene_id: Optional[str], label: str):
        self.id = f"job_{uuid.uuid4().hex[:10]}"
        self.kind = kind                 # build | trace | coverage
        self.scene_id = scene_id
        self.label = label
        self.state = "queued"            # queued | running | done | failed
        self.pct = 0
        self.message = "Queued"
        self.log: deque[str] = deque(maxlen=MAX_LOG_LINES)
        # every status message with its time (a run keeps it as events.jsonl)
        self.events: deque[dict] = deque(maxlen=2000)
        self.result: Any = None
        self.error: Optional[str] = None
        self.created = time.time()
        self.started: Optional[float] = None
        self.ended: Optional[float] = None
        self.done_event = threading.Event()
        self.cancelled = False
        self.proc: Optional[subprocess.Popen] = None
        self._lock = threading.Lock()

    def cancel(self) -> bool:
        """Ask the stage to stop. A queued job is dropped; a running one is killed."""
        with self._lock:
            if self.state in ("done", "failed", "cancelled"):
                return False
            self.cancelled = True
            proc = self.proc
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        return True

    def emit(self, line: str) -> None:
        line = line.rstrip("\n")
        if not line:
            return
        with self._lock:
            self.log.append(line)
            self.message = line[:200]
            self.events.append({"t": time.time(), "msg": line[:500], "ok": True})

    def set(self, *, pct: Optional[int] = None, message: Optional[str] = None) -> None:
        with self._lock:
            if pct is not None:
                self.pct = max(0, min(100, pct))
            if message is not None:
                if message != self.message:
                    self.events.append({"t": time.time(), "msg": message, "ok": True})
                self.message = message

    def elapsed(self) -> float:
        end = self.ended if self.ended else time.time()
        return round(end - self.started, 2) if self.started else 0.0

    def to_dict(self, with_log: bool = True) -> dict:
        with self._lock:
            d = {
                "job_id": self.id, "kind": self.kind, "scene_id": self.scene_id,
                "label": self.label, "state": self.state, "pct": self.pct,
                "message": self.message, "error": self.error, "result": self.result,
                "created": self.created, "elapsed_s": self.elapsed(),
            }
            if with_log:
                d["log"] = list(self.log)
        return d


_jobs: "dict[str, Job]" = {}
_jobs_order: deque = deque(maxlen=MAX_JOBS)
_jobs_lock = threading.Lock()
_job_queue: "queue.Queue[tuple[Job, Callable[[Job], Any]]]" = queue.Queue()

# One GPU, two users. The job worker runs one Sionna stage at a time, but the live publisher
# is a separate process re-tracing every second on the same card, and nothing kept the two
# apart: a coverage solve or a channel export started mid-run competed with it for memory and
# for the card. These stages hold most of the GPU for minutes, so they wait while the live
# channel runs, and the live channel will not start while one of them is running. A waiting
# job goes back on the queue rather than blocking it, so short stages (build, trace) still run.
GPU_HEAVY_KINDS = {"coverage", "channel-export", "scene-bundle", "run-enrich", "link-kpi", "sense",
                   "sense-coverage", "validation"}
GPU_RETRY_S = 3.0
_gpu_lock = threading.Lock()
_gpu_busy: "Optional[Job]" = None


def gpu_busy_job() -> "Optional[Job]":
    """The GPU-heavy job running right now, if any."""
    with _gpu_lock:
        return _gpu_busy


def _live_running() -> bool:
    try:
        return LIVE.is_running()
    except Exception:  # noqa: BLE001 - never let the check itself stop the queue
        return False


def _worker_loop() -> None:
    global _gpu_busy
    while True:
        job, fn = _job_queue.get()
        if job.cancelled:
            # Cancelled while still queued — never start it.
            job.state = "cancelled"
            job.set(message="Cancelled before it started")
            job.ended = time.time()
            job.done_event.set()
            _job_queue.task_done()
            continue
        heavy = job.kind in GPU_HEAVY_KINDS
        if heavy and _live_running():
            job.set(message="Waiting for the live channel to stop - it shares the GPU")
            threading.Timer(GPU_RETRY_S, _job_queue.put, args=((job, fn),)).start()
            _job_queue.task_done()
            continue
        if heavy:
            with _gpu_lock:
                _gpu_busy = job
        job.state = "running"
        job.started = time.time()
        job.set(pct=5, message="Starting…")
        try:
            job.result = fn(job)
            job.state = "done"
            job.set(pct=100)
        except Exception as exc:  # noqa: BLE001 — surfaced to the UI verbatim
            if job.cancelled:
                job.state = "cancelled"
                job.set(message="Cancelled")
            else:
                job.state = "failed"
                job.error = str(exc)[:4000]
                job.set(message=f"Failed: {str(exc)[:160]}")
        finally:
            if heavy:
                with _gpu_lock:
                    if _gpu_busy is job:
                        _gpu_busy = None
            job.ended = time.time()
            job.done_event.set()
            _job_queue.task_done()


_worker = threading.Thread(target=_worker_loop, name="sionna-jobs", daemon=True)
_worker.start()


def submit(kind: str, label: str, fn: Callable[[Job], Any], scene_id: Optional[str] = None) -> Job:
    job = Job(kind, scene_id, label)
    with _jobs_lock:
        _jobs[job.id] = job
        if len(_jobs_order) == _jobs_order.maxlen and _jobs_order:
            _jobs.pop(_jobs_order[0], None)
        _jobs_order.append(job.id)
    job.set(message=f"Queued ({_job_queue.qsize()} ahead)" if _job_queue.qsize() else "Queued")
    _job_queue.put((job, fn))
    return job


def _stream(job: Job, cmd: list[str], timeout: int, on_line: Optional[Callable[[str], None]] = None) -> str:
    """Run a pipeline command, streaming its output into the job log as it happens.

    stdout is captured and returned (some stages emit JSON there); stderr is merged into
    the log only, so a stage's progress chatter never corrupts its result."""
    proc = subprocess.Popen(
        cmd, cwd=str(SCENE_BUILDER),
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, bufsize=1,
    )
    job.proc = proc
    out_chunks: list[str] = []

    def pump_err() -> None:
        for line in proc.stderr:  # type: ignore[union-attr]
            job.emit(line)
            if on_line:
                on_line(line)

    err_thread = threading.Thread(target=pump_err, daemon=True)
    err_thread.start()

    deadline = time.time() + timeout
    try:
        for line in proc.stdout:  # type: ignore[union-attr]
            out_chunks.append(line)
            job.emit(line)
            if on_line:
                on_line(line)
            if time.time() > deadline:
                proc.kill()
                raise TimeoutError(f"stage exceeded {timeout}s")
        proc.wait(timeout=max(1, int(deadline - time.time())))
    except subprocess.TimeoutExpired:
        proc.kill()
        raise TimeoutError(f"stage exceeded {timeout}s") from None
    finally:
        err_thread.join(timeout=2)
        job.proc = None

    if job.cancelled:
        raise RuntimeError("cancelled")
    if proc.returncode != 0:
        tail = "\n".join(list(job.log)[-12:])
        raise RuntimeError(f"exited with code {proc.returncode}.\n{tail}")
    return "".join(out_chunks)


# --------------------------------------------------------------------------- #
# Scene registry
# --------------------------------------------------------------------------- #
def _scene_dir(scene_id: str) -> Optional[Path]:
    """Resolve a scene id to its directory, refusing anything that escapes WORK.
    Names starting with '_' are reserved for internal stores (uploaded models) and are
    never addressable as scenes — otherwise DELETE /scenes/_models would wipe them."""
    if not scene_id or scene_id.startswith("_") or not re.fullmatch(r"[A-Za-z0-9._-]+", scene_id):
        return None
    d = (WORK / scene_id).resolve()
    if d.parent != WORK.resolve() or not d.is_dir():
        return None
    return d


def _read_meta(d: Path) -> dict:
    try:
        return json.loads((d / "meta.json").read_text())
    except Exception:
        return {}


def _write_meta(d: Path, **fields: Any) -> dict:
    meta = _read_meta(d)
    meta.update(fields)
    (d / "meta.json").write_text(json.dumps(meta, indent=2))
    return meta


def _scene_summary(d: Path) -> dict:
    meta = _read_meta(d)
    scene_xml = d / "scene" / "scene.xml"

    # Scenes built before the registry existed (or by the CLI) have no meta.json.
    # Backfill it from the package they were built from, once, so the listing is
    # complete instead of a row of blanks.
    if not meta.get("city") and (d / "package.json").exists():
        try:
            pkg = json.loads((d / "package.json").read_text())
            backfill = {"scene_id": d.name, "created": d.stat().st_mtime, **_package_stats(pkg)}
            if scene_xml.exists():
                backfill["state"] = "built"
                backfill["nof_meshes"] = len(list((d / "scene" / "meshes").glob("*.ply")))
            if (d / "coverage.json").exists() and "coverage_stats" not in meta:
                backfill["coverage_stats"] = json.loads((d / "coverage.json").read_text()).get("stats")
            meta = _write_meta(d, **backfill)
        except Exception:
            pass

    meta.update({
        "scene_id": d.name,
        "built": scene_xml.exists(),
        "has_coverage": (d / "coverage.json").exists(),
        "has_package": (d / "package.json").exists(),
    })
    meta.pop("coverage_overlay", None)  # never inline the image in a listing
    return meta


def _package_stats(pkg: dict) -> dict:
    """Summarise a Scene Package for the registry, without keeping the geometry."""
    manifest = pkg.get("manifest", pkg) or {}
    buildings = (pkg.get("buildings") or {}).get("features", []) if isinstance(pkg, dict) else []
    nodes = manifest.get("nodes", []) or []
    bbox = manifest.get("bbox") or {}
    return {
        "city": manifest.get("city"),
        "nof_buildings": len(buildings),
        "nof_gnb": sum(1 for n in nodes if n.get("type") in ("gnb", "tower")),
        "nof_ue": sum(1 for n in nodes if n.get("type") == "ue"),
        "size_m": bbox.get("size_m"),
        "origin_lonlat": (manifest.get("crs") or {}).get("origin_lonlat"),
        "nof_edits": len(manifest.get("building_edits", []) or []),
    }


# --------------------------------------------------------------------------- #
# Health
# --------------------------------------------------------------------------- #
@router.get("/health")
def health() -> dict:
    """Report whether the Sionna environment / scene builder / live publisher are present."""
    return {
        "available": _sionna_ready(),
        "python": SIONNA_PY,
        "module": str(MODULE),
        "scene_builder": str(SCENE_BUILDER),
        "work_dir": str(WORK),
        "live_channel": str(LIVE_CHANNEL) if LIVE_CHANNEL else None,
        "live_available": bool(LIVE_CHANNEL) and _sionna_ready(),
        "models_dir": str(MODELS_DIR),
        "du_config_dirs": [str(d) for d in DU_CONFIG_DIRS],
        "nof_du_configs": len(_du_paths()),
        "max_taps": 64,
        "max_model_mb": MAX_MODEL_BYTES // 1024 // 1024,
        "queue_depth": _job_queue.qsize(),
    }


# --------------------------------------------------------------------------- #
# Stage 1 — build
# --------------------------------------------------------------------------- #
@router.post("/build")
async def build(req: Request):
    """Body: a Scene Package {manifest, buildings} (or a bare manifest) + build options."""
    body = await _json(req)
    pkg = body.get("package") or (body if ("manifest" in body or "crs" in body) else None)
    if not pkg:
        return _bad("empty body — expected a Scene Package")
    if not _sionna_ready():
        return _bad(f"Sionna python not found at {SIONNA_PY}. Set SKYLINE_SIONNA_PYTHON.", 503)

    stats = _package_stats(pkg)
    # --fetch-overture re-fetches complete footprints server-side from the Overture
    # GeoParquet, which is the only way past the browser's tile-clipped export.
    fetch_overture = bool(body.get("fetch_overture", False))
    if stats["nof_buildings"] == 0 and not fetch_overture:
        # The commonest failure: the map exports buildings from *loaded vector tiles*, so a
        # zoomed-out or freshly-panned view yields none. Catch it before spawning a process
        # that would only fail with a stack trace.
        return _bad("This area has no buildings. Zoom in until buildings render and draw the "
                    "area box over them — or enable 'fetch from Overture' to pull complete "
                    "footprints server-side.")
    if fetch_overture and not (pkg.get("manifest", pkg) or {}).get("bbox"):
        return _bad("fetching from Overture needs a drawn area (the manifest has no bbox)")
    # A scene drawn on a measured site model is built with that site's ground and trees.
    # Refused rather than quietly built without them if the site is not on this server.
    site = (pkg.get("manifest", pkg) or {}).get("site") or None
    site_dir = None
    if site:
        site_dir = _site_dir(site.get("id") if isinstance(site, dict) else None)
        if site_dir is None:
            return _bad(f"this scene uses the site model '{(site or {}).get('id')}', which is not "
                        f"on this server (expected {SITES_DIR}/<id>/site.json)")
    vegetation = bool(body.get("vegetation", True)) and site_dir is not None \
        and (site_dir / "trees.json").is_file()
    # Outside a site model the trees come from the canopy height map (canopy_trees.py), masked by this scene's
    # own footprints; made in the job, and the build goes on without trees if they cannot be had.
    canopy = bool(body.get("vegetation", True)) and site_dir is None \
        and bool((pkg.get("manifest", pkg) or {}).get("bbox"))

    scene_id = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    d = WORK / scene_id
    d.mkdir(parents=True, exist_ok=True)
    (d / "package.json").write_text(json.dumps(pkg))
    _write_meta(d, scene_id=scene_id, created=time.time(), state="building", **stats)

    try:
        min_area = _bounded(body, "min_area", 8.0, 0.0, 100_000.0, float)
    except ValueError as exc:
        return _bad(str(exc))
    ground = str(body.get("ground_material", "very_dry_ground"))
    if ground not in VALID_GROUND:
        return _bad(f"unknown ground material '{ground}'; expected one of {sorted(VALID_GROUND)}")
    terrain = bool(body.get("terrain", False))

    # What each gNB's config says, before anything is built from it.
    _apply_gnb_configs(d)
    cmd = [SIONNA_PY, "-u", str(SCENE_BUILDER / "build_scene.py"), str(d / "package.json"),
           "--out", str(d / "scene"), "--build",
           "--min-area", str(min_area), "--ground-material", ground,
           "--models-dir", str(MODELS_DIR)]
    if terrain:
        cmd.append("--terrain")
    if fetch_overture:
        cmd.append("--fetch-overture")
    if site_dir is not None:
        cmd += ["--site-dir", str(site_dir)]
    if vegetation:
        cmd.append("--vegetation")

    def work(job: Job) -> dict:
        run_cmd = list(cmd)
        tree_info = None
        if canopy:
            job.set(pct=8, message="Finding the trees (canopy height map)…")
            tree_info = canopy_trees_for_scene(d, (pkg.get("manifest", pkg) or {})["bbox"], job)
            if tree_info.get("ok") and tree_info.get("trees"):
                run_cmd += ["--site-dir", str(d / "canopy"), "--vegetation"]
        job.set(pct=15, message="Fetching footprints from Overture…" if fetch_overture
                else f"Extruding {stats['nof_buildings']} buildings…")
        _stream(job, run_cmd, BUILD_TIMEOUT)
        scene_xml = d / "scene" / "scene.xml"
        if not scene_xml.exists():
            raise RuntimeError("build finished but scene.xml was not produced")
        nof_meshes = len(list((d / "scene" / "meshes").glob("*.ply")))
        extruded = _grep_int(job.log, r"buildings extruded\s*:\s*(\d+)")
        skipped = _grep_int(job.log, r"skipped \(tiny/replaced/bad\):\s*(\d+)")
        res = {"scene_id": scene_id, "scene_xml": str(scene_xml), "nof_meshes": nof_meshes,
               "buildings_extruded": extruded, "buildings_skipped": skipped,
               "min_area": min_area, "ground_material": ground, "terrain": terrain,
               "fetch_overture": fetch_overture,
               "custom_models": _grep_int(job.log, r"custom models\s*:\s*(\d+)"),
               "site": site_dir.name if site_dir is not None else None,
               "vegetation": vegetation or bool(tree_info and tree_info.get("ok") and tree_info.get("trees")),
               "trees": _grep_int(job.log, r"trees\s*:\s*(\d+)"),
               "trees_source": ("site model" if vegetation else (tree_info or {}).get("source")),
               "trees_note": (tree_info or {}).get("why")}
        _write_meta(d, state="built", built_at=time.time(), **res)
        job.set(message=f"Scene built — {extruded} buildings, {nof_meshes} meshes")
        return res

    job = submit("build", f"Build scene ({stats['nof_buildings']} buildings)", work, scene_id)
    return _job_response(job, body, extra={"scene_id": scene_id})


# --------------------------------------------------------------------------- #
# Stage 2 — trace (ray-trace validation / link budget)
# --------------------------------------------------------------------------- #
@router.post("/trace")
async def trace(req: Request):
    """Body: {scene_id}. Ray-traces serving TX -> each UE and returns the link budget."""
    body = await _json(req)
    d = _scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return _bad("unknown scene_id (build first)", 404)
    if not _sionna_ready():
        return _bad("Sionna environment unavailable", 503)

    # The sampling rate can come straight from a DU config, so the tap budget the trace
    # reports is the one the real DU will accept.
    du_path = _resolve_du(body.get("du_config", ""))
    du = _parse_du(du_path) if du_path else {}
    try:
        srate = float(body.get("srate") or du.get("srate_hz") or 61.44e6)
        max_depth = _bounded(body, "max_depth", 5, 0, 10, int)
    except ValueError as exc:
        return _bad(str(exc))
    if not 1e5 <= srate <= 1e10:
        return _bad(f"srate {srate} Hz is out of range")

    _apply_gnb_configs(d)
    sp = sionna_params(d)          # how this scene is allowed to propagate
    cmd = [SIONNA_PY, "-u", str(SCENE_BUILDER / "run_scene.py"), str(d / "package.json"),
           "--scene", str(d / "scene" / "scene.xml"),
           "--srate", str(srate), "--json"] + _solver_flags({**sp, "max_depth": max_depth})
    if body.get("tx") not in (None, ""):
        cmd += ["--tx", str(body["tx"])]

    def work(job: Job) -> dict:
        job.set(pct=20, message="Loading scene and ray tracing…")
        out = _stream(job, cmd, TRACE_TIMEOUT)
        try:
            res = json.loads(out.strip().splitlines()[-1])
        except Exception as exc:
            raise RuntimeError(f"could not parse trace result: {exc}") from None
        _write_meta(d, trace=res, traced_at=time.time())
        gains = ", ".join(f"{l['ue']} {l['gain_db']:.1f} dB" for l in res.get("links", []))
        job.set(message=f"Traced — {gains}" if gains else "Traced")
        return res

    job = submit("trace", "Ray-trace link budget", work, d.name)
    return _job_response(job, body)


# --------------------------------------------------------------------------- #
# Stage 3 — coverage
# --------------------------------------------------------------------------- #
@router.post("/coverage")
async def coverage(req: Request):
    """Body: {scene_id, …solver options}. Runs RadioMapSolver, persists the overlay."""
    body = await _json(req)
    d = _scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return _bad("unknown scene_id (build first)", 404)
    if not _sionna_ready():
        return _bad("Sionna environment unavailable", 503)

    out = d / "coverage.json"
    try:
        # Out-of-range solver parameters do not fail — they silently produce a useless
        # map (a 120 km cell size yields a single cell covering everything). Reject them
        # with the valid range instead of burning minutes of GPU on a meaningless result.
        samples = _bounded(body, "samples", 300_000, 1_000, 100_000_000, int)
        cell_size = _bounded(body, "cell_size", 5.0, 0.5, 100.0, float)
        max_depth = _bounded(body, "max_depth", 3, 0, 10, int)
        vmin = _bounded(body, "vmin", -140.0, -300.0, 0.0, float)
        vmax = _bounded(body, "vmax", -60.0, -300.0, 0.0, float)
        plane_h = (None if body.get("plane_height_m") in (None, "")
                   else _bounded(body, "plane_height_m", 1.5, 0.0, 2000.0, float))
    except ValueError as exc:
        return _bad(str(exc))
    if vmin >= vmax:
        return _bad(f"vmin ({vmin}) must be below vmax ({vmax})")

    # A cell grid this fine over this scene would exhaust memory long before it finished.
    size_m = (_read_meta(d).get("size_m") or [0, 0])
    if size_m and size_m[0] and size_m[1]:
        cells = (float(size_m[0]) / cell_size) * (float(size_m[1]) / cell_size)
        if cells > 4_000_000:
            return _bad(f"cell size {cell_size} m over a {int(size_m[0])}×{int(size_m[1])} m scene "
                        f"means {int(cells):,} cells. Use a larger cell size or a smaller area.")
    _apply_gnb_configs(d)
    sp = sionna_params(d)
    cmd = [SIONNA_PY, "-u", str(SCENE_BUILDER / "coverage.py"), str(d / "package.json"),
           "--scene", str(d / "scene" / "scene.xml"), "--out", str(out),
           "--samples", str(samples), "--cell-size", str(cell_size),
           "--vmin", str(vmin), "--vmax", str(vmax)] + _solver_flags(
               {**sp, "max_depth": max_depth}, for_coverage=True) + [
           "--rr-depth", str(sp["rr_depth"]), "--rr-prob", str(sp["rr_prob"])] + (
           ["--stop-threshold", str(sp["stop_threshold"])] if sp.get("stop_threshold") is not None else [])
    # The SINR map's noise is integrated over the cell's occupied bandwidth, not Sionna's 1 MHz
    # default. Read from the scene's O-DU config; coverage.py keeps its 40 MHz default when the
    # config states no standard bandwidth/spacing pair.
    cell, why = real_du_cell(d)
    if cell:
        cmd += ["--bandwidth-hz", str(cell["prb"] * 12 * cell["scs_khz"] * 1e3)]
    # Said out loud when the scene's own cell cannot be read: the floor is then an assumption.
    noise_note = None if cell else f"noise bandwidth assumed to be 38.16 MHz (40 MHz cell): {why}"
    if plane_h is not None:
        cmd += ["--plane-height-m", str(plane_h)]

    def work(job: Job) -> dict:
        if noise_note:
            job.emit("WARNING: " + noise_note + "\n")
        job.set(pct=15, message=f"Solving radio map ({samples:,} samples/tx)…")
        _stream(job, cmd, COVERAGE_TIMEOUT)
        if not out.exists():
            raise RuntimeError("coverage finished but no overlay was written")
        overlay = json.loads(out.read_text())
        st = overlay.get("stats", {})
        _write_meta(d, coverage_stats=st, coverage_at=time.time(),
                    coverage_params={"samples": samples, "cell_size": cell_size,
                                     "max_depth": max_depth, "vmin": vmin, "vmax": vmax})
        job.set(message=f"Coverage — {st.get('covered_cells')}/{st.get('total_cells')} cells")
        return {"scene_id": d.name, "stats": st, "overlay": overlay}

    job = submit("coverage", f"Coverage map ({samples:,} samples)", work, d.name)
    return _job_response(job, body)


# --------------------------------------------------------------------------- #
# Jobs
# --------------------------------------------------------------------------- #
@router.post("/jobs/{job_id}/cancel")
def job_cancel(job_id: str):
    job = _jobs.get(job_id)
    if not job:
        return _bad("unknown job_id", 404)
    return {"ok": True, "cancelled": job.cancel(), "state": job.state}


@router.get("/jobs")
def jobs():
    with _jobs_lock:
        ids = list(_jobs_order)
    return [_jobs[i].to_dict(with_log=False) for i in reversed(ids) if i in _jobs]


@router.get("/jobs/{job_id}")
def job_detail(job_id: str):
    job = _jobs.get(job_id)
    if not job:
        return _bad("unknown job_id", 404)
    return job.to_dict()


# --------------------------------------------------------------------------- #
# Scenes
# --------------------------------------------------------------------------- #
@router.get("/scenes")
def scenes():
    out = []
    for d in sorted(WORK.iterdir(), reverse=True):
        if d.is_dir() and not d.name.startswith("_"):   # '_models' is not a scene
            out.append(_scene_summary(d))
    return out


@router.get("/scenes/{scene_id}")
def scene_detail(scene_id: str):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    return _scene_summary(d)


@router.get("/scenes/{scene_id}/package")
def scene_package(scene_id: str):
    d = _scene_dir(scene_id)
    if not d or not (d / "package.json").exists():
        return _bad("unknown scene_id", 404)
    return json.loads((d / "package.json").read_text())


@router.get("/scenes/{scene_id}/config")
def scene_config(scene_id: str):
    """The RAN config tied to this scene (du_config + any overrides), from
    meta.json. Set in the Scenario Builder, read/overridden in the Operator."""
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    meta = _read_meta(d)
    return {
        "ok": True,
        "scene_id": scene_id,
        "name": meta.get("name"),
        "du_config": meta.get("du_config"),
        "overrides": meta.get("config_overrides", {}),
    }


@router.post("/scenes/{scene_id}/config")
async def scene_config_set(scene_id: str, req: Request):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    body = await _json(req)
    fields: dict = {}
    if "du_config" in body:
        fields["du_config"] = body["du_config"]
    if "overrides" in body:
        fields["config_overrides"] = body["overrides"] or {}
    if "name" in body:
        # What the operator calls this scenario. The scene id stays the timestamp — a name
        # is for reading, not for addressing, so renaming can never orphan a built scene.
        name = str(body.get("name") or "").strip()
        if len(name) > 80:
            return _bad("name is too long (80 characters)")
        fields["name"] = name or None
    if not fields:
        return _bad("nothing to set (send name, du_config and/or overrides)")
    _write_meta(d, **fields)
    return {"ok": True, "scene_id": scene_id, **fields}


@router.get("/scenes/{scene_id}/coverage")
def scene_coverage(scene_id: str):
    d = _scene_dir(scene_id)
    if not d or not (d / "coverage.json").exists():
        return _bad("no coverage for this scene", 404)
    return {"ok": True, "scene_id": scene_id, "overlay": json.loads((d / "coverage.json").read_text())}


@router.post("/scenes/{scene_id}/snapshot")
async def scene_snapshot_set(scene_id: str, req: Request):
    """A photograph of the map for this scene, posted by the page that drew it.

    The map is the only thing that can produce this: basemap, buildings, the placed gNBs and
    UEs and the coverage overlay are composed in the browser's canvas, not on disk. The page
    captures it through main.js's `sk-capture` and sends the data URL here.

    Kept as a sibling file rather than inside meta.json, which is parsed on every scenes
    listing and would then carry ~60 KB of base64 per scene for no reader.
    """
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    body = await _json(req)
    src = str(body.get("image") or "")
    if "," in src:
        src = src.split(",", 1)[1]
    try:
        raw = base64.b64decode(src, validate=True)
    except Exception:
        return _bad("image must be a base64 data URL")
    if not raw:
        return _bad("empty image")
    # A 4 MB ceiling: a JPEG of a map canvas is ~40-200 KB, so anything past this is not one.
    if len(raw) > 4_000_000:
        return _bad("snapshot is too large (4 MB)")
    # Checked by magic bytes, not by the data URL's own claim - the sender names the format
    # and the sender can be wrong. JPEG starts FF D8 FF; PNG has an 8-byte signature.
    is_jpeg = raw[:3] == b"\xff\xd8\xff"
    is_png = raw[:8] == b"\x89PNG\r\n\x1a\n"
    if not (is_jpeg or is_png):
        return _bad("snapshot must be a JPEG or PNG image")
    (d / ("snapshot.png" if is_png else "snapshot.jpg")).write_bytes(raw)
    # Only one form is kept, so a re-capture in the other format cannot leave a stale twin
    # sitting in front of it in the preference order the thumb endpoint reads.
    stale = d / ("snapshot.jpg" if is_png else "snapshot.png")
    if stale.exists():
        try:
            stale.unlink()
        except OSError:
            pass
    _write_meta(d, snapshot_at=time.time())
    return {"ok": True, "scene_id": scene_id, "bytes": len(raw)}


def plan_preview(d: Path, w: int = 640, h: int = 400) -> Optional[bytes]:
    """The scene seen from above, drawn from its package: the area, the building footprints, the gNBs and UEs, and the
    saved targets with their routes. PNG bytes (kept as preview.png until the package or targets change), or None
    without a package. Only for a scene the browser never photographed (snapshot.jpg is preferred)."""
    pkg_p = d / "package.json"
    if not pkg_p.exists():
        return None
    out = d / "preview.png"
    newest = max(pkg_p.stat().st_mtime, (d / "targets.json").stat().st_mtime if (d / "targets.json").exists() else 0)
    if out.exists() and out.stat().st_mtime >= newest:
        return out.read_bytes()
    try:
        import io
        import math
        from PIL import Image, ImageDraw
        pkg = json.loads(pkg_p.read_text())
        m = pkg.get("manifest", pkg)
        bb = m.get("bbox") or {}
        lon0, lon1, lat0, lat1 = bb["min_lon"], bb["max_lon"], bb["min_lat"], bb["max_lat"]
        kx = math.cos(math.radians((lat0 + lat1) / 2))            # metres east per degree vs north, near enough
        span_x, span_y = (lon1 - lon0) * kx * 1.15, (lat1 - lat0) * 1.15  # 15 % margin round the area
        scale = min(w / span_x, h / span_y)
        cx, cy = (lon0 + lon1) / 2, (lat0 + lat1) / 2

        def xy(lon, lat):
            return w / 2 + (lon - cx) * kx * scale, h / 2 - (lat - cy) * scale

        img = Image.new("RGB", (w, h), (236, 242, 243))
        g = ImageDraw.Draw(img)
        g.rectangle([*xy(lon0, lat1), *xy(lon1, lat0)], fill=(224, 238, 240), outline=(14, 124, 134), width=2)
        for f in (pkg.get("buildings") or {}).get("features") or []:
            geo = f.get("geometry") or {}
            polys = [geo.get("coordinates")] if geo.get("type") == "Polygon" else geo.get("coordinates") or []
            for poly in polys:
                if poly and len(poly[0]) >= 3:
                    g.polygon([xy(p[0], p[1]) for p in poly[0]], fill=(150, 162, 170), outline=(108, 120, 128))
        try:
            tj = json.loads((d / "targets.json").read_text())
            targets = tj.get("targets", []) if isinstance(tj, dict) else tj
        except Exception:  # noqa: BLE001
            targets = []
        for t in targets:
            route = [xy(p[0], p[1]) for p in t.get("route") or []]
            if len(route) >= 2:
                g.line(route, fill=(217, 70, 239), width=3)
        dots = [(n.get("lonlat"), {"gnb": (229, 62, 62), "tower": (229, 140, 40)}.get(n.get("type"), (34, 190, 220)), 7)
                for n in m.get("nodes") or [] if n.get("lonlat")]
        dots += [(t.get("lonlat"), (217, 70, 239), 6) for t in targets if t.get("lonlat")]
        for ll, col, r in dots:
            x, y = xy(ll[0], ll[1])
            g.ellipse([x - r, y - r, x + r, y + r], fill=col, outline=(255, 255, 255), width=2)
        buf = io.BytesIO()
        img.save(buf, "PNG", optimize=True)
        out.write_bytes(buf.getvalue())
        return buf.getvalue()
    except Exception:  # noqa: BLE001 - a card without a picture is better than a 500
        return None


@router.get("/scenes/{scene_id}/thumb")
def scene_thumb(scene_id: str, metric: str = "rss"):
    """The scene's preview image for the Scenes library's cards.

    The map snapshot when one has been captured - the whole scenario, basemap and markers
    included - otherwise the coverage overlay on its own.

    Served as bytes rather than handed out in the scenes list: coverage.json holds the
    overlay as a base64 data URI of 46-57 KB, and eight scenes would put a third of a
    megabyte of it into every listing, for images shown 190px high.

    404 when the scene has no coverage - the caller already knows from the list row's
    `coverage` flag and should not ask, but a missing overlay is not an error worth a 500.
    """
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)

    # The map's own photograph first: it shows the place, the buildings and where the gNBs
    # and UEs were put, with the overlay on top. The bare overlay below shows signal strength
    # on transparency - true, but it does not identify the scenario. Scenes captured before
    # snapshots existed have no file here and fall through to the overlay, as they did.
    for _name, _mime in (("snapshot.jpg", "image/jpeg"), ("snapshot.png", "image/png")):
        snap = d / _name
        if snap.exists():
            try:
                # no-cache, unlike the overlay below: a snapshot is replaced in place on every
                # re-solve, so a cached copy would keep showing a design the user has changed.
                return Response(content=snap.read_bytes(), media_type=_mime,
                                headers={"Cache-Control": "no-cache"})
            except OSError:
                break  # fall through to the overlay rather than 500 on a half-written file

    if not (d / "coverage.json").exists():
        # no map photo and no overlay: a plan drawn here from the scene's own package, so every card has a picture
        png = plan_preview(d)
        if png is None:
            return _bad("no coverage or snapshot for this scene", 404)
        return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-cache"})
    try:
        cov = json.loads((d / "coverage.json").read_text())
    except (OSError, ValueError) as exc:
        return _bad(f"could not read the overlay: {exc}", 500)
    images = cov.get("images") or {}
    uri = images.get(metric) or cov.get("image") or images.get("rss") or images.get("path_gain")
    if not isinstance(uri, str) or "," not in uri:
        return _bad("this scene's overlay carries no image", 404)
    try:
        raw = base64.b64decode(uri.split(",", 1)[1])
    except Exception:
        return _bad("the overlay image could not be decoded", 500)
    # Immutable: an overlay only changes when coverage is re-solved, which writes a new file.
    return Response(content=raw, media_type="image/png",
                    headers={"Cache-Control": "public, max-age=300"})


@router.delete("/scenes/{scene_id}")
def scene_delete(scene_id: str):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    if LIVE.scene_id == scene_id and LIVE.is_running():
        return _bad("this scene is streaming a live channel — stop it first", 409)
    shutil.rmtree(d, ignore_errors=True)
    return {"ok": True, "deleted": scene_id}


# --------------------------------------------------------------------------- #
# O-DU configs — the DU decides the sampling rate, carrier and ZMQ endpoint
# --------------------------------------------------------------------------- #
def _du_paths() -> list[Path]:
    out: list[Path] = []
    for d in DU_CONFIG_DIRS:
        if d.is_dir():
            out += sorted(p for p in d.iterdir()
                          if p.suffix in (".yml", ".yaml") and p.name.startswith("du"))
    return out


def _resolve_du(path_str: str) -> Optional[Path]:
    """Only allow DU configs from the configured directories — this path reaches a subprocess."""
    if not path_str:
        return None
    p = Path(path_str).resolve()
    for d in DU_CONFIG_DIRS:
        try:
            if p.is_file() and p.is_relative_to(d.resolve()):
                return p
        except (AttributeError, ValueError):
            if p.is_file() and str(p).startswith(str(d.resolve())):
                return p
    return None


def _parse_du(path: Path) -> dict:
    """Read srate / dl_arfcn / live bind out of a DU YAML, via orchestrate.py in the Sionna env
    (which owns that parsing and has pyyaml). Returns {} if it cannot be read."""
    try:
        p = subprocess.run(
            [SIONNA_PY, str(SCENE_BUILDER / "orchestrate.py"), "--du-config", str(path), "--json"],
            cwd=str(SCENE_BUILDER), capture_output=True, text=True, timeout=30)
        if p.returncode == 0 and p.stdout.strip():
            return json.loads(p.stdout.strip().splitlines()[-1])
    except Exception:
        pass
    return {}


@router.get("/du-configs")
def du_configs():
    """Every O-DU config we can wire a channel to, with what each one expects."""
    out = []
    for p in _du_paths():
        du = _parse_du(p)
        out.append({
            "path": str(p), "name": p.name,
            "srate_hz": du.get("srate_hz"), "bw_mhz": du.get("bw_mhz"),
            "dl_arfcn": du.get("dl_arfcn"), "dl_freq_hz": du.get("dl_freq_hz"),
            "live_bind": du.get("live_bind"),
            "sionna_driver": "sionna" in p.read_text(errors="ignore") if p.is_file() else False,
            "readable": bool(du),
        })
    return out


def _scene_cfg_dir(d: Path) -> Path:
    """Where a scene keeps the per-gNB configs belonging to it."""
    return d / "configs"


def _resolve_cfg(path_str: str) -> Optional[Path]:
    """A config this API may read or write: one of the configured DU files, or a config
    belonging to a scene. Scene configs live under the scene's own folder, so they are
    deleted with it and cannot collide with another scene's."""
    p = _resolve_du(path_str)
    if p is not None:
        return p
    if not path_str:
        return None
    q = Path(path_str).resolve()
    try:
        rel = q.relative_to(WORK.resolve())
    except ValueError:
        return None
    # work/<scene>/configs/<file>.yaml — nothing deeper, nothing else
    if len(rel.parts) != 3 or rel.parts[1] != "configs" or q.suffix.lower() not in (".yml", ".yaml"):
        return None
    return q if q.is_file() else None


@router.post("/scenes/{scene_id}/gnb-config")
async def scene_gnb_config(scene_id: str, req: Request):
    """The config file for one gNB of this scene, made on first ask.

    Every gNB can be given its own cell settings, so each gets its own copy of the scene's
    base O-DU config the first time it is opened. Copying rather than sharing is the point:
    editing one gNB must not change another."""
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    body = await _json(req)
    node = str(body.get("node_id", "")).strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", node):
        return _bad("node_id must be plain (letters, digits, dash, underscore)")
    base = _resolve_cfg(str(body.get("base", ""))) or _resolve_du(str(_read_meta(d).get("du_config") or ""))
    if base is None:
        paths = _du_paths()
        base = paths[0] if paths else None
    if base is None:
        return _bad("no DU config to copy from — set one for this scene first", 400)
    cfg_dir = _scene_cfg_dir(d)
    cfg_dir.mkdir(parents=True, exist_ok=True)
    dest = cfg_dir / f"du_{node}.yaml"
    created = not dest.exists()
    if created:
        dest.write_text(base.read_text(errors="replace"))
    return {"ok": True, "scene_id": scene_id, "node_id": node, "path": str(dest),
            "name": dest.name, "created": created, "copied_from": str(base)}


@router.get("/scenes/{scene_id}/du-configs")
def scene_du_configs(scene_id: str):
    """The configs this scene can run: the shared ones, plus its own per-gNB copies."""
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    out = du_configs()
    cfg_dir = _scene_cfg_dir(d)
    if cfg_dir.is_dir():
        for p in sorted(cfg_dir.iterdir()):
            if p.suffix.lower() not in (".yml", ".yaml"):
                continue
            du = _parse_du(p)
            out.append({
                "path": str(p), "name": p.name,
                "node_id": p.stem[3:] if p.stem.startswith("du_") else None,
                "scene_local": True,
                "srate_hz": du.get("srate_hz"), "bw_mhz": du.get("bw_mhz"),
                "dl_arfcn": du.get("dl_arfcn"), "dl_freq_hz": du.get("dl_freq_hz"),
                "live_bind": du.get("live_bind"),
                "sionna_driver": "sionna" in p.read_text(errors="ignore"),
                "readable": bool(du),
            })
    return out


def _cell_from_cfg(path: Path) -> dict:
    """The radio a config file actually states: carrier, antennas, bandwidth.

    Read with the same parser the DU pipeline uses, so what the simulation is told and what
    the radio runs come from one place."""
    du = _parse_du(path)
    if not du:
        return {}
    out: dict = {}
    if du.get("dl_freq_hz"):
        out["freq_hz"] = float(du["dl_freq_hz"])
    if du.get("bw_mhz"):
        out["bw_mhz"] = float(du["bw_mhz"])
    if du.get("srate_hz"):
        out["srate_hz"] = float(du["srate_hz"])
    try:
        import yaml as _yaml
        doc = _yaml.safe_load(path.read_text(errors="replace")) or {}
        cell = doc.get("cell_cfg") or {}
        if cell.get("nof_antennas_dl"):
            out["antennas_dl"] = int(cell["nof_antennas_dl"])
        if cell.get("band"):
            out["band"] = int(cell["band"])
        if cell.get("pci") is not None:
            out["pci"] = int(cell["pci"])
    except Exception:
        pass
    return out


def _node_key(n: dict) -> str:
    """The short id a node's config file is named after.

    Manifests written before nodes carried an id have only a name like "gNB-n1"; the id is
    its last segment. Reading both keeps older scenes working."""
    nid = str(n.get("id") or "").strip()
    if nid:
        return nid
    name = str(n.get("name") or "")
    return name.rsplit("-", 1)[-1] if "-" in name else name


def _apply_gnb_configs(d: Path) -> list:
    """Make the scene's manifest say what each gNB's config file says.

    A gNB's carrier and antenna count belong to its config — the file the DU runs — not to
    a default carried in the browser. Before anything is built, traced or streamed, each
    transmitter's RF block is refreshed from its own file, so the ray tracer and the radio
    are working from the same numbers instead of two sets that can drift apart.

    Only what a config actually states is taken. Transmit power, azimuth and downtilt are
    not in these YAMLs at all; they stay as the design set them and are reported as such
    rather than being silently invented from the file."""
    pkg_path = d / "package.json"
    cfg_dir = _scene_cfg_dir(d)
    if not pkg_path.is_file() or not cfg_dir.is_dir():
        return []
    try:
        pkg = json.loads(pkg_path.read_text())
    except Exception:
        return []
    # A package is {manifest, buildings}; the nodes live in the manifest.
    manifest = pkg.get("manifest", pkg)
    applied = []
    changed = False
    for n in manifest.get("nodes", []):
        if n.get("type") not in ("gnb", "tower"):
            continue
        cfg = cfg_dir / f"du_{_node_key(n)}.yaml"
        if not cfg.is_file():
            continue
        cell = _cell_from_cfg(cfg)
        if not cell:
            continue
        rf = n.setdefault("rf", {})
        if cell.get("freq_hz"):
            rf["freq_hz"] = cell["freq_hz"]
            changed = True
        if cell.get("band"):
            rf["band"] = cell["band"]
            changed = True
        if cell.get("antennas_dl"):
            # One antenna port in the config is one element in the traced array.
            rf.setdefault("array", {})
            rf["array"]["rows"] = 1
            rf["array"]["cols"] = int(cell["antennas_dl"])
            changed = True
        rf["config_file"] = cfg.name
        applied.append({"node": _node_key(n), "config": cfg.name, **cell})
    if changed:
        pkg_path.write_text(json.dumps(pkg))
    return applied


# --------------------------------------------------------------------------- #
# Sionna model settings — per scene
#
# The radio (carrier, bandwidth, antenna ports) belongs to the gNB's config file. These are
# the modelling choices on top of it: how the ray tracer is allowed to propagate, what
# antenna is assumed, and how the channel is shaped before the DU sees it. Kept per scene
# and nowhere else, so reopening a scene reproduces the run that made it.
#
# Every default is what the pipeline already did, so a scene that has never been tuned
# behaves exactly as before.
SIONNA_DEFAULTS: dict = {
    # propagation — PathSolver / RadioMapSolver
    #
    # The full stack is on. Measured on 2GNBScene, 21 route points at max_depth 5:
    #   diffraction        +4.25 dB mean, but unevenly - +17.3 dB at one obstructed point,
    #                      ~0 dB where the direct ray already dominates. The gains land on
    #                      the weak points, which is where a cell edge gets decided, so it
    #                      matters more to handover than the average suggests.
    #   edge_diffraction   no measurable change on top of diffraction; kept because it is
    #                      the more complete wedge model and costs nothing extra here.
    #   diffuse_reflection +0.025 dB with the rest of the stack on, ~1.4x the time. Close to
    #                      inert on flat extruded facades - there is no roughness to scatter
    #                      from. On for completeness, not because it earns its keep.
    # Together these cost roughly 2-6x the trace/coverage time; that is deliberate.
    "max_depth": 5,
    "los": True,
    "specular_reflection": True,
    "diffuse_reflection": True,
    "refraction": True,
    "diffraction": True,
    "edge_diffraction": True,
    # antenna model (rows/cols default to the gNB config; set to override it)
    "array_pattern": "tr38901",
    "array_pol": "V",
    "array_rows": None,
    "array_cols": None,
    "rx_pattern": "iso",
    "rx_pol": "V",
    # carrier override (None = take the gNB config's dl_arfcn)
    "freq_hz": None,
    # channel shaping — what reaches the DU
    "num_taps": None,          # None = derive from the scene's delay spread
    "max_drop_db": 45.0,
    "normalize": True,
    "normalize_delays": True,
    # advanced / performance
    "samples_per_src": 1000000,
    "max_num_paths_per_src": 1000000,
    "synthetic_array": True,
    "seed": 42,
    "rr_depth": -1,
    "rr_prob": 0.95,
    "stop_threshold": None,
    # Diffuse scattering S (0..1) given to every material. None keeps the materials' own value,
    # which for the ITU set is 0 - so diffuse_reflection above contributes nothing until this is
    # set. The clutter a sensing radar sees off building faces is mostly diffuse.
    "scattering_coefficient": None,
}

_SIONNA_BOOL = {"los", "specular_reflection", "diffuse_reflection", "refraction",
                "diffraction", "edge_diffraction", "normalize", "normalize_delays",
                "synthetic_array"}
_SIONNA_INT = {"max_depth", "array_rows", "array_cols", "num_taps", "samples_per_src",
               "max_num_paths_per_src", "seed", "rr_depth"}
_SIONNA_FLOAT = {"max_drop_db", "rr_prob", "stop_threshold", "freq_hz", "scattering_coefficient"}
_SIONNA_STR = {"array_pattern", "array_pol", "rx_pattern", "rx_pol"}
_PATTERNS = {"iso", "dipole", "hw_dipole", "tr38901"}
_POLS = {"V", "H", "VH", "cross"}


def sionna_params(d: Path) -> dict:
    """This scene's Sionna settings, defaults filled in."""
    out = dict(SIONNA_DEFAULTS)
    stored = _read_meta(d).get("sionna") or {}
    for k, v in stored.items():
        if k in out:
            out[k] = v
    return out


# Frequency bands each ITU-R P2040 material is defined over, from Sionna's own table
# (sionna/rt/radio_materials/itu.py, ITU_MATERIALS_PROPERTIES). Outside them Sionna raises
# part-way through a solve, so the carrier is checked against them before anything is stored.
_ITU_BANDS_GHZ = {
    "concrete": (1.0, 100.0), "brick": (1.0, 40.0), "plasterboard": (1.0, 100.0),
    "wood": (0.001, 100.0), "glass": (0.1, 100.0), "ceiling_board": (1.0, 100.0),
    "chipboard": (1.0, 100.0), "plywood": (1.0, 40.0), "marble": (1.0, 60.0),
    "floorboard": (50.0, 100.0), "metal": (1.0, 100.0),
    "very_dry_ground": (1.0, 10.0), "medium_dry_ground": (1.0, 10.0),
    "wet_ground": (1.0, 10.0),
}


def _scene_freq_limits(d) -> tuple:
    """(min_ghz, max_ghz, limiting_material) for the materials this scene is built from.

    Read from the scene's own XML, not assumed: a scene made only of concrete really can be
    solved at 100 GHz and a fixed cap would refuse it. The ground is usually what binds, at
    10 GHz. An unreadable scene falls back to that, which errs toward refusing.
    """
    try:
        xml = (d / "scene" / "scene.xml").read_text(errors="ignore")
    except Exception:
        return 1.0, 10.0, "ground material"
    import re as _re
    lo, hi, who = 0.0, 1e9, None
    for n in set(_re.findall(r'<bsdf[^>]*id="([a-z_]+)"', xml)):
        band = _ITU_BANDS_GHZ.get(n)
        if not band:
            continue
        lo = max(lo, band[0])
        if band[1] < hi:
            hi, who = band[1], n
    if who is None:
        return 1.0, 10.0, "ground material"
    return lo, hi, who


def _clean_sionna(body: dict, scene_dir=None):
    """Validate what the dashboard sends. Anything unknown is refused rather than stored,
    so a typo cannot sit in a scene pretending to be a setting."""
    out: dict = {}
    for k, v in body.items():
        if k not in SIONNA_DEFAULTS:
            return f"unknown setting '{k}'"
        if v is None:
            out[k] = None
            continue
        try:
            if k in _SIONNA_BOOL:
                out[k] = bool(v)
            elif k in _SIONNA_INT:
                out[k] = int(v)
            elif k in _SIONNA_FLOAT:
                out[k] = float(v)
            elif k in _SIONNA_STR:
                out[k] = str(v)
        except (TypeError, ValueError):
            return f"'{k}' is not a valid value"
    if out.get("array_pattern") and out["array_pattern"] not in _PATTERNS:
        return f"array_pattern must be one of {sorted(_PATTERNS)}"
    if out.get("rx_pattern") and out["rx_pattern"] not in _PATTERNS:
        return f"rx_pattern must be one of {sorted(_PATTERNS)}"
    if out.get("array_pol") and out["array_pol"] not in _POLS:
        return f"array_pol must be one of {sorted(_POLS)}"
    if out.get("rx_pol") and out["rx_pol"] not in _POLS:
        return f"rx_pol must be one of {sorted(_POLS)}"
    # 10, not 12: /trace, /coverage and /channel all clamp max_depth to 0..10, so storing
    # a larger value only produces a scene whose recorded depth is not the depth that ran.
    if out.get("max_depth") is not None and not (0 <= out["max_depth"] <= 10):
        return "max_depth must be 0..10 (every solve stage clamps to 10)"
    if out.get("num_taps") is not None and not (1 <= out["num_taps"] <= 64):
        return "num_taps must be 1..64 (the DU wire format caps at 64)"
    if out.get("max_drop_db") is not None and not (0 <= out["max_drop_db"] <= 200):
        return "max_drop_db must be 0..200"
    if out.get("freq_hz"):
        # Caught here rather than in the solver: 28 GHz used to store without complaint and
        # then fail the trace with an ITU material error that named no field.
        f_ghz = float(out["freq_hz"]) / 1e9
        if not (0.001 <= f_ghz <= 1000.0):
            return "carrier must be 0.001..1000 GHz (0 means take it from the gNB config)"
        if scene_dir is not None:
            lo, hi, who = _scene_freq_limits(scene_dir)
            if not (lo <= f_ghz <= hi):
                return (f"carrier {f_ghz:g} GHz is outside {lo:g}-{hi:g} GHz, the range "
                        f"ITU-R P2040 defines '{who}' over. This scene is built from that "
                        f"material, so Sionna cannot solve it at {f_ghz:g} GHz.")
    for k in ("array_rows", "array_cols"):
        if out.get(k) is not None and not (1 <= out[k] <= 8):
            return f"{k} must be 1..8"
    # The advanced solver knobs. The panel bounds these, but a direct POST did not - measured:
    # rr_depth 999, rr_prob 5.0 and samples_per_src 1e12 were all stored and passed to the
    # solver. Checked here so the panel and the API agree on what is a legal scene.
    if out.get("rr_depth") is not None and not (-1 <= out["rr_depth"] <= 10):
        return ("rr_depth must be -1..10 (-1 lets Sionna choose; above max_depth's own "
                "limit of 10 the roulette depth can never be reached)")
    if out.get("scattering_coefficient") is not None and not (0.0 <= out["scattering_coefficient"] <= 1.0):
        return "scattering_coefficient must be 0..1 - it is the share of reflected energy scattered diffusely"
    if out.get("rr_prob") is not None and not (0.0 <= out["rr_prob"] <= 1.0):
        return "rr_prob must be 0..1 - it is the probability a weak ray survives"
    for k in ("samples_per_src", "max_num_paths_per_src"):
        if out.get(k) is not None and not (1_000 <= out[k] <= 100_000_000):
            return f"{k} must be 1000..100000000"
    return out


@router.get("/scenes/{scene_id}/sionna")
def scene_sionna(scene_id: str):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    return {"ok": True, "scene_id": scene_id, "params": sionna_params(d),
            "defaults": SIONNA_DEFAULTS}


@router.post("/scenes/{scene_id}/sionna")
async def scene_sionna_set(scene_id: str, req: Request):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    body = await _json(req)
    if body.get("reset"):
        _write_meta(d, sionna={})
        return {"ok": True, "scene_id": scene_id, "params": sionna_params(d)}
    cleaned = _clean_sionna({k: v for k, v in body.items() if k != "reset"}, scene_dir=d)
    if isinstance(cleaned, str):
        return _bad(cleaned)
    stored = dict(_read_meta(d).get("sionna") or {})
    stored.update(cleaned)
    _write_meta(d, sionna=stored)
    return {"ok": True, "scene_id": scene_id, "params": sionna_params(d)}


def _solver_flags(p: dict, for_coverage: bool = False) -> list:
    """The physics switches, as our scene_builder scripts take them.

    for_coverage drops the two flags RadioMapSolver has no parameter for. PathSolver takes
    samples_per_src and max_num_paths_per_src; RadioMapSolver takes samples_per_tx, which is
    the Coverage panel's own "Samples / tx" field and arrives as --samples. Sending the
    per-source pair to coverage.py meant it was parsed and silently dropped, so the command
    line showed a ray budget that had no effect on the solve.
    """
    out = ["--max-depth", str(p["max_depth"])]
    for key, flag in (("los", "los"), ("specular_reflection", "specular"),
                      ("diffuse_reflection", "diffuse"), ("refraction", "refraction"),
                      ("diffraction", "diffraction"), ("edge_diffraction", "edge-diffraction")):
        out.append(f"--{flag}" if p.get(key) else f"--no-{flag}")
    out += ["--array-pattern", str(p["array_pattern"]), "--array-pol", str(p["array_pol"]),
            "--rx-pattern", str(p["rx_pattern"]), "--rx-pol", str(p["rx_pol"]),
            "--seed", str(p["seed"])]
    if not for_coverage:
        # PathSolver only. RadioMapSolver's budget is samples_per_tx, sent as --samples.
        out += ["--samples-per-src", str(p["samples_per_src"]),
                "--max-paths-per-src", str(p["max_num_paths_per_src"])]
    if not p.get("synthetic_array"):
        out.append("--no-synthetic-array")
    for k, flag in (("array_rows", "--array-rows"), ("array_cols", "--array-cols"),
                    ("freq_hz", "--freq-hz"), ("num_taps", "--num-taps"),
                    ("scattering_coefficient", "--scattering-coefficient")):
        if p.get(k) is not None:
            out += [flag, str(p[k])]
    return out


# --------------------------------------------------------------------------- #
# UE settings — per scene
#
# What run_nue.sh is given when the UE is brought up. Defaults are the launcher's own,
# with the two the end-to-end recipe insists on: 106 PRBs for a 40 MHz / 30 kHz cell and
# SD 0xffffff for an SST-only core.
#
# Band, carrier and numerology are NOT here: run_nue.sh hardcodes band 78, 3489.42 MHz and
# numerology 1, so they cannot be set from outside it. They are reported instead, next to
# what the cell is actually on, because a UE tuned elsewhere simply never syncs.
UE_FIXED = {"band": 78, "freq_hz": 3489420000.0, "numerology": 1, "sst": 1, "dnn": "oai"}

def _default_cpus() -> tuple:
    """Cores for the UE and for its ZMQ proxy, from the machine actually running them.

    Two things were wrong with a hardcoded 7-20. On an eighteen-core host those last three
    cores do not exist; taskset silently clamps rather than complaining, so the setting read
    as deliberate and meant something else. And the proxy had none of its own, so it landed
    on the UE's — run_nue.sh warns about exactly that: the proxy's handover loop lifts itself
    to SCHED_FIFO 98 and starves the UE's real-time threads.

    So: the top two cores to the proxy, the band below to the UE, and the low cores left for
    the CU, the DU and everything else. Too few cores to divide and nothing is pinned, which
    is better than pinning two things onto one another.
    """
    n = os.cpu_count() or 0
    if n < 12:
        return "", ""
    top = n - 1
    return f"7-{top - 2}", f"{top - 1}-{top}"


_DEF_UE_CPUS, _DEF_PROXY_CPUS = _default_cpus()

UE_DEFAULTS: dict = {
    "n_ues": 1,
    "n_rb": None,            # None = from the cell's bandwidth and subcarrier spacing
    "sd": 16777215,          # 0xffffff — "no SD", which an SST-only core requires
    "imsi_base": "001010000000002",
    "key": "fec86ba6eb707ed08905757b1bb44b8f",
    "opc": "C42449363BBAD02B66D16BC975D77CC1",
    "ssb_scan": None,        # None = the launcher's rule (fixed SSB only at 51 PRBs)
    "ssb": 0,
    "tq_sampling": False,
    "ue_cpus": _DEF_UE_CPUS,
    "proxy_cpus": _DEF_PROXY_CPUS,
    "ue_rt_prio": None,
    "stagger_s": 1.5,
    # How the UE moves while the channel streams. A route drawn on the map is walked at a
    # speed, not in a number of steps: the step count then follows from how far the path is
    # and how often the channel is published, which is what makes the movement mean anything.
    "move": "static",         # "static" | "route"
    "speed_mps": 1.4,         # a walking pace
    "loop_route": True,       # turn round at the end rather than jumping back to the start
}

# 3GPP 38.101-1 table 5.3.2-1: how many resource blocks fit a bandwidth at each spacing.
_PRB = {
    15: {5: 25, 10: 52, 15: 79, 20: 106, 25: 133, 30: 160, 40: 216, 50: 270},
    30: {5: 11, 10: 24, 15: 38, 20: 51, 25: 65, 30: 78, 40: 106, 50: 133,
         60: 162, 70: 189, 80: 217, 90: 245, 100: 273},
    60: {10: 11, 15: 18, 20: 24, 25: 31, 30: 38, 40: 51, 50: 65, 60: 79,
         70: 93, 80: 107, 90: 121, 100: 135},
}


def prb_for(bw_mhz, scs_khz):
    """PRBs for a bandwidth/spacing pair, or None when the pair is not a standard one."""
    try:
        return _PRB[int(scs_khz)][int(bw_mhz)]
    except (KeyError, TypeError, ValueError):
        return None


# Worked out for every scene, every time, and not editable: the subscriber the core is
# provisioned for, and the core pinning for the machine actually running the UE. A stored
# copy is ignored rather than honoured - scene 20260807-064734-f09c51 still carried
# ue_cpus 7-15 from a smaller host, and taskset clamps such a range silently instead of
# complaining, so the run would have looked deliberate while meaning something else.
UE_DERIVED = ("imsi_base", "sd", "key", "opc", "ue_cpus", "proxy_cpus")


def ue_params(d: Path) -> dict:
    out = dict(UE_DEFAULTS)
    stored = _read_meta(d).get("ue") or {}
    for k, v in stored.items():
        if k in out and k not in UE_DERIVED:
            out[k] = v
    # Recomputed here rather than read: the machine can change under a scene.
    ue_cpus, proxy_cpus = _default_cpus()
    out["ue_cpus"], out["proxy_cpus"] = ue_cpus, proxy_cpus
    return out


def _du_cell_of_scene(d: Path) -> dict:
    """The cell this scene runs: its chosen O-DU config, read for bandwidth and spacing."""
    meta = _read_meta(d)
    p = _resolve_cfg(str(meta.get("du_config") or ""))
    if p is None:
        paths = _du_paths()
        p = paths[0] if paths else None
    if p is None:
        return {}
    cell = _cell_from_cfg(p)
    try:
        import yaml as _yaml
        doc = _yaml.safe_load(p.read_text(errors="replace")) or {}
        scs = (doc.get("cell_cfg") or {}).get("common_scs")
        if scs:
            cell["scs_khz"] = int(scs)
    except Exception:
        pass
    cell["config"] = p.name
    return cell


def real_du_cell(d: Path) -> tuple:
    """(cell, None) from the DU config this scene really runs, or ({}, why) - never a guess.

    _du_cell_of_scene falls back to the first DU config on disk when the scene's own cannot be
    found. For a noise floor or a sensing run that silently uses another cell's numbers -
    measured on 2026-10-13: NewDelhiTest1 points at a path from another machine and 2GNBScene4
    at a file since renamed *.BROKEN-ue-cannot-attach, and both fell back to
    du_f1u_multiple_sockets.yml, which states no cell at all."""
    chosen = str(_read_meta(d).get("du_config") or "")
    if not chosen:
        return {}, "this scene has no DU config chosen - pick one in the Scenario Builder's O-DU step"
    if _resolve_cfg(chosen) is None:
        return {}, f"this scene's DU config ({Path(chosen).name}) no longer exists - pick another in the Scenario Builder's O-DU step"
    cell = _du_cell_of_scene(d)
    missing = [k for k in ("freq_hz", "bw_mhz", "scs_khz") if not cell.get(k)]
    if missing:
        return {}, f"DU config {cell.get('config')} does not state {', '.join(missing)}"
    cell["prb"] = prb_for(cell["bw_mhz"], cell["scs_khz"])
    if not cell["prb"]:
        return {}, f"{cell['bw_mhz']:g} MHz at {cell['scs_khz']} kHz is not a standard NR bandwidth"
    cell["chosen_path"] = chosen
    return cell, None


def _path_len(points) -> float:
    """Metres along a polyline given as [[x, y, z], ...]."""
    return round(sum(
        math.dist(points[i], points[i + 1]) for i in range(len(points) - 1)), 1)


def _scene_route(d: Path):
    """The path the scene's UE walks, as ENU metres. Empty when none was drawn.

    The full set of corners when the map exported one; the two endpoints otherwise, which is
    all a scene built before routes had corners can offer.
    """
    try:
        pkg = json.loads((d / "package.json").read_text())
    except (OSError, ValueError):
        return []
    manifest = pkg.get("manifest", pkg)
    for n in manifest.get("nodes", []) or []:
        if n.get("type") != "ue":
            continue
        pts = n.get("route_points_enu")
        if isinstance(pts, list) and len(pts) >= 2:
            return [[float(v) for v in p] for p in pts]
        r = n.get("route_enu")
        if isinstance(r, dict) and r.get("start") and r.get("end"):
            return [[float(v) for v in r["start"]], [float(v) for v in r["end"]]]
    return []


def walk_route(points, steps: int):
    """The positions a receiver visits along a polyline, evenly spaced by distance.

    The same sampling live_channel.py does, so seq N here is the position it traced as seq N.
    Kept on this side as well because the publisher prints its position rounded to the metre;
    reconstructing it from the route is exact, and needs nothing changed in OCUDU.
    """
    pts = [[float(v) for v in q] for q in points]
    if len(pts) < 2:
        return pts[:1]
    seg = [math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
    total = sum(seg)
    if total <= 0:
        return pts[:1]
    cum, acc = [0.0], 0.0
    for s in seg:
        acc += s
        cum.append(acc)
    n = max(2, int(steps))
    out = []
    for i in range(n):
        d = total * i / (n - 1)
        j = min(bisect.bisect_right(cum, d) - 1, len(seg) - 1)
        j = max(j, 0)
        t = (d - cum[j]) / seg[j] if seg[j] > 0 else 0.0
        out.append([round(pts[j][k] + t * (pts[j + 1][k] - pts[j][k]), 2) for k in range(3)])
    return out


def ue_effective(d: Path) -> dict:
    """What the UE will actually be started with, and where each value came from."""
    p = ue_params(d)
    cell = _du_cell_of_scene(d)
    derived = prb_for(cell.get("bw_mhz"), cell.get("scs_khz"))
    n_rb = int(p["n_rb"]) if p.get("n_rb") else (derived or 106)
    ssb_scan = p["ssb_scan"]
    if ssb_scan is None:
        ssb_scan = 0 if n_rb == 51 else 1        # the launcher's own rule
    carrier_mismatch = bool(cell.get("freq_hz")
                            and abs(float(cell["freq_hz"]) - UE_FIXED["freq_hz"]) > 1e6)
    route = _scene_route(d)
    # A path drawn on the map, a UE standing on it, and the UE set to stay put is not a
    # choice anyone makes — it is the default from before movement existed. Left alone the
    # channel is one position republished, its applied loss is 0 dB for ever, and the RAN
    # sees an unattenuated channel: SINR pinned at its ceiling whatever the scene says. So a
    # scene that has a path walks it unless someone said otherwise in so many words.
    stored = _read_meta(d).get("ue") or {}
    implied = "move" not in stored and len(route) >= 2
    move_eff = "route" if implied else p["move"]
    return {
        **p,
        "move_effective": move_eff,
        "move_implied": implied,
        "route_points": len(route),
        "route_len_m": _path_len(route),
        "n_rb_effective": n_rb,
        "n_rb_derived": derived,
        "ssb_scan_effective": int(bool(ssb_scan)),
        "cell": cell,
        "fixed": UE_FIXED,
        "carrier_mismatch": carrier_mismatch,
    }


_UE_INT = {"n_ues", "n_rb", "sd", "ssb", "ue_rt_prio", "ssb_scan"}
_UE_STR = {"imsi_base", "key", "opc", "ue_cpus", "proxy_cpus", "move"}


def _clean_ue(body: dict):
    out: dict = {}
    for k, v in body.items():
        if k not in UE_DEFAULTS:
            return f"unknown setting '{k}'"
        # Derived per scene, so there is nothing to store. Skipped rather than refused: an
        # older client that still sends them should keep working, it just cannot change them.
        if k in UE_DERIVED:
            continue
        if v is None or v == "":
            out[k] = None if k not in _UE_STR else ""
            continue
        try:
            if k in _UE_INT:
                out[k] = int(v)
            elif k in ("stagger_s", "speed_mps"):
                out[k] = float(v)
            elif k in ("tq_sampling", "loop_route"):
                out[k] = bool(v)
            else:
                out[k] = str(v).strip()
        except (TypeError, ValueError):
            return f"'{k}' is not a valid value"
    if out.get("n_ues") is not None and not (1 <= out["n_ues"] <= 16):
        return "n_ues must be 1..16"
    if out.get("n_rb") is not None and not (11 <= out["n_rb"] <= 273):
        return "n_rb must be 11..273"
    if out.get("sd") is not None and not (0 <= out["sd"] <= 16777215):
        return "sd must be 0..16777215 (0xffffff means 'no SD')"
    if out.get("ssb") is not None and not (0 <= out["ssb"] <= 63):
        return "ssb must be 0..63"
    if out.get("stagger_s") is not None and not (0 <= out["stagger_s"] <= 60):
        return "stagger_s must be 0..60"
    if out.get("move") and out["move"] not in ("static", "route"):
        return "move must be 'static' or 'route'"
    if out.get("speed_mps") is not None and not (0.1 <= out["speed_mps"] <= 60):
        return "speed_mps must be 0.1..60 (0.1 m/s to 216 km/h)"
    if out.get("imsi_base") and not re.fullmatch(r"\d{15}", out["imsi_base"]):
        return "imsi_base must be 15 digits"
    for k in ("key", "opc"):
        if out.get(k) and not re.fullmatch(r"[0-9a-fA-F]{32}", out[k]):
            return f"{k} must be 32 hex characters"
    for k in ("ue_cpus", "proxy_cpus"):
        if out.get(k) and not re.fullmatch(r"[0-9,\-]{1,32}", out[k]):
            return f"{k} must be a CPU list like 7-20 or 4,5,6"
    return out


@router.get("/scenes/{scene_id}/ue")
def scene_ue(scene_id: str):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    return {"ok": True, "scene_id": scene_id, "params": ue_params(d),
            "effective": ue_effective(d), "defaults": UE_DEFAULTS}


@router.post("/scenes/{scene_id}/ue")
async def scene_ue_set(scene_id: str, req: Request):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    body = await _json(req)
    if body.get("reset"):
        _write_meta(d, ue={})
        return {"ok": True, "scene_id": scene_id, "params": ue_params(d),
                "effective": ue_effective(d)}
    cleaned = _clean_ue({k: v for k, v in body.items() if k != "reset"})
    if isinstance(cleaned, str):
        return _bad(cleaned)
    stored = dict(_read_meta(d).get("ue") or {})
    stored.update(cleaned)
    _write_meta(d, ue=stored)
    return {"ok": True, "scene_id": scene_id, "params": ue_params(d),
            "effective": ue_effective(d)}


@router.get("/scenes/{scene_id}/radio")
def scene_radio(scene_id: str):
    """What each gNB's radio will be, and where each number comes from."""
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    pkg_path = d / "package.json"
    if not pkg_path.is_file():
        return {"ok": True, "scene_id": scene_id, "transmitters": []}
    try:
        pkg = json.loads(pkg_path.read_text())
    except Exception:
        return _bad("this scene's package could not be read")
    manifest = pkg.get("manifest", pkg)
    cfg_dir = _scene_cfg_dir(d)
    out = []
    for n in manifest.get("nodes", []):
        if n.get("type") not in ("gnb", "tower"):
            continue
        cfg = cfg_dir / f"du_{_node_key(n)}.yaml"
        cell = _cell_from_cfg(cfg) if cfg.is_file() else {}
        rf = n.get("rf") or {}
        out.append({
            "id": _node_key(n), "name": n.get("name"),
            "config": cfg.name if cfg.is_file() else None,
            "from_config": {
                "freq_hz": cell.get("freq_hz"), "band": cell.get("band"),
                "antennas_dl": cell.get("antennas_dl"), "bw_mhz": cell.get("bw_mhz"),
                "pci": cell.get("pci"),
            },
            # These are not in an O-DU config; the design supplies them.
            "from_design": {
                "tx_power_dbm": rf.get("tx_power_dbm"),
                "azimuth_deg": rf.get("azimuth_deg"),
                "downtilt_deg": rf.get("downtilt_deg"),
                "height_agl_m": n.get("height_agl_m"),
            },
        })
    return {"ok": True, "scene_id": scene_id, "transmitters": out}


@router.get("/du-configs/text")
def du_config_text(path: str = ""):
    """The YAML the DU actually runs, as text, so it can be edited in the browser."""
    p = _resolve_cfg(path)
    if p is None:
        return _bad("unknown config (must be one of the configured DU config files)", 404)
    try:
        return {"ok": True, "path": str(p), "name": p.name, "text": p.read_text(errors="replace")}
    except OSError as exc:
        return _bad(f"could not read {p.name}: {exc}")


@router.post("/du-configs/text")
async def du_config_save(req: Request):
    """Save an edited DU config back over the file the DU runs.

    Only files already in the configured directories can be written, so this cannot create
    or reach anything new. The first save keeps a .bak of the original: this is the file a
    live radio will start from, and a typo here is otherwise unrecoverable."""
    body = await _json(req)
    p = _resolve_cfg(str(body.get("path", "")))
    if p is None:
        return _bad("unknown config (must be one of the configured DU config files)", 404)
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return _bad("text is required")
    if len(text) > 512_000:
        return _bad("that file is too large to save from the browser")
    try:
        import yaml as _yaml
        _yaml.safe_load(text)          # refuse to write something the DU cannot parse
    except Exception as exc:
        return _bad(f"not valid YAML: {str(exc)[:200]}")
    try:
        bak = p.with_suffix(p.suffix + ".bak")
        if not bak.exists():
            bak.write_text(p.read_text(errors="replace"))
        tmp = p.with_name(p.name + ".tmp")
        tmp.write_text(text)
        tmp.replace(p)                 # write-then-rename: never a half-written config
    except OSError as exc:
        return _bad(f"could not save {p.name}: {exc}")
    return {"ok": True, "path": str(p), "name": p.name, "backup": str(bak)}


# --------------------------------------------------------------------------- #
# Site models — the measured buildings, trees and ground of one real place, built by
# scene_builder/realsite. The map draws them in place of Overture; the scene builder takes
# the ground and the trees from them. Read-only here: a site is built offline from its sources.
# --------------------------------------------------------------------------- #
SITES_DIR = Path(os.environ.get("SKYLINE_SITES_DIR", WORK / "_sites"))
SITE_FILES = {"buildings.pmtiles": "application/vnd.pmtiles",
              "buildings.geojson": "application/geo+json",
              "trees.json": "application/json",
              "site.json": "application/json"}
_SITE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")


def _site_dir(site_id) -> Optional[Path]:
    """The directory of a site that exists, or None. Ids are a closed alphabet, so a site id
    can never reach outside SITES_DIR."""
    if not isinstance(site_id, str) or not _SITE_ID.match(site_id):
        return None
    d = SITES_DIR / site_id
    return d if (d / "site.json").is_file() else None


REALSITE_PY = os.environ.get("SKYLINE_REALSITE_PYTHON", str(Path.home() / "realsite" / "env" / "bin" / "python"))
TREES_DIR = WORK / "_trees"
TREE_Z = 15
TREE_MAX_TILES = 36            # a 3 km view at high latitude (London: about 25 tiles of zoom 15)
_TREE_LOCK = threading.Lock()
_TREE_TILE_LOCKS: dict = {}


def _overture_release() -> str:
    """The Overture release the map's buildings come from (overture_fetch.DEFAULT_RELEASE, one place)."""
    m = re.search(r'DEFAULT_RELEASE\s*=\s*"([^"]+)"', (SCENE_BUILDER / "overture_fetch.py").read_text())
    return m.group(1) if m else "2026-09-23.0"


def _canopy_cmd(bbox, out: Path, buildings: Optional[Path] = None) -> list:
    cmd = [REALSITE_PY, "-u", str(SCENE_BUILDER / "canopy_trees.py"), "--bbox=" + ",".join(f"{v:.7f}" for v in bbox),   # '=': a western longitude starts with '-' 
           "--out", str(out)]
    return cmd + (["--buildings", str(buildings)] if buildings else ["--overture-release", _overture_release()])


def canopy_trees_for_scene(d: Path, bbox: dict, job) -> dict:
    """Trees for a scene's area into <scene>/canopy/trees.json, masked by the scene's own footprints."""
    out = d / "canopy" / "trees.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    bb = (float(bbox["min_lon"]), float(bbox["min_lat"]), float(bbox["max_lon"]), float(bbox["max_lat"]))
    try:
        txt = _stream(job, _canopy_cmd(bb, out, d / "package.json"), 900)
        info = json.loads(txt.strip().splitlines()[-1])
        return {"ok": True, "trees": info.get("trees", 0),
                "source": "Meta / WRI canopy height map 2024 (1 m), masked by the scene's buildings"}
    except Exception as exc:  # noqa: BLE001
        if getattr(job, "cancelled", False):
            raise
        return {"ok": False, "trees": 0, "why": f"no trees: could not read the canopy height map ({str(exc)[:200]})"}


def _tile_bounds(x: int, y: int, z: int) -> tuple:
    n = 2 ** z

    def lat(yy):
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * yy / n))))
    return (x / n * 360.0 - 180.0, lat(y + 1), (x + 1) / n * 360.0 - 180.0, lat(y))


@router.get("/trees")
def trees(bbox: str = ""):
    """Trees in an area of the map (min_lon,min_lat,max_lon,max_lat), from the canopy height map, cached per z15
    tile under work/_trees (a tile is computed once, about 5-10 s). Site models keep their own surveyed trees."""
    try:
        b = [float(v) for v in bbox.split(",")]
        assert len(b) == 4 and b[0] < b[2] and b[1] < b[3] and -85 < b[1] and b[3] < 85
    except Exception:  # noqa: BLE001
        return _bad("bbox must be min_lon,min_lat,max_lon,max_lat")
    n = 2 ** TREE_Z

    def txy(lon, la):
        sn = math.sin(math.radians(la))
        return int((lon + 180) / 360 * n), int((0.5 - math.log((1 + sn) / (1 - sn)) / (4 * math.pi)) * n)
    x0, y1 = txy(b[0], b[1])
    x1, y0 = txy(b[2], b[3])
    tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    if len(tiles) > TREE_MAX_TILES:
        return _bad(f"area too large for trees ({len(tiles)} tiles of zoom {TREE_Z}; at most {TREE_MAX_TILES}): zoom in")
    TREES_DIR.mkdir(parents=True, exist_ok=True)
    rows, failed, head = [], [], None

    def make(xy):
        """One tile computed (once: a lock per tile), in parallel with the others; None or why it failed."""
        x, y = xy
        f = TREES_DIR / f"{TREE_Z}_{x}_{y}.json"
        with _TREE_LOCK:
            lk = _TREE_TILE_LOCKS.setdefault((x, y), threading.Lock())
        with lk:
            if f.exists():
                return None
            tmp = f.with_name(f.stem + f".{uuid.uuid4().hex[:6]}.tmp")
            r = subprocess.run(_canopy_cmd(_tile_bounds(x, y, TREE_Z), tmp), capture_output=True, text=True,
                               timeout=300, cwd=str(SCENE_BUILDER))
            if r.returncode or not tmp.exists():
                return f"{x},{y}: {(r.stderr or '')[-200:]}"
            tmp.replace(f)
            return "computed"
    from concurrent.futures import ThreadPoolExecutor
    todo = [xy for xy in tiles if not (TREES_DIR / f"{TREE_Z}_{xy[0]}_{xy[1]}.json").exists()]
    with ThreadPoolExecutor(max_workers=6) as ex:
        res = list(ex.map(make, todo))
    computed = sum(1 for v in res if v == "computed")
    failed += [v for v in res if v not in (None, "computed")]
    for x, y in tiles:
        f = TREES_DIR / f"{TREE_Z}_{x}_{y}.json"
        if not f.exists():
            continue
        try:
            t = json.loads(f.read_text())
        except (OSError, ValueError):
            failed.append(f"{x},{y}: unreadable cache")
            continue
        head = head or t
        rows += t["trees"]
    return {"ok": True, "trees": rows, "fields": (head or {}).get("fields"), "kinds": (head or {}).get("kinds"),
            "sources": (head or {}).get("sources"), "species": [""], "tiles": len(tiles), "computed": computed,
            "failed": failed}


@router.get("/sites")
def sites():
    out = []
    for d in (sorted(SITES_DIR.iterdir()) if SITES_DIR.is_dir() else []):
        if not _SITE_ID.match(d.name) or not (d / "site.json").is_file():
            continue
        try:
            s = json.loads((d / "site.json").read_text())
        except (OSError, ValueError):
            continue
        out.append({"id": d.name, "name": s.get("name") or d.name, "bbox": s.get("site"),
                    "built": s.get("built"), "attribution": s.get("attribution"),
                    "building_parts": s.get("building_parts"),
                    "trees": (s.get("trees_inventory_alive") or 0) + (s.get("trees_lidar") or 0)})
    return {"sites": out}


_SITE_MODEL = re.compile(r"^[A-Za-z0-9_-]{1,64}\.(bin|skm|ply|png|jpg)$")


@router.get("/sites/{site_id}/models/{name}")
def site_model_file(site_id: str, name: str):
    """A detailed building of a site (models/<bid>.bin or .skm for the map, .ply for the scene
    builder, .png its preview, .jpg the photographs an .skm is textured with). Names are a closed pattern, so nothing outside models/ is reachable."""
    d = _site_dir(site_id)
    if d is None or not _SITE_MODEL.match(name):
        return _bad("unknown site model", 404)
    p = d / "models" / name
    if not p.is_file():
        return _bad("no such model", 404)
    media = {"bin": "application/octet-stream", "skm": "application/octet-stream", "ply": "application/octet-stream",
             "png": "image/png", "jpg": "image/jpeg"}[name.rsplit(".", 1)[1]]
    return Response(content=p.read_bytes(), media_type=media, headers={"Cache-Control": "no-cache"})


@router.get("/sites/{site_id}/{name}")
def site_file(site_id: str, name: str, req: Request):
    """One file of a site. Honours a single byte Range, which is how PMTiles reads its
    archive: the map fetches the header and then only the tiles it needs."""
    d = _site_dir(site_id)
    if d is None or name not in SITE_FILES:
        return _bad("unknown site file", 404)
    p = d / name
    if not p.is_file():
        return _bad(f"{name} has not been built for this site", 404)
    size = p.stat().st_size
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-cache",
               "ETag": f'"{int(p.stat().st_mtime)}-{size}"'}
    rng = (req.headers.get("range") or "").strip()
    if rng:
        m = re.match(r"^bytes=(\d*)-(\d*)$", rng)
        if not m or (m.group(1) == "" and m.group(2) == ""):
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        if m.group(1) == "":                          # suffix: the last N bytes
            start, end = max(0, size - int(m.group(2))), size - 1
        else:
            start = int(m.group(1))
            end = min(size - 1, int(m.group(2))) if m.group(2) else size - 1
        if start >= size or start > end:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        with open(p, "rb") as fh:
            fh.seek(start)
            data = fh.read(end - start + 1)
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
        return Response(content=data, status_code=206, media_type=SITE_FILES[name], headers=headers)
    return Response(content=p.read_bytes(), media_type=SITE_FILES[name], headers=headers)


# --------------------------------------------------------------------------- #
# Uploaded meshes — used by building_edits.replace_with_model / custom_models
# --------------------------------------------------------------------------- #
@router.get("/models")
def models():
    out = []
    for p in sorted(MODELS_DIR.rglob("*")) if MODELS_DIR.is_dir() else []:
        if p.is_file() and p.suffix.lower() in MODEL_SUFFIXES:
            rel = p.relative_to(MODELS_DIR).as_posix()
            out.append({"name": rel, "size": p.stat().st_size, "uploaded": p.stat().st_mtime})
    return out


@router.post("/models")
async def model_upload(file: UploadFile = File(...)):
    """Store a user mesh so building replacements and custom models work from the browser."""
    # Keep the relative path an exporter chose — a .gltf refers to `buffers/x.bin`, and
    # flattening that is what made whole-folder uploads unusable. Every segment is checked
    # and `..` is impossible, so nothing can be written outside the models directory.
    raw = (file.filename or "").replace("\\", "/").strip("/")
    parts = [p for p in raw.split("/") if p not in ("", ".")]
    if not parts or any(not re.fullmatch(r"[A-Za-z0-9._-]+", p) or p == ".." for p in parts):
        return _bad("file name must be plain (letters, digits, dot, dash, underscore)")
    if len(parts) > 4:
        return _bad("model folders may be at most four levels deep")
    name = "/".join(parts)
    suffix = Path(name).suffix.lower()
    if suffix not in MODEL_SUFFIXES and suffix not in COMPANION_SUFFIXES:
        return _bad(f"unsupported model type; expected one of {sorted(MODEL_SUFFIXES)}")
    data = await file.read()
    if len(data) > MAX_MODEL_BYTES:
        return _bad(f"model is {len(data)//1024//1024} MB; the limit is {MAX_MODEL_BYTES//1024//1024} MB")
    if not data:
        return _bad("empty file")
    dest = MODELS_DIR / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return {"ok": True, "name": name, "size": len(data),
            "companion": suffix in COMPANION_SUFFIXES}


# The footprint a model actually has, so the browser can draw the thing rather than a pin.
# trimesh lives in the Sionna env, not this one, so it is asked out of process — the same
# reader that will build the scene, which means what you see placed is what gets built.
_SHAPE_SRC = r"""
import json, sys
sys.path.insert(0, sys.argv[3])
import numpy as np
from meshload import load_mesh
try:
    m = load_mesh(sys.argv[1])
except Exception as exc:
    print(json.dumps({"error": str(exc)[:400]})); raise SystemExit
v = np.asarray(m.vertices, dtype=float)
# Which way is up in the file. glTF says +Y, most CAD and mesh formats say +Z, and no
# reader can tell from the numbers alone — a model read on the wrong axis lies on its back
# and reports its depth as its height. Converting Y-up to Z-up is a +90 deg turn about X.
if len(sys.argv) > 2 and sys.argv[2] == "y" and v.size:
    v = np.column_stack([v[:, 0], -v[:, 2], v[:, 1]])
if v.size == 0:
    print(json.dumps({"error": "the file has no geometry"})); raise SystemExit
xy = np.unique(np.round(v[:, :2], 3), axis=0)
xy = xy[np.lexsort((xy[:, 1], xy[:, 0]))]
def half(pts):
    out = []
    for p in pts:
        while len(out) >= 2:
            (ax, ay), (bx, by) = out[-2], out[-1]
            if (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 1e-12:
                break
            out.pop()
        out.append(tuple(p))
    return out
hull = half(xy)[:-1] + half(xy[::-1])[:-1] if len(xy) >= 3 else [tuple(p) for p in xy]
if len(hull) > 60:                      # plenty for a footprint; keeps the payload small
    step = len(hull) / 60.0
    hull = [hull[int(i * step)] for i in range(60)]
c = np.mean(np.asarray(hull), axis=0) if hull else np.zeros(2)
lo, hi = v.min(axis=0), v.max(axis=0)
print(json.dumps({
    "points": [[round(p[0] - c[0], 3), round(p[1] - c[1], 3)] for p in hull],
    "height_m": round(float(hi[2] - lo[2]), 2),
    "size": [round(float(hi[0] - lo[0]), 2), round(float(hi[1] - lo[1]), 2),
             round(float(hi[2] - lo[2]), 2)],
}))
"""


@router.get("/models/{name:path}/shape")
def model_shape(name: str, request: Request):
    """Footprint outline (metres, centred on 0,0), height and overall size of a model."""
    p = _model_path(name)
    if p is None:
        return _bad("bad model name")
    if not p.is_file():
        return _bad("unknown model", 404)
    up = "y" if str(request.query_params.get("up", "")).lower() == "y" else "z"
    cache = p.with_name(p.name + (".shape-y.json" if up == "y" else ".shape.json"))
    if cache.is_file() and cache.stat().st_mtime >= p.stat().st_mtime:
        try:
            return json.loads(cache.read_text())
        except Exception:
            pass
    if not os.path.exists(SIONNA_PY):
        return _bad(f"mesh reader not available ({SIONNA_PY} missing)", 503)
    try:
        r = subprocess.run([SIONNA_PY, "-c", _SHAPE_SRC, str(p), up, str(SCENE_BUILDER)],
                           capture_output=True, text=True, timeout=90)
    except subprocess.TimeoutExpired:
        return _bad("the model took too long to read", 504)
    if r.returncode != 0:
        return _bad("could not read the model: " + (r.stderr or "").strip()[-160:], 415)
    try:
        out = json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return _bad("could not read the model", 415)
    if out.get("error"):
        return _bad(out["error"], 415)
    try:
        cache.write_text(json.dumps(out))
    except Exception:
        pass
    return out


# The model's actual triangles, for drawing it on the map as the thing it is rather than as
# a box around it. Decimated: a Revit export runs to hundreds of thousands of faces, which
# is neither shippable nor needed to read a shape on screen. Positions are metres, centred
# the same way the footprint is, so both anchor identically.
_MESH_SRC = r"""
import json, sys, struct
sys.path.insert(0, sys.argv[3])
import numpy as np
from meshload import load_mesh
m = load_mesh(sys.argv[1])
v = np.asarray(m.vertices, dtype=float)
if len(sys.argv) > 2 and sys.argv[2] == "y" and v.size:
    v = np.column_stack([v[:, 0], -v[:, 2], v[:, 1]])
    m.vertices = v
target = int(sys.argv[4])
if len(m.faces) > target:
    try:
        m = m.simplify_quadric_decimation(face_count=target)
    except Exception:
        pass                                   # too detailed, but still correct
v = np.asarray(m.vertices, dtype=np.float64)
f = np.asarray(m.faces, dtype=np.int64)
xy = v[:, :2]
c = np.array([(xy[:, 0].max() + xy[:, 0].min()) / 2.0, (xy[:, 1].max() + xy[:, 1].min()) / 2.0])
v = v - np.array([c[0], c[1], v[:, 2].min()])  # centred in plan, standing on zero
tri = v[f]                                     # (F, 3, 3)
n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
ln = np.linalg.norm(n, axis=1, keepdims=True)
n = np.divide(n, np.where(ln == 0, 1, ln))
pos = tri.reshape(-1, 3).astype(np.float32)
nrm = np.repeat(n, 3, axis=0).astype(np.float32)
out = sys.stdout.buffer
out.write(struct.pack("<II", 0x534D4553, len(pos)))    # 'SMES', vertex count
out.write(pos.tobytes()); out.write(nrm.tobytes())
out.flush()
"""


@router.get("/models/{name:path}/mesh")
def model_mesh(name: str, request: Request):
    """Triangles (float32 positions + normals, metres) for drawing the model itself."""
    p = _model_path(name)
    if p is None:
        return _bad("bad model name")
    if not p.is_file():
        return _bad("unknown model", 404)
    up = "y" if str(request.query_params.get("up", "")).lower() == "y" else "z"
    faces = max(2000, min(120000, int(request.query_params.get("faces", "45000") or 45000)))
    cache = p.with_name(f"{p.name}.mesh-{up}-{faces}.bin")
    if not (cache.is_file() and cache.stat().st_mtime >= p.stat().st_mtime):
        if not os.path.exists(SIONNA_PY):
            return _bad(f"mesh reader not available ({SIONNA_PY} missing)", 503)
        try:
            r = subprocess.run([SIONNA_PY, "-c", _MESH_SRC, str(p), up, str(SCENE_BUILDER), str(faces)],
                               capture_output=True, timeout=300)
        except subprocess.TimeoutExpired:
            return _bad("the model took too long to read", 504)
        if r.returncode != 0 or len(r.stdout) < 8:
            return _bad("could not read the model: "
                        + (r.stderr or b"").decode("utf-8", "replace").strip()[-160:], 415)
        cache.write_bytes(r.stdout)
    return Response(content=cache.read_bytes(), media_type="application/octet-stream",
                    headers={"Cache-Control": "no-cache"})


@router.delete("/models/{name:path}")
def model_delete(name: str):
    p = _model_path(name)
    if p is None:
        return _bad("bad model name")
    if not p.is_file():
        return _bad("unknown model", 404)
    p.unlink()
    return {"ok": True, "deleted": name}


# --------------------------------------------------------------------------- #
# Saved building heights
#
# A height the user corrected and chose to keep. Stored server-side rather than in the
# browser so it is platform data: it survives a cache clear, a different browser and a
# different machine, and every scene built from that area picks it up. Keyed by Overture
# building id, which is globally unique, so no city scoping is needed.
#
# Temporary edits never reach here — those live only in the page for the session.
# --------------------------------------------------------------------------- #
EDITS_FILE = Path(os.environ.get("SKYLINE_BUILDING_EDITS", WORK / "_building_edits.json"))
HEIGHTS_FILE = Path(os.environ.get("SKYLINE_HEIGHTS_FILE", WORK / "_building_heights.json"))
_edits_lock = threading.Lock()
# Overture ids are UUIDs, but stay permissive enough for other id schemes while still
# refusing anything that could be used as a path or injected downstream.
BUILDING_ID_RE = re.compile(r"[A-Za-z0-9._:-]{1,128}")
# A model is identified by its path relative to the models directory, because a .gltf
# arrives with its buffers in subfolders and keeps referring to them that way.
MODEL_NAME_RE = re.compile(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+){0,4}")


def _model_path(name: str):
    """The file for a model name, or None if the name is not a safe relative path."""
    if not name or not MODEL_NAME_RE.fullmatch(name) or ".." in name.split("/"):
        return None
    p = (MODELS_DIR / name).resolve()
    try:
        p.relative_to(MODELS_DIR.resolve())
    except ValueError:
        return None
    return p
VALID_OPS = {"set_height", "delete", "replace_with_model", "replace_with_building"}


def _read_edits() -> dict:
    try:
        data = json.loads(EDITS_FILE.read_text())
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    # One-time migration from the heights-only store this replaced, so corrections saved
    # before buildings could be removed or replaced are not silently lost.
    try:
        old = json.loads(HEIGHTS_FILE.read_text())
        if isinstance(old, dict) and old:
            return {k: {"op": "set_height", "height_m": float(v)} for k, v in old.items()}
    except Exception:
        pass
    return {}


def _write_edits(d: dict) -> None:
    # Write-then-rename: a crash mid-write leaves the previous file intact rather than a
    # truncated one that would silently lose every saved edit.
    tmp = EDITS_FILE.with_name(EDITS_FILE.name + ".tmp")
    tmp.write_text(json.dumps(d, indent=1, sort_keys=True))
    tmp.replace(EDITS_FILE)


def _clean_edit(e: dict):
    """Validate one edit. Returns the normalised dict, or an error string.

    Everything stored here is replayed into a scene the ray tracer builds, so a bad value
    would not fail loudly — it would quietly produce a wrong scene."""
    op = str(e.get("op", ""))
    if op not in VALID_OPS:
        return f"unknown op '{op}'; expected one of {sorted(VALID_OPS)}"
    if op == "delete":
        return {"op": op}
    if op == "set_height":
        try:
            h = _bounded(e, "height_m", None, 0.5, 1000.0, float)
        except ValueError as exc:
            return str(exc)
        if h is None:
            return "height_m is required"
        return {"op": op, "height_m": h}

    if op == "replace_with_building":
        # The footprint(s) the user drew over the one being replaced, plus their height.
        # Several rings are allowed: the outline they reshaped plus any closed figures they
        # added alongside it all belong to one building and are extruded together. Every
        # point is checked, because a malformed one produces a silently broken scene.
        rings = e.get("rings")
        if rings is None and isinstance(e.get("ring"), list):
            rings = [e["ring"]]
        if not isinstance(rings, list) or not (1 <= len(rings) <= 50):
            return "rings must be a list of 1..50 rings"
        clean_rings = []
        for ring in rings:
            if not isinstance(ring, list) or len(ring) < 3 or len(ring) > 500:
                return "each ring must be a list of 3..500 [lon, lat] points"
            clean = []
            for pt in ring:
                if (not isinstance(pt, list) or len(pt) != 2
                        or not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in pt)
                        or not (-180.0 <= pt[0] <= 180.0) or not (-90.0 <= pt[1] <= 90.0)):
                    return "rings must contain [lon, lat] pairs"
                clean.append([float(pt[0]), float(pt[1])])
            clean_rings.append(clean)
        try:
            h = _bounded(e, "height_m", None, 0.5, 1000.0, float)
        except ValueError as exc:
            return str(exc)
        if h is None:
            return "height_m is required"
        # `ring` stays for anything still reading the single-ring shape.
        return {"op": op, "rings": clean_rings, "ring": clean_rings[0], "height_m": h}

    model = str(e.get("model", ""))
    if not MODEL_NAME_RE.fullmatch(model) or Path(model).suffix.lower() not in MODEL_SUFFIXES:
        return f"model must be an uploaded mesh file name{sorted(MODEL_SUFFIXES)}"
    anchor = e.get("anchor_lonlat")
    if (not isinstance(anchor, list) or len(anchor) != 2
            or not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in anchor)
            or not (-180.0 <= anchor[0] <= 180.0) or not (-90.0 <= anchor[1] <= 90.0)):
        return "anchor_lonlat must be [lon, lat]"
    out = {"op": op, "model": model,
           "anchor_lonlat": [float(anchor[0]), float(anchor[1])]}
    out["up_axis"] = "y" if str(e.get("up_axis", "z")).lower() == "y" else "z"
    try:
        out["rotation_deg"] = _bounded(e, "rotation_deg", 0.0, -360.0, 360.0, float)
        out["scale"] = _bounded(e, "scale", 1.0, 0.01, 1000.0, float)
        out["height_offset_m"] = _bounded(e, "height_offset_m", 0.0, -500.0, 500.0, float)
    except ValueError as exc:
        return str(exc)
    return out


@router.get("/building-edits")
def building_edits() -> dict:
    """Every permanently saved building edit: {overture_id: {op, …}}."""
    return _read_edits()


@router.post("/building-edits")
async def building_edit_save(req: Request):
    body = await _json(req)
    bid = str(body.get("id", ""))
    if not BUILDING_ID_RE.fullmatch(bid):
        return _bad("bad building id")
    edit = body.get("edit") if isinstance(body.get("edit"), dict) else body
    cleaned = _clean_edit(edit)
    if isinstance(cleaned, str):
        return _bad(cleaned)
    with _edits_lock:
        d = _read_edits()
        d[bid] = cleaned
        _write_edits(d)
    return {"ok": True, "id": bid, "edit": cleaned, "count": len(d)}


@router.delete("/building-edits/{bid}")
def building_edit_forget(bid: str):
    if not BUILDING_ID_RE.fullmatch(bid):
        return _bad("bad building id")
    with _edits_lock:
        d = _read_edits()
        existed = d.pop(bid, None) is not None
        _write_edits(d)
    return {"ok": True, "removed": existed, "count": len(d)}


# --------------------------------------------------------------------------- #
# Stage 4 — live channel (a managed long-running process, not a job)
# --------------------------------------------------------------------------- #
# live_channel.py emits one line per published update, in two shapes:
#   ray-traced: [live] seq=   0  pos=(20,40)  gain= -73.5dB  applied=- 0.0dB  paths=39  trace=  63ms
#   sweep:      [live] seq=   0  attenuation=  0 dB
# Each field is matched on its own — a single regex of all-optional groups silently
# matches nothing but `seq`, because the lazy separators are happy to match empty.
_LIVE_FIELDS = {
    "seq": re.compile(r"seq=\s*(-?\d+)"),
    "gain_db": re.compile(r"gain=\s*(-?[\d.]+)\s*dB"),
    "applied_db": re.compile(r"applied=-\s*(-?[\d.]+)\s*dB"),
    "attenuation_db": re.compile(r"attenuation=\s*(-?[\d.]+)\s*dB"),
    "paths": re.compile(r"paths=\s*(\d+)"),
    "trace_ms": re.compile(r"trace=\s*(\d+)\s*ms"),
    # What the motion is doing to the channel. The offset is signed - approaching is positive,
    # receding negative - and is the one a receiver's frequency tracking has to follow. The
    # spread is what it cannot follow, and the coherence time is how long the channel stays
    # roughly itself. A stationary receiver prints none of these, so every one is optional.
    "doppler_hz": re.compile(r"doppler=\s*([-+]?[\d.]+)\s*Hz"),
    # The unit travels with the number: the publisher prints "10mHz" for a sub-Hz spread
    # and "23Hz" for a large one. Capturing the prefix as well is what makes the small case
    # readable at all - without it this matched nothing and the field was dropped, which on
    # a radial route (every path shifted alike) is the normal case rather than the rare one.
    "doppler_spread_hz": re.compile(r"spread=\s*(-?[\d.]+)\s*([mu\u00b5]?)Hz"),
    "coherence_ms": re.compile(r"coh=\s*([\d.]+)\s*ms"),
    # How many coherence times pass between one published update and the next. Printed only
    # when it is above one, which is exactly when it is worth reading.
    "staleness": re.compile(r"STALE\s*x\s*([\d.]+)"),
}
_LIVE_POS = re.compile(r"pos=\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)")
#: The publisher's own epoch stamp. Absent from logs written before it started stamping them.
_LIVE_T = re.compile(r"\bt=(\d{9,}\.?\d*)")


def _parse_live_line(line: str) -> Optional[dict]:
    """Pull whatever telemetry a publisher line carries; None if it carries none."""
    if "seq=" not in line:
        return None
    # When the publisher wrote it, not when this was read. The two differ by everything after
    # a backend restart, which re-reads the log and would stamp the whole history with one
    # instant. Lines written before the publisher stamped its own fall back to the clock.
    m_t = _LIVE_T.search(line)
    sample: dict = {"t": float(m_t.group(1)) if m_t else time.time()}
    for name, rx in _LIVE_FIELDS.items():
        m = rx.search(line)
        if not m:
            continue
        if name in ("seq", "paths", "trace_ms"):
            sample[name] = int(m.group(1))
        elif name == "doppler_spread_hz":
            # Scaled by the prefix the publisher wrote, so "10mHz" is 0.01 Hz. Reading the
            # digits alone would report a hundredth of a hertz as ten of them, and the
            # coherence time quoted beside it would then look like a contradiction.
            scale = {"m": 1e-3, "u": 1e-6, "\u00b5": 1e-6}.get(m.group(2) or "", 1.0)
            sample[name] = float(m.group(1)) * scale
        else:
            sample[name] = float(m.group(1))
    if "seq" not in sample:
        return None
    # No coherence time because there is no spread at all - the paths are all shifted by the
    # same amount, so the channel is offset rather than smearing and nothing is going stale.
    if "steady" in line and "coherence_ms" not in sample:
        sample["doppler_steady"] = True
    m = _LIVE_POS.search(line)
    if m:
        sample["pos"] = [float(m.group(1)), float(m.group(2))]
    # A synthetic sweep reports attenuation directly; present it as the applied loss
    # so the UI has one field to chart regardless of mode.
    if "applied_db" not in sample and "attenuation_db" in sample:
        sample["applied_db"] = sample["attenuation_db"]
    return sample


class LiveChannel:
    """Owns at most one live_channel.py process: it binds a ZMQ PUB port, so only one."""

    #: Where a running publisher records itself, so a restarted backend can find it again.
    STATE_DIR = WORK / "_live"
    #: Ray geometry for the position the publisher last solved, rewritten as the receiver walks.
    RAYS_FILE = STATE_DIR / "rays.json"
    PID_FILE = STATE_DIR / "channel.pid"
    OUT_FILE = STATE_DIR / "channel.out"
    META_FILE = STATE_DIR / "channel.json"

    def __init__(self) -> None:
        self.proc: Optional[subprocess.Popen] = None
        self.adopted_pid: Optional[int] = None
        self.scene_id: Optional[str] = None
        self.started: Optional[float] = None
        self.params: dict = {}
        self.log: deque[str] = deque(maxlen=200)
        self.route: Optional[dict] = None      # the walked path, when this run has one
        self.samples: deque[dict] = deque(maxlen=120)
        self.last: dict = {}
        self.seq = 0
        self.exit_code: Optional[int] = None
        self._lock = threading.Lock()
        self._tail_stop: Optional[threading.Event] = None

    # -- adoption ---------------------------------------------------------------------------

    @staticmethod
    def _pid_alive(pid: Optional[int]) -> bool:
        """Is this pid a live_channel.py, rather than whatever inherited the number.

        Checked by name and not only by existence, because pids are reused and a stranger
        holding a recycled one would otherwise be reported as a running channel.
        """
        if not pid:
            return False
        try:
            cmdline = Path(f"/proc/{pid}/cmdline").read_bytes()
        except OSError:
            return False
        return b"live_channel.py" in cmdline

    def adopt(self) -> bool:
        """Pick up a publisher this backend left running before it was restarted."""
        try:
            pid = int(self.PID_FILE.read_text().strip())
        except (OSError, ValueError):
            return False
        if not self._pid_alive(pid):
            self.PID_FILE.unlink(missing_ok=True)
            return False
        try:
            meta = json.loads(self.META_FILE.read_text())
        except (OSError, ValueError):
            meta = {}
        with self._lock:
            self.adopted_pid = pid
            self.scene_id = meta.get("scene_id")
            self.params = meta.get("params") or {}
            self.route = meta.get("route")
            self.started = meta.get("started") or time.time()
            self.exit_code = None
        # Tail from the start, so the adopted run keeps the history it already produced rather
        # than appearing to begin at the moment the backend came back.
        self._start_tail(from_start=True)
        return True

    def pid(self) -> Optional[int]:
        if self.proc is not None:
            return self.proc.pid
        return self.adopted_pid

    def is_running(self) -> bool:
        if self.proc is not None:
            return self.proc.poll() is None
        return self._pid_alive(self.adopted_pid)

    def _start_tail(self, from_start: bool = False) -> None:
        """Follow the publisher's output file.

        A file rather than a pipe, because a pipe belongs to whoever opened it and a restarted
        backend cannot reattach to one. Tailing means the same reader works for a process this
        backend started and for one it adopted.
        """
        if self._tail_stop is not None:
            self._tail_stop.set()
        stop = threading.Event()
        self._tail_stop = stop
        threading.Thread(target=self._tail, args=(stop, from_start), daemon=True).start()

    def _tail(self, stop: threading.Event, from_start: bool) -> None:
        try:
            fh = self.OUT_FILE.open("r")
        except OSError:
            return
        if not from_start:
            fh.seek(0, 2)
        try:
            while not stop.is_set():
                line = fh.readline()
                if not line:
                    if not self.is_running():
                        break
                    stop.wait(0.2)
                    continue
                line = line.rstrip("\n")
                if not line:
                    continue
                sample = _parse_live_line(line)
                with self._lock:
                    self.log.append(line)
                    if sample:
                        self.samples.append(sample)
                        self.last = sample
                        self.seq = sample["seq"]
        finally:
            fh.close()
            with self._lock:
                if self.proc is not None:
                    self.exit_code = self.proc.poll()

    def start(self, cmd: list[str], scene_id: str, params: dict) -> None:
        with self._lock:
            self.log.clear()
            self.samples.clear()
            self.last = {}
            self.seq = 0
            self.exit_code = None
            self.scene_id = scene_id
            self.params = params
            self.started = time.time()
        self.STATE_DIR.mkdir(parents=True, exist_ok=True)
        self.adopted_pid = None
        out = self.OUT_FILE.open("w")
        try:
            # start_new_session so the publisher is its own session leader. As a plain child it
            # died with the backend, which is the whole reason a channel could vanish while
            # every other stage of the ladder stayed green.
            self.proc = subprocess.Popen(
                cmd, cwd=str(SCENE_BUILDER),
                stdout=out, stderr=subprocess.STDOUT, text=True,
                start_new_session=True,
            )
        finally:
            out.close()
        try:
            self.PID_FILE.write_text(str(self.proc.pid))
            self.META_FILE.write_text(json.dumps({
                "scene_id": scene_id, "params": params, "route": self.route,
                "started": self.started, "pid": self.proc.pid}))
        except OSError:
            # Losing the record costs adoption after a restart, not this run.
            pass
        self._start_tail()

    def stop(self, timeout: float = 5.0) -> bool:
        if not self.is_running():
            self.proc = None
            self.adopted_pid = None
            self.PID_FILE.unlink(missing_ok=True)
            return False
        if self._tail_stop is not None:
            self._tail_stop.set()

        if self.proc is not None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=timeout)
        else:
            # Adopted: signalled by pid, since there is no Popen to wait on. SIGTERM first,
            # and the publisher closes its socket on the way out.
            pid = self.adopted_pid
            try:
                os.kill(pid, signal.SIGTERM)
                deadline = time.time() + timeout
                while time.time() < deadline and self._pid_alive(pid):
                    time.sleep(0.1)
                if self._pid_alive(pid):
                    os.kill(pid, signal.SIGKILL)
            except (OSError, TypeError):
                pass

        self.proc = None
        self.adopted_pid = None
        self.PID_FILE.unlink(missing_ok=True)
        return True

    def status(self) -> dict:
        with self._lock:
            return {
                "running": self.is_running(),
                "scene_id": self.scene_id,
                "params": self.params,
                "uptime_s": round(time.time() - self.started, 1) if self.started else 0,
                "updates": self.seq + 1 if self.last else 0,
                "last": self.last,
                "samples": list(self.samples),
                "log": list(self.log)[-40:],
                "exit_code": self.exit_code,
            }


LIVE = LiveChannel()
# A backend that restarts while a channel is publishing picks it back up, the way ran_bridge
# adopts the CU, DU and UE. Without this the publisher was killed by the restart and nothing
# said so.
try:
    if LIVE.adopt():
        ocudulog = None  # noqa: F841  (no logger here; the status endpoint reports it)
except Exception:
    pass


# skyline's /api/map/live/* (the ray-traced channel streamed into a bare-metal DU) are not part of the TOSSI
# NMS port: TOSSI RAN processes run from images through Helm (Live Simulation: isac_live.py, a deploy agent stack).


async def _json(req: Request) -> dict:
    try:
        body = await req.json()
        return body if isinstance(body, dict) else {}
    except Exception:
        return {}


def _bad(msg: str, code: int = 400) -> JSONResponse:
    return JSONResponse({"ok": False, "error": msg}, status_code=code)


# Materials build_scene.py accepts for the ground plane (rf/ITU names).
VALID_GROUND = {"very_dry_ground", "medium_dry_ground", "wet_ground", "concrete", "marble"}


def rf_block(manifest: dict) -> dict:
    """The RF config of the first transmitter that carries one (mirrors rf.tx_rf)."""
    for n in manifest.get("nodes", []) or []:
        if n.get("type") in ("gnb", "tower") and n.get("rf"):
            return n["rf"]
    return {}


def _derive_taps(manifest: dict, srate_hz: float) -> int:
    """Tap budget for this scene at this rate — mirrors scene_builder/rf.py taps_info(),
    capped at the 64 the DU accepts. Used when no trace at this rate exists yet."""
    size = ((manifest.get("bbox") or {}).get("size_m")) or None
    diag = math.hypot(float(size[0]), float(size[1])) if size and len(size) == 2 else 500.0
    wanted = max(16, int(math.ceil((2.2 * diag / 299_792_458.0) * srate_hz)) + 8)
    return max(1, min(64, wanted))


def _pick_tx_index(txs: list, selector, trace_result: dict) -> Optional[int]:
    """Resolve the serving transmitter: explicit name/index, else the traced best server."""
    if selector not in (None, ""):
        for i, t in enumerate(txs):
            if t.get("name") == selector:
                return i
        try:
            i = int(selector)
        except (TypeError, ValueError):
            return None
        return i if 0 <= i < len(txs) else None
    best = ((trace_result.get("links") or [{}])[0]).get("best_tx")
    if best:
        for i, t in enumerate(txs):
            if t.get("name") == best:
                return i
    return 0


def _bounded(body: dict, key: str, default, lo, hi, cast):
    """Read a numeric option, rejecting anything outside its usable range."""
    raw = body.get(key, default)
    if raw is None:
        return default
    try:
        v = cast(raw)
    except (TypeError, ValueError):
        raise ValueError(f"{key} must be a number, got {raw!r}") from None
    if v < lo or v > hi:
        raise ValueError(f"{key} must be between {lo} and {hi}, got {v}")
    return v


def _f(v: Any) -> Optional[float]:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _grep_int(lines, pattern: str) -> Optional[int]:
    for line in reversed(list(lines)):
        m = re.search(pattern, line)
        if m:
            return int(m.group(1))
    return None


def _job_response(job: Job, body: dict, extra: Optional[dict] = None):
    """Return the job handle, or — when the caller asked to wait — the finished job."""
    extra = extra or {}
    if body.get("wait"):
        job.done_event.wait(timeout=float(body.get("wait_timeout", 1800)))
        d = job.to_dict()
        return {"ok": job.state == "done", **extra, **d}
    return {"ok": True, "job_id": job.id, "state": job.state, **extra}
