"""A ten-second, seekable extract of Arsenal v Fulham, 30 November 2003."""

from functools import lru_cache
from math import fsum

from src.events.schema import Event, EventType, Team
from src.ingest import StatsBombAdapter

START = 61 * 60
END = START + 10


@lru_cache(maxsize=1)
def _fixture() -> tuple[Event, ...]:
    result = StatsBombAdapter().fetch(2, 44, 3749192)
    if not result or not result.events:
        raise RuntimeError("StatsBomb match 3749192 unavailable")
    return tuple(result.events)


def _shot(event: Event) -> dict:
    meta = event.metadata
    frame = meta["shot_frame"]
    keeper = next((p for p in frame if p["keeper"] and not p["teammate"]), None)
    return {
        "id": meta["provider_event_id"],
        "index": meta["provider_index"],
        "at": event.timestamp_seconds,
        "player": event.player,
        "x": event.position.x,
        "y": event.position.y,
        "outcome": meta["provider_outcome"],
        "xg": meta.get("xg_provider"),
        "keeper": {"x": keeper["x"], "y": keeper["y"]} if keeper else None,
        "frame": frame,
    }


def snapshot(at: int) -> dict:
    """Cut the event ledger *before* counting or looking up evidence, even after rewind."""
    if not START <= at <= END:
        raise ValueError("Outside the double-save replay")
    shots = [
        _shot(e)
        for e in _fixture()
        if e.timestamp_seconds <= at
        and e.team == Team.HOME
        and e.type in (EventType.SHOT, EventType.GOAL)
        and not e.metadata.get("position_estimated")
        and e.metadata.get("provider_type") == "Shot"
    ]
    if not shots:
        raise RuntimeError("No located Arsenal shots in replay")
    total = None
    if all(s["xg"] is not None for s in shots):
        total = round(fsum(s["xg"] for s in shots), 2)
    return {
        "at": at,
        "shots": shots,
        "saves": sum(s["outcome"] in ("Saved", "Saved To Post") for s in shots),
        "off_target": sum(s["outcome"] == "Off T" for s in shots),
        "xg": total,
    }


def shot_at(state: dict, index: int) -> dict | None:
    return next((s for s in state["shots"] if s["index"] == index), None)
