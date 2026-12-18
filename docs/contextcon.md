# ContextCon: Remember Everything — integration plan

HackerEarth × YugabyteDB online hackathon. Registered 2026-12-17 as `ungethe`
(HackerEarth onboarding wizard is broken site-side; completed via
`POST /api/community/onboarding/` directly, then the challenge registration
dialog).

- **Submissions due:** Jan 17, 2027
- **Judging:** February 2027 · **Prize:** $10k ($4k / $2.5k / $1.5k + $1k best
  shared memory + $1k people's choice)
- **Requirement:** every project uses **Meko** as its context layer
- **Team:** solo or up to 4 (manage on the challenge page)
- **Cost:** $0 — Meko self-hosts (Apache-2.0) or free cloud tier; only marginal
  Claude calls (~$0.008/investigation)

## Theme choice

Primary pitch: **"Do More with Fewer Tokens"** — measurable token savings from
cross-session memory. Secondary: **"Show Your Work"** — Langfuse traces +
Meko decision traces as the explainability artifact.

Why it fits: Panna's investigation agent currently starts cold every question.
Nothing carries over between sessions — no memory of prior verdicts on the
same fixture, which checks paid off, or what fans challenged. That is exactly
the failure mode Meko exists to fix, and the fix is a real product improvement,
not a hackathon costume.

## Meko account (set up 2026-12-17)

- Cloud account: `ungethe@gmail.com`, **FREE tier**, workspace live with 1
  default datapack. Account ID `ee4c1651-1233-40b4-ad79-c59bcd9685ec`.
- API key `panna-dev` generated → stored in `.env.meko.local`
  (`MEKO_API_KEY`, gitignored via `.env.*.local`). Shown once; revoke/regenerate
  in Settings → Security if lost.
- **MCP endpoint:** `https://mcp.mekodata.ai/mcp` — remote streamable-HTTP
  MCP, auth `Authorization: Bearer <key>`.
- Key tools (from `yugabyte/meko-skills` repo, cloned to `/tmp/meko-skills`):
  `context_search` (memory+KB+conversation recall, returns `token_savings`),
  `memory_add` / `memory_search` / `memory_get_all`,
  `conversation_create` / `conversation_add_message`,
  `datapack_search` / `datapack_list` / `datapack_describe`.
- Agent-facing usage guide: `powers/meko/skills/meko-memory/SKILL.md` +
  `references/tools-*.md` — read before writing the client; it documents
  error envelopes, paging, and the "failure ≠ empty" contract.
- Free tier is lifetime-capped (500 turns / 5k memory adds / 5M tokens) — fine
  for dev, risky for a public demo. Plan: dev on cloud, self-host the Apache-2.0
  binary on the Vultr box for judging, or request team credits via Discord.

## What Meko gives us

Datapacks hold conversations, extracted memories, shared knowledge and
decision traces behind one MCP endpoint (plus REST API). Self-hosted binary on
macOS/Linux.

## Architecture

Two insertion points, both host-side in the FastAPI layer — the agent loop in
`src/investigate.py` stays deterministic:

```
Today:   question → PLAN (pick ≤3 checks) → run checks → VERDICT → Langfuse
                                      ↑ every session recomputes everything

With Meko:
         question → Meko recall (prior verdicts on this fixture, checks that
         paid off, open challenges) → injected into PLAN payload
         → checks → VERDICT → _verified guardrail
         → write verdict + outcome back to Meko as memory
         → decision trace lands in Meko AND Langfuse (linked)
```

### Seam 1 — recall before PLAN

`src/api/kickoff.py::run_investigation` is the single funnel for both the
legacy kickoff API and the main app's `/api/matches/{id}/analysis/investigate`
route. Wrap it:

1. Before calling `investigate()`, query Meko for memories tagged to the
   fixture (`match_id`, clock window, player names).
2. Pass the recalled context into `investigate()` as a new optional arg,
   which adds a `memory` key to the PLAN request payload (line ~257 of
   `src/investigate.py`).
3. The PLAN prompt already says "answer the fan directly… use only the
   supplied evidence" — memory entries are *leads*, not evidence. Facts must
   still come from the deterministic `_evidence()` checks and pass
   `_verified()`. This keeps the provenance guarantee intact: Meko can steer
   which checks run, never what the numbers say.

### Seam 2 — write-back after VERDICT

After `_verified()` passes (or a challenge is resolved), POST a memory to
Meko: fixture id, clock, question, verdict, challenge outcome, which checks
ran, token cost, Langfuse trace id. Repeated questions about `sb_3749192`
then get faster and cheaper — the measurable before/after for the tokens
theme.

### Why host-side, not MCP-in-agent

`ClaudeAgentOptions` supports `mcp_servers`, so Meko's MCP endpoint could be
attached directly. Rejected for v1: it makes recall nondeterministic (the
model decides when to call it), adds tokens per call, and weakens the
"checks are the only evidence" invariant. Revisit if judges want to see the
agent *choose* to recall.

## Datapack schema (draft)

One datapack: `panna-highbury`. Memory entries:

```json
{
  "kind": "investigation",
  "fixture": "sb_3749192",
  "clock_s": 3667,
  "question": "…",
  "challenge": false,
  "verdict": "…",
  "checks_used": ["sequence", "keeper", "finishing"],
  "verified": true,
  "cost_usd": 0.0075,
  "langfuse_trace": "…",
  "outcome": "confirmed | challenged | reassessed"
}
```

Tags for recall: fixture id, player surnames, check names, question keywords.

## Evidence for judges

- **Tokens theme:** run N repeated/related questions with Meko off vs on;
  report tokens + cost per investigation (already captured in
  `trace.cost_usd`/`elapsed_ms`).
- **Show-your-work theme:** screen recording of an investigation where the
  verdict cites a recalled prior verdict, plus the Meko decision trace and
  Langfuse trace side by side.
- Live demo: self-hosted Meko on the Vultr box behind
  `panna.sportwarren.com` (or a demo-only flag).

## LLM routing — TokenRouter + free Gemini (testing default)

TokenRouter (`tr_` key, Free plan, 1k req/mo) is a BYOK gateway — no free
inference of its own. Setup done 2026-12-17:

- Gateway key `panna-dev` → `TOKENROUTER_API_KEY` in `.env.meko.local`
- Provider key: Google AI Studio `panna-contextcon` (Free tier, project
  `cline`) → `GEMINI_API_KEY` in `.env.meko.local`
- Working model: `gemini/gemini-3.5-flash-lite` via
  `POST https://api.tokenrouter.io/v1/chat/completions` or Anthropic-style
  `POST https://api.tokenrouter.io/v1/messages` (non-Claude models supported)
- `auto` routing is paid-plan only; `gemini-4-*` models have 0 free quota;
  2.5/2.0 flash are retired upstream

Code: `_claude()` honours `PANNA_LLM_BASE_URL` (default
`https://api.anthropic.com`) and `PANNA_CLAUDE_MODEL`. Local test env:

```bash
PANNA_LLM_BASE_URL=https://api.tokenrouter.io \
PANNA_CLAUDE_MODEL=gemini/gemini-3.5-flash-lite \
.venv/bin/python scripts/eval_meko.py --at 3667 --out /tmp/eval.json
```

Non-Anthropic base URLs bypass the Claude Agent SDK entirely (`_Gateway`
in `src/investigate.py`): Claude Code prefers its own stored credentials
over `ANTHROPIC_API_KEY`, so SDK sessions get rejected by third-party
gateways. The analyst is two tool-free turns, so plain
`POST {base}/v1/messages` is equivalent and records real `usage` tokens.

Gotcha: a stale `TOKENROUTER_API_KEY=sk-…` in the shell env once poisoned
every run — `eval_meko.py` assigns (not setdefaults) the keys it manages.

Verified: full `investigate()` run through TR+Gemini returned a verified
verdict, and the recall→investigate→remember loop works end-to-end.

Production stays on direct Anthropic (`PANNA_LLM_BASE_URL` unset) — TR is
opt-in for testing only.

## Eval results (2026-12-18, fixture @3667, gemini-3.5-flash-lite)

`scripts/eval_meko.py`: 8 questions × cold/warm. All 16 verified.

| Phase | Total tokens | Notes |
|---|---|---|
| cold | 7,706 | ~950 in / ~50 out per question |
| warm | 11,095 | +44% — recall injects ~5 notes into every PLAN |

Honest finding: naive recall **increases** tokens because the PLAN payload
grows while the check set is unchanged. To make "Do More with Fewer Tokens"
true, memory must gate work — e.g. a fast path that answers repeated
questions from a stored verdict, or letting memory shrink the PLAN turn.
Next iteration should test a verdict-cache fast path before PLAN.

## Build steps

1. Sign up Meko cloud (free) for dev; self-host binary on Vultr for the demo.
2. `src/meko.py` — thin client: `recall(fixture, question) -> list[dict]`,
   `remember(entry) -> None`. REST first; MCP only if needed.
3. Wire recall into `run_investigation` + `investigate()` PLAN payload.
4. Write-back after verified verdict; link Langfuse trace id.
5. Eval harness: same question set, memory on/off → token/cost table.
6. Demo script + submission writeup (theme, architecture, evidence).

## Open questions

- Does self-hosted Meko satisfy "uses Meko as its context layer"? Rules page
  403'd for automated fetch — confirm via Discord/email before heavy build.
- Meko SDK language: Python client exists? Otherwise plain REST.
- Credit request: email mentions free Meko access for teams — ask in Discord.

## References

- Challenge: https://www.hackerearth.com/lp/challenges/contextcon
- Meko: https://mekodata.ai · Discord: https://mekodata.ai/discord/
- Code seams: `src/investigate.py` (PLAN payload ~L257, `_verified` ~L156),
  `src/api/kickoff.py::run_investigation` (~L107)
