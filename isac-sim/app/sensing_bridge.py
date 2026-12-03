# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Sensing (ISAC) — targets in a scene, and sensing them with its gNBs.

Targets live in the scene's own folder as targets.json, not in package.json. A Build makes a
new scene every time, so a target in the package could only be moved by rebuilding the city;
kept beside it, a target is edited and saved in a moment and the scene's geometry - and its
fingerprint in the provenance seal - stays exactly what was built.

A sensing run is a job on the same serialized worker as trace and coverage. It is GPU-heavy,
so it waits while the live channel runs (sionna_bridge.GPU_HEAVY_KINDS). The work itself is
scene_builder/sense.py; see its header for what is modelled and what is not.

    GET  /api/map/scenes/{id}/targets     the scene's targets
    POST /api/map/scenes/{id}/targets     replace them   {targets: [...]}
    POST /api/map/sense                   run sensing    {scene_id, ...options}
    GET  /api/map/scenes/{id}/sense       the last run's result
"""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
import time
from typing import Optional
from pathlib import Path

from fastapi import APIRouter, Depends, Request

from . import runs_store as rstore
from . import sionna_bridge as sb
from .auth import require_user

PHY_PY = os.environ.get("SKYLINE_PHY_PYTHON", str(Path.home() / "isac_research/phyenv/bin/python"))


def _scene_name(d: Path) -> Optional[str]:
    try:
        m = json.loads((d / "meta.json").read_text())
        return m.get("name") or m.get("city") or d.name
    except Exception:  # noqa: BLE001
        return d.name


def _job_warnings(job) -> list:
    return [l.strip()[:300] for l in (getattr(job, "log", None) or []) if isinstance(l, str)
            and l.strip().lower().startswith(("note:", "warning", "warn:"))][:30]


def _job_record(rid: Optional[str], job, copy: Optional[dict] = None, extra_env: Optional[dict] = None) -> None:
    """The run's folder: the result files copied in, the job's log and its messages, the software versions."""
    if not rid:
        return
    rstore.save_record(rid, copy=copy,
                       logs={"job": list(getattr(job, "log", None) or [])} if job is not None else None,
                       events=[e for e in (getattr(job, "events", None) or []) if not str(e.get("msg", "")).lstrip().startswith("{")]
                       if job is not None else None,
                       environment={"software": rstore.software_versions(), **(extra_env or {})})


def record_sensing_run(d: Path, full: Optional[dict], started: float, state: str, file: Optional[Path] = None,
                       error: Optional[str] = None, warnings: Optional[list] = None, run_id: Optional[str] = None,
                       job=None, set_id: Optional[str] = None) -> Optional[str]:
    """A sensing run in the runs database: scenario, targets, antenna and radio parameters, software versions,
    seed and settings; ground truth, estimates (scores per sensing pair), runtime, the result file and any
    warnings or error."""
    full = full or {}
    inp, cfg = full.get("inputs") or {}, full.get("config") or {}
    params = {"scenario": {"scene_id": d.name, "scene_name": _scene_name(d)},
              "targets": inp.get("targets"), "options": inp.get("options"), "sionna_settings": inp.get("sionna"),
              "seed": (inp.get("sionna") or {}).get("seed"),
              "radio": {k: cfg.get(k) for k in ("carrier_hz", "bandwidth_hz", "prb", "scs_hz", "panel", "beams", "pfa", "n_symbols",
                                                "frames", "frame_interval_s", "noise_figure_db", "tx_power_dbm", "tx_epre_dbm",
                                                "waveform", "phase_noise", "sync", "movers", "rcs_fluctuation")},
              "antenna": {"panel": cfg.get("panel"), "azimuth_deg": (inp.get("options") or {}).get("azimuth_deg")},
              "software": full.get("provenance"), "set_id": set_id}
    summary = {"pairs": [{"pair": f"{p.get('tx')}->{p.get('rx')}", "mode": p.get("mode"), "scores": p.get("scores"),
                          "detected": {x["target"]: x.get("pd") for x in p.get("pd", [])}} for p in full.get("pairs", [])],
               "ground_truth": full.get("targets"), "runtime_s": (full.get("timing_s") or {}).get("total"),
               "files": {"result": str(file) if file else None}, "warnings": warnings or [], "error": error}
    try:
        rid = rstore.record_run("sensing", d.name, _scene_name(d), None, started, time.time(), state,
                                (cfg.get("gnb_config") or {}).get("config") if isinstance(cfg.get("gnb_config"), dict) else None,
                                params, summary, run_id)
    except Exception:  # noqa: BLE001 - the run itself stands; the index is best effort
        return None
    if job is not None:
        _job_record(rid, job, copy={"result.json": file} if file else None, extra_env={"sionna": full.get("provenance")})
    return rid


def backfill_sensing_runs() -> int:
    """Index the sensing runs saved before the database recorded them (once; deterministic ids)."""
    import hashlib
    mark = rstore.RUNS_DIR / ".sensing_backfilled"
    if mark.exists():
        return 0
    n = 0
    for d in sorted(sb.WORK.iterdir()) if sb.WORK.is_dir() else []:
        rd = d / "sense_runs"
        if not rd.is_dir() or d.name.startswith(("_", "zz-")):
            continue
        for f in sorted(rd.glob("*.json")):
            if not _RUN_ID.fullmatch(f.stem):
                continue
            try:
                full = json.loads(f.read_text())
                t = time.mktime(time.strptime(f.stem, "%Y%m%d-%H%M%S"))
                rid = f.stem + "-" + hashlib.sha1((d.name + f.stem).encode()).hexdigest()[:6]
                if record_sensing_run(d, full, t - float((full.get("timing_s") or {}).get("total") or 0), "done", f, run_id=rid):
                    n += 1
            except Exception:  # noqa: BLE001
                continue
    rstore.RUNS_DIR.mkdir(parents=True, exist_ok=True)
    mark.write_text(str(n))
    return n

router = APIRouter(prefix="/api/map", tags=["sensing"], dependencies=[Depends(require_user)])

SENSE_TIMEOUT = int(os.environ.get("SKYLINE_SENSE_TIMEOUT", "900"))
MAX_TARGETS = 50
MAX_WAYPOINTS = 64
# The platform's names; sense.py maps them to Sionna's TR 38.901 models.
TARGET_CLASSES = ("uav-small", "uav-large", "human", "vehicle", "agv", "constant")
_TARGET_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")


def _num(t: dict, key: str, lo: float, hi: float, default=None, what: str = ""):
    v = t.get(key, default)
    if v is None:
        if default is None:
            raise ValueError(f"{what}: {key} is required")
        return default
    try:
        v = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{what}: {key} must be a number") from None
    if not (lo <= v <= hi) or math.isnan(v):
        raise ValueError(f"{what}: {key} must be {lo:g}..{hi:g}, got {v:g}")
    return v


def scene_bbox(d) -> Optional[dict]:
    """The scene's area (min/max lon/lat) from its package manifest; None if the package has none."""
    try:
        b = json.loads((d / "package.json").read_text())["manifest"]["bbox"]
        return {k: float(b[k]) for k in ("min_lon", "min_lat", "max_lon", "max_lat")}
    except Exception:
        return None


