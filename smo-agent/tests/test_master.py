# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""The TossiAN master learns where an SMO of this agent's is (smo_agent/master.py)."""
import io
import json
import types
import unittest

from smo_agent import master


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _cfg(url="http://127.0.0.1:30890", token="agent-token"):
    return types.SimpleNamespace(master_url=url, master_token=token)


class Announce(unittest.TestCase):
    def setUp(self):
        self.sent = []

        def opener(req, timeout=0):
            self.sent.append((req.full_url, dict(req.header_items()), json.loads(req.data)))
            return _Resp(b'{"ok": true}')
        self.opener = opener

    def test_this_server_is_the_tossian_host(self):
        self.assertEqual(master.announce(_cfg(), "host", True, opener=self.opener), "")
        url, hdr, body = self.sent[0]
        self.assertEqual(url, "http://127.0.0.1:30890/api/v1/agents/servers/deployed")
        self.assertEqual(hdr["Authorization"], "Bearer agent-token")
        self.assertEqual(body, {"server": "", "stack": "smo", "deployed": True, "self": True})

    def test_another_server_by_the_masters_name_and_a_removal(self):
        master.announce(_cfg(), "edge-1", False, opener=self.opener)
        self.assertEqual(self.sent[0][2], {"server": "edge-1", "stack": "smo", "deployed": False, "self": False})

    def test_the_context_goes_to_the_activity_feed(self):
        master.context(_cfg(), "edge-1", "smo-deployed", "the SMO is up", {"flavour": "recommended"}, opener=self.opener)
        url, _, body = self.sent[0]
        self.assertTrue(url.endswith("/api/v1/agents/activity"))
        self.assertEqual((body["kind"], body["agent"], body["server"], body["flavour"]),
                         ("smo-deployed", "smo-deploy-agent", "edge-1", "recommended"))

    def test_no_master_and_a_master_that_does_not_answer_are_said_never_raised(self):
        self.assertIn("no TossiAN master", master.announce(_cfg(url=""), "host", True, opener=self.opener))
        self.assertEqual(self.sent, [])

        def down(req, timeout=0):
            raise OSError("connection refused")
        self.assertIn("did not answer", master.announce(_cfg(), "host", True, opener=down))

    def test_a_refusal_is_its_reason(self):
        self.assertEqual(master.announce(_cfg(), "x", True, opener=lambda r, timeout=0: _Resp(
            b'{"ok": false, "error": "stack must be a stack id"}')), "stack must be a stack id")


if __name__ == "__main__":
    unittest.main()
