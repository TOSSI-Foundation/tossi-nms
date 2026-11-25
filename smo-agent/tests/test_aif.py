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
