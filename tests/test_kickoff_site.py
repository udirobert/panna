"""Production-only controls, without contacting a provider or using a local key."""

from unittest.mock import Mock

import pytest

for requirement in ("numpy", "claude_agent_sdk", "modal", "dotenv"):
    pytest.importorskip(requirement)

from fastapi.testclient import TestClient  # noqa: E402

from src.api import kickoff_site as site  # noqa: E402
from src.api.routes import analysis  # noqa: E402

ASK = {"question": "Who gets the credit?", "at": 3660, "claude": True}
URL = "/kickoff-api/investigate"


@pytest.fixture
def public(tmp_path, monkeypatch):
    monkeypatch.setattr(analysis, "LEDGER", tmp_path / "calls.sqlite")
    monkeypatch.setattr(analysis, "LIMIT", 2)
    monkeypatch.setattr(analysis.kickoff, "claude_key", lambda: "test-only")
    monkeypatch.setattr(analysis.kickoff.meko, "enabled", lambda: False)
    monkeypatch.setattr(analysis.kickoff, "view", lambda at: {"at": at})
    run = Mock(return_value={"trace": {"langfuse_url": "private", "langfuse_id": "private"}})
    monkeypatch.setattr(analysis.kickoff, "investigate", run)
    origin = f"https://{site.SITE}"
    return TestClient(site.app, base_url=origin, headers={"Origin": origin}), run


def test_budget_counts_paid_starts_not_free_checks_or_invalid_requests(public, monkeypatch):
    client, run = public
    monkeypatch.setattr(analysis, "time", lambda: 100)
    assert client.post(URL, json={**ASK, "previous_at": 3667}).status_code == 422
    other = {"Origin": "https://other.example"}
    assert client.post(URL, json=ASK, headers=other).status_code == 403
    assert client.post(URL, json={**ASK, "claude": False}).status_code == 200
    assert not analysis.LEDGER.exists()
    assert client.post(URL, json=ASK).json() == {"trace": {}}
    assert client.post(URL, json=ASK).status_code == 429
    monkeypatch.setattr(analysis, "time", lambda: 105)
    run.side_effect = RuntimeError("provider failed")
    assert client.post(URL, json=ASK).status_code == 502
    monkeypatch.setattr(analysis, "time", lambda: 600)
    assert client.post(URL, json=ASK).status_code == 429
    assert run.call_count == 3
    assert client.get("/kickoff-api/replay?at=3660").json()["enabled"] == {
        "claude": False,
        "modal": False,
    }
    run.side_effect = None
    assert client.post(URL, json={**ASK, "claude": False}).status_code == 200


def test_no_paid_execution_without_writable_ledger(public, monkeypatch, tmp_path):
    client, run = public
    monkeypatch.setattr(analysis, "LEDGER", tmp_path / "missing" / "calls.sqlite")
    assert client.post(URL, json=ASK).status_code == 429
    scenario = {"at": 3663, "index": 2409, "shift": 1, "delay": 0, "engine": "modal"}
    assert client.post("/kickoff-api/simulate", json=scenario).status_code == 503
    run.assert_not_called()
