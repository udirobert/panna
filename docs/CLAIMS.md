# CLAIMS — what is real and what is staged

This ledger describes the broadcast application unless a section says otherwise. `GET /status` reports runtime availability for that application.

## Real — running in this codebase today

| Component | Where | Notes |
|---|---|---|
| Deterministic event engine | `src/events/generator.py` | ~1.5k seeded events/match; same seed → same match |
| Stats engine | `src/models/` | xG, PPDA, momentum, influence, formation effectiveness — plain code, tested |
| Verifier gate | `src/agents/verifier.py` | deterministic recount; verifies/repairs/rejects every broadcast item |
| Producer console | `src/api/routes/producer.py`, `frontend/app/producer/` | hold queue, approve/kill, "why?" per check |
| Live replay | `src/api/session.py`, `src/api/routes/stream.py` | controllable SSE broadcast clock: play/pause/seek/speed/fail/recover |
| Failure choreography | `MatchSession.fail/recover` | specialist clusters darken; peers flush traces on recovery |
| Foundry integration | `src/foundry/` | MAF tool-loop analyst + Booth/Verdict narration; traced spans at `/agentic/tracing/{match}` |
| Keyless auth | `src/foundry/client.py`, `azure/panna-aca.bicep` | Entra/managed-identity path when no API key; role assignment in Bicep |
| Cost guard | `MatchSession.add_viewer/remove_viewer` | matchday auto-pauses when the last viewer leaves; resumes on return |
| Cost ledger | `/status` | per-match span count, tokens in/out, list-price estimate |
| MCP tools | `src/mcp_server.py` | 6 read tools incl. `verify_line` — the auditor callable from Copilot/Claude |
| Red-team harness | `src/redteam.py`, `panna-run redteam` | planted attacks → `reports/verifier-redteam.md` |
| Shareable case file | `/share/{match}` | seeded URL reproduces the exact match |
| Audio-description feed | `src/events/audio.py`, `?audience=ad` | text AD generated deterministically from event positions/outcomes — always on, verifiable by construction |
| Audience modes | `src/feed.py`, `?audience=kids` | deterministic jargon-free rewrite; `analyst` = the structural feed (evidence + verdicts already on every line) |
| Multilingual feeds | `src/foundry/translate.py`, `?lang=` | real when `TRANSLATOR_*` is configured; applied per-connection after the gate, labelled `translation=translator`/`original` honestly |
| Translation integrity | `translation_intact` in `src/feed.py` | post-translation recount: numbers must survive verbatim (incl. Arabic-Indic digits), names must survive, else the verified original airs |
| Clean-language gate | `_BANNED_RE` in `src/agents/verifier.py` | betting terms, certainty claims and real-world league marks are rejected outright, never repairable |
| Wording-strength gate | `_CAUSAL_RE` in `src/agents/verifier.py` | causal claims ("because", "cost them") need counterfactual evidence we don't produce — fail closed until a sim model exists |
| Number attribution | `event_xg_set` in `src/agents/verifier.py` | insights that cite evidence must source their decimals from the cited events or engine stats, not anywhere in the ledger |
| Audit ledger | `src/audit.py` | every verdict, air/suppress outcome and producer decision appended to JSONL (`PANNA_AUDIT_PATH`, default `reports/audit.jsonl`, `PANNA_AUDIT=off` disables); fail-soft — audit can never break the broadcast |
| Spoken audio | `src/foundry/speech.py`, `POST /audio/speak` | real when `SPEECH_KEY`+`SPEECH_REGION` (or `SPEECH_AUTH=entra`) is configured; 503s honestly otherwise, text AD feed is the always-on fallback |

## Staged — described, not wired (yet)

| Component | Status |
|---|---|
| Azure Event Hubs ingestion | Stream is the in-process SSE clock; Event Hubs is the swap-in transport for real feeds |
| Translator service account | The client + caching + fallbacks are wired and tested; needs a Translator resource (key or Entra) in the environment |
| Speech service account | The client + `/audio/speak` route are wired and tested; needs a Speech resource (key or Entra) in the environment |
| Durable audit store | `src/audit.py` is file-backed JSONL today; Cosmos/Postgres behind the same `AuditLedger` protocol is the next step |
| Multi-match matchday | Sessions are per-match; a Personal Director across matches is the natural extension |

## Broadcast scope and limits

- The original Inside the Game demo used seeded synthetic matches. The current broadcast also accepts provider events through `POST /matches/ingest`.
- The Verifier bounds numbers, not taste: wording quality is the Booth's
  job, factual grounding is the Gate's.

## Investigate — real-match replay (Ask the Cottage)

See [ask-the-cottage.md](ask-the-cottage.md). Investigate displays provider
xG separately from Panna's broadcast model. It checks numeric tokens and
visible event indices, not the truth of every interpretation. Pre-shot xG
cannot establish save difficulty. The replay is served by the main API at
`/matches/sb_3749192/analysis/*` and shares one StatsBomb ledger with the
broadcast (`GET /matches/resolve/sb_3749192`, `/?match=sb_3749192&at=3660`).

- **Local check** is free and deterministic: it selects relevant checks
  from the same seven read-only checks available to Claude.
- **Ask Claude / Challenge / Reassess** are explicit paid actions: Claude
  plans which of those same checks to run inside a fixed two-turn SDK
  workflow, then explains the verdict. On the main API they also require
  `PANNA_PUBLIC_CLAUDE_CALLS>0` and a writable `PANNA_ANALYSIS_LEDGER`;
  the allowance is shared and fail-closed.
- Langfuse tracing is opt-in. On 17 December 2026, a live Claude run at
  61:07 matched the trace in Langfuse Cloud, including both generations,
  three evidence checks and the citation check. The automated export test
  uses a local receiver and needs no cloud credentials.
