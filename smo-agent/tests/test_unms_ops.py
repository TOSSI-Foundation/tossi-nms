# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
import filecmp
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from smo_agent import unms_ops


def local_sh(cmd, timeout=60):
    p = subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout + p.stderr


class UnmsOps(unittest.TestCase):
    def test_a_folder_arrives_whole_in_pieces(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            src = Path(a) / "src"
            (src / "agents").mkdir(parents=True)
            (src / "agents" / "sla-manager.yaml").write_text("name: sla\n")
            (src / "big.bin").write_bytes(os.urandom(700 * 1024))      # > 2 pieces of base64
            (src / ".git").mkdir()
            (src / ".git" / "HEAD").write_text("ref")
            unms_ops.put_tree(local_sh, src, f"{b}/dst")
            self.assertTrue(filecmp.cmp(src / "big.bin", f"{b}/dst/big.bin", shallow=False))
            self.assertEqual(Path(f"{b}/dst/agents/sla-manager.yaml").read_text(), "name: sla\n")
            self.assertFalse(Path(f"{b}/dst/.git").exists())
            self.assertFalse(Path(f"{b}/dst.b64").exists())

    def test_the_node_with_the_servers_address_is_picked(self):
        nodes = {"items": [{"metadata": {"name": "a"}, "status": {"conditions": [{"type": "Ready", "status": "True"}], "addresses": [{"type": "InternalIP", "address": "192.0.2.1"}]}},
                           {"metadata": {"name": "b"}, "status": {"conditions": [{"type": "Ready", "status": "True"}], "addresses": [{"type": "InternalIP", "address": "192.0.2.2"}]}}]}
        sh = lambda cmd, t=60: (0, json.dumps(nodes))  # noqa: E731
        self.assertEqual(unms_ops.node_of(sh, "192.0.2.2"), ("b", "192.0.2.2"))
        self.assertEqual(unms_ops.node_of(sh, ""), ("a", "192.0.2.1"))

    def test_look_reads_the_deployment_and_says_when_nothing_runs(self):
        dep = {"spec": {"replicas": 1, "template": {"spec": {"containers": [{"image": "docker.io/adityagairola23/unms:3349254", "env": [{"name": "AIF_ENABLED", "value": "true"}]}]}}},
               "status": {"readyReplicas": 1}}
        sh = lambda cmd, t=60: (0, json.dumps(dep)) if "get deploy" in cmd else (0, "7\n")  # noqa: E731
        got = unms_ops.look(sh, "192.0.2.2")
        self.assertEqual((got["installed"], got["ready"], got["aif"], got["aif_containers"], got["url"]), (True, True, True, 7, "http://192.0.2.2:3000"))
        none = unms_ops.look(lambda cmd, t=60: (1, ""), "192.0.2.2")
        self.assertEqual((none["installed"], none["url"]), (False, ""))


if __name__ == "__main__":
    unittest.main()


class Owner(unittest.TestCase):
    def test_aif_needs_a_real_owner_email_before_anything_is_done(self):
        logs = []
        job = type("J", (), {"log": lambda self, t: logs.append(t), "step": lambda self, t: logs.append(t)})()
        ran = []
        ok = unms_ops.install(job, lambda *a, **k: ran.append(a) or (0, ""), lambda c, t=60: ran.append(c) or (0, ""),
                              "192.0.2.2", "a-good-password", True, "/nowhere", owner="x'; reboot")
        self.assertFalse(ok)
        self.assertEqual(ran, [])
        self.assertIn("owner", logs[-1])
        self.assertTrue(unms_ops.OWNER.fullmatch("ops.team@example.org"))
        self.assertTrue(unms_ops.OWNER.fullmatch(unms_ops.DEFAULT_OWNER))     # what an empty owner becomes
