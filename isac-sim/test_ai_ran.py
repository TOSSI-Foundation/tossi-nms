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
print("ok")
