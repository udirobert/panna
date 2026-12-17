"""Kickoff API glue tests — pure local, never touches Claude or Modal."""

from unittest.mock import patch

import pytest

np = pytest.importorskip("numpy")
claude_agent_sdk = pytest.importorskip("claude_agent_sdk")
modal = pytest.importorskip("modal")
dotenv = pytest.importorskip("dotenv")

from fastapi.testclient import TestClient  # noqa: E402

from src.api import kickoff  # noqa: E402

SHOT = {
    "index": 2409,
    "id": "sb-shot-2409",
    "at": 3663,
    "player": "D. Bergkamp",
    "x": 104.0,
    "y": 40.0,
    "xg": 0.31,
    "outcome": "Saved",
    "keeper": {"x": 114.0, "y": 39.5},
    "frame": [{"x": 114.0, "y": 39.5, "teammate": False, "name": "GK"}],
}

STATE = {"at": 3660, "shots": [SHOT], "saves": 1, "off_target": 0, "xg": 0.31}


@pytest.fixture()
def client(monkeypatch, tmp_path):
    monkeypatch.delenv("PANNA_CLAUDE", raising=False)
    monkeypatch.delenv("PANNA_MODAL", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(kickoff.meko, "enabled", lambda: False)
    monkeypatch.setattr(kickoff, "LOCAL_CONFIG", tmp_path / "settings")
    monkeypatch.setattr(
        kickoff,
        "snapshot",
        lambda at: {
            **STATE,
            "at": at,
            "shots": [s for s in STATE["shots"] if s["at"] <= at],
        },
    )
    monkeypatch.setattr(
        kickoff,
        "investigate",
        lambda state, q, challenge, claude, *, api_key="": {
            "at": state["at"],
            "source": "local",
            "verdict": "stub",
            "facts": [],
        },
    )
    return TestClient(kickoff.app)


def test_replay_returns_snapshot_and_flags(client):
    res = client.get("/replay", params={"at": 3663})
    assert res.status_code == 200
    body = res.json()
    assert body["shots"][0]["index"] == 2409
    assert body["enabled"] == {"claude": False, "modal": False}


def test_clock_out_of_range_422(client):
    assert client.get("/replay", params={"at": 3650}).status_code == 422
    assert client.get("/replay", params={"at": 3671}).status_code == 422


def test_shift_out_of_range_422(client):
    res = client.post(
        "/simulate",
        json={"at": 3663, "index": 2409, "shift": 3.0, "delay": 0},
    )
    assert res.status_code == 422


def test_future_or_unknown_shot_denied(client):
    # shot 2409 is at 61:03 — at 61:00 it is still in the future
    res = client.post(
        "/simulate",
        json={"at": 3660, "index": 2409, "shift": 1.0, "delay": 0},
    )
    assert res.status_code == 404
    assert res.json()["detail"] == "No visible keeper frame for this shot."


def test_blocked_origin_on_post(client):
    res = client.post(
        "/investigate",
        json={"at": 3663, "question": "keeper or defence?"},
        headers={"Origin": "https://evil.example"},
    )
    assert res.status_code == 403
    assert res.json()["detail"] == "Local demo only"


def test_modal_disabled_never_calls_remote(client):
    with patch("src.kickoff_modal.remote_run") as remote:
        res = client.post(
            "/simulate",
            json={
                "at": 3663,
                "index": 2409,
                "shift": 1.0,
                "delay": 0,
                "engine": "modal",
            },
        )
    assert res.status_code == 503
    remote.assert_not_called()


def test_cpu_simulate_returns_receipt_and_curve(client):
    res = client.post(
        "/simulate",
        json={"at": 3663, "index": 2409, "shift": 1.0, "delay": 0},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["engine"] == "cpu"
    assert body["index"] == 2409
    assert len(body["curve"]) == 81
    assert 0 <= body["baseline"] <= 1
    assert body["elapsed_ms"] >= 0


def test_investigate_local(client):
    res = client.post(
        "/investigate",
        json={"at": 3663, "question": "keeper or defence?", "challenge": True},
    )
    assert res.status_code == 200
    assert res.json()["source"] == "local"


def test_claude_disabled_503(client):
    res = client.post(
        "/investigate",
        json={"at": 3663, "question": "q", "claude": True},
    )
    assert res.status_code == 503


def test_future_or_undated_previous_verdict_rejected_before_provider(client):
    payload = {"at": 3660, "question": "Why?", "previous": "A later save", "claude": True}
    assert client.post("/investigate", json=payload).status_code == 422
    assert client.post("/investigate", json={**payload, "previous_at": 3663}).status_code == 422


def test_local_file_enables_claude_and_key_never_leaks(client, monkeypatch):
    kickoff.LOCAL_CONFIG.write_text("PANNA_CLAUDE=1\nANTHROPIC_API_KEY=dummy-local\n")
    res = client.get("/replay", params={"at": 3663})
    assert res.status_code == 200
    assert res.json()["enabled"]["claude"] is True

    seen = {}

    def fake(state, q, challenge, claude, *, api_key=""):
        seen["key"] = api_key
        return {
            "at": state["at"],
            "source": "claude",
            "verdict": "stub",
            "facts": [],
        }

    monkeypatch.setattr(kickoff, "investigate", fake)
    res = client.post(
        "/investigate",
        json={"at": 3663, "question": "keeper or defence?", "claude": True},
    )
    assert res.status_code == 200
    assert seen["key"] == "dummy-local"
    assert "dummy-local" not in res.text


def test_claude_receives_recalled_memory_and_writes_back(client, monkeypatch):
    kickoff.LOCAL_CONFIG.write_text("PANNA_CLAUDE=1\nANTHROPIC_API_KEY=dummy-local\n")
    monkeypatch.setattr(kickoff.meko, "enabled", lambda: True)
    monkeypatch.setattr(kickoff.meko, "recall", lambda q, at, limit=5: ["prior note"])
    seen = {}
    monkeypatch.setattr(
        kickoff.meko,
        "remember",
        lambda q, at, answer: seen.update(question=q, at=at, answer=answer) or True,
    )

    def fake(state, q, challenge, claude, *, api_key="", memory=None, previous=None):
        seen["memory"] = memory
        return {"at": state["at"], "source": "claude", "verdict": "stub", "facts": []}

    monkeypatch.setattr(kickoff, "investigate", fake)
    res = client.post(
        "/investigate",
        json={"at": 3663, "question": "keeper or defence?", "claude": True},
    )
    assert res.status_code == 200
    assert seen["memory"] == ["prior note"]
    assert seen["question"] == "keeper or defence?"
    assert seen["answer"]["verdict"] == "stub"


def test_blank_local_file_and_flag_off_503(client):
    kickoff.LOCAL_CONFIG.write_text("PANNA_CLAUDE=1\nANTHROPIC_API_KEY=\n")
    assert client.get("/replay", params={"at": 3663}).json()["enabled"]["claude"] is False
    res = client.post("/investigate", json={"at": 3663, "question": "q", "claude": True})
    assert res.status_code == 503

    kickoff.LOCAL_CONFIG.write_text("PANNA_CLAUDE=0\nANTHROPIC_API_KEY=dummy-local\n")
    res = client.post("/investigate", json={"at": 3663, "question": "q", "claude": True})
    assert res.status_code == 503
