# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""The xApp deploy agent (python -m ric_agent xapps): any xApp onboarded from its descriptor is kept, listed beside the
catalog, installable and forgettable; a bad descriptor is refused in words; its API asks before removing."""
import copy
import unittest

from ric_agent import xapp_api
from tests.fakes import World
from tests.test_agent import deployer
from tests.test_xapp_onboard import DESC


class Onboard(unittest.TestCase):
    def setUp(self):
        self.w = World()
        self.d = deployer(self.w)

    def test_a_good_descriptor_is_kept_and_listed_beside_the_catalog(self):
        out = self.d.xapp_onboard(DESC, None, [{"policy_type_id": 20100, "name": "handover", "description": "", "create_schema": {}}])
        self.assertEqual(out, {"ok": True, "name": "kpimon", "version": "1.2.0"})
        kept = self.d.onboarded()
        self.assertEqual([x["name"] for x in kept], ["kpimon"])
        self.assertEqual(kept[0]["image"], "docker.io/adityagairola23/kpimon:1.2.0")
        names = [x["name"] for x in self.d._all_xapps()]
        self.assertIn("handover-xapp", names)
        self.assertIn("kpimon", names)

    def test_a_bad_descriptor_is_refused_with_its_reasons_and_nothing_is_kept(self):
        bad = copy.deepcopy(DESC)
        bad["containers"][0]["image"].update(registry="ghcr.io", name="someone/kpimon")
        out = self.d.xapp_onboard(bad)
        self.assertFalse(out["ok"])
        self.assertIn("must come from docker.io/adityagairola23", out["why"])
        self.assertEqual(self.d.onboarded(), [])

    def test_bad_a1_types_are_refused(self):
        out = self.d.xapp_onboard(DESC, None, [{"name": "no id"}])
        self.assertFalse(out["ok"])
        self.assertIn("a1_types", out["why"])

    def test_a_catalog_name_cannot_be_taken(self):
        cat = copy.deepcopy(DESC)
        cat["xapp_name"] = "handover-xapp"
        for c in cat["containers"]:
            c["name"] = "handover-xapp"
        for p in cat["messaging"]["ports"]:
            p["container"] = "handover-xapp"
        out = self.d.xapp_onboard(cat)
        self.assertFalse(out["ok"])
        self.assertIn("catalog", out["why"])

    def test_an_unknown_name_says_how_to_add_it(self):
        with self.assertRaises(ValueError) as e:
            self.d._xapp("nothing-here")
        self.assertIn("onboard it first", str(e.exception))

    def test_forgetting_an_onboarded_descriptor(self):
        self.d.xapp_onboard(DESC)
        self.assertFalse(self.d.xapp_forget("handover-xapp")["ok"])        # the catalog's never
        self.assertTrue(self.d.xapp_forget("kpimon")["ok"])
        self.assertEqual(self.d.onboarded(), [])


class Api(unittest.TestCase):
    def setUp(self):
        self.w = World()
        self.d = deployer(self.w)

    def test_onboard_then_list(self):
        code, out = xapp_api.route(self.d, "POST", "/api/xapp/onboard", {}, {"descriptor": DESC})
        self.assertEqual((code, out["ok"]), (200, True))
        code, out = xapp_api.route(self.d, "GET", "/api/xapp/status", {}, {})
        self.assertEqual((code, out["agent"]), (200, "xapp-deploy"))

    def test_remove_and_forget_ask_first(self):
        xapp_api.route(self.d, "POST", "/api/xapp/onboard", {}, {"descriptor": DESC})
        code, out = xapp_api.route(self.d, "POST", "/api/xapp/xapps/kpimon/remove", {}, {})
        self.assertIn("would_remove", out)
        code, out = xapp_api.route(self.d, "POST", "/api/xapp/xapps/kpimon/forget", {}, {})
        self.assertIn("would_remove", out)
        self.assertEqual(len(self.d.onboarded()), 1)                       # nothing went without the confirm

    def test_an_unknown_path_is_a_404(self):
        self.assertEqual(xapp_api.route(self.d, "GET", "/api/xapp/nothing", {}, {})[0], 404)
        self.assertEqual(xapp_api.route(self.d, "GET", "/api/ric/status", {}, {})[0], 404)


if __name__ == "__main__":
    unittest.main()
