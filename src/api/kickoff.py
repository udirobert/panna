"""Loopback-only API for the kickoff() replay demo.

Deliberately separate from src.api.main: no Azure/Foundry imports, narrow CORS,
and a hard origin check on writes. Nothing here calls a paid service unless the
caller opts in per request and the matching env flag is set.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from threading import Lock
from time import perf_counter
from typing import Annotated, Literal

from dotenv import dotenv_values
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from src import meko
from src.investigate import ClaudeSDKClient, investigate
from src.keeper import policy, simulate
from src.kickoff import shot_at, snapshot

app = FastAPI(title="Panna Kickoff")

ORIGINS = ["http://localhost:3101", "http://127.0.0.1:3101"]
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "testserver"],
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.middleware("http")
async def local_only(request: Request, call_next):
    if request.method == "POST" and request.headers.get("origin") not in (None, *ORIGINS):
        return JSONResponse({"detail": "Local demo only"}, status_code=403)
    return await call_next(request)


class Clock(BaseModel):
    at: int = Field(ge=3660, le=3670)


class Ask(Clock):
    question: str = Field(min_length=1, max_length=300)
    challenge: bool = False
    claude: bool = False
    previous: str | None = Field(default=None, min_length=1, max_length=500)
    previous_at: int | None = Field(default=None, ge=3660, le=3670)


class Scenario(Clock):
    index: int
    shift: float = Field(ge=-2, le=2)
    delay: int = Field(ge=0, le=200)
    engine: Literal["cpu", "modal"] = "cpu"


LOCAL_CONFIG = Path(__file__).resolve().parents[2] / ".env.kickoff.local"
_investigation = Lock()


def claude_key() -> str:
    if ClaudeSDKClient is None:
        return ""
    values = dotenv_values(LOCAL_CONFIG, interpolate=False) if LOCAL_CONFIG.is_file() else {}
    if "PANNA_CLAUDE" in os.environ:
        return (
            os.getenv("ANTHROPIC_API_KEY", "").strip() if os.environ["PANNA_CLAUDE"] == "1" else ""
        )
    return (
        (values.get("ANTHROPIC_API_KEY") or "").strip() if values.get("PANNA_CLAUDE") == "1" else ""
    )


def enabled() -> dict:
    return {"claude": bool(claude_key()), "modal": os.getenv("PANNA_MODAL") == "1"}


def view(at: int) -> dict:
    try:
        return snapshot(at)
    except RuntimeError as exc:
        raise HTTPException(503, "Match unavailable. Check connection and retry.") from exc


@app.get("/replay")
def replay(at: Annotated[int, Query(ge=3660, le=3670)]):
    return {**view(at), "enabled": enabled()}


@app.post("/investigate")
def ask(body: Ask):
    return run_investigation(body)


def run_investigation(body: Ask, reserve: Callable[[], bool] | None = None):
    if not body.question.strip():
        raise HTTPException(422, "Enter a football question.")
    if (body.previous is None) != (body.previous_at is None) or (
        body.previous_at is not None and body.previous_at > body.at
    ):
        raise HTTPException(422, "The previous verdict must be visible at this replay time.")
    key = claude_key() if body.claude else ""
    if body.claude and not key:
        raise HTTPException(503, "Claude is not configured.")
    state = view(body.at)
    if body.claude and not _investigation.acquire(blocking=False):
        raise HTTPException(429, "Claude is still checking the previous question.")
    try:
        if body.claude and reserve is not None and not reserve():
            raise HTTPException(429, "Public Claude allowance unavailable. Choose Local check.")
        context = {}
        if body.claude and body.previous:
            context["previous"] = {"at": body.previous_at, "verdict": body.previous}
        if body.claude:
            memory = meko.recall(body.question.strip(), body.at)
            if memory:
                context["memory"] = memory
        answer = investigate(
            state, body.question.strip(), body.challenge, body.claude, api_key=key, **context
        )
        if body.claude:
            meko.remember(body.question.strip(), body.at, answer)
        return answer
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(
            502, "The answer didn't match the evidence. Try again or use Local check."
        ) from exc
    except Exception as exc:
        raise HTTPException(502, "Claude couldn't finish this check. Try Local check.") from exc
    finally:
        if body.claude:
            _investigation.release()


@app.post("/simulate")
def run(body: Scenario):
    shot = shot_at(view(body.at), body.index)
    if not shot or not shot["keeper"]:
        raise HTTPException(404, "No visible keeper frame for this shot.")
    start = perf_counter()
    if body.engine == "modal":
        if not enabled()["modal"]:
            raise HTTPException(503, "Modal is not configured.")
        from src import kickoff_modal

        try:
            result = kickoff_modal.remote_run(shot, body.shift, body.delay)
        except kickoff_modal.BusyError as exc:
            raise HTTPException(429, "A remote simulation is already running.") from exc
        except Exception as exc:
            raise HTTPException(502, "Modal failed. Switch to local CPU.") from exc
    else:
        result = simulate(shot, body.shift, body.delay, policy(shot))
    return {
        **result,
        "elapsed_ms": round((perf_counter() - start) * 1000, 1),
        "engine": body.engine,
    }
