"""Replay analysis endpoints shared by the public site wrapper and the main API.

Paid access fails closed: a positive call limit, the Claude SDK, an enabled
flag plus key, and a writable ledger are all required. Local check and CPU
simulation stay free.
"""

import os
import sqlite3
from contextlib import closing
from pathlib import Path
from threading import BoundedSemaphore
from time import time

from fastapi import APIRouter, HTTPException, Query, Request, Response

from src.api import kickoff

router = APIRouter()

LEDGER = Path(os.getenv("PANNA_ANALYSIS_LEDGER", "/data/requests.sqlite"))
LIMIT = int(os.getenv("PANNA_PUBLIC_CLAUDE_CALLS", "0"))
ORIGINS = [
    o.strip()
    for o in os.getenv(
        "PANNA_ANALYSIS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,"
        "http://localhost:3101,http://127.0.0.1:3101,"
        "https://panna.sportwarren.com",
    ).split(",")
    if o.strip()
]
_cpu = BoundedSemaphore(1)


def _available(*, reserve: bool = False) -> bool:
    """Count starts, not successes. Fail closed and keep the count across restarts."""
    if LIMIT <= 0 or not kickoff.claude_key():
        return False
    try:
        with closing(sqlite3.connect(LEDGER, timeout=1)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS calls (started REAL NOT NULL)")
            count, last = db.execute("SELECT count(*), max(started) FROM calls").fetchone()
            if count >= LIMIT:
                return False
            if reserve:
                now = time()
                if last is not None and now - last < 5:
                    raise HTTPException(429, "Wait a few seconds before asking Claude again.")
                db.execute("INSERT INTO calls VALUES (?)", (now,))
            return True
    except sqlite3.Error:
        return False


def check_origin(request: Request) -> None:
    """Writes must arrive from an explicitly allowed frontend origin."""
    if request.method == "POST" and request.headers.get("origin") not in ORIGINS:
        raise HTTPException(403, "Open the Panna replay to run a check.")


@router.get("/replay")
def replay(response: Response, at: int = Query(ge=3660, le=3670)):
    response.headers["Cache-Control"] = "no-store"
    return {**kickoff.view(at), "enabled": {"claude": _available(), "modal": False}}


@router.post("/investigate")
def ask(response: Response, body: kickoff.Ask):
    response.headers["Cache-Control"] = "no-store"
    answer = kickoff.run_investigation(body, reserve=lambda: _available(reserve=True))
    trace = answer.get("trace", {})
    trace.pop("langfuse_url", None)
    trace.pop("langfuse_id", None)
    return answer


@router.post("/simulate")
def simulate(response: Response, body: kickoff.Scenario):
    response.headers["Cache-Control"] = "no-store"
    if body.engine != "cpu":
        raise HTTPException(503, "This replay uses local CPU only.")
    if not _cpu.acquire(blocking=False):
        raise HTTPException(429, "Simulation busy. Try again in a moment.")
    try:
        return kickoff.run(body)
    finally:
        _cpu.release()
