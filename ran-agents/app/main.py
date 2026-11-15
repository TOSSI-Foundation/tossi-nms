"""TOSSI RAN layer agents: REST API for the NMS, and the MCP server, over the deployed gNB/CU/DU pods."""

import asyncio
import hmac
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from starlette.routing import Route

from . import ran
from .agents import gateway as gw_mod
from .agents import llm
from .agents import mcp_server
from .agents.core import Runtime
from .agents.layers import SPECS

TOKEN = os.environ.get("TOSSI_AGENTS_TOKEN", "")
runtime = Runtime(gw_mod.gateway, SPECS)


@asynccontextmanager
async def lifespan(_):
    tasks = [asyncio.create_task(ran.monitor()), asyncio.create_task(runtime.loop())]
    async with mcp_server.manager.run():
        yield
    for t in tasks:
        t.cancel()


app = FastAPI(title="TOSSI RAN layer agents", lifespan=lifespan)
# MCP clients authenticate with their own principal token (see agents/mcp_server.py), not the NMS token.
app.router.routes.append(Route("/mcp", endpoint=mcp_server.mcp_app))


@app.middleware("http")
async def auth(request: Request, call_next):
    path = request.url.path
    if TOKEN and path.startswith("/api/") and path != "/api/health":
        if not hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {TOKEN}"):
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


@app.get("/api/health")
def health():
    return {"ok": True, "auth": bool(TOKEN)}


@app.get("/api/state")
def state():
    return {
        "ts": time.time(),
        "procs": [p.view() for p in ran.procs.items.values()],
        "links": [{"endpoint": ep, "up": up} for ep, up in ran.links.up.items()],
        "cells": ran.cells.snapshot(),
        "alarms": list(ran.alarms.active.values()),
    }


class CmdReq(BaseModel):
    endpoint: str
    cmd: str
    args: dict = {}


@app.post("/api/cmd")
async def cmd(req: CmdReq):
    """Operator console command; recorded in the agent ledger like every other change."""
    res = await gw_mod.gateway.call("operator", "raw_command", {"endpoint": req.endpoint, "cmd": req.cmd, "args": req.args})
    if res["status"] == "ok":
        return res["result"]
    raise HTTPException(403 if res["status"] == "denied" else 502, res.get("error") or res.get("reason"))


# ---- agents ----

@app.get("/api/agents")
def agents_state():
    gw = gw_mod.gateway
    return {**runtime.view(), "principals": [{**{k: v for k, v in p.items() if k != "token_sha256"},
                                              "data_class": gw_mod.max_class(p)} for p in gw.principals.values()]}


class AgentCfg(BaseModel):
    grant: int


@app.post("/api/agents-authority")
def agents_authority(req: AgentCfg):
    if req.grant not in gw_mod.GRANTS:
        raise HTTPException(400, "grant must be 0, 1 or 2")
    if gw_mod.gateway.killed and req.grant > 0:
        raise HTTPException(409, "kill switch engaged")
    runtime.set_authority(req.grant)
    return {"ok": True}


class Goal(BaseModel):
    goal: str


@app.post("/api/agents-ask")
def agents_ask(req: Goal):
    if not req.goal.strip():
        raise HTTPException(400, "ask something")
    if gw_mod.gateway.killed:
        raise HTTPException(409, "kill switch engaged: release it first")
    return runtime.ask(req.goal)


class Decision(BaseModel):
    approve: bool


@app.post("/api/agents/pending/{pid}")
async def agent_decide(pid: str, req: Decision):
    return await gw_mod.gateway.decide(pid, req.approve, "operator")


class Kill(BaseModel):
    on: bool


@app.post("/api/agents-kill")
async def agents_kill(req: Kill):
    gw_mod.gateway.kill(req.on)
    reset = {}
    if req.on:
        # Put every in-DU agent policy back to the conventional link adaptation.
        for ep, up in list(ran.links.up.items()):
            if up:
                reset[ep] = (await gw_mod.gateway.call("system", "reset_la_policies", {"endpoint": ep}))["status"]
    return {"killed": gw_mod.gateway.killed, "t1_reset": reset}


# ---- LLM connections (API keys go in, never out) ----

class Connection(BaseModel):
    provider: str = "anthropic"
    base_url: str = ""
    model: str
    api_key: str = ""


