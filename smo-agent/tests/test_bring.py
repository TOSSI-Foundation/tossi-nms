# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""The SMO's images over the LAN from a server that has the very same image (smo_agent/bring.py), and the deploy step that uses it."""
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path

from smo_agent import bring
from smo_agent.runner import RemoteRunner, Runner
from tests.fakes import World
from tests.test_agent import deployer, finish

A = "sha256:" + "a" * 64
B = "sha256:" + "b" * 64


def crictl_json(**tags) -> str:
    return json.dumps({"images": [{"id": iid, "repoTags": [f"docker.io/{t}"]} for t, iid in tags.items()]})


class Parse(unittest.TestCase):
    def test_ids_takes_our_references_and_drops_the_rest(self):
        out = json.dumps({"images": [{"id": A, "repoTags": ["docker.io/hub/sdnc-image:2.6.1", "registry.k8s.io/pause:3.10"]},
                                     {"id": "not-an-id", "repoTags": ["docker.io/hub/x:1"]}, {"id": B, "repoTags": None}]})
        self.assertEqual(bring.ids(out), {"hub/sdnc-image:2.6.1": A})                 # registry.k8s.io/pause is not <hub>/<name>:<tag>
        self.assertEqual(bring.ids("not json"), {})
        self.assertEqual(bring.ids(""), {})

    def test_parse_ids_keeps_only_real_ids(self):
        out = f"hub/a:1 {A}\nhub/b:2 -\nhub/c:3 null\ngarbage\nhub/d:4 {B} extra\n"
        self.assertEqual(bring.parse_ids(out), {"hub/a:1": A})

    def test_a_server_is_used_only_for_the_very_same_image(self):
        hub = {"hub/a:1": A, "hub/b:2": B, "hub/c:3": A}
        peers = [("four", {"hub/a:1": A, "hub/b:2": A}), ("five", {"hub/b:2": B})]
        copies, pulls = bring.plan(["hub/a:1", "hub/b:2", "hub/c:3", "hub/d:4"], hub, peers)
        self.assertEqual(copies, [("hub/a:1", "four"), ("hub/b:2", "five")])     # b on four is another image: five's is the hub's
        self.assertEqual(pulls, ["hub/c:3", "hub/d:4"])                           # nobody has c; d: the hub's ID is not known

    def test_no_reference_that_is_not_one_reaches_a_command(self):
        with self.assertRaises(ValueError):
            bring.export_cmd("hub/x:1; rm -rf /")
        script = bring.hub_ids_script(["hub/ok:1", "hub/x:1;reboot", "$(id)/y:2"])
        self.assertIn("hub/ok/manifests/1", script.replace(":pull", "").replace("/v2/", "/"))
        self.assertNotIn("reboot", script)
        self.assertNotIn("$(id)", script)
        self.assertEqual(bring.export_cmd("hub/sdnc-image:2.6.1"), "ctr -n k8s.io images export --platform linux/amd64 - docker.io/hub/sdnc-image:2.6.1")


class Copy(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def test_the_archive_goes_from_one_command_into_the_other(self):
        out = self.tmp / "got"
        self.assertEqual(bring.copy(["bash", "-c", "printf 'image-bytes'"], ["bash", "-c", f"cat > {out}"]), "")
        self.assertEqual(out.read_text(), "image-bytes")

    def test_a_failing_export_or_import_says_which_and_why(self):
        self.assertIn("the export failed: no such image", bring.copy(["bash", "-c", "echo 'no such image' >&2; exit 1"], ["bash", "-c", "cat >/dev/null"]))
        self.assertIn("the import failed: disk full", bring.copy(["bash", "-c", "printf x"], ["bash", "-c", "cat >/dev/null; echo 'disk full'; exit 2"]))

    def test_a_copy_that_hangs_is_stopped(self):
        self.assertIn("timed out", bring.copy(["bash", "-c", "sleep 30"], ["bash", "-c", "cat >/dev/null"], timeout=1))

    def test_the_command_lines_of_the_runners(self):
        self.assertEqual(Runner().pipe_argv("ctr version"), ["bash", "-c", "ctr version"])
        argv = RemoteRunner({"target": "ops@10.1.2.3", "port": 22, "key": "/k", "known_hosts": "/kh"}).pipe_argv("ctr version")
        self.assertEqual(argv[0], "ssh")
        self.assertIn("ops@10.1.2.3", argv)
        self.assertTrue(argv[-1].startswith("sudo -n bash -c "))                 # not root: through passwordless sudo
        self.assertIn("ctr version", argv[-1])
        self.assertNotIn("mktemp", argv[-1])                                       # the stream is stdin, not a script on stdin


class Step(unittest.TestCase):
    def world(self, listing: str):
        w = World("ok")
        os.environ.update(w.env)
        c = w.bin / "crictl"
        c.write_text(f"#!/bin/bash\ncat <<'EOF'\n{listing}\nEOF\n")
        c.chmod(c.stat().st_mode | stat.S_IEXEC)
        return w, deployer(w)

    def test_every_image_here_already_brings_nothing(self):
        from smo_agent import components, images
        need = [r["target"] for r in images.required(components.selection({}), "adityagairola23")]
        w, d = self.world(crictl_json(**{r: A for r in need}))
        job = finish(d, d.deploy({}))
        log = job.log_path.read_text()
        self.assertEqual(job.state, "ok", log[-600:])
        self.assertIn(f"{len(need)} of the {len(need)} images are here already", log)
        self.assertLess(log.index("== Bring the images"), log.index("== Install the prerequisites"))

    def test_no_server_has_them_and_the_deploy_goes_on_with_docker_hub(self):
        w, d = self.world(crictl_json())
        job = finish(d, d.deploy({}))
        log = job.log_path.read_text()
        self.assertEqual(job.state, "ok", log[-600:])
        self.assertIn("no server the agents reach has them", log)

    def test_without_crictl_every_image_is_pulled_as_before(self):
        w, d = self.world("")
        (w.bin / "crictl").write_text("#!/bin/bash\nexit 127\n")
        job = finish(d, d.deploy({}))
        self.assertEqual(job.state, "ok")
        self.assertIn("crictl does not answer", job.log_path.read_text())


if __name__ == "__main__":
    unittest.main()
