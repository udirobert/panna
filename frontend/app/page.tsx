"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AgentRail from "../components/AgentRail";
import InsightStrips from "../components/InsightStrips";
import MomentumChart from "../components/MomentumChart";
import Pitch from "../components/Pitch";
import ScoreBug from "../components/ScoreBug";
import Swarm from "../components/Swarm";
import Ticker from "../components/Ticker";
import Verdict from "../components/Verdict";
import { generateMatch, playback, resolveMatch, shareUrl } from "../lib/api";
import { LENSES, type Lens, type Insight, type RecapStructured } from "../lib/types";
import { useMatchStream } from "../lib/useMatchStream";

const SPEEDS = [15, 30, 60, 120, 300];
const BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export default function Home() {
  const [matchId, setMatchId] = useState("match_001");
  const [seed, setSeed] = useState(42);
  const [initialAt, setInitialAt] = useState<number | null>(null);
  const [dataSource, setDataSource] = useState<unknown>("synthetic");
  const [active, setActive] = useState(false); // stream connected
  const [lens, setLens] = useState<Lens>("all");
  const [spotlightId, setSpotlightId] = useState<string | null>(null);
  const [resetArmed, setResetArmed] = useState(false);
  const [goalKey, setGoalKey] = useState(0);
  const [recap, setRecap] = useState<string | null>(null);
  const [recapSource, setRecapSource] = useState<string>("template");
  const [recapData, setRecapData] = useState<RecapStructured | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [booting, setBooting] = useState(false);
  const [liveMsg, setLiveMsg] = useState<string>("");
  const [feed, setFeed] = useState<string>("en-fan");
  const lastGoalRef = useRef<string | null>(null);
  const bootedRef = useRef(false);

  const [feedLang, feedAudience] = feed.split("-") as [string, string];
  const s = useMatchStream(active ? matchId : null, seed, {
    lang: feedLang,
    audience: feedAudience,
    at: initialAt ?? undefined,
  });
  const homeName = s.snapshot?.home_team ?? "Home";
  const awayName = s.snapshot?.away_team ?? "Away";

  const start = useCallback(async (id: string, newSeed: number) => {
    setResetArmed(false);
    setEngineError(null);
    setBooting(true);
    setInitialAt(null);
    setDataSource("synthetic");
    try {
      const g = await generateMatch(id, newSeed);
      if (g.event_count > 0) {
        setSeed(newSeed);
        setActive(true);
        // reflect the match in the URL so it's shareable
        const url = `${window.location.origin}/?match=${id}&seed=${newSeed}`;
        window.history.replaceState(null, "", url);
      }
    } catch (e) {
      setEngineError(
        "The match engine is unreachable. Is the backend running? " +
          `(expected at ${BASE})`,
      );
    } finally {
      setBooting(false);
    }
  }, []);

  // Boot from a shared link: /?match=match_137&seed=137
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const sharedMatch = params.get("match");
    const sharedSeed = Number(params.get("seed"));
    if (sharedMatch) {
      setBooting(true);
      (async () => {
        try {
          const info = await resolveMatch(sharedMatch);
          setMatchId(info.match_id);
          setSeed(info.seed);
          setDataSource(info.data_source ?? "synthetic");
          const atParam = Number(params.get("at"));
          const atQ = Number.isFinite(atParam) ? `&at=${Math.trunc(atParam)}` : "";
          setInitialAt(Number.isFinite(atParam) ? Math.trunc(atParam) : null);
          setActive(true);
          // keep the address bar canonical: /?match=<id>&seed=<n>&at=<s>
          window.history.replaceState(
            null,
            "",
            `${window.location.origin}/?match=${info.match_id}&seed=${info.seed}${atQ}`,
          );
        } catch {
          setEngineError(`Could not reach the match engine at ${BASE}.`);
        } finally {
          setBooting(false);
        }
      })();
      return;
    }
    if (Number.isFinite(sharedSeed) && sharedSeed > 0) {
      const id = `match_${sharedSeed}`;
      setMatchId(id);
      setSeed(sharedSeed);
      setDataSource("synthetic");
      const atParam = Number(params.get("at"));
      setInitialAt(Number.isFinite(atParam) ? Math.trunc(atParam) : null);
    }
  }, []);

  const arm = useCallback(async () => {
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    const newSeed = Math.floor(Math.random() * 1000); // seed regenerated on air
    const newId = `match_${newSeed}`;
    setMatchId(newId);
    setSpotlightId(null);
    setLens("all");
    setRecap(null);
    lastGoalRef.current = null;
    await start(newId, newSeed);
  }, [resetArmed, start]);

  // goal burst trigger + screen-reader announcement
  useEffect(() => {
    const g = s.lastGoal;
    if (g && lastGoalRef.current !== `${g.minute}-${g.player}`) {
      lastGoalRef.current = `${g.minute}-${g.player}`;
      setGoalKey((k) => k + 1);
      setLiveMsg(
        `Goal at ${g.minute} minutes — ${g.team === "Home" ? homeName : awayName} ${g.player}. Score ${g.home_score} to ${g.away_score}.`,
      );
    }
  }, [s.lastGoal, homeName, awayName]);

  // full time → pull the case (recap) once
  const fullTime = active && s.minute >= 90 && !s.playing;
  useEffect(() => {
    if (!fullTime || recap) return;
    let cancelled = false;
    (async () => {
      const r = await fetch(`${BASE}/recap/${matchId}`);
      const j = await r.json();
      if (!cancelled) {
        setRecap(j.verdict ?? j.recap ?? "");
        setRecapSource(j.source ?? "template");
        setRecapData(j.structured ?? null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fullTime, recap, matchId]);

  const spotlight: { insight: Insight; events: any[] } | null = useMemo(() => {
    if (!spotlightId) return null;
    const insight = s.insights.find((i) => i.id === spotlightId);
    if (!insight) return null;
    const events = insight.evidence.map((id) => s.eventById[id]).filter(Boolean);
    if (events.length === 0) return null;
    return { insight, events };
  }, [spotlightId, s.insights, s.eventById]);

  // Board = clock-filtered event ledger (deterministic, survives any seek).
  const visibleEvents = useMemo(() => {
    const all = Object.values(s.eventById);
    if (all.length === 0) return [];
    return all.filter((e) => e.minute * 60 + e.second <= s.clock);
  }, [s.eventById, s.clock]);

  const failToggle = useCallback(
    (agent: string, failed: boolean) => {
      if (active) void playback(matchId, { action: failed ? "fail" : "recover", agent });
    },
    [active, matchId],
  );

  const playToggle = () => {
    if (!active) return void start(matchId, seed);
    void playback(matchId, { action: s.playing ? "pause" : "play" });
  };

  const openShare = () => window.open(shareUrl(matchId), "_blank");

  const goalBurst = s.lastGoal
    ? { x: s.lastGoal.x, y: s.lastGoal.y, team: s.lastGoal.team, key: goalKey }
    : null;

  const commentarySource = s.snapshot?.commentary_source ?? "template";
  const reasoningSource = s.snapshot?.reasoning_source ?? "template";
  const reasoningModel = s.snapshot?.reasoning_model;
  const toolCalls = s.snapshot?.reasoning_tool_calls ?? 0;
  const provenance =
    reasoningSource === "foundry"
      ? `CHALK REASONS ON MICROSOFT AGENT FRAMEWORK (${reasoningModel ?? "Foundry"}, ${toolCalls} tool calls) · BOOTH NARRATES WITH GPT-5.4`
      : "FOUNDRY OFFLINE — DETERMINISTIC REASONING & NARRATION";
  const provider =
    typeof dataSource === "object" && dataSource !== null
      ? String((dataSource as { provider?: unknown }).provider ?? "")
      : "";

  return (
    <div className="container">
      {/* screen-reader live region: announces goals and score changes */}
      <div aria-live="assertive" role="status" className="visually-hidden">
        {liveMsg}
      </div>

      {/* engine error state (visible, not silent) */}
      {engineError && (
        <div
          style={{
            border: "1px solid var(--down)",
            background: "rgba(248,81,73,0.08)",
            borderRadius: 8,
            padding: "14px 18px",
            marginBottom: 14,
            display: "flex",
            justifyContent: "space-between",
            gap: 14,
            alignItems: "center",
          }}
        >
          <div>
            <div className="display" style={{ color: "var(--down)", letterSpacing: "0.12em" }}>
              ⚠ ENGINE UNREACHABLE
            </div>
            <div className="muted" style={{ marginTop: 4 }}>{engineError}</div>
          </div>
          <button className="btn" onClick={() => start(matchId, seed)}>
            RETRY
          </button>
        </div>
      )}

      {/* top chrome: wordmark + score bug + controls */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
          marginBottom: 14,
        }}
      >
        <div>
          <div className="display" style={{ fontSize: 26, fontWeight: 900, letterSpacing: "0.18em" }}>
            PANNA
          </div>
          <div className="muted" style={{ letterSpacing: "0.08em" }}>
            MATCH INTELLIGENCE THAT EXPLAINS ITSELF ·{" "}
            {provider ? matchId : `SEED ${seed}`}
          </div>
          {active && (
            <div className="muted display" style={{ letterSpacing: "0.1em", marginTop: 2, color: "var(--gold)" }}>
              {provenance}
            </div>
          )}
        </div>

        {active && s.snapshot && (
          <ScoreBug
            home={s.snapshot.home_team}
            away={s.snapshot.away_team}
            score={s.score}
            minute={s.minute}
            second={s.second}
            playing={s.playing}
            fullTime={s.minute >= 90 && !s.playing}
          />
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className={`btn ${!active || s.playing ? "btn-primary" : ""}`} onClick={playToggle}>
            {booting ? "LOADING…" : !active ? "▶ GENERATE & KICK OFF" : s.playing ? "❚❚ FREEZE" : "▶ PLAY"}
          </button>
          {active && (
            <button
              className="btn"
              onClick={() => void playback(matchId, { action: "seek", at: (s.minute + 1) * 60 })}
              title="jump +1 minute"
            >
              ⏭
            </button>
          )}
          {active && (
            <button
              className="btn"
              onClick={() => void playback(matchId, { action: "seek", at: Math.max(0, s.clock - 60) })}
              title="rewind 1 match-minute (chalk un-draws)"
            >
              ⏪
            </button>
          )}
          {active && (
            <select
              value={s.speed}
              onChange={(e) => void playback(matchId, { action: "speed", speed: Number(e.target.value) })}
              style={{
                background: "rgba(8,16,12,0.9)",
                color: "#e8f2ec",
                border: "1px solid rgba(235,250,240,0.25)",
                borderRadius: 6,
                padding: "7px 8px",
                fontSize: 13,
              }}
            >
              {SPEEDS.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}×
                </option>
              ))}
            </select>
          )}
          {active && (
            <select
              value={feed}
              onChange={(e) => setFeed(e.target.value)}
              title="feed — language and audience, rendered per-connection after the gate"
              style={{
                background: "rgba(8,16,12,0.9)",
                color: "#e8f2ec",
                border: "1px solid rgba(235,250,240,0.25)",
                borderRadius: 6,
                padding: "7px 8px",
                fontSize: 13,
              }}
            >
              <option value="en-fan">🇬🇧 English</option>
              <option value="en-kids">🧒 Kids</option>
              <option value="en-ad">🎧 Audio description</option>
              <option value="es-fan">🇪🇸 Español</option>
              <option value="fr-fan">🇫🇷 Français</option>
              <option value="pt-fan">🇵🇹 Português</option>
              <option value="de-fan">🇩🇪 Deutsch</option>
            </select>
          )}
          {active && (
            <button className="btn" onClick={openShare} title="open the shareable case-file poster">
              ⇪ SHARE
            </button>
          )}
          {active && (
            <a
              className="btn"
              href={`/producer?match=${matchId}`}
              target="_blank"
              rel="noreferrer"
              title="producer console — approve or kill held lines"
            >
              🎛 STUDIO
              {(s.snapshot?.held?.length ?? 0) > 0 && (
                <span style={{ color: "var(--warn)", marginLeft: 4 }}>
                  {s.snapshot?.held?.length} held
                </span>
              )}
            </a>
          )}
          {active && matchId === "sb_3749192" && (
            <>
              <a
                className="btn"
                href={`/investigate?at=${Math.round(s.clock)}`}
                title="open the cited replay investigation"
              >
                CASE FILE
              </a>
              <a
                className="btn"
                href={`/futures?at=${Math.round(s.clock)}`}
                title="open the keeper-positioning replay"
              >
                FUTURES
              </a>
            </>
          )}
          <button className="btn" onClick={arm}>
            {resetArmed ? "⟳ CONFIRM" : "⟳ NEW FIXTURE"}
          </button>
        </div>
      </div>

      {!active ? (
        <div
          style={{
            border: "1px dashed rgba(235,250,240,0.25)",
            borderRadius: 8,
            padding: "90px 24px",
            textAlign: "center",
          }}
        >
          <div className="display" style={{ fontSize: 20, letterSpacing: "0.16em", color: "var(--gold)" }}>
            EVERY MATCH LEAVES A VERDICT.
          </div>
          <div className="muted" style={{ marginTop: 8 }}>
            Cross-examine yours — every match is generated on demand, seed {seed}. The link is the
            match.
          </div>
          <div style={{ marginTop: 22 }}>
            <button className="btn btn-primary" style={{ fontSize: 15, padding: "12px 26px" }} onClick={playToggle}>
              {booting ? "LOADING…" : "▶ GENERATE & KICK OFF"}
            </button>
          </div>
        </div>
      ) : (
        <div className="board-grid">
          {/* left: the board */}
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            <div
              style={{
                position: "relative",
                border: "1px solid rgba(235,250,240,0.12)",
                borderRadius: 8,
                overflow: "hidden",
              }}
            >
              <Pitch
                events={visibleEvents}
                detections={s.detections}
                lens={lens}
                spotlight={spotlight}
                goalBurst={goalBurst}
                failedAgents={s.failed}
                score={s.score}
                minute={s.minute}
              />
              <Swarm
                events={visibleEvents}
                detections={s.detections}
                clock={s.clock}
                failedAgents={s.failed}
                lens={lens}
                spotlightActive={spotlight !== null}
              />
              {s.lastGoal && Date.now() < s.goalFlashUntil && (
                <div className="goal-flash-overlay" key={goalKey} />
              )}
              {/* lens switcher as camera angles */}
              <div style={{ position: "absolute", top: 10, left: 12, display: "flex", gap: 6 }}>
                {LENSES.map((l) => (
                  <button
                    key={l.id}
                    onClick={() => setLens(l.id)}
                    className="display"
                    style={{
                      fontSize: 10,
                      letterSpacing: "0.16em",
                      padding: "4px 10px",
                      borderRadius: 3,
                      cursor: "pointer",
                      border: "1px solid rgba(235,250,240,0.25)",
                      background: lens === l.id ? "var(--gold)" : "rgba(8,16,12,0.85)",
                      color: lens === l.id ? "#141003" : "#d9e8df",
                      fontWeight: 700,
                    }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
              {/* key-moment readout strip */}
              <div
                style={{
                  position: "absolute",
                  bottom: 10,
                  left: 12,
                  right: 12,
                  display: "flex",
                  justifyContent: "space-between",
                  pointerEvents: "none",
                  gap: 12,
                }}
              >
                <span className="muted display" style={{ letterSpacing: "0.14em" }}>
                  {visibleEvents.length} SIGNALS TRACED
                </span>
                {s.detections.length > 0 && (
                  <span className="display" style={{ fontSize: 11, letterSpacing: "0.12em", color: "var(--gold)" }}>
                    LAST DETECTION · {s.detections[s.detections.length - 1].description}
                  </span>
                )}
              </div>
            </div>

            <MomentumChart points={s.momentum} lens={lens} />
            <div
              className="muted display"
              style={{ fontSize: 10, letterSpacing: "0.12em", display: "flex", gap: 14 }}
            >
              <span>
                <span style={{ color: "var(--home)" }}>●</span> {homeName.toUpperCase()} — SOLID
                LINES · FILLED SHOTS
              </span>
              <span>
                <span style={{ color: "var(--away)" }}>○</span> {awayName.toUpperCase()} — DASHED
                LINES · OPEN SHOTS
              </span>
            </div>

            <div style={{ position: "relative" }}>
              <div
                className="display"
                style={{
                  fontSize: 10,
                  letterSpacing: "0.22em",
                  color: "var(--muted)",
                  marginBottom: 6,
                }}
              >
                CHALK&apos;S BOARD — CLICK A FINDING TO SPOTLIGHT ITS EVIDENCE
              </div>
              <InsightStrips
                insights={s.insights}
                lens={lens}
                activeId={spotlightId}
                onSelect={(ins) => setSpotlightId(ins ? ins.id : null)}
              />
            </div>

            <Ticker items={s.commentary} />
          </div>

          {/* right rail: agent integrity */}
          <div
            style={{
              border: "1px solid rgba(235,250,240,0.12)",
              borderRadius: 8,
              padding: 14,
              alignSelf: "start",
            }}
          >
            <AgentRail failed={s.failed} onToggleFail={failToggle} onReset={arm} resetArmed={resetArmed} />
          </div>
        </div>
      )}

      {/* full time: the case, filed */}
      {fullTime && recap && s.snapshot && (
        <div style={{ marginTop: 14 }}>
          <Verdict
            recap={recap}
            source={recapSource}
            score={s.score}
            home={s.snapshot.home_team}
            away={s.snapshot.away_team}
            insights={s.insights}
            data={recapData}
            onNewFixture={arm}
            resetArmed={resetArmed}
            onShare={openShare}
          />
        </div>
      )}

      <div className="muted" style={{ marginTop: 18, display: "flex", justifyContent: "space-between" }}>
        <span>
          {provider ? (
            <>
              Historical replay · {provider} · match {matchId} · Panna model xG where
              available · the URL is the match.
            </>
          ) : (
            <>
              Synthetic, football-realistic data only · generated on demand (seed {seed}) ·
              the URL is the match · no real Premier League data redistributed.
            </>
          )}
        </span>
        <span className="display" style={{ letterSpacing: "0.14em" }}>
          MICROSOFT FOUNDRY · MAF · AZURE
        </span>
      </div>
    </div>
  );
}
