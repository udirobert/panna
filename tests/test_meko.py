"""Meko client unit tests — mocked transport, no network."""

import json

import pytest

from src import meko


@pytest.fixture()
def no_key(monkeypatch, tmp_path):
    monkeypatch.setattr(meko, "LOCAL_CONFIG", tmp_path / "missing")
    monkeypatch.delenv("MEKO_API_KEY", raising=False)
    monkeypatch.delenv("PANNA_MEKO", raising=False)
    meko._session.clear()
    yield
    meko._session.clear()


def test_disabled_without_key(no_key):
    assert meko.enabled() is False
    assert meko.recall("q", 3660) == []
    assert meko.remember("q", 3660, {"verdict": "v"}) is False


def test_disabled_by_flag(no_key, monkeypatch):
    monkeypatch.setenv("MEKO_API_KEY", "k")
    monkeypatch.setenv("PANNA_MEKO", "0")
    assert meko.enabled() is False


def test_recall_parsing_via_mocked_client(no_key, monkeypatch):
    monkeypatch.setenv("MEKO_API_KEY", "k")
    monkeypatch.setattr(meko, "_conversation", lambda client: "conv-1")
    monkeypatch.setattr(
        meko,
        "_call",
        lambda client, tool, args: {
            "results": {
                "memory": [{"memory": "note one"}, {"memory": "note two"}],
                "knowledge_base": [],
                "conversation": {"hits": [], "thread": []},
            }
        },
    )

    class FakeClient:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(meko.httpx, "Client", lambda **kw: FakeClient())
    assert meko.recall("keeper?", 3663) == ["note one", "note two"]


def test_recall_fails_open(no_key, monkeypatch):
    monkeypatch.setenv("MEKO_API_KEY", "k")

    def boom(client):
        raise RuntimeError("down")

    monkeypatch.setattr(meko, "_conversation", boom)

    class FakeClient:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(meko.httpx, "Client", lambda **kw: FakeClient())
    assert meko.recall("q", 3660) == []
    assert meko.remember("q", 3660, {"verdict": "v"}) is False


def test_remember_payload(no_key, monkeypatch):
    monkeypatch.setenv("MEKO_API_KEY", "k")
    calls = []
    monkeypatch.setattr(meko, "_conversation", lambda client: "conv-9")
    monkeypatch.setattr(
        meko,
        "_call",
        lambda client, tool, args: calls.append((tool, args)) or {"ok": True},
    )

    class FakeClient:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(meko.httpx, "Client", lambda **kw: FakeClient())
    answer = {
        "verdict": "Van der Sar made two saves.",
        "source": "claude",
        "facts": [{"label": "Keeper workload"}],
        "trace": {"verified": True, "cost_usd": 0.007, "elapsed_ms": 4200},
    }
    assert meko.remember("keeper?", 3663, answer) is True
    tool, args = calls[0]
    assert tool == "memory_add"
    assert args["conversation_id"] == "conv-9"
    assert args["agent_id"] == meko.AGENT_ID
    meta = json.loads(args["metadata"])
    assert meta["clock_s"] == 3663
    assert meta["verified"] is True
    assert "Van der Sar" in args["text"]


def test_remember_skips_empty_verdict(no_key, monkeypatch):
    monkeypatch.setenv("MEKO_API_KEY", "k")
    assert meko.remember("q", 3660, {"verdict": "  "}) is False
