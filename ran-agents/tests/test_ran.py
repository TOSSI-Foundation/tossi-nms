import asyncio
import json
import time
import unittest
from pathlib import Path

import websockets

from app import mplane, ran


def report(pci, ues):
    return {"timestamp": 0, "cells": [{"cell_metrics": {"pci": pci, "nof_prbs": 273}, "ue_list": ues}]}


def ue(rnti, dl_ok=100, dl_nok=0, cqi=15, snr=20.0):
    return {"rnti": rnti, "pci": 1, "cqi": cqi, "dl_brate": 1e6, "ul_brate": 2e5, "dl_nof_ok": dl_ok,
            "dl_nof_nok": dl_nok, "ul_nof_ok": 50, "ul_nof_nok": 0, "pusch_snr_db": snr}


CFG = """cu_cp:
  amf:
    addr: 10.0.0.1
remote_control:
  enabled: true
  port: 8011
log:
  filename: /tmp/gnb.log
cell_cfg:
  pci: 1
  dl_arfcn: 650000
  band: 78
  p0_nominal_with_grant: -76
"""


def pod_item(name="gnb-0", uid="u1", host=True, phase="Running", waiting=None, restarts=0):
    state = {"waiting": {"reason": waiting}} if waiting else {"running": {}}
    return {"metadata": {"uid": uid, "namespace": "ran", "name": name,
                         "labels": {"app.kubernetes.io/name": "tossi-ran", "app.kubernetes.io/instance": "rel"}},
            "spec": {"hostNetwork": host, "containers": [{"image": "img"}],
                     "volumes": [{"name": "gnb-config", "configMap": {"name": "rel-config"}}]},
            "status": {"phase": phase, "podIP": "10.42.0.9",
                       "containerStatuses": [{"ready": phase == "Running", "restartCount": restarts, "state": state}]}}


class FakeKubectl:
    """kubectl for the tests: pods and one ConfigMap, recording every call."""

    def __init__(self, items):
        self.items, self.calls, self.cm = items, [], {"gnb.yml": CFG}

    def __call__(self, *args, timeout=20):
        self.calls.append(args)
        if args[:2] == ("get", "pods"):
            return json.dumps({"items": self.items})
        if args[:2] == ("get", "configmap"):
            return json.dumps({"data": self.cm})
        if args[:2] == ("patch", "configmap"):
            self.cm.update(json.loads(args[-1])["data"])
        return ""


class TestPods(unittest.TestCase):
    def setUp(self):
        self.saved = ran.kubectl, ran.alarms, ran.links.ensure
        ran.alarms = ran.Alarms()
        self.watched = []
        ran.links.ensure = self.watched.append

    def tearDown(self):
        ran.kubectl, ran.alarms, ran.links.ensure = self.saved

    def test_pods_are_found_with_their_config_and_endpoint(self):
        ran.kubectl = FakeKubectl([pod_item(), pod_item("du-0", "u2", host=False)])
        pods = ran.Pods()
        pods.discover()
        p = pods.items["ran/gnb-0"]
        self.assertEqual((p.endpoint, p.config, p.log_file), ("127.0.0.1:8011", "rel-config/gnb.yml", "/tmp/gnb.log"))
        self.assertEqual(p.peers["amf"], "10.0.0.1:38412")
        self.assertEqual(pods.items["ran/du-0"].endpoint, "10.42.0.9:8011")  # pod network: its pod IP
        self.assertEqual(self.watched, ["127.0.0.1:8011", "10.42.0.9:8011"])

    def test_crash_loop_alarms_and_clears_when_the_pod_goes(self):
        k = ran.kubectl = FakeKubectl([pod_item(waiting="CrashLoopBackOff", restarts=4)])
        pods = ran.Pods()
        pods.discover()
        pods.tick()
        self.assertIn("proc/ran/gnb-0", ran.alarms.active)
        k.items = []
        pods.discover()
        self.assertNotIn("proc/ran/gnb-0", ran.alarms.active)
        self.assertEqual(pods.items, {})

    def test_config_change_patches_the_configmap_and_restart_deletes_the_pod(self):
        k = ran.kubectl = FakeKubectl([pod_item()])
        pods = ran.Pods()
        pods.discover()
        p = pods.items["ran/gnb-0"]
        p.set_config(CFG.replace("-76", "-80"))
        self.assertIn("-80", k.cm["gnb.yml"])
        p.restart()
        self.assertIn(("delete", "pod", "-n", "ran", "gnb-0", "--wait=false"), k.calls)


class TestMplane(unittest.TestCase):
    NC = 'xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"'

    def stats(self, on, early, on_c, early_c):
        rows = "".join(f'<rx-window-stats><measurement-object>{k}</measurement-object><name>ru1</name><tr><count>{v}</count></tr></rx-window-stats>'
                       for k, v in (("RX_ON_TIME", on), ("RX_EARLY", early), ("RX_ON_TIME_C", on_c), ("RX_EARLY_C", early_c)))
        return f'<notification xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0"><measurement-result-stats>{rows}</measurement-result-stats></notification>'

    def test_early_share_comes_from_two_reports(self):
        a, b = mplane.window_counts(self.stats(1000, 10, 5000, 3000)), mplane.window_counts(self.stats(1100, 10, 5062, 3038))
        r = mplane.window_rates(a, b)
        self.assertEqual((r["user_plane"]["early_pct"], r["control_plane"]["early_pct"]), (0.0, 38.0))

    def test_gains_are_read_and_a_refused_write_is_an_error(self):
        reply = (f'<rpc-reply {self.NC}><data><user-plane-configuration xmlns="urn:o-ran:uplane-conf:1.0">'
                 '<tx-array-carriers><name>itri</name><gain>17.0</gain></tx-array-carriers>'
                 '<rx-array-carriers><name>itri</name><gain-correction>14.0</gain-correction></rx-array-carriers>'
                 '</user-plane-configuration></data></rpc-reply>')
        c = mplane.parse_carriers(reply)
        self.assertEqual((c["tx"]["gain_db"], c["rx"]["gain_db"]), (17.0, 14.0))
        with self.assertRaisesRegex(mplane.MplaneError, "out of range"):
            mplane.parse_carriers(f'<rpc-reply {self.NC}><rpc-error><error-message>out of range</error-message></rpc-error></rpc-reply>')


