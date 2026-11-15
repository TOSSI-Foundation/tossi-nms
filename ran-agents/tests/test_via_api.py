"""Running beside the platform (TOSSI_RAN_TARGET_FILE, TOSSI_RAN_VIA_API): unset changes nothing; set, kubectl follows
the RAN deploy agent\x27s selected cluster and a gNB\x27s remote control is reached through the cluster\x27s API."""
import os
import tempfile
import unittest
from unittest import mock

from app import ran


class FakeProc:
    def __init__(self, lines, alive=True):
        self.stdout, self._alive = iter(lines), alive

    def poll(self):
        return None if self._alive else 0

    def kill(self):
        self._alive = False


class ViaApi(unittest.TestCase):
    def test_unset_changes_nothing(self):
        with mock.patch.object(ran, "TARGET_FILE", ""):
            self.assertEqual(ran.context_args(), [])

    def test_kubectl_follows_the_selected_cluster(self):
        with tempfile.NamedTemporaryFile("w", delete=False) as f:
            f.write("three\n")
        with mock.patch.object(ran, "TARGET_FILE", f.name):
            self.assertEqual(ran.context_args(), ["--context", "three"])
            with mock.patch.object(ran.subprocess, "run") as run:
                run.return_value = mock.Mock(returncode=0, stdout="ok", stderr="")
                ran.kubectl("get", "pods")
                self.assertEqual(run.call_args[0][0], ["kubectl", "--context", "three", "get", "pods"])
        os.unlink(f.name)
        with mock.patch.object(ran, "TARGET_FILE", "/nonexistent/target"):
            self.assertEqual(ran.context_args(), [])

    def test_a_forward_gives_its_local_port_and_restarts_on_it(self):
        ran._FORWARDS.clear()
        started = []

        def popen(argv, **kw):
            started.append(argv)
            return FakeProc(["Forwarding from 127.0.0.1:41234 -> 8001\n"])
        with mock.patch.object(ran, "TARGET_FILE", ""), mock.patch.object(ran.subprocess, "Popen", popen):
            self.assertEqual(ran.forward("ran", "gnb-0", 8001), "127.0.0.1:41234")
            self.assertEqual(started[0][-2:], ["pod/gnb-0", ":8001"])
            self.assertEqual(ran.forward("ran", "gnb-0", 8001), "127.0.0.1:41234")      # alive: reused
            self.assertEqual(len(started), 1)
            ran._FORWARDS[("ran", "gnb-0", 8001)]["proc"]._alive = False                # it ended
            self.assertEqual(ran.forward("ran", "gnb-0", 8001), "127.0.0.1:41234")
            self.assertEqual(started[1][-1], "41234:8001")                                # the same local port
        ran._FORWARDS.clear()

    def test_a_forward_that_never_starts_is_none(self):
        ran._FORWARDS.clear()
        with mock.patch.object(ran, "TARGET_FILE", ""), \
             mock.patch.object(ran.subprocess, "Popen", lambda argv, **kw: FakeProc(["error: pods \"x\" not found\n"])):
            self.assertIsNone(ran.forward("ran", "x", 8001))
        ran._FORWARDS.clear()


if __name__ == "__main__":
    unittest.main()
