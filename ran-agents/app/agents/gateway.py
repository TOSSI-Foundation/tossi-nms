"""AuthZ gateway: every tool call from an agent, an MCP client or the NMS operator passes here.

Fail-closed. Decides execute / recommend / queue for approval / deny from the caller's grant and the tool's
authority ceiling, applies the policy checks for autonomous (L2) actions, and writes an append-only,
hash-chained ledger.
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import secrets
import threading
import time
import uuid
from collections import deque
from pathlib import Path

from .. import ran
from . import master_lease
from .tools import ACT, APPROVE, CLASSES, META, RECOMMEND, TOOLS, ToolError, validate

# Grants a principal can hold.
G_OBSERVE, G_RECOMMEND, G_ACT = 0, 1, 2
GRANTS = {0: "observe", 1: "recommend", 2: "act"}

# Policy for autonomous (L2) actions. Tune per site.
COOLDOWN_S = 120  # minimum time between autonomous changes of the same object
BLAST_WINDOW_S = 600
BLAST_MAX = 3  # autonomous changes per principal per window
MIN_CONFIDENCE = 0.6  # below this an action waits for approval
DEMOTE_ON_ROLLBACK = True
RATE_MAX = 60  # tool calls per agent or MCP client per RATE_WINDOW_S (ETSI GS ENI 059 5.6.3.2.2)
RATE_WINDOW_S = 60


def max_class(p: dict) -> int:
    """Highest ENI 059 data class the principal may touch. Classes 3 and 4 need explicit operator authorization
    (5.8.3.5): MCP clients start at 2; layer agents are deployed by the operator with 4."""
    return p.get("max_class", 2 if p["kind"] == "mcp" else 4)


class Ledger:
    """Append-only JSON lines; each record carries the SHA-256 of the previous line."""

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.recent: deque[dict] = deque(maxlen=2000)
        self.last = "0" * 64
        if path.exists():
            for line in path.read_text().splitlines():
                if line.strip():
                    self.last = hashlib.sha256(line.encode()).hexdigest()
                    self.recent.append(json.loads(line))

    def append(self, rec: dict) -> dict:
        with self.lock:
            rec = {"t": time.time(), **rec, "prev": self.last}
            line = json.dumps(rec, sort_keys=True, default=str)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.path, "a") as f:
                f.write(line + "\n")
            self.last = hashlib.sha256(line.encode()).hexdigest()
            self.recent.append(rec)
            return rec

    def tail(self, limit: int = 50, obj: str | None = None) -> list[dict]:
        rows = [r for r in self.recent if obj is None or r.get("object") == obj]
        return rows[-limit:]

    def verify(self) -> bool:
        prev = "0" * 64
        if not self.path.exists():
            return True
        for line in self.path.read_text().splitlines():
            if json.loads(line).get("prev") != prev:
                return False
            prev = hashlib.sha256(line.encode()).hexdigest()
        return True


class Gateway:
    def __init__(self, state_dir: Path):
        self.dir = state_dir
        self.ledger = Ledger(state_dir / "ledger.jsonl")
        self.access = Ledger(state_dir / "access.jsonl")  # successful reads; everything else is in the ledger
        self.rate: dict[str, deque] = {}
        self.pending: dict[str, dict] = {}
        self.cooldown: dict[str, float] = {}
        self.locks: dict[str, tuple[str, float]] = {}
        self.auto_log: dict[str, deque] = {}
        self.on_executed = None  # set by Assurance: callback(action)
        st = self._load()
        self.principals: dict[str, dict] = st.get("principals", {})
        self.applied: dict[str, dict] = st.get("applied", {})
        self.trust: dict[str, dict] = st.get("trust", {})
        self.killed: bool = st.get("killed", False)
        for pid, kind in (("operator", "operator"), ("system", "system")):
            self.principals.setdefault(pid, {"id": pid, "kind": kind, "grant": G_ACT, "created": time.time()})

    # ---- persistence ----
    def _load(self) -> dict:
        try:
            return json.loads((self.dir / "state.json").read_text())
        except (OSError, ValueError):
            return {}

    def save(self):
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.dir / "state.json.tmp"
        tmp.write_text(json.dumps({"principals": self.principals, "applied": self.applied,
                                   "trust": self.trust, "killed": self.killed}, indent=1))
        tmp.chmod(0o600)
        tmp.replace(self.dir / "state.json")

    # ---- principals ----
    def ensure_agent(self, name: str, grant: int = G_RECOMMEND) -> dict:
        pid = f"agent:{name}"
        if pid not in self.principals:
            self.principals[pid] = {"id": pid, "kind": "agent", "agent": name, "grant": grant, "created": time.time()}
            self.save()
        return self.principals[pid]

    def create_client(self, name: str, grant: int = G_OBSERVE) -> tuple[dict, str]:
        token = secrets.token_urlsafe(24)
        pid = f"mcp:{name}"
        self.principals[pid] = {"id": pid, "kind": "mcp", "name": name, "grant": grant, "created": time.time(),
                                "token_sha256": hashlib.sha256(token.encode()).hexdigest()}
        self.save()
        self.ledger.append({"kind": "principal", "principal": "operator", "object": pid, "outcome": "created",
                            "grant": grant})
        return self.principals[pid], token

    def authenticate(self, token: str) -> dict | None:
        h = hashlib.sha256(token.encode()).hexdigest()
        return next((p for p in self.principals.values()
                     if p.get("token_sha256") and secrets.compare_digest(p["token_sha256"], h)), None)

    def set_grant(self, pid: str, grant: int, by: str = "operator", reason: str = ""):
        p = self.principals[pid]
        p["grant"] = grant
        self.save()
        self.ledger.append({"kind": "grant", "principal": by, "object": pid, "outcome": GRANTS[grant], "reason": reason})

    def set_class(self, pid: str, cls: int, by: str = "operator"):
        self.principals[pid]["max_class"] = cls
        self.save()
        self.ledger.append({"kind": "grant", "principal": by, "object": pid, "outcome": f"data class {cls}"})

    def revoke(self, pid: str):
        if self.principals.get(pid, {}).get("kind") == "mcp":
            del self.principals[pid]
            self.save()
            self.ledger.append({"kind": "principal", "principal": "operator", "object": pid, "outcome": "revoked"})

    def kill(self, on: bool):
        self.killed = on
        if on:
            for pid, p in self.principals.items():
                if p["kind"] in ("agent", "mcp") and p["grant"] > G_OBSERVE:
                    p["grant"] = G_OBSERVE
            for pend in list(self.pending.values()):
                self._decided(pend, False, "operator", "kill switch")
        self.save()
        self.ledger.append({"kind": "kill_switch", "principal": "operator", "outcome": "on" if on else "off"})
        ran.alarms.set("agents/kill", on, "major", "agents", "Agent kill switch engaged")

    # ---- the call path ----
    async def call(self, pid: str, name: str, args: dict | None, approved_by: str | None = None,
                   action_id: str | None = None, on_behalf: str | None = None) -> dict:
        """Returns {"status": ok|pending|denied|error, ...}. Never raises. `on_behalf`: the principal that
        delegated this work (an ENI task); the call then gets the lower grant and data class of the two."""
        args = copy.deepcopy(args or {})
        action_id = action_id or uuid.uuid4().hex[:12]
        base = {"action_id": action_id, "principal": pid, "tool": name}
        try:
            p = self.principals.get(pid)
            t = TOOLS.get(name)
            if p is None:
                return self._deny(base, "unknown principal")
            if t is None:
                return self._deny(base, f"unknown tool {name}")
            q = self.principals.get(on_behalf) if on_behalf else p
            if q is None:
                return self._deny(base, "unknown delegating principal")
            grant, cls = min(p["grant"], q["grant"]), min(max_class(p), max_class(q))
            base.update(data_class=t.data_class, **({"on_behalf_of": on_behalf} if on_behalf else {}))
            if t.data_class > cls:
                return self._deny(base, f"data class {t.data_class} ({CLASSES[t.data_class]}) needs explicit "
                                        "operator authorization")
            if p["kind"] in ("agent", "mcp") and not approved_by:
                log = self.rate.setdefault(pid, deque())
                while log and log[0] < time.time() - RATE_WINDOW_S:
                    log.popleft()
                if len(log) >= RATE_MAX:
                    return self._deny(base, f"rate limit: {RATE_MAX} calls in {RATE_WINDOW_S} s")
                log.append(time.time())
            meta = {k: args.pop(k) for k in list(args) if k in META}
            try:
                validate(t.schema(meta=False), args)
                if t.any_of and not any(k in args for k in t.any_of):
                    raise ToolError(f"args: give at least one of {', '.join(t.any_of)}")
                if t.check and (why := t.check(args)):
                    raise ToolError(why)
                if meta:
                    validate({"type": "object", "properties": META}, meta)
            except ToolError as e:
                return self._deny(base, f"invalid arguments: {e}")

            if t.group != "configure":
                try:
                    result = await (t.handler(args, pid) if t.caller else t.handler(args))
                except ToolError as e:
                    self.access.append({**base, "args": args, "outcome": "error", "error": str(e)})
                    return {"status": "error", "error": str(e)}
                self.access.append({**base, "args": args, "outcome": "ok"})
                return {"status": "ok", "result": result}

            obj = t.target(args) if t.target else None
            base.update(object=obj, args=args, **meta)
            human = p["kind"] in ("operator", "system") or approved_by
            if t.operator_only and p["kind"] not in ("operator", "system"):
                return self._deny(base, "operator-only tool")
            if self.killed and not human:
                return self._deny(base, "kill switch engaged")
            if grant == G_OBSERVE and not human:
                return self._deny(base, "principal holds observe only (L0)")
            if p["kind"] == "agent" and "expected_effect" not in meta and not human:
                return self._deny(base, "agents must state rationale and expected_effect")

            if not human:
                ceiling = t.ceiling_of(args)
                if ceiling <= RECOMMEND or grant == G_RECOMMEND:
                    return self._queue(base, "recommend", "principal recommends (L1); a human applies it")
                if ceiling == APPROVE:
                    return self._queue(base, "approval", "tool requires approval (L3)")
                reasons = self._policy(p, t, args, obj, meta)
                if reasons:
                    return self._queue(base, "approval", "; ".join(reasons))
            return await self._execute(p, t, args, obj, meta, base, approved_by)
        except Exception as e:  # fail closed
            return self._deny(base, f"gateway error: {type(e).__name__}: {e}")

    def _policy(self, p, t, args, obj, meta) -> list[str]:
        now, r = time.time(), []
        if t.owner and p["kind"] == "agent" and p["agent"] != t.owner:
            r.append(f"knob owned by the {t.owner} agent")
        if t.inverse is None or t.inverse(args, self.applied.get(obj)) is None:
            r.append("not reversible (no known previous value)")
        if obj and now - self.cooldown.get(obj, 0) < COOLDOWN_S:
            r.append(f"{obj} changed less than {COOLDOWN_S} s ago")
        holder = self.locks.get(obj or "")
        if holder and holder[0] != p["id"] and holder[1] > now:
            r.append(f"{obj} is locked by {holder[0]} for assurance")
        log = self.auto_log.setdefault(p["id"], deque())
        while log and log[0] < now - BLAST_WINDOW_S:
            log.popleft()
        if len(log) >= BLAST_MAX:
            r.append(f"blast radius: {BLAST_MAX} autonomous changes in {BLAST_WINDOW_S} s")
        if "expected_effect" not in meta:
            r.append("no expected_effect to verify")
        if meta.get("confidence", 1.0) < MIN_CONFIDENCE:
            r.append(f"confidence {meta['confidence']} below {MIN_CONFIDENCE}")
        return r

    async def _execute(self, p, t, args, obj, meta, base, approved_by) -> dict:
        prev = self.applied.get(obj) if obj else None
        inverse = t.inverse(args, prev) if t.inverse else None
        # opt-in (TOSSI_MASTER_LEASE_URL): the TossiAN master's change lock on this object, so its agents and these
        # never change the same thing at once. A person's change (or a rollback) goes on when the master is silent.
        lease = await asyncio.to_thread(master_lease.acquire, p["id"], obj, t.name) if obj else None
        if lease is not None and not lease.get("granted"):
            if not (lease.get("unreachable") and (p["kind"] in ("operator", "system") or approved_by)):
                return self._deny(base, f"the TossiAN master holds this change back: {lease.get('reason') or 'no lease'}")
            lease = None
        done = False
        try:
            result = await t.handler(args)
            done = True
        except ToolError as e:
            self.ledger.append({**base, "kind": "action", "outcome": "error", "error": str(e), "approved_by": approved_by})
            return {"status": "error", "action_id": base["action_id"], "error": str(e)}
        finally:
            if lease is not None:
                await asyncio.to_thread(master_lease.release, p["id"], obj, done)
        now = time.time()
        if obj:
            self.applied[obj] = args
            self.cooldown[obj] = now
            within = (meta.get("expected_effect") or {}).get("within_s")
            if within:
                self.locks[obj] = (p["id"], now + within)
        auto = not approved_by and p["kind"] in ("agent", "mcp")
        if auto:
            self.auto_log.setdefault(p["id"], deque()).append(now)
        self.save()
        rec = self.ledger.append({**base, "kind": "action", "outcome": "executed", "result": result,
                                  "inverse": inverse, "approved_by": approved_by, "autonomous": auto})
        ran.alarms.event("info", p["id"], f"{t.name} {json.dumps(args, default=str)[:120]}")
        if self.on_executed and meta.get("expected_effect") and p["kind"] != "system":
            self.on_executed(rec)
        return {"status": "ok", "action_id": base["action_id"], "result": result}

    def _queue(self, base, mode, reason) -> dict:
        if base.get("object") and any(x.get("object") == base["object"] for x in self.pending.values()):
            return self._deny(base, f"a change to {base['object']} is already waiting for the operator")
        pend = {**base, "id": base["action_id"], "mode": mode, "reason": reason, "created": time.time()}
        self.pending[pend["id"]] = pend
        self.ledger.append({**base, "kind": "action", "outcome": "recommended" if mode == "recommend" else "awaiting_approval",
                            "reason": reason})
        return {"status": "pending", "action_id": base["action_id"], "mode": mode, "reason": reason}

    def _deny(self, base, reason) -> dict:
        self.ledger.append({**base, "kind": "action", "outcome": "denied", "reason": reason})
        return {"status": "denied", "action_id": base.get("action_id"), "reason": reason}

    def _decided(self, pend, approve, by, note=""):
        self.pending.pop(pend["id"], None)
        self.ledger.append({"kind": "decision", "action_id": pend["action_id"], "principal": by, "tool": pend["tool"],
                            "object": pend.get("object"), "outcome": "approved" if approve else "declined", "note": note})

    async def decide(self, pending_id: str, approve: bool, by: str = "operator") -> dict:
        pend = self.pending.get(pending_id)
        if not pend:
            return {"status": "error", "error": "no such pending action"}
        self._decided(pend, approve, by)
        if not approve:
            return {"status": "declined"}
        args = {**pend["args"], **{k: pend[k] for k in META if k in pend}}
        return await self.call(pend["principal"], pend["tool"], args, approved_by=by, action_id=pend["action_id"])

    # ---- assurance hooks ----
    async def rollback(self, action: dict, reason: str) -> dict:
        inv = action.get("inverse")
        if not inv:
            self.ledger.append({"kind": "rollback", "action_id": action["action_id"], "principal": "system",
                                "object": action.get("object"), "outcome": "impossible", "reason": reason})
            return {"status": "error", "error": "no inverse"}
        name, args = inv
        res = await self.call("system", name, args, action_id=action["action_id"] + "-rb")
        self.ledger.append({"kind": "rollback", "action_id": action["action_id"], "principal": "system",
                            "object": action.get("object"), "outcome": res["status"], "reason": reason})
        if res["status"] == "ok" and action.get("object"):
            self.applied[action["object"]] = args
            self.save()
        return res

    def record_outcome(self, action: dict, verdict: str, detail: dict):
        pid = action["principal"]
        tr = self.trust.setdefault(pid, {"verified": 0, "no_effect": 0, "rolled_back": 0})
        tr[verdict] = tr.get(verdict, 0) + 1
        self.ledger.append({"kind": "assurance", "action_id": action["action_id"], "principal": "assurance",
                            "object": action.get("object"), "outcome": verdict, **detail})
        if action.get("object"):
            self.locks.pop(action["object"], None)
        p = self.principals.get(pid)
        if verdict == "rolled_back" and DEMOTE_ON_ROLLBACK and p and p["grant"] == G_ACT and p["kind"] != "operator":
            self.set_grant(pid, G_RECOMMEND, by="assurance", reason=f"rollback of {action['action_id']}")
            ran.alarms.event("major", pid, f"demoted to recommend after rollback of {action['tool']}")
        self.save()


gateway = Gateway(ran.VAR / "agents")