def clean_targets(raw, bbox: Optional[dict] = None) -> list:
    """Validate a target list. Anything unknown or out of range is refused, not stored. With a
    bbox, a target outside the scene's area is refused too: the scene has no buildings or ground
    there, so its echoes would be traced through empty space."""
    if not isinstance(raw, list):
        raise ValueError("targets must be a list")
    if len(raw) > MAX_TARGETS:
        raise ValueError(f"at most {MAX_TARGETS} targets per scene")
    out, seen = [], set()
    for i, t in enumerate(raw):
        if not isinstance(t, dict):
            raise ValueError(f"target {i + 1} is not an object")
        tid = str(t.get("id") or "")
        if not _TARGET_ID.fullmatch(tid):
            raise ValueError(f"target {i + 1}: id must be 1-32 letters, digits, '-' or '_'")
        if tid in seen:
            raise ValueError(f"target id '{tid}' appears twice")
        seen.add(tid)
        what = f"target '{t.get('name') or tid}'"
        cls = t.get("cls")
        if cls not in TARGET_CLASSES:
            raise ValueError(f"{what}: class must be one of {', '.join(TARGET_CLASSES)}")
        ll = t.get("lonlat")
        if not (isinstance(ll, (list, tuple)) and len(ll) == 2):
            raise ValueError(f"{what}: lonlat must be [lon, lat]")
        lon = _num({"v": ll[0]}, "v", -180, 180, what=what + " longitude")
        lat = _num({"v": ll[1]}, "v", -90, 90, what=what + " latitude")
        if bbox and not (bbox["min_lon"] <= lon <= bbox["max_lon"] and bbox["min_lat"] <= lat <= bbox["max_lat"]):
            raise ValueError(f"{what} is outside the scene (lon {lon:.6f}, lat {lat:.6f}; the scene covers lon "
                             f"{bbox['min_lon']:.6f}..{bbox['max_lon']:.6f}, lat {bbox['min_lat']:.6f}..{bbox['max_lat']:.6f})")
        c = {"id": tid, "name": str(t.get("name") or tid)[:60], "cls": cls, "lonlat": [lon, lat],
             "height_m": _num(t, "height_m", 0, 2000, 0.0, what),
             "speed_mps": _num(t, "speed_mps", 0, 150, 0.0, what),
             "heading_deg": _num(t, "heading_deg", 0, 360, 0.0, what) % 360.0,
             "climb_mps": _num(t, "climb_mps", -50, 50, 0.0, what),
             "turn_dps": _num(t, "turn_dps", -90, 90, 0.0, what)}
        route = t.get("route")
        if route is not None:
            # Waypoints [lon, lat, height above the ground]: the target flies them at its speed.
            if not isinstance(route, list) or not 2 <= len(route) <= MAX_WAYPOINTS:
                raise ValueError(f"{what}: a route needs 2 to {MAX_WAYPOINTS} waypoints")
            pts = []
            for k, q in enumerate(route):
                if not (isinstance(q, (list, tuple)) and len(q) == 3):
                    raise ValueError(f"{what}: waypoint {k + 1} must be [lon, lat, height_m]")
                qlon = _num({"v": q[0]}, "v", -180, 180, what=f"{what} waypoint {k + 1} longitude")
                qlat = _num({"v": q[1]}, "v", -90, 90, what=f"{what} waypoint {k + 1} latitude")
                qh = _num({"v": q[2]}, "v", 0, 2000, what=f"{what} waypoint {k + 1} height")
                if bbox and not (bbox["min_lon"] <= qlon <= bbox["max_lon"] and bbox["min_lat"] <= qlat <= bbox["max_lat"]):
                    raise ValueError(f"{what}: waypoint {k + 1} is outside the scene")
                pts.append([qlon, qlat, qh])
            for k in range(1, len(pts)):
                if pts[k][0] == pts[k - 1][0] and pts[k][1] == pts[k - 1][1]:
                    raise ValueError(f"{what}: waypoints {k} and {k + 1} are at the same place")
            if c["turn_dps"]:
                raise ValueError(f"{what}: a route sets the path, so the turn rate must be 0")
            c.update(route=pts, route_loop=bool(t.get("route_loop")), lonlat=pts[0][:2], height_m=pts[0][2])
        if t.get("bank"):
            c["bank"] = True        # roll into turns as a coordinated turn (tan roll = v w / g)
        if cls == "constant":
            c["rcs_dbsm"] = _num(t, "rcs_dbsm", -50, 50, 0.0, what)
        out.append(c)
    return out


# Panels a run may use: the gNB's own (from its DU config), or a hypothetical one (rows, cols).
PANELS = {"own": None, "1x4": (1, 4), "1x8": (1, 8), "4x4": (4, 4)}
# OCUDU's SSB power when a DU config does not set ssb_block_power_dbm
# (apps/units/flexible_o_du/o_du_high/du_high/du_high_config.h: int ssb_block_power = -16).
OCUDU_DEFAULT_SSB_DBM = -16.0
# TR 38.901 Table 7.9.6.1-1 (sensing calibration): BS Tx power 56 dBm over 100 MHz in FR1.
TR38901_TX_DBM, TR38901_BW_HZ = 56.0, 100e6
RUNS_KEPT = 20


def ran_ssb_power(cell: dict) -> tuple:
    """(SSB EPRE in dBm, where it came from) for the DU config this scene's gNB runs: the value
    the cell broadcasts in SIB1 as ss-PBCH-BlockPower (the SSS's energy per resource element)."""
    import yaml
    try:
        cfg = yaml.safe_load(Path(cell["chosen_path"]).read_text()) or {}
    except Exception:
        cfg = {}
    v = ((cfg.get("cell_cfg") or {}).get("ssb") or {}).get("ssb_block_power_dbm")
    if v is not None:
        return float(v), f"ssb_block_power_dbm in {Path(cell['chosen_path']).name}"
    return OCUDU_DEFAULT_SSB_DBM, f"OCUDU default (not set in {Path(cell['chosen_path']).name})"


def tx_power_choice(choice: str, cell: dict) -> tuple:
    """(EPRE in dBm or None for the scene design, label) for a transmit-power source."""
    if choice == "ran":
        epre, src = ran_ssb_power(cell)
        return epre, f"the gNB's broadcast SSB power (SIB1 ss-PBCH-BlockPower, {src})"
    if choice == "3gpp":
        scs = float(cell["scs_khz"]) * 1e3
        epre = TR38901_TX_DBM - 10 * math.log10(TR38901_BW_HZ / scs)
        return round(epre, 2), "TR 38.901 Table 7.9.6.1-1 sensing calibration (56 dBm per 100 MHz)"
    return None, "the scene design (rfsimulator has no amplifier)"

IQ_DIR = Path("/tmp/skyline_iq")
KEEP_CAPTURES = 5


def running_du() -> tuple:
    """(pid, config path) of the running Ray Trace DU, or (None, why).

    The config is read from the process's own command line (-c <file>), not assumed: a capture
    is only the scene's waveform if the DU transmitting it runs the scene's DU config."""
    p = subprocess.run(["pgrep", "-x", "odu"], capture_output=True, text=True)
    pids = [int(x) for x in p.stdout.split()]
    if not pids:
        return None, "the DU is not running - the captured waveform needs the RAN stack (core, CU, DU) up"
    if len(pids) > 1:
        return None, f"{len(pids)} DUs are running ({pids}); stop all but one"
    try:
        argv = Path(f"/proc/{pids[0]}/cmdline").read_bytes().split(b"\0")
        cfg = argv[argv.index(b"-c") + 1].decode()
    except Exception:
        return None, f"cannot read the running DU's config (pid {pids[0]})"
    return pids[0], cfg


def capture_downlink(pid: int, n_samples: int, timeout_s: float = 60.0) -> Path:
    """Ask the running DU for its next n_samples of downlink, before the channel is applied.

    The DU's Sionna gateway (OCUDU lib/radio/sionna) answers a request file named after its pid
    and writes <file>.cf32 plus <file>.cf32.json; the json appears last."""
    # Ours and not world-writable: the DU (root) writes the capture into it, nobody else may
    # leave requests in it. The request names a bare file; the DU refuses anything else.
    IQ_DIR.mkdir(exist_ok=True)
    try:
        os.chmod(IQ_DIR, 0o755)
    except OSError:
        pass
    req = IQ_DIR / f"capture.{pid}.req"
    if req.exists():
        raise RuntimeError("a capture is already pending for this DU")
    out = IQ_DIR / f"cap_{time.strftime('%Y%m%d-%H%M%S')}_{pid}.cf32"
    req.write_text(f"{n_samples} {out.name}\n")
    t0 = time.time()
    while not Path(str(out) + ".json").exists():
        if time.time() - t0 > timeout_s:
            req.unlink(missing_ok=True)
            raise RuntimeError(f"the DU did not answer the capture request within {timeout_s:g} s "
                               "(is it built with the capture hook?)")
        time.sleep(0.3)
    # Keep the newest few; captures are ~10 MB each.
    caps = sorted(IQ_DIR.glob("cap_*.cf32"), key=lambda q: q.stat().st_mtime)
    for old in caps[:-KEEP_CAPTURES]:
        for q in (old, Path(str(old) + ".json")):
            q.unlink(missing_ok=True)
    return out


def read_targets(d) -> list:
    try:
        return json.loads((d / "targets.json").read_text()).get("targets", [])
    except Exception:
        return []


