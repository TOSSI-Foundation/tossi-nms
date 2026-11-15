"""The TossiAN master's change lock (opt-in).

When this service runs beside a TossiAN (TOSSI_MASTER_LEASE_URL set, with its agent token TOSSI_MASTER_LEASE_TOKEN),
every change the gateway makes first takes the master's repair lease on its object, and gives it back after: these
agents and TossiAN's own agents (the CU and DU agents) then never change the same thing at once, and a change waits
while the master knows a cause upstream of it is being repaired.

With TOSSI_MASTER_LEASE_URL not set nothing here runs and the gateway decides alone, exactly as before.
"""

from __future__ import annotations

import json
import os
import urllib.request

URL = os.environ.get("TOSSI_MASTER_LEASE_URL", "")
TOKEN = os.environ.get("TOSSI_MASTER_LEASE_TOKEN", "")
TIMEOUT_S = 5


def holder(pid: str) -> str:
    """The name the master knows this caller by: "agent:slice" -> "ran-slice"."""
    return "ran-" + pid.split(":", 1)[-1]


def _post(body: dict) -> dict | None:
    req = urllib.request.Request(URL, json.dumps(body).encode(),
                                 {"Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            return json.loads(r.read() or b"{}")
    except Exception:  # noqa: BLE001 - "did not answer" below, never a guess
        return None


def acquire(pid: str, obj: str, tool: str) -> dict | None:
    """None when not connected (nothing to take). Otherwise the master's answer: {"granted": True} or
    {"granted": False, "reason": ...}; a master that does not answer gives {"granted": False, "unreachable": True}."""
    if not URL:
        return None
    r = _post({"op": "acquire", "holder": holder(pid), "root": f"ran:{obj}", "addresses": [obj], "fault": tool})
    if r is None:
        return {"granted": False, "unreachable": True, "reason": "the TossiAN master did not answer"}
    return r


def release(pid: str, obj: str, changed: bool) -> None:
    if URL:
        _post({"op": "release", "holder": holder(pid), "root": f"ran:{obj}", "changed": changed})


def master_base() -> str:
    """The TossiAN master's address (from the lease URL), or '' when this service runs alone."""
    return URL.rsplit("/api/v1/agents/", 1)[0] if "/api/v1/agents/" in URL else ""
