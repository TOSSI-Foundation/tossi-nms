# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
import unittest

from ric_agent import xapps


class Xapps(unittest.TestCase):
    def test_the_handover_chart_is_complete_and_pulls_from_docker_hub_only(self):
        files = dict(xapps.chart_files("handover-xapp"))
        self.assertTrue({"Chart.yaml", "values.yaml", "templates/deployment.yaml", "config/config-file.json"} <= set(files))
        self.assertNotIn("127.0.0.1:5000", "".join(files.values()))
        self.assertIn("registry: docker.io/adityagairola23", files["values.yaml"])

    def test_the_image_goes_into_the_first_container(self):
        self.assertEqual(xapps.image_set("docker.io/adityagairola23/handover-xapp:1.0.1"),
                         ["containers[0].image.registry=docker.io/adityagairola23", "containers[0].image.name=handover-xapp",
                          "containers[0].image.tag=1.0.1"])

    def test_only_a_policy_type_the_ric_lacks_is_created(self):
        x = xapps.BY_NAME["handover-xapp"]
        self.assertEqual([t["policy_type_id"] for t in xapps.missing_types("[]", x)], [20100])
        self.assertEqual(xapps.missing_types("[20000, 20100]", x), [])
        self.assertEqual(len(xapps.missing_types("not json", x)), 1)

    def test_an_installed_xapp_shows_its_release_and_ready_pods(self):
        x = xapps.BY_NAME["handover-xapp"]
        pods = [{"metadata": {"labels": {"release": "handover-xapp"}}, "status": {"containerStatuses": [{"ready": True}]}},
                {"metadata": {"labels": {"release": "other"}}, "status": {"containerStatuses": [{"ready": False}]}}]
        v = xapps.view(x, [{"name": "handover-xapp", "status": "deployed", "chart": "handover-xapp-1.0.0"}], pods)
        self.assertEqual((v["installed"], v["release_status"], v["pods"], v["ready"], v["a1_types"]), (True, "deployed", 1, 1, [20100]))
        self.assertFalse(xapps.view(x, [], [])["installed"])


if __name__ == "__main__":
    unittest.main()
