"""Main API replay integration: one Highbury ledger feeds broadcast + analysis.

Provider fetch is mocked; no network, Claude, Modal or Foundry calls.
"""

from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

import src.kickoff as kickoff
from src.api.main import app
from src.api.routes import analysis, matches
from src.ingest import StatsBombAdapter
from src.kickoff import MATCH_ID

c = TestClient(app)
ORIGIN = {"Origin": "http://localhost:3000"}
BASE = f"/matches/{MATCH_ID}/analysis"


def _attempt(index, minute, second, player, outcome, xg):
    return {
        "id": f"provider-{index}",
        "index": index,
        "timestamp": "00:00:00.000",
        "minute": minute,
        "second": second,
        "player": {"name": player},
        "team": {"name": "Arsenal"},
        "type": {"name": "Shot"},
        "location": [105, 40],
        "shot": {
            "outcome": {"name": outcome},
            "statsbomb_xg": xg,
            "freeze_frame": [
                {
                    "position": {"name": "Goalkeeper"},
                    "teammate": teammate,
                    "location": [x, 40],
                }
                for teammate, x in [(True, 2), (False, 118)]
            ],
        },
    }


@pytest.fixture
def highbury(monkeypatch):
    attempts = [
        _attempt(101, 56, 1, "Early Shooter", "Off T", 0.224),
        _attempt(202, 61, 3, "First Shooter", "Saved", 0.104),
        _attempt(303, 61, 7, "Later Shooter", "Saved", 0.086),
    ]
    result = StatsBombAdapter().to_events(attempts, "Arsenal", "Fulham", match_id="3749192")
    calls = []

    def fake_fetch(self, competition_id, season_id, match_id, refresh=False):
        calls.append((competition_id, season_id, match_id, refresh))
        return result

    monkeypatch.setattr(StatsBombAdapter, "fetch", fake_fetch)
    monkeypatch.setattr(matches, "_prebuild_session", lambda cfg: None)
    monkeypatch.setattr(kickoff, "_match", None)
    monkeypatch.setattr(analysis.kickoff.meko, "enabled", lambda: False)
    for store in (matches._MATCHES, matches._CONFIGS, matches._PROVENANCE):
        store.pop(MATCH_ID, None)
    yield calls
    for store in (matches._MATCHES, matches._CONFIGS, matches._PROVENANCE):
        store.pop(MATCH_ID, None)


def test_analysis_replay_rewind_and_resolve_share_one_ledger(highbury):
    r = c.get(f"{BASE}/replay", params={"at": 3667}, headers=ORIGIN)
    assert r.status_code == 200
    body = r.json()
    assert body["match_id"] == MATCH_ID
    assert len(body["shots"]) == 3
    assert body["saves"] == 2

    r0 = c.get(f"{BASE}/replay", params={"at": 3660}, headers=ORIGIN)
    assert r0.status_code == 200
    rewind = r0.json()
    assert len(rewind["shots"]) == 1
    assert all(s["at"] <= 3660 for s in rewind["shots"])
    assert not any(s["index"] == 303 for s in rewind["shots"])
    assert highbury == [(2, 44, 3749192, False)]

    r = c.get(f"/matches/resolve/{MATCH_ID}", headers=ORIGIN)
    assert r.status_code == 200
    data = r.json()
    assert data["data_source"]["provider"] == "statsbomb-open-data"
    assert data["event_count"] == 3
    assert highbury == [(2, 44, 3749192, False)]
    assert matches._MATCHES[MATCH_ID][0].match_id == MATCH_ID

    share = c.get(f"/share/{MATCH_ID}").text
    assert "statsbomb-open-data" in share
    assert "SYNTHETIC" not in share and "SEED" not in share
    recap = c.get(f"/recap/{MATCH_ID}").json()
    assert recap["structured"]["formations"] is None


def test_analysis_local_check_cpu_simulate_and_origin_guard(highbury):
    payload = {"at": 3663, "question": "keeper or defence?", "challenge": True}
    r = c.post(f"{BASE}/investigate", json=payload, headers=ORIGIN)
    assert r.status_code == 200
    assert r.json()["source"] == "local"

    sim = {"at": 3663, "index": 202, "shift": 1, "delay": 0, "engine": "cpu"}
    r = c.post(f"{BASE}/simulate", json=sim, headers=ORIGIN)
    assert r.status_code == 200
    assert r.json()["engine"] == "cpu"

    foreign = {"Origin": "https://evil.example"}
    assert c.post(f"{BASE}/investigate", json=payload, headers=foreign).status_code == 403
    assert c.post(f"{BASE}/investigate", json=payload).status_code == 403
    modal = c.post(f"{BASE}/simulate", json={**sim, "engine": "modal"}, headers=ORIGIN)
    assert modal.status_code == 503


def test_paid_claude_requires_allowance_and_scrubs_trace(highbury, monkeypatch, tmp_path):
    monkeypatch.setattr(analysis, "LEDGER", tmp_path / "calls.sqlite")
    monkeypatch.setattr(analysis, "LIMIT", 1)
    monkeypatch.setattr(analysis.kickoff, "claude_key", lambda: "dummy")
    investigate = Mock(
        return_value={
            "at": 3660,
            "source": "claude",
            "verdict": "ok",
            "facts": [],
            "trace": {"langfuse_url": "private", "langfuse_id": "private"},
        }
    )
    monkeypatch.setattr(analysis.kickoff, "investigate", investigate)

    ask = {"at": 3660, "question": "Who gets the credit?", "claude": True}
    assert c.post(f"{BASE}/investigate", json=ask).status_code == 403  # missing origin
    r = c.post(f"{BASE}/investigate", json=ask, headers=ORIGIN)
    assert r.status_code == 200
    assert r.json()["trace"] == {}
    investigate.assert_called_once()

    monkeypatch.setattr(analysis, "time", lambda: 100 + 6)
    assert c.post(f"{BASE}/investigate", json=ask, headers=ORIGIN).status_code == 429
    assert investigate.call_count == 1


def test_generate_rejects_provider_ids(highbury):
    r = c.post("/matches/generate?match_id=sb_fake&seed=1")
    assert r.status_code == 400


def test_ingest_highbury_refresh_uses_shared_fixture(highbury):
    r = c.post(
        "/matches/ingest",
        json={"provider": "statsbomb", "match_id": "3749192", "refresh": True},
    )
    assert r.status_code == 200
    assert r.json()["match_id"] == MATCH_ID
    assert highbury == [(2, 44, 3749192, True)]
