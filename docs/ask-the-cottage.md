# Ask the Cottage — Anthropic kickoff() entry

> Why is it still goalless? Panna lets a fan question Claude, inspect each
> cited shot on the pitch, then challenge the answer when two saves change
> the evidence four seconds apart.

Built for the [kickoff() brief](https://github.com/malgamves/cottage-classico#3-ask-the-cottage-set-by-anthropic).
This is a **historical replay** — not a live feed — of Arsenal 0–0 Fulham,
Highbury, 30 Nov 2003 (StatsBomb match 3749192), focused on the ten seconds
61:00–61:10 around the double save.

Event data: [StatsBomb Open Data](https://github.com/statsbomb/open-data),
subject to the provider terms.

<img src="../frontend/public/statsbomb-open-data.png" width="110" alt="StatsBomb Open Data" />

## Run it

From the repo root, in two terminals (reuse an existing `.venv` if present):

```bash
uv venv --python 3.12 .venv          # only if .venv does not already exist
uv pip install --python .venv/bin/python -r requirements-kickoff.txt pytest
npm ci --prefix frontend
.venv/bin/uvicorn src.api.kickoff:app --host 127.0.0.1 --port 8101
```

```bash
npm --prefix frontend run dev -- --hostname 127.0.0.1 --port 3101
```

Open http://127.0.0.1:3101/investigate. The first fetch downloads the match
from GitHub, then serves it from the local ingest cache.

## Ask

Local check is free and deterministic. It selects relevant checks from the
same seven available to Claude. Enter submits locally.

Only **Ask Claude**, **Challenge via Claude** and **Reassess with Claude**
use paid model calls. To enable them, set `PANNA_CLAUDE=1`
and `ANTHROPIC_API_KEY` either in the ignored `.env.kickoff.local` file or in
the API process environment (process flags take precedence).

## Two-minute demo

1. At **61:00** click **Ask Claude** for "How is this still goalless?" — 15 attempts, 8 saves.
2. Open **How Claude checked**, then pick a cited time to highlight the shot.
3. Play forward: Van der Sar denies Bergkamp at **61:03** and Ljungberg at **61:07** —
   17 attempts, 10 saves, 7 off target.
4. Claude's earlier verdict stays pinned; `Reassess with Claude` sends the
   previous verdict back with the new evidence.
5. Select **Was it poor finishing?** and press **Challenge via Claude**. Compare
   off-target shots with keeper workload.
6. Rewind to 61:00 — the Claude answer from the future is discarded and the
   local read returns.

## How Claude checks

[The API](../src/api/kickoff.py) exposes a clock-limited replay snapshot
built by [the replay](../src/kickoff.py). [The analyst](../src/investigate.py)
runs a two-turn Claude Agent SDK workflow: the model plans which of seven
read-only checks to run under server-side constraints, the checks execute
against the ledger, then the model explains the verdict. Panna checks
numeric tokens and event IDs against the visible evidence. That does not
prove every interpretation. Pre-shot xG alone cannot establish save
difficulty or defensive quality.

## Optional Langfuse tracing

Off by default. To enable, set `PANNA_LANGFUSE=1`,
`LANGFUSE_BASE_URL` (`https://cloud.langfuse.com` or
`https://us.cloud.langfuse.com`), `LANGFUSE_PUBLIC_KEY`,
`LANGFUSE_SECRET_KEY` (and optionally `LANGFUSE_PROJECT_ID` for a console
link) in the ignored `.env.langfuse.local`, then restart the API. Each trace
contains the agent run, two generation spans, the tool checks, cited indices
and the guardrail outcome — no raw prompts, keys or private reasoning; only
authenticated project members can inspect it.

Open **How Claude checked** to see the trace ID or console link. Export is
asynchronous; confirm the ID appears in the dashboard. In the 61:07 live
demo run, Panna ran the recent sequence, biggest chance and finishing
checks. The dashboard showed those three steps between **Choose evidence**
and **Explain verdict**, followed by **Check citations**. The
[export test](../tests/test_kickoff_tracing.py) sends a simulated
investigation through the real SDK to a loopback receiver without cloud
credentials.

## Scope

Baseline `605fc67` shipped ingestion, the event ledger, the broadcast
verifier, replay and Foundry integration. New for this entry: freeze frames,
clock-limited evidence, the Claude workflow with challenge and
reassessment, the pitch UI and optional traces. The separate **Futures**
tab is an optional experiment and not part of the Anthropic entry.

## Checks

```bash
.venv/bin/python -m pytest -q tests/test_kickoff.py tests/test_kickoff_api.py tests/test_ingest_statsbomb.py tests/test_kickoff_tracing.py
cd frontend && ./node_modules/.bin/tsc --noEmit --incremental false
```
