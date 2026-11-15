"""The TossiAN master's change lock (app/agents/master_lease.py, opt-in): not connected, nothing changes; connected,
every change takes the lock on its object and gives it back; a refusal holds the change back; a silent master stops
the agents' changes but never a person's."""

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from app.agents import master_lease
from app.agents.gateway import G_ACT

from tests.test_agents import Base


class FakeMaster:
    """The master's /api/v1/agents/lease stand-in: records each call, answers with `answer(body)`."""

    def __init__(self, answer):
        self.calls, self.answer = [], answer
        outer = self

        class H(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.calls.append((self.headers.get("Authorization"), body))
                out = json.dumps(outer.answer(body)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = "http://127.0.0.1:%d/api/v1/agents/lease" % self.srv.server_address[1]

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()


def granted(body):
    return {"granted": True} if body["op"] == "acquire" else {"granted": False, "released": True}


class TestMasterLease(Base):
    def connect(self, url, token="agent-tok"):
        for name, value in (("URL", url), ("TOKEN", token)):
            p = mock.patch.object(master_lease, name, value)
            p.start()
            self.addCleanup(p.stop)

    def master(self, answer):
        m = FakeMaster(answer)
        self.addCleanup(m.stop)
        self.connect(m.url)
        return m

    async def test_not_connected_the_gateway_decides_alone_as_before(self):
        self.connect("")
        self.assertIsNone(master_lease.acquire("agent:slice", "slice:x", "set_slice_ratio"))
        self.gw.ensure_agent("slice", G_ACT)
        r = await self.gw.call("agent:slice", "set_slice_ratio", self.slice_args(**self.meta()))
        self.assertEqual(r["status"], "ok")
        self.assertEqual(len(self.fake.cmds), 1)

    async def test_a_change_takes_the_lock_on_its_object_and_gives_it_back(self):
        m = self.master(granted)
        self.gw.ensure_agent("slice", G_ACT)
        r = await self.gw.call("agent:slice", "set_slice_ratio", self.slice_args(**self.meta()))
        self.assertEqual(r["status"], "ok")
        self.assertEqual(len(self.fake.cmds), 1)
        (auth, take), (_, give) = m.calls
        self.assertEqual(auth, "Bearer agent-tok")
        self.assertEqual((take["op"], take["holder"], take["fault"]), ("acquire", "ran-slice", "set_slice_ratio"))
        self.assertTrue(take["root"].startswith("ran:slice:" + self.ep))
        self.assertEqual((give["op"], give["root"], give["changed"]), ("release", take["root"], True))

    async def test_a_refused_lock_holds_the_change_back(self):
        m = self.master(lambda b: {"granted": False, "reason": "a repair touching du-1 is in flight (du-agent on x)"})
        self.gw.ensure_agent("slice", G_ACT)
        r = await self.gw.call("agent:slice", "set_slice_ratio", self.slice_args(**self.meta()))
        self.assertEqual(r["status"], "denied")
        self.assertIn("du-agent", r["reason"])
        self.assertEqual(self.fake.cmds, [])
        self.assertEqual([b["op"] for _, b in m.calls], ["acquire"])          # nothing taken, nothing to give back
        self.assertTrue(self.gw.ledger.verify())

    async def test_a_silent_master_stops_the_agents_changes_but_not_a_persons(self):
        dead = FakeMaster(granted)
        url = dead.url
        dead.stop()                                                           # nothing listens there any more
        self.connect(url)
        self.gw.ensure_agent("slice", G_ACT)
        r = await self.gw.call("agent:slice", "set_slice_ratio", self.slice_args(**self.meta()))
        self.assertEqual(r["status"], "denied")
        self.assertIn("did not answer", r["reason"])
        self.assertEqual(self.fake.cmds, [])
        r = await self.gw.call("operator", "set_slice_ratio", self.slice_args())
        self.assertEqual(r["status"], "ok")
        self.assertEqual(len(self.fake.cmds), 1)

    async def test_a_change_that_fails_gives_the_lock_back_as_unchanged(self):
        m = self.master(granted)
        r = await self.gw.call("operator", "set_slice_ratio", {**self.slice_args(), "endpoint": "10.0.0.9:1"})
        self.assertEqual(r["status"], "error")
        self.assertEqual([(b["op"], b.get("changed")) for _, b in m.calls], [("acquire", None), ("release", False)])


if __name__ == "__main__":
    unittest.main()
