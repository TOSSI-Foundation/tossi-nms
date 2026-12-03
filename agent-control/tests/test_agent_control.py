# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent_control

SHOW = """Id=tossi-smo-deploy.service
ActiveState=active
UnitFileState=enabled
ActiveEnterTimestamp=Thu 2026-11-26 10:00:00 UTC

Id=tossi-o1-agent.service
ActiveState=inactive
ActiveEnterTimestamp=
"""


class Server:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail
        handler = agent_control.make_handler("tok", ["tossi-smo-deploy", "tossi-o1-agent"], self.runner)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def runner(self, args, timeout=90):
        self.calls.append(args)
        if args[1] == "show":
            return 0, SHOW, ""
        return (1, "", "a\nb\nc\nd\nJob failed") if self.fail else (0, "", "")

    def call(self, method, path, token="tok"):
        req = urllib.request.Request(f"http://127.0.0.1:{self.httpd.server_port}{path}", method=method, data=b"" if method == "POST" else None)
        if token:
            req.add_header("Authorization", "Bearer " + token)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            return e.code, json.load(e)


class AgentControlTest(unittest.TestCase):
    def setUp(self):
        self.s = Server()
        self.addCleanup(self.s.httpd.shutdown)

    def test_token_required(self):
        for token in (None, "wrong"):
            self.assertEqual(self.s.call("GET", "/api/services", token), (401, {"error": "not signed"}))
        self.assertEqual(self.s.call("POST", "/api/services/tossi-o1-agent/stop", "")[0], 401)
        self.assertEqual(self.s.calls, [])

    def test_status_parsing(self):
        code, body = self.s.call("GET", "/api/services")
        self.assertEqual(code, 200)
        a, b = body["services"]
        self.assertEqual((a["name"], a["active"], a["enabled"]), ("tossi-smo-deploy", "active", "enabled"))
        self.assertIsInstance(a["since"], int)
        self.assertEqual(b, {"name": "tossi-o1-agent", "active": "inactive", "enabled": "unknown", "since": None})

    def test_allowlist(self):
        for method, path in [("POST", "/api/services/sshd/stop"), ("POST", "/api/services/tossi-o1-agent/disable"),
                             ("POST", "/api/services/tossi-o1-agent"), ("GET", "/api/other")]:
            self.assertEqual(self.s.call(method, path), (404, {"error": "not found"}))
        self.assertEqual(self.s.call("DELETE", "/api/services")[0], 405)
        self.assertEqual(self.s.calls, [])

    def test_action_success(self):
        code, body = self.s.call("POST", "/api/services/tossi-smo-deploy/restart")
        self.assertEqual((code, body["ok"], body["service"]["name"]), (200, True, "tossi-smo-deploy"))
        self.assertEqual(self.s.calls[0], ["systemctl", "restart", "tossi-smo-deploy.service"])

    def test_action_failure(self):
        s = Server(fail=True)
        self.addCleanup(s.httpd.shutdown)
        code, body = s.call("POST", "/api/services/tossi-smo-deploy/start")
        self.assertEqual((code, body), (500, {"ok": False, "error": "c\nd\nJob failed"}))


if __name__ == "__main__":
    unittest.main()
