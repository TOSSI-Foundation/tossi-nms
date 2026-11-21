# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""
master.py — the TossiAN master learns where an SMO of this agent's is, the way the core's deploy agent tells it about a
core (TossiAN deploy_agent/report.py):

  announce(server, on)   POST /api/v1/agents/servers/deployed {server, stack "smo", deployed}: the master then watches
                         that server (its Infra agent, the SMO domain) or stops watching it. "host" is the TossiAN host.
  context(...)           POST /api/v1/agents/activity: what was deployed, where and how it ended — the context the agents
                         diagnose with ("the SMO was installed on edge-1 40 min ago, recommended choice, healthy").

Said again by the watch loop every ANNOUNCE_S, so a master that was down or restarted during a deploy still learns it.
Best effort: a master that does not answer never stops or fails a deploy (the reason is returned, to be logged).
"""
from __future__ import annotations

import json
import urllib.request

STACK = "smo"
AGENT = "smo-deploy-agent"
ANNOUNCE_S = 300


def _post(cfg, path: str, body: dict, opener) -> str:
    if not cfg.master_url:
        return "no TossiAN master is set (TOSSI_SMO_MASTER_URL)"
    req = urllib.request.Request(f"{cfg.master_url}{path}", json.dumps(body).encode(),
                                 {"Content-Type": "application/json", "Authorization": f"Bearer {cfg.master_token}"})
    try:
        with opener(req, timeout=5) as r:
            out = json.loads(r.read() or b"{}")
    except Exception as e:  # noqa: BLE001 - the master being down never stops the SMO
        return f"the TossiAN master did not answer ({type(e).__name__})"
    return "" if out.get("ok", True) else str(out.get("error") or "refused")


def announce(cfg, server: str, on: bool, opener=urllib.request.urlopen) -> str:
    """The SMO is on (or gone from) `server` ("host"/"" = the TossiAN host). -> "" when the master took it, else why not."""
    here = server in ("", "host")
    return _post(cfg, "/api/v1/agents/servers/deployed",
                 {"server": "" if here else server, "stack": STACK, "deployed": bool(on), "self": here}, opener)


def context(cfg, server: str, kind: str, detail: str, extra: dict, opener=urllib.request.urlopen) -> str:
    """One line in the master's activity feed: kind 'smo-deployed' / 'smo-removed' / 'smo-deploy-failed'."""
    return _post(cfg, "/api/v1/agents/activity",
                 {"kind": kind, "agent": AGENT, "detail": detail, "server": server or "host", **extra}, opener)
