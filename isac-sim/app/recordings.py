# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""The runs kept (runs_store): what ISAC > Runs lists and opens - sensing, communication, roughness studies and live
simulation runs, each with its record, its files and the whole run as a zip. skyline's /api/recordings, without the
bare-metal recorder (the NMS's RAN runs from Helm; its runs are recorded by the run itself)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse, JSONResponse

from . import runs_store
from .auth import require_user

router = APIRouter(prefix="/api/recordings", tags=["recordings"], dependencies=[Depends(require_user)])
KINDS = ("sensing", "comm", "study", "live")


def _bad(msg: str, code: int = 400):
    return JSONResponse({"ok": False, "error": msg}, status_code=code)


@router.get("")
@router.get("/")
def runs_list(limit: int = 50, kind: str = ""):
    """The newest runs of one kind (every kind for an unknown one), with the count of each kind for the tabs."""
    k = kind if kind in KINDS else None
    if k in (None, "sensing"):
        from .sensing_bridge import backfill_sensing_runs      # sensing runs saved before the database indexed them
        backfill_sensing_runs()
    return {"ok": True, "runs": runs_store.list_runs(max(1, min(int(limit), 5000)), k), "counts": runs_store.count_runs()}


@router.get("/{run_id}")
def run_detail(run_id: str):
    r = runs_store.get_run(run_id)
    return {"ok": True, "run": r} if r else _bad("unknown run_id", 404)


@router.get("/{run_id}/files")
def run_files(run_id: str):
    """The run's folder: each file with its size (run.json first)."""
    if not runs_store.get_run(run_id):
        return _bad("unknown run_id", 404)
    runs_store.write_manifest(run_id)
    return {"ok": True, "files": sorted(runs_store.run_files(run_id), key=lambda f: (f["name"] != "run.json", f["name"]))}


@router.get("/{run_id}/file/{name}")
def run_file(run_id: str, name: str):
    """One file of the run's folder, by its plain name (nothing outside the folder can be named)."""
    if not name or "/" in name or "\\" in name or name.startswith(".") or name not in {f["name"] for f in runs_store.run_files(run_id)}:
        return _bad("no such file in this run", 404)
    return FileResponse(runs_store.run_dir(run_id) / name, filename=f"{run_id}_{name}")


@router.get("/{run_id}/download")
def run_download(run_id: str):
    """The whole run as one zip."""
    if not runs_store.get_run(run_id):
        return _bad("unknown run_id", 404)
    z = runs_store.zip_run(run_id)
    if not z:
        return _bad("this run has no files yet", 404)
    from starlette.background import BackgroundTask
    return FileResponse(z, media_type="application/zip", filename=f"run-{run_id}.zip", background=BackgroundTask(z.unlink))


@router.delete("/{run_id}")
def run_delete(run_id: str):
    return {"ok": True, "deleted": runs_store.delete_run(run_id)}
