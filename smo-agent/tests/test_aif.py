# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
import tempfile
import unittest
from pathlib import Path

import yaml

from smo_agent import aif


class Aif(unittest.TestCase):
    def test_the_override_pulls_our_images_and_points_the_gateway_at_unms(self):
        o = yaml.safe_load(aif.override(8181))["services"]
        self.assertEqual({s: o[s]["image"] for s in aif.APP},
                         {s: f"docker.io/adityagairola23/aif-{s}:4200a26" for s in aif.APP})
        self.assertEqual(o["gateway"]["environment"]["DOWNSTREAM_URL"], "https://host.docker.internal:8181")
        self.assertIn("./unms-tool-tls/server.crt:/app/unms-tool-ca/server.crt:ro", o["gateway"]["volumes"])

    def test_no_step_waits_for_a_terminal_or_builds_an_image(self):
        for title, cmd in aif.steps():
            self.assertNotIn("--build ", cmd, title)
            if "bash scripts/" in cmd or "make " in cmd:
                self.assertIn("</dev/null", cmd, title)
        self.assertIn("ARGS=--yes", aif.steps()[-1][1])

    def test_the_agent_definitions_are_the_manifests_but_the_template(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "agents").mkdir()
            for n in ("_template.yaml", "sla-manager.yaml", "reporting.yaml", "README.md"):
                (Path(d) / "agents" / n).write_text("x")
            self.assertEqual(aif.definitions(d), ["reporting.yaml", "sla-manager.yaml"])
            self.assertEqual(aif.definitions(d + "/none"), [])


if __name__ == "__main__":
    unittest.main()


class Compose(unittest.TestCase):
    def test_compose_comes_first_and_does_nothing_when_it_is_there(self):
        import subprocess, tempfile, os
        self.assertEqual(aif.steps()[0][1], aif.COMPOSE)
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, "docker"), "w").write('#!/bin/sh\necho "Docker Compose version v2.40.3"\n')
            os.chmod(os.path.join(d, "docker"), 0o755)
            r = subprocess.run(["bash", "-c", aif.COMPOSE], env={"PATH": d + ":/usr/bin:/bin"}, capture_output=True, text=True)
            self.assertEqual((r.returncode, r.stdout.strip()), (0, "Docker Compose version v2.40.3"))
