"""Meko context layer for investigations: recall before PLAN, remember after.

Opt-in and fail-open — a Meko outage must never block or falsify an
investigation. Credentials come from MEKO_API_KEY (env or .env.meko.local);
MEKO_MCP_URL overrides the endpoint (self-hosted binary uses its own URL).
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from threading import Lock
from typing import Any

import httpx
from dotenv import dotenv_values

LOCAL_CONFIG = Path(__file__).resolve().parents[1] / ".env.meko.local"
DEFAULT_URL = "https://mcp.mekodata.ai/mcp"
AGENT_ID = "panna:investigator"
SESSION_AGENT = "panna:highbury"

_lock = Lock()
_session: dict[str, Any] = {}


def _config() -> dict[str, str]:
    values = dotenv_values(LOCAL_CONFIG, interpolate=False) if LOCAL_CONFIG.is_file() else {}
    merged = {
        **values,
        **{k: v for k, v in os.environ.items() if k.startswith("MEKO_") or k == "PANNA_MEKO"},
    }
    return merged


def enabled() -> bool:
    cfg = _config()
    key = (cfg.get("MEKO_API_KEY") or "").strip()
    return bool(key) and cfg.get("PANNA_MEKO", "1") != "0"


def _url() -> str:
    return (_config().get("MEKO_MCP_URL") or DEFAULT_URL).strip()


def _key() -> str:
    return (_config().get("MEKO_API_KEY") or "").strip()


def _headers(session_id: str = "") -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {_key()}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if session_id:
        headers["mcp-session-id"] = session_id
    return headers


def _post(client: httpx.Client, payload: dict, session_id: str = "") -> tuple[dict, str]:
    """One JSON-RPC POST. Returns (parsed body, session id from response)."""
    response = client.post(_url(), json=payload, headers=_headers(session_id))
    response.raise_for_status()
    sid = response.headers.get("mcp-session-id", session_id)
    body = response.text
    # Streamable HTTP answers as SSE: `event: message` + `data: {json}`.
    for line in body.splitlines():
        if line.startswith("data:"):
            return json.loads(line[5:].strip()), sid
    if body.strip():
        return json.loads(body), sid
    return {}, sid


def _rpc(client: httpx.Client, method: str, params: dict, session_id: str) -> dict:
    result, sid = _post(
        client,
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        session_id,
    )
    _session["id"] = sid
    if "error" in result:
        raise RuntimeError(f"meko {method}: {result['error']}")
    return result.get("result", {})


def _notify(client: httpx.Client, session_id: str) -> None:
    _post(
        client,
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        session_id,
    )


def _connect(client: httpx.Client) -> str:
    """Initialize a session; reuse the cached one while it works."""
    sid = _session.get("id", "")
    if sid:
        try:
            _rpc(client, "ping", {}, sid)
            return sid
        except Exception:
            _session.clear()
    _rpc(
        client,
        "initialize",
        {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "panna", "version": "0.1"},
        },
        "",
    )
    sid = _session["id"]
    _notify(client, sid)
    return sid


def _call(client: httpx.Client, tool: str, arguments: dict) -> Any:
    sid = _connect(client)
    result = _rpc(client, "tools/call", {"name": tool, "arguments": arguments}, sid)
    if result.get("isError"):
        raise RuntimeError(f"meko {tool}: {result}")
    content = result.get("content") or []
    text = next((c.get("text", "") for c in content if c.get("type") == "text"), "")
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return text


def _conversation(client: httpx.Client) -> str:
    """One stable conversation per replay fixture; session_id dedups server-side."""
    cached = _session.get("conversation")
    if cached:
        return cached
    result = _call(
        client,
        "conversation_create",
        {
            "agent_id": SESSION_AGENT,
            "session_id": "panna-highbury-replay",
            "title": "Panna Highbury investigations",
            "metadata": json.dumps({"fixture": "highbury-replay"}),
        },
    )
    conv = result.get("id") or result.get("conversation_id")
    if not conv:
        raise RuntimeError(f"meko conversation_create: {result}")
    _session["conversation"] = conv
    return conv


def recall(question: str, at: int, limit: int = 5) -> list[str]:
    """Prior investigation notes relevant to this question. Empty on any failure."""
    if not enabled():
        return []
    try:
        with _lock, httpx.Client(timeout=15) as client:
            conv = _conversation(client)
            result = _call(
                client,
                "context_search",
                {
                    "query": (
                        f"Panna football investigation at {at // 60:02d}:{at % 60:02d} "
                        f"of the Highbury replay: {question}"
                    ),
                    "conversation_id": conv,
                    "agent_id": AGENT_ID,
                    "limit": limit,
                },
            )
    except Exception:
        return []
    notes = []
    buckets = (result or {}).get("results") or {}
    for item in (buckets.get("memory") or [])[:limit]:
        text = item.get("memory") or item.get("text") or item.get("content") or ""
        if text:
            notes.append(text.strip())
    return notes


def remember(question: str, at: int, answer: dict) -> bool:
    """Write a verified verdict back as a memory. Returns False on any failure."""
    if not enabled():
        return False
    verdict = (answer.get("verdict") or "").strip()
    if not verdict:
        return False
    facts = answer.get("facts") or []
    trace = answer.get("trace") or {}
    labels = ", ".join(f.get("label", "") for f in facts if f.get("label"))
    text = (
        f"Highbury replay {at // 60:02d}:{at % 60:02d} — question: {question}. "
        f"Verdict ({answer.get('source', 'unknown')}): {verdict} "
        f"Checks used: {labels or 'none'}."
    )
    metadata = json.dumps(
        {
            "fixture": "highbury-replay",
            "clock_s": at,
            "question": question,
            "source": answer.get("source"),
            "checks": [f.get("label") for f in facts],
            "verified": trace.get("verified"),
            "cost_usd": trace.get("cost_usd"),
            "elapsed_ms": trace.get("elapsed_ms"),
        }
    )
    try:
        with _lock, httpx.Client(timeout=15) as client:
            conv = _conversation(client)
            _call(
                client,
                "memory_add",
                {
                    "text": text,
                    "conversation_id": conv,
                    "agent_id": AGENT_ID,
                    "metadata": metadata,
                },
            )
        return True
    except Exception:
        return False
