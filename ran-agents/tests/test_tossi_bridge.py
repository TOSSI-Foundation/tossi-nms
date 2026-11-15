"""Beside a TossiAN master (opt-in, TOSSI_MASTER_LEASE_URL set): with no connection of their own chosen, the agents use
the model chosen on the TOSSI NMS AI model page through the master (its key never comes here), and every agent may read
what TOSSI knows (search_tossi_knowledge). Alone, nothing changes: no model is invented, no tool is added. Each mode
runs in a fresh process: the settings are read once, at start."""

import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBE = r"""
import asyncio, json, os, sys, tempfile
os.environ.setdefault("TOSSI_RAN_VAR", tempfile.mkdtemp())
from app.agents import llm, layers
from app.agents.tools import TOOLS
cfg = llm.load_cfg("pdcp")
out = {"name": cfg["name"], "provider": cfg["provider"], "base_url": cfg.get("base_url", ""), "key": cfg.get("api_key", ""),
       "tool": "search_tossi_knowledge" in TOOLS,
       "pdcp_tools": next(s.tools for s in layers.SPECS if s.name == "pdcp"),
       "sup_tools": next(s.tools for s in layers.SPECS if s.name == "supervisor")}
if out["tool"]:
    out["answer"] = asyncio.run(TOOLS["search_tossi_knowledge"].handler({"question": "PDCP DL latency high"}))
print(json.dumps(out))
"""


def probe(env: dict) -> dict:
    e = {k: v for k, v in os.environ.items() if not k.startswith("TOSSI_MASTER_")}
    e.update(env)
    r = subprocess.run([sys.executable, "-c", PROBE], cwd=HERE, env=e, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout.strip().splitlines()[-1])


class Master:
    def __init__(self):
        self.calls = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.calls.append((self.path, self.headers.get("Authorization"), body))
                out = json.dumps({"question": body.get("q"), "past_incidents": [{"resolution": "x"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"


class TossiBridge(unittest.TestCase):
    def test_alone_nothing_changes(self):
        out = probe({})
        self.assertEqual((out["name"], out["provider"]), ("", ""))          # no model is invented
        self.assertFalse(out["tool"])
        self.assertNotIn("search_tossi_knowledge", out["pdcp_tools"] + out["sup_tools"])

    def test_beside_a_master_the_ai_model_page_model_and_tossi_knowledge(self):
        m = Master()
        try:
            out = probe({"TOSSI_MASTER_LEASE_URL": m.url + "/api/v1/agents/lease", "TOSSI_MASTER_LEASE_TOKEN": "agent-tok"})
            self.assertEqual(out["name"], "TOSSI (AI model page)")
            self.assertEqual(out["base_url"], m.url + "/api/v1/agents/llm/v1")
            self.assertEqual(out["key"], "agent-tok")                          # the master's token, never a model key
            self.assertTrue(out["tool"])
            self.assertIn("search_tossi_knowledge", out["pdcp_tools"])
            self.assertIn("search_tossi_knowledge", out["sup_tools"])
            self.assertEqual(out["answer"]["past_incidents"][0]["resolution"], "x")
            path, auth, body = m.calls[-1]
            self.assertEqual((path, auth, body["q"]), ("/api/v1/agents/knowledge/search", "Bearer agent-tok", "PDCP DL latency high"))
        finally:
            m.srv.shutdown()


if __name__ == "__main__":
    unittest.main()
