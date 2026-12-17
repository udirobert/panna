"""Replay and model invariants; no provider, GPU or API credentials required."""

import json
from copy import deepcopy
from unittest.mock import MagicMock

import httpx
import pytest

np = pytest.importorskip("numpy")
ResultMessage = pytest.importorskip("claude_agent_sdk").ResultMessage

from src import investigate, kickoff, kickoff_tracing  # noqa: E402
from src.ingest import StatsBombAdapter  # noqa: E402
from src.keeper import policy, simulate  # noqa: E402


def _attempt(index, minute, second, player, outcome, xg):
    return {
        "id": f"provider-{index}",
        "index": index,
        "timestamp": f"00:{minute - 45:02d}:{second:02d}.500",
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
def ledger(monkeypatch):
    attempts = [
        _attempt(101, 56, 1, "Early Shooter", "Off T", 0.224),
        _attempt(202, 61, 3, "First Shooter", "Saved", 0.104),
        _attempt(303, 61, 7, "Later Shooter", "Saved", 0.086),
    ]
    adapter = StatsBombAdapter(transport=httpx.MockTransport(lambda _: pytest.fail("Network")))
    events = adapter.to_events(attempts, "Arsenal", "Fulham").events
    monkeypatch.setattr(kickoff, "_fixture", lambda: events)
    return events


def test_rewind_filters_frames_citations_and_xg_before_aggregation(ledger):
    for second, saves, xg in [(0, 0, 0.22), (3, 1, 0.33), (7, 2, 0.41), (6, 1, 0.33)]:
        state = kickoff.snapshot(3660 + second)
        assert (state["saves"], state["xg"]) == (saves, xg)
        if second < 7:
            assert not kickoff.shot_at(state, 303)
            answer = investigate.investigate(state, "Keeping a clean sheet?", False, False)
            assert "Later Shooter" not in json.dumps([state, answer])
            assert all(303 not in fact["indices"] for fact in answer["facts"])
    assert kickoff.shot_at(state, 202)["id"] == "provider-202"
    assert kickoff.shot_at(state, 202)["keeper"] == {"x": 118, "y": 40}
    challenge = investigate.investigate(state, "Defending?", True, False)
    assert challenge["facts"][0]["indices"] == [101]


def test_unknown_xg_is_not_zero_or_a_heuristic(ledger):
    del ledger[0].metadata["xg_provider"]
    state = kickoff.snapshot(3663)
    assert state["xg"] is None
    result = investigate.investigate(state, "Biggest chance?", False, False)
    assert "Cannot rank" in result["facts"][0]["text"]


def test_paired_reach_has_common_draws_and_only_delays_the_alternative(ledger):
    shot = kickoff.snapshot(3663)["shots"][-1]
    assert policy(shot) == pytest.approx(0)
    same = simulate(shot, 0, 0, policy(shot))
    assert 0 < same["baseline"] < 1
    assert same["baseline"] == same["alternate"] == same["reference"] == same["curve"][40]
    delayed = simulate(shot, 0, 200, policy(shot))
    assert delayed["alternate"] < same["alternate"]
    assert delayed["curve"] == same["curve"]
    assert simulate(shot, 1, 0, policy(shot))["alternate"] == same["curve"][60]
    mirror = deepcopy(shot)
    shot["y"], mirror["y"] = 50, 30
    assert policy(shot) == pytest.approx(-policy(mirror))
    mirror["keeper"] = None
    with pytest.raises(ValueError, match="Keeper"):
        simulate(mirror, 0, 0, 0)


def test_sdk_chooses_visible_facts_without_access_to_the_ledger(ledger, monkeypatch):
    prompts = []
    replies = iter(
        [
            ('```json\n{"tools":["player","biggest"],"player":"First Shooter"}\n```\nNotes', 0.004),
            ("The keeper intervened, but the biggest chance (0.22 xG) went wide.", 0.011),
        ]
    )

    class MockSession:
        def __init__(self, options):
            assert options.tools == [] and not options.setting_sources and options.strict_mcp_config
            assert options.env["ANTHROPIC_API_KEY"] == "dummy-local"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def query(self, prompt):
            assert "dummy-local" not in prompt and "Later Shooter" not in prompt
            prompts.append(json.loads(prompt))

        async def receive_response(self):
            result, total = next(replies)
            yield ResultMessage(
                subtype="success",
                duration_ms=1,
                duration_api_ms=1,
                is_error=False,
                num_turns=1,
                session_id="test",
                result=result,
                total_cost_usd=total,
            )

    monkeypatch.setattr(investigate, "ClaudeSDKClient", MockSession)
    traces = MagicMock()
    traces.start_observation.return_value.trace_id = "a" * 32
    monkeypatch.setattr(kickoff_tracing, "_connection", lambda: (traces, None))
    result = investigate.investigate(
        kickoff.snapshot(3663), "First Shooter?", False, True, api_key="dummy-local"
    )
    assert result["source"] == "claude"
    assert result["trace"]["cost_usd"] == 0.011
    assert result["trace"]["langfuse_id"] == "a" * 32
    assert "langfuse_url" not in result["trace"]
    assert result["trace"]["steps"][-1]["cost_usd"] == 0.007
    assert result["facts"][0]["indices"] == [202]
    assert "0.10 xG" in prompts[1]["evidence"][0]
    assert "shots" not in prompts[0]
    root = traces.start_observation.return_value
    root.end.assert_called_once()
    assert [call.kwargs["as_type"] for call in root.start_observation.call_args_list] == [
        "generation",
        "tool",
        "tool",
        "tool",
        "generation",
        "guardrail",
    ]
    assert "dummy-local" not in str(traces.mock_calls)
    assert "First Shooter?" not in str(traces.mock_calls)


def test_validation_distinguishes_numbers_units_and_hidden_events(ledger):
    state = kickoff.snapshot(3663)
    facts = [investigate._evidence(state, "biggest", None)]
    assert investigate._verified("At 56:01, the chance was 0.22 xG.", facts, state)
    for claim in ("1 save", "0.22%", "56:02", "0.25 xG", "22 shots"):
        assert not investigate._verified(claim, facts, state)
    keeper = [investigate._evidence(state, "keeper", None)]
    assert investigate._verified("2 attempts overall", keeper, state)
    assert not investigate._verified("2 saves overall", keeper, state)
    facts[0]["indices"].append(303)
    assert not investigate._verified("The keeper is busy.", facts, state)
    with pytest.raises(ValueError, match="future"):
        investigate.investigate(state, "What changed?", False, True, previous={"at": 3667})


def test_saves_leader_includes_ties_after_second_save(ledger):
    for clock, expected in [(3663, [202]), (3667, [303, 202])]:
        answer = investigate.investigate(
            kickoff.snapshot(clock), "Who tested him most?", False, False
        )
        assert answer["facts"][0]["indices"] == expected
