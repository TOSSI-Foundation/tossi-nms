# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

# python3 test_ai_ran.py (in the service's venv): AI studio's simulation run against a fake deploy agent, the real
# channel publisher. The stack's settings come back after a stop, a failed deploy and a restart; a port in use fails.
import json
import os
import socket
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

work = Path(tempfile.mkdtemp())
os.environ["SKYLINE_WORK_DIR"] = str(work)
os.environ["TOSSI_AI_LIVE_PORT"] = str(25000 + os.getpid() % 5000)
sys.path.insert(0, str(Path(__file__).resolve().parent))
from app import ai_ran  # noqa: E402

ex = work / "scene1" / "ai" / "20261115-000000"
ex.mkdir(parents=True)
a = np.zeros((1, 1, 1, 1, 2, 1), dtype=np.complex64)
a[0, 0, 0, 0, :, 0] = [1e-4, 3e-5]
np.savez(ex / "channel.npz", a=a, tau=np.array([[[[[100e-9, 200e-9]]]]]))
(ex / "summary.json").write_text("{}")

ORIG = {"CORE": "c1", "NODE": "n1"}
st = {"settings": dict(ORIG), "deploy": "ok", "calls": []}


def agent(method, path, body=None, timeout=60):
    st["calls"].append((method, path))
    if path.endswith("/configs"):
        return {"settings": dict(st["settings"])}
    if path.endswith("/settings"):
        st["settings"] = dict(body["settings"])
        return {"ok": True}
    if path.endswith(("/all", "/stop")):
        return {"id": "j-" + path.split("/")[-1]}
    if path.startswith("/jobs/"):
        return {"state": "ok" if path == "/jobs/j-stop" else st["deploy"]}
    return {}


ai_ran.agent = agent
ai_ran.here = lambda: "10.0.0.1"
ai_ran.Run._record = lambda self, ev, rdir: ev.wait()


def wait(run, states, s=20):
    t0 = time.time()
    while run.state not in states:
        assert time.time() - t0 < s, (run.state, run.steps)
        time.sleep(0.1)


body = {"scene_id": "scene1", "stack": "ai-ran-bsr", "ml_mode": "collect"}
# a run: the channel on its own port in LIVE_CHANNEL, the rest of the settings kept; Stop puts them back
r = ai_ran.Run()
assert r.start(body)["ok"]
wait(r, ("running", "failed"))
assert r.state == "running", r.steps
assert st["settings"]["LIVE_CHANNEL"] == f"10.0.0.1:{ai_ran.AI_PORT}" and st["settings"]["CORE"] == "c1" and ai_ran.PENDING.exists()
pub = r.pub
r.stop()
assert st["settings"] == ORIG and not ai_ran.PENDING.exists() and pub.poll() is not None and r.state == "idle", r.steps
# a deploy that fails: the settings come back at once
st["deploy"] = "failed"
assert r.start(body)["ok"]
wait(r, ("failed",))
assert st["settings"] == ORIG and not ai_ran.PENDING.exists(), r.steps
r.stop()
# a restart of this service mid-run: Stop on the new process puts the settings back from disk
st["deploy"] = "ok"
assert r.start(body)["ok"]
wait(r, ("running",))
r.stop_ev.set()
r.pub.kill()
r.pub.wait()
assert ai_ran.Run().stop()["ok"] and st["settings"] == ORIG and not ai_ran.PENDING.exists()
# the port in use (a Live Simulation, a stale publisher): the run fails before touching the settings
st["calls"].clear()
with socket.socket() as s:
    s.bind(("0.0.0.0", ai_ran.AI_PORT))
    s.listen()
    r = ai_ran.Run()
    assert r.start(body)["ok"]
    wait(r, ("failed",))
assert not any(p.endswith("/settings") for _, p in st["calls"]) and "did not start" in json.dumps(r.steps), r.steps
# the DU's per-UE lines: rnti read from before "metrics:", UEs of one report both kept
line = "2026-11-15T10:00:00.000000 [METRICS ] Scheduler UE ue=0 pci=1 rnti={} metrics: cqi=15 dl_mcs=27"
assert ai_ran._RNTI.search(line.format("4601")).group(1) == "4601"
# the live run finds the testbed chart's pods (the UE is <release>-ue-0); a run that ended still shows its logs
from app import isac_live  # noqa: E402
lr = isac_live.LiveRun()
lr.components = lambda fresh=False: [{"name": "isac-live-cu-1"}, {"name": "isac-live-du-2"}, {"name": "isac-live-ue-0"}]
assert (lr.pod("cu"), lr.pod("du"), lr.pod("ue")) == ("isac-live-cu-1", "isac-live-du-2", "isac-live-ue-0")
lr.components = lambda fresh=False: [{"name": "x-oai-nrue-0"}]
assert lr.pod("ue") == "x-oai-nrue-0" and lr.pod("du") is None
lr.components = lambda fresh=False: []
lr._keep_logs = {"ue": ["PDU session up: oaitun_ue1 10.0.0.8"]}
assert lr.logs("ue", 10)["lines"] == ["PDU session up: oaitun_ue1 10.0.0.8"]
# Stop while the RAN still deploys: the deploy job is cancelled (it would install the stack after the teardown looked)
calls = []
def live_agent(method, path, body=None, timeout=60):
    calls.append((method, path))
    return {"state": "cancelled"} if path == "/jobs/d1" else {}
