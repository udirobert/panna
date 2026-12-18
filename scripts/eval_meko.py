"""ContextCon eval: cold vs warm investigation cost through Meko memory.

Run with the TokenRouter + free Gemini env (see docs/contextcon.md):

    PANNA_LLM_BASE_URL=https://api.tokenrouter.io \
    PANNA_CLAUDE_MODEL=gemini/gemini-3.5-flash-lite \
    ANTHROPIC_API_KEY=<tr_ key> \
    .venv/bin/python scripts/eval_meko.py [--at 3667] [--out eval.json]

Phase 1 (cold): every question investigated with no recalled memory, but
verdicts are still written back — this seeds the datapack and doubles as the
token baseline. Phase 2 (warm): the same questions recall those notes into
the PLAN payload. Compares tokens, reported cost and latency per question.
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Env must be set before src.investigate reads PANNA_CLAUDE_MODEL at import.
from dotenv import dotenv_values  # noqa: E402

# Assign, don't setdefault: a stale TOKENROUTER_API_KEY in the shell env
# (e.g. an old sk- key) must not shadow the gateway key in this file.
# GEMINI_API_KEY is deliberately not loaded — Claude Code routes to Google
# directly when it is present.
_meko_env = dotenv_values(Path(__file__).resolve().parents[1] / ".env.meko.local")
for k in ("MEKO_API_KEY", "MEKO_MCP_URL", "PANNA_MEKO", "TOKENROUTER_API_KEY"):
    if _meko_env.get(k):
        os.environ[k] = _meko_env[k]

from src import kickoff, meko  # noqa: E402
from src.investigate import investigate  # noqa: E402

QUESTIONS = [
    ("Did the keeper face a double save?", False),
    ("Who tested Van der Sar most?", False),
    ("Was it finishing or defending that cost Arsenal?", True),
    ("What was the biggest chance of the move?", False),
    ("Did the keeper or the defence lose them the clean sheet?", True),
    ("Who made Van der Sar work hardest?", False),
    ("How heavy was the pressure late on?", False),
    ("Did Van der Sar face a double save?", False),
]


def api_key() -> str:
    # Gateways take their own key; Anthropic takes ANTHROPIC_API_KEY.
    if (
        os.environ.get("PANNA_LLM_BASE_URL", "https://api.anthropic.com").rstrip("/")
        != "https://api.anthropic.com"
    ):
        tr = os.environ.get("TOKENROUTER_API_KEY", "").strip()
        if tr:
            return tr
    return os.environ.get("ANTHROPIC_API_KEY", "").strip()


def tokens(answer: dict) -> tuple[int, int]:
    inp = out = 0
    for step in answer.get("trace", {}).get("steps", []):
        inp += step.get("input_tokens") or 0
        out += step.get("output_tokens") or 0
    return inp, out


def run_phase(state: dict, key: str, warm: bool) -> list[dict]:
    rows = []
    for question, challenge in QUESTIONS:
        memory = meko.recall(question, state["at"]) if warm else []
        answer = None
        for attempt in range(3):
            try:
                answer = investigate(
                    state, question, challenge, True, api_key=key, memory=memory or None
                )
                break
            except Exception as exc:
                if attempt == 2:
                    print(f"  !! {question[:40]} failed 3x: {exc}")
                else:
                    time.sleep(5 * (attempt + 1))
        if answer is None:
            rows.append(
                {
                    "question": question,
                    "challenge": challenge,
                    "recalled": len(memory),
                    "verified": False,
                    "error": True,
                }
            )
            continue
        meko.remember(question, state["at"], answer)
        inp, out = tokens(answer)
        trace = answer.get("trace", {})
        rows.append(
            {
                "question": question,
                "challenge": challenge,
                "recalled": len(memory),
                "verified": trace.get("verified"),
                "input_tokens": inp,
                "output_tokens": out,
                "cost_usd": trace.get("cost_usd"),
                "elapsed_ms": trace.get("elapsed_ms"),
                "verdict": answer.get("verdict"),
            }
        )
        print(
            f"  [{'warm' if warm else 'cold'}] {question[:44]:46} "
            f"mem={len(memory)} tok={inp}+{out} ${trace.get('cost_usd')} "
            f"{trace.get('elapsed_ms')}ms verified={trace.get('verified')}"
        )
    return rows


def summarize(rows: list[dict]) -> dict:
    return {
        "questions": len(rows),
        "verified": sum(1 for r in rows if r.get("verified")),
        "errors": sum(1 for r in rows if r.get("error")),
        "input_tokens": sum(r.get("input_tokens") or 0 for r in rows),
        "output_tokens": sum(r.get("output_tokens") or 0 for r in rows),
        "total_tokens": sum(
            (r.get("input_tokens") or 0) + (r.get("output_tokens") or 0) for r in rows
        ),
        "cost_usd": round(sum(r.get("cost_usd") or 0 for r in rows), 6),
        "elapsed_ms": sum(r.get("elapsed_ms") or 0 for r in rows),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--at", type=int, default=3667)
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    key = api_key()
    if not key:
        sys.exit("Set ANTHROPIC_API_KEY or TOKENROUTER_API_KEY.")
    if not meko.enabled():
        print("warning: Meko disabled — warm phase will recall nothing", file=sys.stderr)

    state = kickoff.snapshot(args.at)
    print(f"fixture at {args.at} — {len(state['shots'])} shots visible\n")

    print("Phase 1 — cold (no recall, no write-back):")
    cold = run_phase(state, key, warm=False)
    print("\nPhase 2 — warm (Meko recall + write-back):")
    warm = run_phase(state, key, warm=True)

    result = {
        "model": os.environ.get("PANNA_CLAUDE_MODEL", "claude-sonnet-4-6"),
        "base_url": os.environ.get("PANNA_LLM_BASE_URL", "https://api.anthropic.com"),
        "at": args.at,
        "cold": {"summary": summarize(cold), "rows": cold},
        "warm": {"summary": summarize(warm), "rows": warm},
    }
    c, w = result["cold"]["summary"], result["warm"]["summary"]
    print("\n=== summary ===")
    print(f"cold: {c['total_tokens']} tokens, ${c['cost_usd']}, {c['elapsed_ms']}ms")
    print(f"warm: {w['total_tokens']} tokens, ${w['cost_usd']}, {w['elapsed_ms']}ms")
    if c["total_tokens"]:
        print(
            f"delta: {w['total_tokens'] - c['total_tokens']:+d} tokens "
            f"({(w['total_tokens'] - c['total_tokens']) / c['total_tokens']:+.1%})"
        )

    if args.out:
        Path(args.out).write_text(json.dumps(result, indent=1))
        print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