def _llm_change(what: str, fn):
    try:
        fn()
    except ValueError as e:
        raise HTTPException(400, str(e))
    gw_mod.gateway.ledger.append({"kind": "config", "principal": "operator", "object": "llm", "outcome": "ok", "reason": what})
    return llm.view()


@app.get("/api/agents-llm")
def llm_view():
    return llm.view()


@app.put("/api/agents-llm/{name}")
def llm_put(name: str, req: Connection):
    req.api_key, req.base_url, req.model = req.api_key.strip(), req.base_url.strip(), req.model.strip()
    return _llm_change(f"connection {name}: {req.provider} {req.model} {req.base_url}",
                       lambda: llm.put_connection(name, req.provider, req.base_url, req.model, req.api_key))


@app.delete("/api/agents-llm/{name}")
def llm_delete(name: str):
    return _llm_change(f"connection {name} deleted", lambda: llm.delete_connection(name))


class LlmUse(BaseModel):
    agent: str = ""  # empty: the default for every agent
    connection: str = ""
    model: str = ""


@app.post("/api/agents-llm-use")
def llm_use(req: LlmUse):
    if req.agent and req.agent not in runtime.agents:
        raise HTTPException(404, "no such agent")
    return _llm_change(f"{req.agent or 'default'} uses {req.connection or 'the default'} {req.model}".strip(),
                       lambda: llm.use(req.agent, req.connection, req.model.strip()))


@app.post("/api/agents-llm/{name}/test")
async def llm_test(name: str):
    if name not in llm.connections():
        raise HTTPException(404, "no such connection")
    try:
        return {"ok": True, "reply": await asyncio.to_thread(llm.test, name)}
    except llm.LLMError as e:
        return {"ok": False, "error": str(e)}


class Intent(BaseModel):
    text: str


@app.post("/api/agents-intents")
def intent_add(req: Intent):
    if not req.text.strip():
        raise HTTPException(400, "empty intent")
    return runtime.add_intent(req.text)


@app.delete("/api/agents-intents/{iid}")
def intent_remove(iid: str):
    runtime.remove_intent(iid)
    return {"ok": True}


@app.get("/api/agents-ledger")
def agents_ledger(limit: int = 100, obj: str | None = None):
    return {"records": gw_mod.gateway.ledger.tail(min(limit, 2000), obj), "chain_ok": gw_mod.gateway.ledger.verify()}


class Client(BaseModel):
    name: str
    grant: int = 0
    data_class: int | None = None  # ETSI GS ENI 059 5.8.3.5; 3 and 4 need this explicit authorization


@app.post("/api/agents-principals")
def principal_add(req: Client):
    import re
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,40}", req.name) or req.grant not in gw_mod.GRANTS:
        raise HTTPException(400, "name: letters, digits, _ . - (max 40); grant 0, 1 or 2")
    p, token = gw_mod.gateway.create_client(req.name, req.grant)
    if req.data_class in (1, 2, 3, 4):
        gw_mod.gateway.set_class(p["id"], req.data_class)
    return {"principal": {k: v for k, v in p.items() if k != "token_sha256"}, "token": token}


@app.post("/api/agents-principals/{pid}")
def principal_grant(pid: str, req: Client):
    p = gw_mod.gateway.principals.get(pid)
    if not p or p["kind"] not in ("agent", "mcp") or req.grant not in gw_mod.GRANTS:
        raise HTTPException(400, "unknown agent/MCP principal or grant")
    if gw_mod.gateway.killed and req.grant > 0:
        raise HTTPException(409, "kill switch engaged")
    gw_mod.gateway.set_grant(pid, req.grant)
    if req.data_class in (1, 2, 3, 4) and req.data_class != gw_mod.max_class(p):
        gw_mod.gateway.set_class(pid, req.data_class)
    return {"ok": True}


@app.delete("/api/agents-principals/{pid}")
def principal_revoke(pid: str):
    gw_mod.gateway.revoke(pid)
    return {"ok": True}


@app.get("/api/alarms")
def alarms():
    return {"active": list(ran.alarms.active.values()), "history": list(ran.alarms.history)}


@app.delete("/api/alarms/history")
def clear_history():
    ran.alarms.history.clear()
    return {"ok": True}