class TestCellConfig(unittest.TestCase):
    def test_cells_are_found_wherever_the_config_nests_them(self):
        cfg = {"du": {"cell_cfg": {"dl_arfcn": 630048, "band": 78, "channel_bandwidth_MHz": 100, "common_scs": 30, "pci": 1,
                                   "tdd_ul_dl_cfg": {"dl_ul_tx_period": 5, "nof_dl_slots": 3, "nof_ul_slots": 1}}}}
        c = ran.peers_of(cfg)["cells"][0]
        self.assertEqual((c["dl_mhz"], c["duplex"], c["tdd"]["pattern"], c["scs_khz"]), (3450.72, "TDD", "DDDSU", 30))
        c = ran.cell_summary({"dl_arfcn": 368500, "band": 3})
        self.assertEqual((c["dl_mhz"], c["duplex"], c["scs_khz"], "tdd" in c), (1842.5, "FDD", 15, False))
        self.assertEqual(ran.cell_summary({"dl_arfcn": 632628, "band": 78})["tdd"]["pattern"], "DDDDDDSUUU")  # OCUDU default


class TestCellsAndAlarms(unittest.TestCase):
    def setUp(self):
        ran.alarms = ran.Alarms()
        ran.cells = ran.Cells()

    def test_each_report_records_load_quality_and_scheduler_health(self):
        u = ue(0x4601, dl_ok=90, dl_nok=10)
        u.update(tot_pdsch_prbs_used=273 * 3, tot_pusch_prbs_used=0)
        msg = report(1, [u])
        msg["cells"][0]["cell_metrics"].update(nof_dl_slots=6, nof_ul_slots=2, average_latency=30, late_dl_harqs=1)
        ran.cells.ingest("ep", msg)
        h = ran.cells.snapshot()[0]["history"][-1]
        self.assertEqual((h["dl_prb"], h["ul_prb"], h["cqi"], h["lat_avg"], h["late_dl"]), (50.0, 0.0, 15, 30, 1))
        self.assertAlmostEqual(h["dl_bler"], 0.1)

    def test_kpis_and_bler_alarm_lifecycle(self):
        ran.cells.ingest("ep", report(1, [ue(0x4601, dl_ok=80, dl_nok=20), ue(0x4602)]))
        cell = ran.cells.snapshot()[0]
        self.assertEqual(cell["dl_bps"], 2e6)
        self.assertAlmostEqual(cell["ues"][0]["dl_bler"], 0.2)
        self.assertEqual([a["text"] for a in ran.alarms.active.values()], ["High DL BLER 20.0 %"])

        # BLER recovers -> cleared, history keeps it.
        ran.cells.ingest("ep", report(1, [ue(0x4601), ue(0x4602)]))
        self.assertFalse(ran.alarms.active)
        self.assertIsNotNone(ran.alarms.history[0]["cleared"])

    def test_ue_leaving_clears_its_alarms(self):
        ran.cells.ingest("ep", report(1, [ue(0x4601, cqi=2, snr=-1.0)]))
        self.assertEqual(len(ran.alarms.active), 2)
        ran.cells.ingest("ep", report(1, []))
        self.assertFalse(ran.alarms.active)

    def test_few_transport_blocks_do_not_alarm(self):
        ran.cells.ingest("ep", report(1, [ue(0x4601, dl_ok=1, dl_nok=3)]))
        self.assertFalse(ran.alarms.active)

    def test_repeated_events_collapse(self):
        for _ in range(3):
            ran.alarms.event("minor", "gnb #1", "boom")
        self.assertEqual(len(ran.alarms.history), 1)
        self.assertEqual(ran.alarms.history[0]["count"], 3)


class TestRemoteControlClient(unittest.TestCase):
    """Talks to a stand-in for the gNB remote-control server, same JSON protocol."""

    def test_subscribe_and_command(self):
        ran.alarms = ran.Alarms()
        ran.cells = ran.Cells()

        async def handler(ws):
            async for raw in ws:
                req = json.loads(raw)
                await ws.send(json.dumps({"cmd": req["cmd"], "timestamp": 0}))
                if req["cmd"] == "metrics_subscribe":
                    await ws.send(json.dumps(report(7, [ue(0x4601)])))

        async def run():
            async with websockets.serve(handler, "127.0.0.1", 0) as srv:
                ep = "127.0.0.1:%d" % srv.sockets[0].getsockname()[1]
                links = ran.Links()
                links.ensure(ep)
                for _ in range(50):
                    if ran.cells.cells:
                        break
                    await asyncio.sleep(0.05)
                self.assertTrue(links.up[ep])
                self.assertEqual(ran.cells.snapshot()[0]["pci"], 7)
                reply = await ran.command(ep, "cell_status", {"cgi": {"plmn": "00101", "nci": 1}})
                self.assertEqual(reply["cmd"], "cell_status")
                links.tasks[ep].cancel()

        asyncio.run(run())
