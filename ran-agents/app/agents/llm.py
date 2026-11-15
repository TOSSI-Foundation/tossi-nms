"""LLM client for the agents.

complete, _anthropic, _openai, _compact and _fit come from the TOSSI testbed
(father_of_all_telco_automations/dashboard/backend/app/agents.py). There is no built-in provider, model or key:
the operator adds connections on the Agents page and chooses which is the default and which agent uses what,
stored in var/agents/llm.json as {default, connections: {name: cfg}, agents: {agent: {connection, model}}}.
Transcript items: {"role": "user", "text"} | assistant {"text", "calls": [{id, name, input}], "raw", "model"} |
{"role": "tool", "id", "name", "result": str, "error": bool}.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

from ..ran import VAR

OWN_FILE = VAR / "agents" / "llm.json"
# beside a TossiAN (TOSSI_MASTER_LEASE_URL set), with no connection of the operator's own chosen here, the agents use
# the model chosen on the TOSSI NMS AI model page, through the TossiAN master: its key never comes here, and the calls
# queue with every TossiAN agent's on the same model server. Alone, nothing changes.
MASTER_LLM = "TOSSI (AI model page)"

DEFAULTS = {
    "anthropic": {"base_url": ""},
    "openai": {"base_url": "https://api.openai.com/v1"},
}


class LLMError(Exception):
    pass


def _read(path: Path) -> dict:
    try:
        d = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return d if isinstance(d, dict) else {}


def _save(doc: dict):
    """Owner-only: this file holds API keys."""
    OWN_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = OWN_FILE.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        json.dump(doc, f, indent=1)
    os.replace(tmp, OWN_FILE)


def connections() -> dict[str, dict]:
    return _read(OWN_FILE).get("connections", {})


def load_cfg(agent: str | None = None) -> dict:
    """The connection for this agent: its own pick, else the chosen default, else none."""
    doc, conns = _read(OWN_FILE), connections()
    pick = doc.get("agents", {}).get(agent, {})
    name = next((n for n in (pick.get("connection"), doc.get("default")) if n in conns), "")
    if not name:
        from . import master_lease
        base = master_lease.master_base()
        if base:
            return {"provider": "openai", "base_url": f"{base}/api/v1/agents/llm/v1", "model": "tossi",
                    "api_key": master_lease.TOKEN, "name": MASTER_LLM}
    cfg = {"provider": "", **conns.get(name, {}), "name": name}
    for k, v in DEFAULTS.get(cfg["provider"], {}).items():
        cfg.setdefault(k, v)
    if pick.get("model"):
        cfg["model"] = pick["model"]
    return cfg


def public_cfg(cfg: dict) -> dict:
    return {"name": cfg.get("name", ""), "provider": cfg["provider"], "base_url": cfg.get("base_url", ""),
            "model": cfg.get("model", ""), "key_set": bool(cfg.get("api_key")), "file": str(OWN_FILE)}


def view() -> dict:
    return {"default": load_cfg()["name"], "agents": _read(OWN_FILE).get("agents", {}), "file": str(OWN_FILE),
            "connections": [public_cfg({**c, "name": n}) for n, c in connections().items()]}


def put_connection(name: str, provider: str, base_url: str, model: str, api_key: str):
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,40}", name):
        raise ValueError("name: letters, digits, _ . - (max 40)")
    if provider not in DEFAULTS:
        raise ValueError("choose a provider: Anthropic, or OpenAI-compatible (OpenAI, llama.cpp, Ollama, vLLM)")
    if base_url and not re.fullmatch(r"https?://[^\s'\"]{1,200}", base_url):
        raise ValueError("base URL: http(s)://host[:port][/path]")
    if not re.fullmatch(r"[\w.:/@-]{1,100}", model):
        raise ValueError("model: a model name, as your provider names it")
    if not re.fullmatch(r"[\x21-\x7e]{0,500}", api_key):
        raise ValueError("API key: no spaces")
    doc = _read(OWN_FILE)
    old = doc.setdefault("connections", {}).get(name, {})
    # An empty key field keeps the stored key, but only for the server it was given to.
    keep = old.get("api_key", "") if (old.get("provider"), old.get("base_url")) == (provider, base_url) else ""
    doc["connections"][name] = {"provider": provider, "base_url": base_url, "model": model, "api_key": api_key or keep}
    _save(doc)


def delete_connection(name: str):
    doc = _read(OWN_FILE)
    doc.get("connections", {}).pop(name, None)
    doc["agents"] = {a: p for a, p in doc.get("agents", {}).items() if p.get("connection") != name}
    if doc.get("default") == name:
        del doc["default"]
    _save(doc)


def use(agent: str, connection: str, model: str = ""):
    """Which connection an agent uses; no agent sets the default. An empty connection clears the choice."""
    if connection and connection not in connections():
        raise ValueError(f"no connection '{connection}'")
    if model and not re.fullmatch(r"[\w.:/@-]{1,100}", model):
        raise ValueError("model: a model name, as your provider names it")
    doc = _read(OWN_FILE)
    if agent:
        doc.setdefault("agents", {})[agent] = {"connection": connection, "model": model}
    else:
        doc["default"] = connection
    _save(doc)


def test(name: str) -> str:
    """One short real call, so a bad key or an exhausted limit shows up here rather than in an agent run."""
    return complete({**connections().get(name, {}), "name": name}, "Reply with the single word: ok", [{"role": "user", "text": "ping"}], [])["text"][:200]


def _anthropic_base(url: str) -> str | None:
    from urllib.parse import urlparse
    host = urlparse(url if "//" in url else f"https://{url}").hostname or ""
    return None if not url or host in ("anthropic.com", "www.anthropic.com", "claude.ai", "www.claude.ai") else url


KEEP_FULL = 8
OLD_MAX = 1500
LLM_WAIT = 300
MAX_OUT = 8000
HISTORY_BUDGET = 120_000


def _cut(text: str) -> str:
    return text if len(text) <= OLD_MAX else text[:OLD_MAX] + f"\n[... {len(text) - OLD_MAX} more characters cut]"


def _compact(transcript: list[dict]) -> list[dict]:
    out, old = [], len(transcript) - KEEP_FULL
    for n, it in enumerate(transcript):
        if n >= old or it["role"] == "user":
            out.append(it)
        elif it["role"] == "tool":
            out.append({**it, "result": _cut(str(it["result"]))})
        else:
            calls = [{**c, "input": {k: _cut(v) if isinstance(v, str) else v for k, v in c["input"].items()}}
                     for c in it.get("calls") or []]
            out.append({**it, "calls": calls, "raw": None})
    return out


def _fit(items: list[dict], budget: int = HISTORY_BUDGET) -> list[dict]:
    sizes = [len(json.dumps(it, default=str)) for it in items]
    total, out, n, dropped = sum(sizes), [], len(items), 0
    i = 0
    while i < n:
        it = items[i]
        if total > budget and it["role"] == "assistant" and i < n - KEEP_FULL:
            j = i + 1
            while j < n and items[j]["role"] == "tool":
                j += 1
            total -= sum(sizes[i:j])
            dropped += j - i
            i = j
            continue
        if dropped and it["role"] != "tool":
            note = f"[{dropped} earlier steps left out to fit the model's context]"
            if it["role"] == "assistant":
                it = {**it, "text": note + "\n" + (it.get("text") or "")}
            else:
                out.append({"role": "assistant", "text": note, "calls": []})
            dropped = 0
        out.append(it)
        i += 1
    return out


def complete(cfg: dict, system: str, transcript: list[dict], tools: list[dict]) -> dict:
    """One model turn. tools: [{"name", "description", "params": JSON schema}]."""
    if not cfg.get("provider"):
        raise LLMError("no LLM connection chosen: pick a default on the Agents page, or one on this agent's card")
    if not cfg.get("model"):
        raise LLMError(f"no model set on connection '{cfg.get('name', '')}'")
    transcript = _fit(_compact(transcript))
    t0 = time.time()
    item = (_anthropic if cfg["provider"] == "anthropic" else _openai)(cfg, system, transcript, tools)
    item["usage"] = {**item.get("usage", {}), "ms": int((time.time() - t0) * 1000), "model": cfg["model"]}
    return item


def _cache_tail(messages: list[dict]) -> list[dict]:
    if not messages:
        return messages
    last = dict(messages[-1])
    content = last["content"]
    blocks = [{"type": "text", "text": content}] if isinstance(content, str) else [dict(b) for b in content]
    if blocks:
        blocks[-1]["cache_control"] = {"type": "ephemeral"}
    last["content"] = blocks
    return [*messages[:-1], last]


def _anthropic(cfg: dict, system: str, transcript: list[dict], tools: list[dict]) -> dict:
    if not cfg.get("api_key"):  # never the SDK's ANTHROPIC_API_KEY fallback: that could reach a custom base URL
        raise LLMError("no API key on this Anthropic connection; for an OpenAI-style server (llama.cpp, Ollama, vLLM) "
                       "set its provider to OpenAI-compatible")
    import anthropic
    try:
        client = anthropic.Anthropic(api_key=cfg["api_key"], base_url=_anthropic_base(cfg.get("base_url") or ""))
    except anthropic.AnthropicError as e:
        raise LLMError(f"Anthropic client: {e}") from e
    messages: list[dict] = []
    for it in transcript:
        if it["role"] == "user":
            messages.append({"role": "user", "content": it["text"]})
        elif it["role"] == "assistant":
            content = it["raw"] if it.get("raw") and it.get("model") == cfg["model"] else (
                ([{"type": "text", "text": it["text"]}] if it["text"] else [])
                + [{"type": "tool_use", "id": c["id"], "name": c["name"], "input": c["input"]} for c in it["calls"]])
            messages.append({"role": "assistant", "content": content})
        else:
            block = {"type": "tool_result", "tool_use_id": it["id"], "content": it["result"], "is_error": it.get("error", False)}
            if messages and messages[-1]["role"] == "user" and isinstance(messages[-1]["content"], list):
                messages[-1]["content"].append(block)
            else:
                messages.append({"role": "user", "content": [block]})
    try:
        r = client.beta.messages.create(
            model=cfg["model"], max_tokens=16000, messages=_cache_tail(messages),
            system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            tools=[{"name": t["name"], "description": t["description"], "input_schema": t["params"]} for t in tools],
            output_config={"effort": "high"},
            betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        )
    except anthropic.AuthenticationError as e:
        raise LLMError("Anthropic rejected the API key") from e
    except anthropic.NotFoundError as e:
        raise LLMError(f"model '{cfg['model']}' not found") from e
    except anthropic.RateLimitError as e:
        raise LLMError("rate limited by Anthropic; try again shortly") from e
    except anthropic.APIStatusError as e:
        raise LLMError(f"Anthropic API error {e.status_code}: {e.message}") from e
    except (anthropic.APIConnectionError, anthropic.AnthropicError) as e:
        raise LLMError(f"cannot reach Anthropic: {e}") from e
    text = "".join(b.text for b in r.content if b.type == "text")
    calls = [{"id": b.id, "name": b.name, "input": b.input} for b in r.content if b.type == "tool_use"]
    if r.stop_reason == "refusal":
        text = text or "The model declined this request."
    u = r.usage
    return {"role": "assistant", "text": text, "calls": calls, "model": cfg["model"],
            "raw": [b.model_dump(exclude_none=True) for b in r.content],
            "usage": {"in": (u.input_tokens or 0) + (getattr(u, "cache_read_input_tokens", 0) or 0)
                            + (getattr(u, "cache_creation_input_tokens", 0) or 0),
                      "out": u.output_tokens or 0, "cached": getattr(u, "cache_read_input_tokens", 0) or 0}}


def _openai(cfg: dict, system: str, transcript: list[dict], tools: list[dict]) -> dict:
    messages: list[dict] = [{"role": "system", "content": system}]
    for it in transcript:
        if it["role"] == "user":
            messages.append({"role": "user", "content": it["text"]})
        elif it["role"] == "assistant":
            m: dict = {"role": "assistant", "content": it["text"] or None}
            if it["calls"]:
                m["tool_calls"] = [{"id": c["id"], "type": "function",
                                    "function": {"name": c["name"], "arguments": json.dumps(c["input"])}} for c in it["calls"]]
            messages.append(m)
        else:
            messages.append({"role": "tool", "tool_call_id": it["id"], "content": it["result"]})
    body: dict = {"model": cfg["model"], "messages": messages, "max_tokens": MAX_OUT}
    if tools:
        body["tools"] = [{"type": "function", "function": {"name": t["name"], "description": t["description"],
                                                           "parameters": t["params"]}} for t in tools]
    url = (cfg.get("base_url") or DEFAULTS["openai"]["base_url"]).rstrip("/") + "/chat/completions"
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={
        "Content-Type": "application/json", **({"Authorization": f"Bearer {cfg['api_key']}"} if cfg.get("api_key") else {})})
    try:
        with urllib.request.urlopen(req, timeout=LLM_WAIT) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        raise LLMError(f"{url}: HTTP {e.code} {e.read()[:300].decode(errors='replace')}") from e
    except TimeoutError as e:
        raise LLMError(f"the model server gave no answer in {LLM_WAIT} s") from e
    except (urllib.error.URLError, ValueError) as e:
        raise LLMError(f"{url}: {e}") from e
    choice = (data.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    calls = []
    for i, c in enumerate(msg.get("tool_calls") or []):
        try:
            args = json.loads(c["function"].get("arguments") or "{}")
        except ValueError:
            args = {"_unparsed": c["function"].get("arguments")}
        calls.append({"id": c.get("id") or f"call_{i}", "name": c["function"]["name"], "input": args})
    text = msg.get("content") or ""
    if choice.get("finish_reason") == "length":
        text += f"\n\n[reply cut at {MAX_OUT} tokens]"
    u = data.get("usage") or {}
    return {"role": "assistant", "text": text, "calls": calls, "model": cfg["model"],
            "usage": {"in": u.get("prompt_tokens") or 0, "out": u.get("completion_tokens") or 0,
                      "cached": (u.get("prompt_tokens_details") or {}).get("cached_tokens") or 0}}