isac_live.agent = live_agent
lr = isac_live.LiveRun()
lr.state, lr._deploy_job = "starting", "d1"
lr.stop()
assert ("POST", "/jobs/d1/cancel") in calls and lr.state == "idle", calls
# the live noise: set against a real cell's power by default (TR 38.901: 56 dBm per 100 MHz at 30 kHz = 20.8 dBm/RE), the
# DU config's nominal SSB power only when asked; the real cell puts it 36.8 dB further under the coupling
ch = {"config": {"tx_epre_dbm": -16.0, "scs_hz": 30e3, "noise_figure_db": 5.0},
      "pairs": [{"mode": "monostatic", "floor_dbm_per_re": -124.2, "leakage": {"coupling_db": -71.3}}]}
real, ran = isac_live._noise_level(ch, {"tx_power": "3gpp"}), isac_live._noise_level(ch, {"tx_power": "ran"})
assert ran["snr_re_db"] == 36.9 and abs(real["snr_re_db"] - ran["snr_re_db"] - 36.8) < 0.2, (real, ran)
# the radio's delay, measured: a 9 m/s target, the radar seeing it 0.8 s late; the shift found lines them up again,
# and a jump in the truth (the route starting over) is not interpolated across
rx = isac_live.Receiver({"cpi": 32})
for k in range(400):
    t = 1000.0 + 0.1 * k
    rx._th.append((t, 50.0 + 9.0 * (t - 1000.0), 9.0))
for k in range(40):
    tm = 1010.0 + 0.5 * k
    rx._hits.append((tm, 50.0 + 9.0 * (tm - 0.8 - 1000.0)))
    rx._calibrate()
assert abs(rx._lag - 0.8) < 0.1, rx._lag
rx._th.clear(); rx._th.extend([(0.0, 270.0, 9.0), (1.0, 60.0, 9.0)])
assert rx._truth_at(0.2)[0] == 270.0 and rx._truth_at(0.9)[0] == 60.0
# ISAC > Runs: a kept live run is listed under its kind, its files served by name only, the whole run zipped
from app import recordings, runs_store  # noqa: E402
rid = runs_store.record_run("live", "scene1", "Scene 1", "Live simulation", time.time() - 60, time.time(), "done", None,
                            {"cpi": 32}, {"found_pct": 91, "maps": 40})
runs_store.run_dir(rid).mkdir(parents=True, exist_ok=True)
(runs_store.run_dir(rid) / "frames.jsonl").write_text("{}\n")
lst = recordings.runs_list(kind="live")
assert [r["id"] for r in lst["runs"]] == [rid] and lst["counts"].get("live") == 1, lst
assert any(f["name"] == "frames.jsonl" for f in recordings.run_files(rid)["files"])
assert recordings.run_file(rid, "../runs.db").status_code == 404 and recordings.run_file(rid, ".x").status_code == 404
assert recordings.run_download(rid).media_type == "application/zip"
assert recordings.run_detail("..").status_code == 404 and recordings.run_files("..").status_code == 404
try:
    recordings.run_delete("..")
    raise AssertionError("a path was taken as a run id")
except runs_store.BadRunId:
    pass
assert recordings.run_delete(rid)["deleted"] and recordings.runs_list(kind="live")["runs"] == []
# a scene the browser never photographed still has a card picture: a plan drawn from its package
from app import sionna_bridge  # noqa: E402
pd = work / "planscene"
pd.mkdir()
(pd / "package.json").write_text(json.dumps({
    "manifest": {"bbox": {"min_lon": 11.5722, "min_lat": 48.1378, "max_lon": 11.5748, "max_lat": 48.1392},
                 "nodes": [{"type": "gnb", "lonlat": [11.5739, 48.1381]}, {"type": "ue", "lonlat": [11.5735, 48.1385]}]},
    "buildings": {"features": [{"geometry": {"type": "Polygon", "coordinates": [[[11.5725, 48.1380], [11.5730, 48.1380],
                                                                                 [11.5730, 48.1384], [11.5725, 48.1380]]]}}]}}))
png = sionna_bridge.plan_preview(pd)
assert png and png[:8] == b"\x89PNG\r\n\x1a\n" and (pd / "preview.png").exists()
assert sionna_bridge.plan_preview(work / "nothing-here") is None
# a UE on a route: n receivers evenly along it in the scene's ENU, the gNB kept, the route's ends included
m = {"crs": {"origin_lonlat": [77.0, 28.0]},
     "nodes": [{"type": "gnb", "name": "g", "enu_m": [0, 0, 20]},
               {"type": "ue", "name": "UE-1", "route_id": "r1", "enu_m": [5, 5, 1.5], "height_agl_m": 1.5}],
     "routes": [{"id": "r1", "points": [[77.0, 28.0], [77.001, 28.0], [77.001, 28.001]]}]}
rp = ai_ran.route_package(m, 5)
ues = [x for x in rp["manifest"]["nodes"] if x["type"] == "ue"]
assert len(ues) == 5 and any(x["type"] == "gnb" for x in rp["manifest"]["nodes"])
assert ues[0]["enu_m"][:2] == [0.0, 0.0] and abs(ues[-1]["enu_m"][1] - 111.32) < 0.1 and abs(rp["length_m"] - 209.6) < 0.5
assert ai_ran.route_package({**m, "routes": []}) is None and ai_ran._speed("x") == 3.0 and ai_ran._speed(99) == 30.0
print("ok")
