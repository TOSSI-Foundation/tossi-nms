# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import hmac
import json
import os
import subprocess
import sys
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERBS = ("start", "stop", "restart")
PROPS = "Id,ActiveState,UnitFileState,ActiveEnterTimestamp"


def run(args, timeout=90):
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


def epoch(stamp):
    try:
        return int(datetime.strptime(stamp.rsplit(" ", 1)[0], "%a %Y-%m-%d %H:%M:%S").timestamp())
    except ValueError:
        return None


def parse(out):
    found = {}
    for block in out.split("\n\n"):
        v = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        if "Id" in v:
            found[v["Id"].removesuffix(".service")] = v
    return found


def status(units, runner):
    _, out, _ = runner(["systemctl", "show", *[u + ".service" for u in units], "-p", PROPS])
    found = parse(out)
    rows = []
    for u in units:
        v = found.get(u, {})
        rows.append({
            "name": u,
            "active": v.get("ActiveState", "unknown"),
            "enabled": v.get("UnitFileState", "") or "unknown",
            "since": epoch(v.get("ActiveEnterTimestamp", "")),
        })
    return rows


def make_handler(token, units, runner=run):
    class Handler(BaseHTTPRequestHandler):
        def reply(self, code, body):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def signed(self):
            given = self.headers.get("Authorization", "")
            return hmac.compare_digest(given.encode(), ("Bearer " + token).encode())

        def handle_any(self, method):
            if not self.signed():
                return self.reply(401, {"error": "not signed"})
            parts = self.path.split("?")[0].strip("/").split("/")
            if method == "GET" and parts == ["api", "services"]:
                return self.reply(200, {"services": status(units, runner)})
            if method == "POST" and len(parts) == 4 and parts[:2] == ["api", "services"] and parts[2] in units and parts[3] in VERBS:
                return self.act(parts[2], parts[3])
            self.reply(404, {"error": "not found"})

        def act(self, name, verb):
            try:
                rc, _, err = runner(["systemctl", verb, name + ".service"], 90)
            except subprocess.TimeoutExpired:
                rc, err = 1, "timed out"
            sys.stderr.write(f"{verb} {name}: {'ok' if rc == 0 else 'failed'}\n")
            if rc != 0:
                return self.reply(500, {"ok": False, "error": "\n".join(err.strip().splitlines()[-3:])})
            row = status([name], runner)[0]
            self.reply(200, {"ok": True, "service": row})

        def do_GET(self):
            self.handle_any("GET")

        def do_POST(self):
            self.handle_any("POST")

        def method_not_allowed(self):
            self.reply(405, {"error": "method not allowed"})

        do_PUT = do_DELETE = do_PATCH = method_not_allowed

        def log_message(self, *args):
            pass

    return Handler


def main():
    token = os.environ.get("TOSSI_AGENT_CONTROL_TOKEN", "")
    if not token:
        sys.exit("TOSSI_AGENT_CONTROL_TOKEN is required")
    host, port = os.environ.get("TOSSI_AGENT_CONTROL_ADDR", "127.0.0.1:8096").rsplit(":", 1)
    units = os.environ.get("TOSSI_AGENT_CONTROL_UNITS", "tossi-smo-deploy,tossi-ric-deploy,tossi-o1-agent,tossi-smo-ops").split(",")
    ThreadingHTTPServer((host, int(port)), make_handler(token, [u.strip() for u in units if u.strip()])).serve_forever()


if __name__ == "__main__":
    main()