@router.get("/scenes/{scene_id}/targets")
def get_targets(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    return {"ok": True, "scene_id": scene_id, "targets": read_targets(d), "classes": list(TARGET_CLASSES)}


@router.post("/scenes/{scene_id}/targets")
async def set_targets(scene_id: str, req: Request):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    body = await sb._json(req)
    try:
        targets = clean_targets(body.get("targets"), scene_bbox(d))
    except ValueError as exc:
        return sb._bad(str(exc))
    tmp = d / "targets.json.tmp"
    tmp.write_text(json.dumps({"targets": targets, "saved_at": time.time()}))
    os.replace(tmp, d / "targets.json")
    return {"ok": True, "scene_id": scene_id, "targets": targets}


def read_antenna(d) -> dict:
    """The scene's saved antenna directions {gNB name: degrees clockwise from north} (antenna.json beside
    targets.json; the scene's own files are not changed). Empty when none were saved."""
    try:
        az = json.loads((Path(d) / "antenna.json").read_text()).get("azimuth_deg") or {}
        return {str(k): float(v) % 360.0 for k, v in az.items()} if isinstance(az, dict) else {}
    except Exception:
        return {}


@router.get("/scenes/{scene_id}/antenna")
def get_antenna(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    return {"ok": True, "scene_id": scene_id, "azimuth_deg": read_antenna(d), "saved": (Path(d) / "antenna.json").exists()}


@router.post("/scenes/{scene_id}/antenna")
async def set_antenna(scene_id: str, req: Request):
    """Save the antenna directions chosen in the Scenario Builder, so every browser and every run uses them
    (they were kept in one browser's local storage: another browser sensed with the antenna facing north)."""
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    body = await sb._json(req)
    raw = body.get("azimuth_deg") or {}
    if not isinstance(raw, dict):
        return sb._bad("azimuth_deg must be an object {gNB name: degrees}")
    try:
        az = {str(k): float(v) % 360.0 for k, v in raw.items()}
    except (TypeError, ValueError):
        return sb._bad("azimuth_deg values must be numbers of degrees")
    tmp = Path(d) / "antenna.json.tmp"
    tmp.write_text(json.dumps({"azimuth_deg": az, "saved_at": time.time()}))
    os.replace(tmp, Path(d) / "antenna.json")
    return {"ok": True, "scene_id": scene_id, "azimuth_deg": az}


def _sense_command(d, cell, body: dict, out: Path):
    """The sense.py command for this scene, cell and request (the modelled waveform; a captured one is
    added by the caller), validated: {cmd, timeout, sp, out, options}, or an error response. One place,
    so a sensitivity study runs exactly what a sensing run runs."""
    if "prb" in body:
        return sb._bad("the bandwidth is the gNB's own (from its DU config) and cannot be overridden here")
    prb = int(cell["prb"])
    try:
        n_sym = sb._bounded(body, "n_symbols", 256, 32, 1024, int)
        iso = sb._bounded(body, "extra_isolation_db", 0.0, 0.0, 60.0, float)
        nf = sb._bounded(body, "noise_figure_db", 5.0, 0.0, 20.0, float)
        bits = sb._bounded(body, "adc_bits", 0, 0, 20, int)
        pfa = sb._bounded(body, "pfa", 1e-6, 1e-12, 1e-2, float)
        depth = sb._bounded(body, "max_depth", 3, 1, 5, int)
        frames = sb._bounded(body, "frames", 8, 1, 30, int)
        interval = sb._bounded(body, "frame_interval_s", 0.2, 0.0, 15.0, float)
    except ValueError as exc:
        return sb._bad(str(exc))
    if "scattering_coefficient" in body:
        return sb._bad("scattering is the scene's own setting (Scenario Builder, Sionna model), so every "
                       "stage sees the same buildings - set it there")
    if bits and bits < 4:
        return sb._bad("adc_bits must be 0 (none) or 4..20")
    if "isolation_db" in body or "array_cols" in body:
        return sb._bad("isolation_db and array_cols are gone: leakage is computed from the panels "
                       "(extra_isolation_db adds to it) and the panel is chosen with 'panel'")
    panel = str(body.get("panel") or "own")
    if panel in COVERAGE_PANELS and panel not in PANELS:
        return sb._bad(f"a sensing run sweeps every beam of the panel in each frame: a 4x4's 12 beams take "
                       f"about 66 s per frame on this GPU, a {panel}'s would take many minutes per frame. "
                       "Study large arrays with the coverage map (Where a target would be seen)")
    if panel not in PANELS:
        return sb._bad(f"panel must be one of {', '.join(PANELS)}")
    choices = {"phase_noise": ("3gpp", ("off", "3gpp-10", "3gpp", "3gpp+10")),
               "sync": ("spec", ("spec", "ideal")), "movers": ("none", ("none", "light", "busy")),
               "tx_power": ("ran", ("ran", "3gpp", "design"))}
    picked = {}
    for key, (default, allowed) in choices.items():
        picked[key] = str(body.get(key) or default)
        if picked[key] not in allowed:
            return sb._bad(f"{key} must be one of {', '.join(allowed)}")
    rcs_fluct = body.get("rcs_fluctuation", True)
    if not isinstance(rcs_fluct, bool):
        return sb._bad("rcs_fluctuation must be true or false")
    sb._apply_gnb_configs(d)
    sp = sb.sionna_params(d)
    try:
        pkg_path, turned = manifest_for_run(d, body)
    except ValueError as exc:
        return sb._bad(str(exc))
    # A target on a route flies it once (stops at its last waypoint) or round and round. "saved" keeps each
    # target's own setting; "once" / "loop" set every routed target for this run only, from a copy of the
    # targets beside the scene, so the saved targets are not changed.
    route_mode = str(body.get("route_mode") or "saved")
    if route_mode not in ("saved", "once", "loop"):
        return sb._bad("route_mode must be one of saved, once, loop")
    targets_file = d / "targets.json"
    if route_mode != "saved":
        run_targets = [{**t, "route_loop": route_mode == "loop"} if t.get("route") else t for t in read_targets(d)]
        targets_file = d / "targets.run.json"
        targets_file.write_text(json.dumps({"targets": run_targets}, indent=1))
    cmd = [sb.SIONNA_PY, "-u", str(sb.SCENE_BUILDER / "sense.py"), str(pkg_path),
           "--scene", str(d / "scene" / "scene.xml"), "--targets", str(targets_file),
           "--out", str(out)] + sb._solver_flags({**sp, "max_depth": depth}) + [
           "--prb", str(prb), "--scs", str(float(cell["scs_khz"]) * 1e3),
           "--cell-json", json.dumps({k: cell.get(k) for k in (
               "config", "freq_hz", "bw_mhz", "scs_khz", "prb", "srate_hz", "antennas_dl", "band", "pci")}),
           "--n-symbols", str(n_sym), "--extra-isolation-db", str(iso), "--noise-figure-db", str(nf),
           "--adc-bits", str(bits), "--pfa", str(pfa),
           "--frames", str(frames), "--frame-interval-s", str(interval),
           "--phase-noise", picked["phase_noise"], "--sync", picked["sync"], "--movers", picked["movers"],
           "--rcs-fluctuation" if rcs_fluct else "--no-rcs-fluctuation"]
    # Carrier and antennas are the gNB's own even when the scene's Sionna settings override them
    # for tracing: what is sensed is the cell its DU config describes. A different panel is
    # allowed only when asked for, and the result then says it was hypothetical.
    epre, epre_src = tx_power_choice(picked["tx_power"], cell)
    if epre is not None:
        cmd += ["--tx-epre-dbm", str(epre)]
    cmd += ["--tx-power-source", epre_src]
    own = int(cell.get("antennas_dl") or 1)
    rows, cols = PANELS[panel] or (1, own)
    cmd += ["--freq-hz", str(cell["freq_hz"]), "--array-rows", str(rows), "--array-cols", str(cols)]
    if (rows, cols) != (1, own):
        cmd.append("--hypothetical-panel")
    # Every beam of a sweep is its own coherent interval; a 4x4 panel sweeps 12 beams per frame.
    timeout = SENSE_TIMEOUT * (4 if rows * cols >= 16 else 1)
    if body.get("bistatic") is False:
        cmd.append("--no-bistatic")

    options = {"n_symbols": n_sym, "extra_isolation_db": iso, "noise_figure_db": nf, "adc_bits": bits, "pfa": pfa,
               "max_depth": depth, "frames": frames, "frame_interval_s": interval, "panel": panel,
               "bistatic": body.get("bistatic") is not False, "rcs_fluctuation": rcs_fluct, **picked,
               "azimuth_deg": turned, "route_mode": route_mode}
    if picked["movers"] != "none":
        # The scene's real roads (OSM via the basemap's tiles), fetched once and kept beside it.
        from . import roads as roads_mod
        rp, note = roads_mod.scene_roads(d, scene_bbox(d))
        if rp:
            cmd += ["--roads", str(rp)]
        options["roads"] = json.loads(rp.read_text()).get("source") if rp else note
    return {"cmd": cmd, "timeout": timeout, "sp": sp, "out": out, "options": options, "targets_file": targets_file}


def manifest_for_run(d, body):
    """(package path, {gnb: azimuth} applied) for a run: the scene's own package.json, or - when the body turns
    any gNB's antenna (azimuth_deg: {name: degrees clockwise from north}) - a copy beside it with those azimuths,
    so the scene itself is never changed. Raises ValueError on an unknown gNB or a bad angle."""
    # none in the request: the directions saved with the scene
    want = body.get("azimuth_deg") or read_antenna(d)
    if not isinstance(want, dict):
        raise ValueError("azimuth_deg must be an object {gNB name: degrees}")
    pkg_path = d / "package.json"
    if not want:
        return pkg_path, {}
    pkg = json.loads(pkg_path.read_text())
    man = pkg.get("manifest", pkg)
    gnbs = {n.get("name"): n for n in man.get("nodes", []) if n.get("type") in ("gnb", "tower")}
    applied = {}
    for name, deg in want.items():
        if name not in gnbs:
            raise ValueError(f"azimuth_deg: no gNB named {name!r} in this scene ({', '.join(map(str, gnbs))})")
        try:
            deg = float(deg)
        except (TypeError, ValueError):
            raise ValueError(f"azimuth_deg[{name}] must be a number of degrees")
        if not 0.0 <= deg < 360.0:
            raise ValueError(f"azimuth_deg[{name}] must be 0 (north) to below 360")
        rf = gnbs[name].setdefault("rf", {})
        if float(rf.get("azimuth_deg") or 0.0) != deg:
            rf["azimuth_deg"] = deg
            applied[name] = deg
    if not applied:
        return pkg_path, {}
    out = d / ".sense_package_turned.json"
    out.write_text(json.dumps(pkg))
    return out, applied


@router.post("/sense")
async def sense(req: Request):
    """Body: {scene_id, n_symbols, extra_isolation_db, noise_figure_db, adc_bits, pfa,
    scattering_coefficient, panel, bistatic, max_depth, frames, frame_interval_s, phase_noise, sync,
    movers, rcs_fluctuation, waveform, capture_ms}. Every option has a default."""
    body = await sb._json(req)
    d = sb._scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return sb._bad("unknown scene_id (build first)", 404)
    if not sb._sionna_ready():
        return sb._bad("Sionna environment unavailable", 503)
    if not read_targets(d):
        return sb._bad("this scene has no targets - place at least one on the Sensing tab and save")
    # The cell's own numbers, or no run: a sensing result on a guessed carrier or bandwidth would
    # describe some other cell than the one this scene's gNB runs.
    cell, why = sb.real_du_cell(d)
    if not cell:
        return sb._bad(why, 409)
    built = _sense_command(d, cell, body, d / "sense.json")
    if not isinstance(built, dict):
        return built
    cmd, timeout, sp, out = built["cmd"], built["timeout"], built["sp"], built["out"]
    # The frames split over processes, 2 cores each (measured 2026-11-13, 4x4 panel, 30 frames: 114 s in one,
    # 34 s in 5; the result the same - the truth identical in every frame). Not for the study: its S values
    # already run side by side.
    cores = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 4)
    cmd = cmd + ["--frame-workers", str(max(1, min(5, cores // 2)))]
    n_frames_run = max(1, min(int(built["options"].get("frames") or 1), 30))

    # The real waveform: captured now, from the DU that is running this scene's cell.
    waveform = str(body.get("waveform") or "modelled")
    if waveform not in ("modelled", "captured"):
        return sb._bad("waveform must be 'modelled' or 'captured'")
    capture = None
    if waveform == "captured":
        pid, du_cfg = running_du()
        if not pid:
            return sb._bad(du_cfg, 409)
        if Path(du_cfg).resolve() != Path(cell["chosen_path"]).resolve():
            return sb._bad(f"the running DU runs {Path(du_cfg).name}, but this scene's gNB uses "
                           f"{cell['config']} - its waveform would be another cell's", 409)
        try:
            ms = sb._bounded(body, "capture_ms", 20.0, 5.0, 200.0, float)
        except ValueError as exc:
            return sb._bad(str(exc))
        # Which of the scene's gNBs this DU is: the live channel's serving gNB when one runs for this
        # scene, else the rule Ray Trace itself uses (explicit choice, traced best server, first).
        try:
            man = json.loads((d / "package.json").read_text())
            man = man.get("manifest", man)
        except Exception:
            man = {}
        txs = [n for n in man.get("nodes", []) if n.get("type") in ("gnb", "tower")]
        live = sb.LIVE.status() if sb.LIVE.is_running() else {}
        tx_name = None
        if live.get("scene_id") == d.name and (live.get("params") or {}).get("tx"):
            tx_name = live["params"]["tx"]
        else:
            idx = sb._pick_tx_index(txs, body.get("tx"), sb._read_meta(d).get("trace") or {})
            tx_name = txs[idx]["name"] if idx is not None and txs else None
        if not tx_name:
            return sb._bad("cannot tell which gNB of this scene the running DU is")
        from starlette.concurrency import run_in_threadpool
        try:
            capture = await run_in_threadpool(capture_downlink, pid, int(round(float(cell["srate_hz"]) * ms / 1000)))
        except RuntimeError as exc:
            return sb._bad(str(exc), 503)
        cmd += ["--iq", str(capture), "--iq-srate", str(float(cell["srate_hz"])), "--tx-only", tx_name]

    options_used = {"waveform": str(body.get("waveform") or "modelled"), **built["options"]}
    set_id = str(body.get("set_id"))[:40] if body.get("set_id") else None     # a Sense set: radar, communication, study
    try:
        run_targets = json.loads(built["targets_file"].read_text()).get("targets", [])
    except Exception:
        run_targets = read_targets(d)

    def work(job: sb.Job) -> dict:
        started = time.time()
        try:
            return _sense_work(job, started)
        except Exception as exc:
            if not job.cancelled:
                record_sensing_run(d, {"inputs": {"targets": run_targets, "options": options_used, "sionna": sp}}, started,
                                   "failed", error=str(exc)[:1000], warnings=_job_warnings(job), job=job, set_id=set_id)
            raise

    def _sense_work(job, started) -> dict:
        job.set(pct=15, message=("Sensing on the gNB's real downlink (" + capture.name + ")…") if capture
                else "Tracing target echoes and the scene…")
        done_frames: set = set()

        def on_line(line: str) -> None:                    # progress: frames finished, over all the processes
            m_ = re.match(r"frame (\d+)/\d+", line)    # one line per gNB pair: count each frame once
            if m_:
                done_frames.add(int(m_.group(1)))
                job.set(pct=15 + int(80 * len(done_frames) / n_frames_run),
                        message=f"Sensing: {len(done_frames)} of {n_frames_run} frames")

        stdout = sb._stream(job, cmd, timeout, on_line=on_line)
        try:
            res = json.loads(stdout.strip().splitlines()[-1])
        except Exception as exc:
            raise RuntimeError(f"could not parse the sensing result: {exc}") from None
        sb._write_meta(d, sense={"at": time.time(), "pairs": res.get("pairs", [])})
        # What this result was computed from, so the tab can say when it is out of date; and a copy
        # in the scene's run history.
        try:
            full = json.loads(out.read_text())
            full["inputs"] = {"targets": run_targets, "options": options_used, "sionna": sp}
            out.write_text(json.dumps(full))
            runs = d / "sense_runs"
            runs.mkdir(exist_ok=True)
            stamp = time.strftime('%Y%m%d-%H%M%S')
            (runs / f"{stamp}.json").write_text(json.dumps(full))
            record_sensing_run(d, full, started, "done", runs / f"{stamp}.json", warnings=_job_warnings(job), job=job, set_id=set_id)
            for old in sorted(runs.glob("*.json"))[:-RUNS_KEPT]:
                old.unlink(missing_ok=True)
        except Exception as exc:
            job.emit(f"could not record the run history: {exc}")
        found = sum(p.get("detected", 0) for p in res.get("pairs", []))
        job.set(message=f"Sensed - {found} target detections across {len(res.get('pairs', []))} pairings")
        return res

    job = sb.submit("sense", "Sensing", work, d.name)
    return sb._job_response(job, body)


COVERAGE_CLASSES = tuple(c for c in TARGET_CLASSES if c != "constant")
# The coverage map applies a panel's beam gain per cell in seconds, so it can afford large arrays
# (NVIDIA's RCS tutorial uses 16x16); a sensing run sweeps every beam each frame and cannot.
COVERAGE_PANELS = {**PANELS, "8x8": (8, 8), "16x16": (16, 16)}
# A hypothetical FR2 cell as in NVIDIA's RCS tutorial: 28 GHz, 120 kHz subcarriers, 66 PRB (95 MHz).
HYPOTHETICAL_CELLS = {"fr2-28ghz": {"freq_hz": 28e9, "scs_khz": 120.0, "prb": 66}}


SENSITIVITY_DEFAULT = [0.0, 0.1, 0.3, 0.5]
# The study's frames per roughness value, whatever the Sensing run uses: it traces and processes every frame once per
# value side by side on the same cores (4x4 panel, 256 symbols: ~7.5 s a frame each with 4 at once), so 30 frames took
# 8-10 min and 8 took 64 s (TEST3, 2026-11-17); 6 keep it under a minute. The comparison between values is what it
# shows, and it is the same 6 frames for each.
SENSITIVITY_FRAMES = 6


@router.post("/sense-sensitivity")
async def sense_sensitivity(req: Request):
    """The same sensing run (modelled waveform, same seed, same targets and options) at several
    building scattering coefficients S, to show how much the result depends on that setting.

    Body: the sensing options plus values (default [0, 0.1, 0.3, 0.5]). The scene's own setting is
    not changed: each run is passed its S explicitly and the study is recorded as a study."""
    body = await sb._json(req)
    d = sb._scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return sb._bad("unknown scene_id (build first)", 404)
    if not sb._sionna_ready():
        return sb._bad("Sionna environment unavailable", 503)
    if not read_targets(d):
        return sb._bad("this scene has no targets - place at least one on the Sensing tab and save")
    cell, why = sb.real_du_cell(d)
    if not cell:
        return sb._bad(why, 409)
    values = body.get("values", SENSITIVITY_DEFAULT)
    if not (isinstance(values, list) and 2 <= len(values) <= 6):
        return sb._bad("values must be a list of 2 to 6 scattering coefficients")
    try:
        values = sorted({round(float(v), 3) for v in values})
    except (TypeError, ValueError):
        return sb._bad("values must be numbers")
    if any(not 0.0 <= v <= 1.0 for v in values):
        return sb._bad("a scattering coefficient is 0..1")
    if body.get("waveform") == "captured":
        return sb._bad("the sensitivity study uses the modelled waveform (a capture is one moment of the real cell)")
    b2 = {k: v for k, v in body.items() if k not in ("values", "waveform")}
    try:
        b2["frames"] = min(sb._bounded(body, "frames", 8, 1, 30, int), SENSITIVITY_FRAMES)
    except ValueError as exc:
        return sb._bad(str(exc))
    built = _sense_command(d, cell, b2, d / "sense_sensitivity_run.json")
    if not isinstance(built, dict):
        return built
    scene_s = built["sp"].get("scattering_coefficient")
    request = {**built["options"], "values": values, "scene_scattering": scene_s}

    set_id = str(body.get("set_id"))[:40] if body.get("set_id") else None

    def work(job: sb.Job) -> dict:
        started = time.time()
        try:
            return _study(job, started)
        except Exception as exc:
            if not job.cancelled:
                _record_study(job, started, "failed", None, str(exc)[:1000])
            raise

    def _record_study(job, started, state, full, error):
        params = {"scenario": {"scene_id": d.name, "scene_name": _scene_name(d)}, "options": built["options"],
                  "values": values, "scene_scattering": scene_s, "sionna_settings": built["sp"], "set_id": set_id}
        summary = {"rows": (full or {}).get("rows"), "runtime_s": round(time.time() - started, 1),
                   "warnings": _job_warnings(job), "error": error}
        try:
            rid = rstore.record_run("study", d.name, _scene_name(d), "Wall roughness study", started, time.time(), state,
                                    cell.get("config"), params, summary)
        except Exception:  # noqa: BLE001
            return
        _job_record(rid, job, copy={"result.json": d / "sense_sensitivity.json"} if full else None)

    def _study(job, started) -> dict:
        runs = []
        for n, sv in enumerate(values):
            out = d / f"sense_sensitivity_{n}.json"
            cmd = list(built["cmd"])
            cmd[cmd.index("--out") + 1] = str(out)
            cmd += ["--scattering-coefficient", str(sv)]            # after the scene's: this one counts
            runs.append((sv, cmd, out))
        frames = int(built["options"].get("frames") or 1)
        _study_parallel(job, runs, frames, built["timeout"])
        rows = []
        for n, (sv, _cmd, out) in enumerate(runs):
            res = json.loads(out.read_text())
            out.unlink(missing_ok=True)
            pairs = []
            for pr in res.get("pairs", []):
                n_fr = max(1, len(pr.get("frames", [])))
                pairs.append({"pair": f"{pr['tx']} -> {pr['rx']}" if pr["mode"] != "monostatic" else pr["tx"],
                              "mode": pr["mode"], "clutter": pr.get("clutter"),
                              "false_alarms_per_frame": round(sum(f["metrics"]["false_alarms"] for f in pr["frames"]) / n_fr, 3),
                              "floor_dbm_per_re": pr.get("floor_dbm_per_re"),
                              "targets": [{"target": t.get("target"), "detected": t.get("detected"), "frames": t.get("frames")}
                                          for t in pr.get("pd", [])]})
            rows.append({"scattering": sv, "pairs": pairs})
        full = {"rows": rows, "request": request, "at": time.time()}
        (d / "sense_sensitivity.json").write_text(json.dumps(full))
        job.set(message=f"Scattering study: {len(values)} runs")
        _record_study(job, started, "done", full, None)
        return {"ok": True, "rows": len(rows)}

    job = sb.submit("sense", "Scattering study", work, d.name)
    return sb._job_response(job, body)


class _ProcGroup:
    """Several processes as one for Job.cancel (poll / terminate / wait / kill), so Stop ends them all."""

    def __init__(self, procs):
        self.procs = procs

    def poll(self):
        return None if any(p.poll() is None for p in self.procs) else 0

    def terminate(self):
        for p in self.procs:
            if p.poll() is None:
                p.terminate()

    def kill(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()

    def wait(self, timeout=None):
        end = time.time() + (timeout or 0)
        for p in self.procs:
            p.wait(timeout=None if timeout is None else max(0.1, end - time.time()))


_GPU_OOM = "ran out of memory"


def _study_parallel(job, runs, frames: int, timeout: int) -> None:
    """Run the study's sense.py runs [(S, cmd, out)] side by side, each on its share of the CPU cores (one alone
    uses ~4-5 cores and gains little from them; 4 at 2 threads each finish in about the time of one). Each run's
    lines go to the job log prefixed with its S; progress counts frames over all runs. A run that ran out of GPU
    memory next to the others runs again alone afterwards; any other failure fails the study."""
    import threading
    # The cores this process may use (os.cpu_count() is the machine's: 24 here, of which the backend gets 10 -
    # 6 threads a run oversubscribed them and made the study 3x slower).
    cores = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 4)
    threads = str(max(1, cores // max(1, len(runs))))
    env = {**os.environ, "OMP_NUM_THREADS": threads, "OPENBLAS_NUM_THREADS": threads, "MKL_NUM_THREADS": threads,
           "SKYLINE_GPU_LOCK": "/tmp/skyline_gpu.lock"}          # one run on the GPU at a time (sense.py gpu_turn)
    done_frames = {sv: 0 for sv, _c, _o in runs}
    tails = {sv: [] for sv, _c, _o in runs}
    lock = threading.Lock()
    total = frames * len(runs)
    names = ", ".join(f"{sv:g}" for sv, _c, _o in runs)

    def progress():
        f = sum(done_frames.values())
        job.set(pct=5 + int(90 * f / max(1, total)),
                message=f"Scattering S = {names}, side by side: {f} of {total} frames")

    def pump(stream, sv):
        for line in stream:
            line = line.rstrip("\n")
            if not line or line.startswith("{"):                  # the final JSON result: it is in the file
                continue
            m = re.match(r"frame (\d+)/(\d+)", line)
            with lock:
                tails[sv] = (tails[sv] + [line])[-12:]
                if m:
                    done_frames[sv] = max(done_frames[sv], int(m.group(1)))
            job.emit(f"S={sv:g}: {line}")
            if m:
                progress()

    def start(group):
        procs, pumps = [], []
        for sv, cmd, _out in group:
            pr = subprocess.Popen(cmd, cwd=str(sb.SCENE_BUILDER), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, bufsize=1, env=env)
            procs.append((sv, pr))
            for st in (pr.stdout, pr.stderr):
                t = threading.Thread(target=pump, args=(st, sv), daemon=True)
                t.start()
                pumps.append(t)
        job.proc = _ProcGroup([pr for _sv, pr in procs])
        deadline = time.time() + timeout
        try:
            for _sv, pr in procs:
                pr.wait(timeout=max(1, int(deadline - time.time())))
        except subprocess.TimeoutExpired:
            job.proc.kill()
            raise TimeoutError(f"the study exceeded {timeout}s") from None
        finally:
            for t in pumps:
                t.join(timeout=2)
            job.proc = None
        if job.cancelled:
            raise RuntimeError("cancelled")
        return procs

    progress()
    failed = [(sv, pr) for sv, pr in start(runs) if pr.returncode != 0]
    oom = [sv for sv, _pr in failed if any(_GPU_OOM in x for x in tails[sv])]
    other = [(sv, pr) for sv, pr in failed if sv not in oom]
    if other:
        sv, pr = other[0]
        raise RuntimeError(f"S={sv:g} exited with code {pr.returncode}.\n" + "\n".join(tails[sv]))
    for sv in oom:                                              # alone now: the GPU is all its own
        job.emit(f"S={sv:g}: out of GPU memory next to the other runs - running it again on its own")
        done_frames[sv] = 0
        tails[sv] = []
        for _sv, pr in start([r for r in runs if r[0] == sv]):
            if pr.returncode != 0:
                raise RuntimeError(f"S={sv:g} exited with code {pr.returncode}.\n" + "\n".join(tails[sv]))


@router.get("/scenes/{scene_id}/sense-sensitivity")
def get_sense_sensitivity(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    p = d / "sense_sensitivity.json"
    return {"ok": True, "scene_id": scene_id, "result": json.loads(p.read_text()) if p.exists() else None}


@router.post("/sense-coverage")
async def sense_coverage(req: Request):
    """Where in the scene a target of one class, at one height and speed, would be detected:
    detection probability per cell for every sensing pair (sense_coverage.py).

    Body: {scene_id, cls, height_m, speed_mps, pfa, re_share, n_symbols, cell_m, tx_power}.
    The cell (carrier, bandwidth, antennas) is the gNB's own, from its DU config, as for a sensing
    run; scattering is the scene's own setting. re_share is the share of resource elements that
    carry energy: 1 for a fully loaded cell, or what a captured run measured."""
    body = await sb._json(req)
    d = sb._scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return sb._bad("unknown scene_id (build first)", 404)
    if not sb._sionna_ready():
        return sb._bad("Sionna environment unavailable", 503)
    cell, why = sb.real_du_cell(d)
    if not cell:
        return sb._bad(why, 409)
    cls = str(body.get("cls") or "uav-large")
    if cls not in COVERAGE_CLASSES:
        return sb._bad(f"cls must be one of {', '.join(COVERAGE_CLASSES)}")
    if "scattering_coefficient" in body:
        return sb._bad("scattering is the scene's own setting (Scenario Builder, Sionna model) - set it there")
    try:
        height = sb._bounded(body, "height_m", 60.0, 0.5, 500.0, float)
        speed = sb._bounded(body, "speed_mps", 10.0, 0.0, 150.0, float)
        pfa = sb._bounded(body, "pfa", 1e-6, 1e-12, 1e-2, float)
        share = sb._bounded(body, "re_share", 1.0, 1e-4, 1.0, float)
        n_sym = sb._bounded(body, "n_symbols", 256, 32, 1024, int)
        cell_m = sb._bounded(body, "cell_m", 5.0, 2.0, 20.0, float)
        nf = sb._bounded(body, "noise_figure_db", 5.0, 0.0, 20.0, float)
        exact_cell = sb._bounded(body, "exact_cell_m", 30.0, 15.0, 100.0, float)
        beyond_m = sb._bounded(body, "beyond_box_m", 400.0, 0.0, 1000.0, float)
    except ValueError as exc:
        return sb._bad(str(exc))
    mode = str(body.get("mode") or "fast")
    if mode not in ("fast", "exact"):
        return sb._bad("mode must be 'fast' (Sionna's radio map, path powers added) or 'exact' (the run's own echo physics)")
    if mode == "exact" and share < 1.0:
        return sb._bad("exact mode models every resource element; for a captured cell's load use fast mode")
    power = str(body.get("tx_power") or "ran")
    if power not in ("ran", "3gpp"):
        return sb._bad("tx_power must be 'ran' (the gNB's broadcast SSB power) or '3gpp' (TR 38.901 calibration)")
    panel = str(body.get("panel") or "own")
    if panel not in COVERAGE_PANELS:
        return sb._bad(f"panel must be one of {', '.join(COVERAGE_PANELS)}")
    which_cell = str(body.get("cell") or "own")
    if which_cell != "own" and which_cell not in HYPOTHETICAL_CELLS:
        return sb._bad(f"cell must be 'own' or one of {', '.join(HYPOTHETICAL_CELLS)}")
    if which_cell != "own":
        cell = {**cell, **HYPOTHETICAL_CELLS[which_cell]}
        lo, hi, who = sb._scene_freq_limits(d)
        f_ghz = cell["freq_hz"] / 1e9
        if not lo <= f_ghz <= hi:
            return sb._bad(f"this scene cannot be traced at {f_ghz:g} GHz: its material '{who}' is defined by "
                           f"ITU-R P.2040 (Sionna's materials) only from {lo:g} to {hi:g} GHz. A scene built with a "
                           "ground valid there (concrete, for one) is needed for this study", 409)
    epre, epre_src = tx_power_choice(power, cell)
    sb._apply_gnb_configs(d)
    sp = sb.sionna_params(d)
    try:
        pkg_path, turned = manifest_for_run(d, body)
    except ValueError as exc:
        return sb._bad(str(exc))
    out = d / "sense_coverage.json"
    own = int(cell.get("antennas_dl") or 1)
    rows, cols = COVERAGE_PANELS[panel] or (1, own)
    cmd = [sb.SIONNA_PY, "-u", str(sb.SCENE_BUILDER / "sense_coverage.py"), str(pkg_path),
           "--scene", str(d / "scene" / "scene.xml"), "--out", str(out), "--cls", cls,
           "--height-m", str(height), "--speed-mps", str(speed)] + sb._solver_flags(sp) + [
           "--prb", str(int(cell["prb"])), "--scs", str(float(cell["scs_khz"]) * 1e3),
           "--freq-hz", str(cell["freq_hz"]), "--array-rows", str(rows), "--array-cols", str(cols),
           "--tx-epre-dbm", str(epre), "--noise-figure-db", str(nf), "--pfa", str(pfa),
           "--n-symbols", str(n_sym), "--re-share", str(share), "--cell-size", str(cell_m),
           "--beyond-m", str(beyond_m)]
    if (rows, cols) != (1, own):
        cmd.append("--hypothetical-panel")
    if which_cell != "own":
        cmd.append("--hypothetical-cell")
    if mode == "exact":
        # 8 headings and 2 draws of the random RCS components per point: the exact mode traces each
        # point alone (as a run traces each target), so its cost grows with points x headings.
        cmd += ["--exact", "--exact-cell", str(exact_cell), "--headings", "8", "--realizations", "2"]
    inputs = {"beyond_box_m": beyond_m if mode == "fast" else 0.0, "azimuth_deg": turned, "cls": cls, "height_m": height, "speed_mps": speed, "pfa": pfa, "re_share": share,
              "n_symbols": n_sym, "cell_m": cell_m, "noise_figure_db": nf, "tx_power": power,
              "tx_epre_dbm": epre, "tx_power_source": epre_src, "du_config": cell.get("config"),
              "panel": panel, "cell": which_cell, "mode": mode, "exact_cell_m": exact_cell,
              "sionna": sp}

    def work(job: sb.Job) -> dict:
        run_cmd = list(cmd)
        if mode == "fast" and beyond_m > 0:
            # Beyond the box: trace the scene widened by the margin, with the real buildings around the box.
            ext, why = coverage_scene(d, beyond_m, job)
            inputs["beyond_box_scene"] = ext if ext else {"ok": False, "why": why}
            if ext:
                i_ = run_cmd.index("--scene")
                run_cmd[i_ + 1] = str(d / "coverage_scene" / "scene" / "scene.xml")
                run_cmd += ["--box-scene", str(d / "scene" / "scene.xml")]
        job.set(pct=10, message=f"Tracing where a {cls} at {height:g} m would be seen…")
        stdout = sb._stream(job, run_cmd, SENSE_TIMEOUT * (4 if mode == "exact" else 1))
        try:
            res = json.loads(stdout.strip().splitlines()[-1])
        except Exception as exc:
            raise RuntimeError(f"could not parse the coverage result: {exc}") from None
        full = json.loads(out.read_text())
        full["request"] = inputs
        full["at"] = time.time()
        out.write_text(json.dumps(full))
        st = res.get("stats") or {}
        job.set(message=f"Pd >= 0.9 on {100 * st.get('area_pd_90', 0):.0f}% of the cells a {cls} can be in")
        return res

    job = sb.submit("sense-coverage", "Sensing coverage", work, d.name)
    return sb._job_response(job, body)


def coverage_scene(d, beyond_m: float, job) -> tuple:
    """The scene widened by beyond_m with the real buildings around the box (scene_builder/coverage_scene.py), built
    once and kept in <scene>/coverage_scene until the scene or the margin changes. (info, None) or (None, why): without
    it (no network for Overture, a failed build) the coverage beyond the box is traced over open ground, and says so."""
    ext = d / "coverage_scene"
    stamp_p = ext / "stamp.json"
    with_trees = 'id="mesh-veg-' in (d / "scene" / "scene.xml").read_text()
    key = {"beyond_m": float(beyond_m), "package_mtime": (d / "package.json").stat().st_mtime,
           "scene_mtime": (d / "scene" / "scene.xml").stat().st_mtime, "trees": with_trees}
    try:
        st = json.loads(stamp_p.read_text())
        if st.get("key") == key and (ext / "scene" / "scene.xml").exists():
            return st["info"], None
    except Exception:
        pass
    meta = {}
    try:
        meta = json.loads((d / "meta.json").read_text())
    except Exception:
        pass
    cmd = [sb.SIONNA_PY, "-u", str(sb.SCENE_BUILDER / "coverage_scene.py"), str(d / "package.json"),
           "--beyond-m", str(beyond_m), "--out", str(ext), "--min-area", str(meta.get("min_area", 8.0)),
           "--ground-material", str(meta.get("ground_material", "very_dry_ground")), "--models-dir", str(sb.MODELS_DIR)]
    if meta.get("terrain"):
        cmd.append("--terrain")
    if with_trees:
        cmd += ["--trees-python", sb.REALSITE_PY]
    job.set(pct=5, message=f"Building the area {beyond_m:g} m around the box with its real buildings (once per scene)…")
    try:
        out = sb._stream(job, cmd, 1800)
        info = json.loads(out.strip().splitlines()[-1])
    except Exception as exc:
        if job.cancelled:
            raise
        return None, f"could not build the area around the box ({str(exc)[:300]}); traced over open ground there"
    stamp_p.write_text(json.dumps({"key": key, "info": info}))
    return info, None


@router.get("/scenes/{scene_id}/sense-coverage")
def get_sense_coverage(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    p = d / "sense_coverage.json"
    if not p.exists():
        return {"ok": True, "scene_id": scene_id, "result": None}
    try:
        return {"ok": True, "scene_id": scene_id, "result": json.loads(p.read_text())}
    except Exception as exc:
        return sb._bad(f"could not read the saved coverage: {exc}", 500)


@router.get("/scenes/{scene_id}/sense-config")
def sense_config(scene_id: str):
    """What a sensing run on this scene will use, and where each value comes from.

    Three kinds, kept apart so nobody mistakes one for another:
      gnb    - read from the DU config this scene's gNB actually runs (real)
      design - the scene as drawn on the map (gNB position, power, antenna direction)
      model  - settings with no counterpart in a software RAN: rfsimulator has no amplifier,
               no antenna coupling, no noise figure and no ADC, so these stay model inputs
    """
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    cell, why = sb.real_du_cell(d)
    try:
        pkg = json.loads((d / "package.json").read_text())
        man = pkg.get("manifest", pkg)
    except Exception:
        man = {}
    gnbs = [{"name": n.get("name"), "tx_power_dbm": (n.get("rf") or {}).get("tx_power_dbm"),
             "azimuth_deg": (n.get("rf") or {}).get("azimuth_deg"),
             "downtilt_deg": (n.get("rf") or {}).get("downtilt_deg"),
             "height_m": n.get("height_agl_m")}
            for n in man.get("nodes", []) if n.get("type") in ("gnb", "tower")]
    return {
        "ok": True, "scene_id": scene_id,
        "gnb": None if not cell else {k: cell.get(k) for k in (
            "config", "chosen_path", "freq_hz", "bw_mhz", "scs_khz", "prb", "srate_hz", "antennas_dl", "band", "pci")},
        "gnb_error": why,
        "design": gnbs,
        "model": {"extra_isolation_db": 0.0, "noise_figure_db": 5.0, "adc_bits": 0, "pfa": 1e-6, "n_symbols": 256,
                  "frames": 8, "frame_interval_s": 0.2, "phase_noise": "3gpp", "sync": "spec", "movers": "none",
                  "rcs_fluctuation": True, "tx_power": "ran",
                  "scattering_coefficient": sb.sionna_params(d).get("scattering_coefficient")},
        "tx_power": None if not cell else {k: dict(zip(("epre_dbm", "source"), tx_power_choice(k, cell)))
                                           for k in ("ran", "3gpp", "design")},
        "real_waveform": _real_waveform_state(cell),
    }


def _real_waveform_state(cell) -> dict:
    """Whether the gNB's real downlink can be captured for this scene right now, and why not."""
    if not cell:
        return {"available": False, "why": "the scene has no real gNB config"}
    pid, du_cfg = running_du()
    if not pid:
        return {"available": False, "why": du_cfg}
    if Path(du_cfg).resolve() != Path(cell["chosen_path"]).resolve():
        return {"available": False, "why": f"the running DU runs {Path(du_cfg).name}, not this scene's {cell['config']}"}
    return {"available": True, "pid": pid, "du_config": Path(du_cfg).name}


_RUN_ID = re.compile(r"\d{8}-\d{6}")


def _lobe_widths(r) -> dict:
    import statistics
    az, el = [], []
    for p in (r.get("pairs") or [])[:1]:
        for f in p.get("frames") or []:
            for d in f.get("detections") or []:
                c = ((d.get("angle") or {}).get("cuts") or {}) if d.get("target") else {}
                if (c.get("azimuth") or {}).get("width_3db_deg") is not None:
                    az.append(c["azimuth"]["width_3db_deg"])
                if (c.get("elevation") or {}).get("width_3db_deg") is not None:
                    el.append(c["elevation"]["width_3db_deg"])
    return {"azimuth_width_deg": round(statistics.median(az), 1) if az else None,
            "elevation_width_deg": round(statistics.median(el), 1) if el else None}


@router.post("/comm")
async def comm(req: Request):
    """Communication metrics of the scene's UEs: the downlink ray traced to each UE (along its route), then SINR,
    link adaptation, BLER and throughput (Sionna SYS) and BER (a Sionna PHY link). Body: {scene_id, steps,
    noise_figure_db, seed, tx_power, azimuth_deg}."""
    body = await sb._json(req)
    d = sb._scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return sb._bad("unknown scene_id (build first)", 404)
    if not Path(PHY_PY).exists():
        return sb._bad(f"the Sionna PHY environment is missing ({PHY_PY})", 503)
    cell, why = sb.real_du_cell(d)
    if not cell:
        return sb._bad(why or "this scene has no DU config chosen - pick one in the Scenario Builder's O-DU step", 409)
    try:
        steps = sb._bounded(body, "steps", 100, 10, 300, int)
        nf = sb._bounded(body, "noise_figure_db", 9.0, 0.0, 20.0, float)
        seed = sb._bounded(body, "seed", 1, 0, 2 ** 31 - 1, int)
    except ValueError as exc:
        return sb._bad(str(exc))
    man = json.loads((d / "package.json").read_text()).get("manifest", {})
    if not [n for n in man.get("nodes", []) if n.get("type") == "ue"]:
        return sb._bad("this scene has no UE: add one (and its route) in the Builder", 409)
    power = str(body.get("tx_power") or "ran")
    if power not in ("ran", "3gpp"):
        return sb._bad("tx_power must be 'ran' or '3gpp'")
    epre, epre_src = tx_power_choice(power, cell)
    sb._apply_gnb_configs(d)
    sp = sb.sionna_params(d)
    try:
        pkg_path, turned = manifest_for_run(d, body)
    except ValueError as exc:
        return sb._bad(str(exc))
    work_dir = d / "comm_runs"
    work_dir.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    ch, out = work_dir / f"{stamp}.channel.npz", work_dir / f"{stamp}.json"
    c1 = [sb.SIONNA_PY, "-u", str(sb.SCENE_BUILDER / "comm_channel.py"), str(pkg_path), "--scene", str(d / "scene" / "scene.xml"),
          "--out", str(ch), "--prb", str(int(cell["prb"])), "--scs", str(float(cell["scs_khz"]) * 1e3), "--steps", str(steps)] \
        + sb._solver_flags(sp) + ["--freq-hz", str(cell["freq_hz"]), "--seed", str(seed)]
    c2 = [PHY_PY, "-u", str(sb.SCENE_BUILDER / "comm_link.py"), "--channel", str(ch), "--out", str(out),
          "--epre-dbm", str(epre), "--epre-source", str(epre_src), "--noise-figure-db", str(nf), "--seed", str(seed)]
    inputs = {"steps": steps, "noise_figure_db": nf, "seed": seed, "tx_power": power, "tx_epre_dbm": epre,
              "tx_power_source": epre_src, "azimuth_deg": turned, "du_config": cell.get("config"), "sionna": sp}

    def work(job: sb.Job) -> dict:
        started = time.time()
        res = None
        try:
            job.set(pct=10, message="Tracing the downlink to each UE…")
            sb._stream(job, c1, 1800)
            job.set(pct=55, message="Link adaptation, BLER, throughput and BER (Sionna SYS / PHY)…")
            sb._stream(job, c2, 1800)
            res = json.loads(out.read_text())
            res["inputs"] = inputs
            res["at"] = time.time()
            res["timing_s"]["total"] = round(time.time() - started, 1)
            out.write_text(json.dumps(res))
            (d / "comm.json").write_text(json.dumps(res))
            state, err = "done", None
        except Exception as exc:
            state, err = "failed", str(exc)[:1000]
        params = {"scenario": {"scene_id": d.name, "scene_name": _scene_name(d)}, "settings": inputs, "seed": seed,
                  "set_id": (str(body.get("set_id"))[:40] if body.get("set_id") else None),
                  "radio": (res or {}).get("config"), "antenna": {"panel": ((res or {}).get("config") or {}).get("panel"), "azimuth_deg": turned},
                  "software": {**((res or {}).get("versions") or {}), "phy_python": PHY_PY, "rt_python": sb.SIONNA_PY},
                  "assumptions": (res or {}).get("assumptions")}
        summary = {"overall": (res or {}).get("summary"),
                   "ues": [{"name": u["name"], "route": u["route"], "summary": u["summary"]} for u in (res or {}).get("ues", [])],
                   "runtime_s": round(time.time() - started, 1), "files": {"result": str(out) if res else None, "channel": str(ch)},
                   "warnings": _job_warnings(job), "error": err}
        try:
            rid = rstore.record_run("comm", d.name, _scene_name(d), None, started, time.time(), state, cell.get("config"), params, summary)
            _job_record(rid, job, copy={"result.json": out if res else None, "channel.npz": ch if res else None})
        except Exception:  # noqa: BLE001
            pass
        if err:
            raise RuntimeError(err)
        s = res["summary"]
        job.set(message=f"SINR {s['sinr_eff_db_median']} dB median, {s['throughput_mbps_mean']} Mbit/s mean, BLER {s['bler_achieved']}")
        return {"ok": True, "summary": s}

    job = sb.submit("comm", "Communication", work, d.name)
    return sb._job_response(job, body)


@router.get("/scenes/{scene_id}/comm")
def get_comm(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    p = d / "comm.json"
    return {"ok": True, "scene_id": scene_id, "result": json.loads(p.read_text()) if p.exists() else None}


@router.get("/scenes/{scene_id}/comm-runs")
def comm_runs(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    out = []
    for f in sorted((d / "comm_runs").glob("*.json"), reverse=True) if (d / "comm_runs").is_dir() else []:
        if not _RUN_ID.fullmatch(f.stem):
            continue
        try:
            r = json.loads(f.read_text())
        except Exception:  # noqa: BLE001
            continue
        out.append({"run": f.stem, "summary": r.get("summary"), "inputs": {k: (r.get("inputs") or {}).get(k) for k in ("steps", "noise_figure_db", "seed", "tx_power", "azimuth_deg")},
                    "ues": [{"name": u["name"], "summary": u["summary"]} for u in r.get("ues", [])], "runtime_s": (r.get("timing_s") or {}).get("total")})
    return {"ok": True, "runs": out}


@router.get("/scenes/{scene_id}/comm-runs/{run}")
def comm_run(scene_id: str, run: str):
    d = sb._scene_dir(scene_id)
    if not d or not _RUN_ID.fullmatch(run):
        return sb._bad("unknown scene or run", 404)
    f = d / "comm_runs" / f"{run}.json"
    if not f.exists():
        return sb._bad("unknown run", 404)
    return {"ok": True, "scene_id": scene_id, "result": json.loads(f.read_text())}


@router.get("/scenes/{scene_id}/sense-runs")
def sense_runs(scene_id: str):
    """The scene's earlier sensing runs, newest first, with a one-line summary each."""
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    out = []
    for f in sorted((d / "sense_runs").glob("*.json"), reverse=True):
        try:
            r = json.loads(f.read_text())
        except Exception:
            continue
        c = r.get("config", {})
        keys = ("missed", "target_frames", "missed_detection_rate", "false_alarms", "detections", "false_alarm_share",
                "range_error_p90_m", "velocity_error_p90_mps", "doppler_error_p90_hz", "angle_error_p90_deg",
                "azimuth_error_p90_deg", "elevation_error_p90_deg", "horizontal_error_p90_m", "vertical_error_p90_m",
                "pbr_median_db", "pbr_min_db")
        out.append({"run": f.stem, "waveform": c.get("waveform"), "frames": c.get("frames"), "panel": c.get("panel"),
                    "targets": len(r.get("targets", [])), "pfa": c.get("pfa"),
                    "noise_figure_db": c.get("noise_figure_db"), "frame_interval_s": c.get("frame_interval_s"),
                    "runtime_s": (r.get("timing_s") or {}).get("total"),
                    # The array's effect on direction finding: the median -3 dB main-lobe width of the angle scans at
                    # the targets' detections (sensing_dsp.angle_cuts), first pair; None for one antenna or older runs.
                    **_lobe_widths(r),
                    "detected": [{"pair": f"{p['tx']}->{p['rx']}", "rates": {x["target"]: x["pd"] for x in p.get("pd", [])},
                                  "scores": {k: (p.get("scores") or {}).get(k) for k in keys}}
                                 for p in r.get("pairs", [])]})
    return {"ok": True, "scene_id": scene_id, "runs": out}


@router.get("/scenes/{scene_id}/sense-runs/{run}")
def sense_run(scene_id: str, run: str):
    d = sb._scene_dir(scene_id)
    if not d or not _RUN_ID.fullmatch(run):
        return sb._bad("unknown scene or run", 404)
    f = d / "sense_runs" / f"{run}.json"
    if not f.exists():
        return sb._bad("unknown run", 404)
    return {"ok": True, "scene_id": scene_id, "result": json.loads(f.read_text())}


_RCS_CACHE: dict = {}


@router.get("/rcs")
async def rcs_view(cls: str = ""):
    """The monostatic RCS of a target class against aspect, from the same TR 38.901 models the
    sensing run uses (scene_builder/rcs_view.py, in the Sionna environment)."""
    if cls not in ("uav-small", "uav-large", "human", "vehicle", "agv"):
        return sb._bad("cls must be one of uav-small, uav-large, human, vehicle, agv")
    if cls not in _RCS_CACHE:
        from starlette.concurrency import run_in_threadpool

        def run():
            p = subprocess.run([sb.SIONNA_PY, "-u", str(sb.SCENE_BUILDER / "rcs_view.py"), "--cls", cls],
                               capture_output=True, text=True, timeout=300, cwd=str(sb.SCENE_BUILDER))
            return json.loads(p.stdout.strip().splitlines()[-1])
        try:
            _RCS_CACHE[cls] = await run_in_threadpool(run)
        except Exception as exc:
            return sb._bad(f"could not compute the RCS: {exc}", 500)
    return _RCS_CACHE[cls]


@router.get("/scenes/{scene_id}/sense")
def get_sense(scene_id: str):
    d = sb._scene_dir(scene_id)
    if not d:
        return sb._bad("unknown scene_id", 404)
    p = d / "sense.json"
    if not p.exists():
        return {"ok": True, "scene_id": scene_id, "result": None}
    try:
        return {"ok": True, "scene_id": scene_id, "result": json.loads(p.read_text())}
    except Exception:
        return sb._bad("the stored sensing result is unreadable", 500)
