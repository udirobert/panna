# Who stopped the Invincibles?

**Panna Investigate · Ask the Cottage · Anthropic kickoff()**

[Play the replay](https://panna.sportwarren.com/investigate) · [Jump to the double save](https://panna.sportwarren.com/investigate?at=3667)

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

Investigate is part of the main Panna app. From the repo root, in two
terminals (reuse an existing `.venv` if present):

```bash
uv venv --python 3.12 .venv          # only if .venv does not already exist
uv pip install --python .venv/bin/python -e ".[analysis,dev]" pytest
npm ci --prefix frontend
.venv/bin/uvicorn src.api.main:app --host 127.0.0.1 --port 8000
```

```bash
npm --prefix frontend run dev -- --hostname 127.0.0.1 --port 3000
```

Open http://127.0.0.1:3000/investigate (or /futures). The broadcast is at
`/`, and `/?match=sb_3749192&at=3660` opens the same Highbury ledger at the
double save. The first fetch downloads the match from GitHub, then serves it
from the local ingest cache.

## Ask

Local check is free and deterministic. It selects relevant checks from the
same seven available to Claude. Enter submits locally.

Only **Ask Claude**, **Challenge via Claude** and **Reassess with Claude**
use paid model calls. On the main API they also require a positive
`PANNA_PUBLIC_CLAUDE_CALLS` allowance and a writable `PANNA_ANALYSIS_LEDGER`
(default `/data/requests.sqlite`). For local development set e.g.
`PANNA_PUBLIC_CLAUDE_CALLS=10 PANNA_ANALYSIS_LEDGER=/tmp/panna-analysis.sqlite`,
plus `PANNA_CLAUDE=1` and `ANTHROPIC_API_KEY` (the ignored
`.env.kickoff.local` file works too). `PANNA_ANALYSIS_ORIGINS` controls which
frontend origins may POST; it defaults to localhost:3000/3101 and the public
domain.

## Two-minute demo

1. At **61:00** pick a side: **Van der Sar**, **The defence** or **Poor finishing**.
   This sets a question, not an answer. Press **Ask Claude** to test it against 15 attempts and 8 saves.
2. Open **How Claude checked**, then pick a cited time to highlight the shot.
3. Play forward: Van der Sar denies Bergkamp at **61:03** and Ljungberg at **61:07** —
   17 attempts, 10 saves, 7 off target.
4. Claude's earlier verdict stays pinned; `Reassess with Claude` sends the
   previous verdict back with the new evidence.
5. Select **Was it poor finishing?** and press **Challenge via Claude**. Compare
   off-target shots with keeper workload.
6. Rewind to 61:00. The two later saves, their citations and any later verdict disappear.

The headline uses retrospective context: this was Arsenal's unbeaten league
season. Claude only gets evidence from the replay up to the clock, not
the rest of that season or the final result.

## How Claude checks

[The analysis routes](../src/api/routes/analysis.py) expose a clock-limited
replay snapshot at `/matches/sb_3749192/analysis/replay`, built by
[the replay](../src/kickoff.py) from the same StatsBomb ledger the broadcast
uses (`GET /matches/resolve/sb_3749192`). [The analyst](../src/investigate.py)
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

In a local run, open **How Claude checked** to see the trace ID or console
link. The hosted replay shows check names, timing and cost without exposing
private dashboard links or trace IDs. Export is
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
reassessment, the pitch UI and optional traces. **Compare position** opens
Futures, a separate experiment outside the Anthropic entry.

## Checks

```bash
.venv/bin/python -m pytest -q tests/test_match_analysis.py tests/test_kickoff*.py tests/test_ingest_statsbomb.py
cd frontend && ./node_modules/.bin/tsc --noEmit --incremental false
```

## Hosted replay

The public demo has a shared allowance of ten Claude requests. When the
allowance is used up, choose **Local check** to keep investigating.

In production the main app serves both pages: `/investigate` and `/futures`
are Next.js routes in `frontend/app/`, and the browser calls the shared
analysis routes through the same-origin `/api/` prefix
(`/api/matches/sb_3749192/analysis/*`). The broadcast at `/` deep-links into
them with `?at=` and links back with `/?match=sb_3749192&at=`.

The [site wrapper](../src/api/kickoff_site.py) and [proxy rules](../deploy/kickoff.yaml)
remain deployed only as the `/kickoff-api/` fallback on the same host; its
static pages are no longer routed. The keeper simulation runs on CPU only.

Run `./scripts/build-kickoff.sh` after installing frontend dependencies.
The script prints a static export directory without touching the development
server's build. Mount `investigate.html`, `futures.html`, `statsbomb-open-data.png`
and `_next/static/` from that export under `/web` in the
[replay image](../deploy/kickoff.Dockerfile). Mount a persistent writable
directory at `/data` for the fixture cache and Claude allowance. Keep secrets
outside the build context and mount them read-only under `/app` at runtime.

`PANNA_PUBLIC_CLAUDE_CALLS` defaults to zero. Each accepted Claude request
reserves one slot before the provider call, even if that call fails. Slots
are shared across visitors and survive restarts when `/data` is retained.
This is a request limit, not a billing guarantee. Replay, **Local check**
and CPU simulations do not consume slots.
