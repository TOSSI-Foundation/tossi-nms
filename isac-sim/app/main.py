# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""TOSSI ISAC simulation service: skyline's backend, ported into the TOSSI NMS (nms185/isac-sim).

It serves the NMS pages TossiRAN > Scenes, Scenario builder, ISAC > RT simulation and ISAC > Simulation:
  * /api/map/*        the sionna-map pipeline: scenes, build, sensing, communication, jobs (sionna_bridge,
                      sensing_bridge), run out of process in the Sionna env on this GPU host
  * /api/isac/live/*  Live Simulation: the RAN from the TOSSI images through the RAN deploy agent (stack
                      isac-live-sim), the Sionna channel published to its DU, the ISAC UE's CSI received here
  * /api/terrain/*    terrain tiles for the map module
  * /api/collection/scenes   the built scenes (Scenes page)
  * /sionna-map/      the map module, static
The NMS reaches it as /api/ran/isac-sim/* (dev gate, Go RAN proxy), which add the service token (auth.py).
skyline's login, demo collections, placeholder control routes and synthetic /ws are not part of the port.
"""
from __future__ import annotations

import time

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import scenes as scenes_mod
from .auth import USER, require_user
from .runs_store import BadRunId
from .ai_ran import router as ai_ran_router
from .recordings import router as recordings_router
from .isac_live import router as isac_live_router
from .sensing_bridge import router as sensing_router
from .sionna_bridge import MODULE as SIONNA_MAP_DIR, router as sionna_router
from .terrain_tiles import router as terrain_router

app = FastAPI(title="TOSSI ISAC simulation service", version="0.1.0")


@app.exception_handler(BadRunId)
async def _bad_run_id(_req: Request, exc: BadRunId):
    # runs_store.run_dir refuses anything that is not a run id: to the caller that is a run that does not exist
    return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)


@app.get("/api/health")
def health():
    return {"ok": True, "service": "tossi-isac-sim", "ts": time.time()}


@app.get("/api/me", dependencies=[Depends(require_user)])
def me():
    return {"user": USER}


@app.get("/api/collection/scenes", dependencies=[Depends(require_user)])
def scenes():
    """The scenes built here (work/), newest first: no demo scenes, an empty list is an empty library."""
    return scenes_mod.list_scenes()


app.include_router(sionna_router)
app.include_router(sensing_router)
app.include_router(isac_live_router)
app.include_router(terrain_router)
app.include_router(ai_ran_router)
app.include_router(recordings_router)


class RevalidatingStatic(StaticFiles):
    """The map module is plain index.html + src/*.js with no content hashing: a cached index.html with a fresh
    main.js (or the reverse) is a page whose buttons stop working. no-cache keeps the file but revalidates it."""

    def file_response(self, *args, **kwargs):
        resp = super().file_response(*args, **kwargs)
        resp.headers["Cache-Control"] = "no-cache"
        return resp


if SIONNA_MAP_DIR.exists():
    app.mount("/sionna-map", RevalidatingStatic(directory=SIONNA_MAP_DIR, html=True), name="sionna-map")


# A run left at 'recording' by a process that went away is finished here, from what is on disk.
@app.on_event("startup")
def _close_orphan_runs() -> None:
    try:
        from .runs_store import close_orphans
        closed = close_orphans()
        if closed:
            print("closed %d orphaned run(s): %s" % (len(closed), ", ".join(closed)))
    except Exception as e:  # noqa: BLE001 - never block startup on bookkeeping
        print("orphan run sweep failed: %s" % e)


# The Overture buildings index (scene_builder/overture_fetch.py): built in the background when the service starts, so
# the first coverage of a scene reads its buildings in seconds instead of indexing the release then (~2 min, once).
@app.on_event("startup")
def _warm_overture_index() -> None:
    import subprocess

    from .sionna_bridge import SCENE_BUILDER, SIONNA_PY, _sionna_ready
    if not _sionna_ready():
        return
    try:
        subprocess.Popen([SIONNA_PY, str(SCENE_BUILDER / "overture_fetch.py"), "--index"], cwd=str(SCENE_BUILDER),
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception as e:  # noqa: BLE001 - a coverage run builds it itself then
        print("overture index warm-up not started: %s" % e)
