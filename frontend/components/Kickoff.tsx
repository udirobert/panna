"use client";

import "@fontsource/barlow-condensed/latin-700.css";
import "@fontsource/barlow-condensed/latin-800.css";
import "@fontsource-variable/dm-sans/index.css";

import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import styles from "./Kickoff.module.css";

type Shot = {
  index: number;
  id: string;
  at: number;
  player: string;
  x: number;
  y: number;
  xg: number | null;
  outcome: string;
  keeper: { x: number; y: number } | null;
  frame: { x: number; y: number; teammate: boolean; name: string }[];
};
type Snapshot = {
  match_id?: string;
  at: number;
  shots: Shot[];
  saves: number;
  off_target: number;
  xg: number | null;
  enabled: { claude: boolean; modal: boolean };
};
type Step = { name: string; ms: number; cost_usd: number | null };
type Answer = {
  at: number;
  source: "claude" | "local";
  verdict: string;
  facts: { label: string; text: string; indices: number[] }[];
  trace?: {
    steps: Step[];
    cost_usd: number | null;
    model: string;
    elapsed_ms: number;
    verified: boolean;
    langfuse_id?: string;
    langfuse_url?: string;
  };
};
type Simulation = {
  index: number;
  shift: number;
  delay: number;
  seed: number;
  samples: number;
  version: string;
  device: string;
  baseline: number;
  alternate: number;
  reference: number;
  reference_shift: number;
  curve: number[];
  elapsed_ms: number;
  engine: "cpu" | "modal";
  sandbox_id?: string;
};

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const BASE =
  process.env.NEXT_PUBLIC_KICKOFF_API_URL ||
  `${API}/matches/sb_3749192/analysis`;
const START = 3660;
const END = 3670;
const DEFAULT_QUESTION = "How is this still goalless?";
const PROMPTS = ["Who tested him most?", "Was it poor finishing?", "What changed?"];
const SIDES = [
  ["Van der Sar", "Is Van der Sar keeping Fulham in this?"],
  ["The defence", "Is this down to Fulham defending well?"],
  ["Poor finishing", "Are Arsenal just finishing badly?"],
] as const;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const surname = (name: string) => name.split(" ").pop() ?? name;
const outcomeLabel = (o: string) => (o === "Off T" ? "Off target" : o);

// StatsBomb coords: x 0-120 (attack →), y 0-80. Crop: x∈[70,120], goal on top.
const X0 = 70;
const PX = 10;
const sx = (y: number) => y * PX;
const sy = (x: number) => (120 - x) * PX;
const VB_W = 800;
const VB_H = (120 - X0) * PX; // 500
const GOAL_L = 40 - (7.32 * 40) / 68; // 7.32 m mouth centred at y=40
const GOAL_R = 40 + (7.32 * 40) / 68;

const Icon = {
  play: (
    <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
      <path d="M1 1.5v11l10-5.5z" fill="currentColor" />
    </svg>
  ),
  pause: (
    <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
      <path d="M1 1h3.5v12H1zM7.5 1H11v12H7.5z" fill="currentColor" />
    </svg>
  ),
  rewind: (
    <svg width="15" height="14" viewBox="0 0 15 14" aria-hidden="true">
      <path d="M8 1.5v11L1.5 7zM14.5 1.5v11L8 7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  ),
  prev: (
    <svg width="15" height="14" viewBox="0 0 15 14" aria-hidden="true">
      <path d="M10.5 1.5v11l-7-5.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M3.5 1v12" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  ),
  next: (
    <svg width="15" height="14" viewBox="0 0 15 14" aria-hidden="true">
      <path d="M4.5 1.5v11l7-5.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M11.5 1v12" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  ),
};

function Mark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="none" stroke="#ffcf43" strokeWidth="2" />
      <path d="M12 7l3.2 2.3-1.2 3.7h-4l-1.2-3.7z" fill="#ffcf43" />
      <path d="M12 2v5M20.5 9l-5.3 2.6M16.5 20l-2.5-5M7.5 20l2.5-5M3.5 9l5.3 2.6"
        stroke="#ffcf43" strokeWidth="1.6" fill="none" />
    </svg>
  );
}

function PitchSvg({
  snap,
  shotId,
  shift,
  mode,
  hoverIndex,
  onSelect,
}: {
  snap: Snapshot;
  shotId: number | null;
  shift: number;
  mode: "investigate" | "futures";
  hoverIndex: number | null;
  onSelect: (index: number) => void;
}) {
  const sel = snap.shots.find((s) => s.index === shotId) ?? null;
  const isFutures = mode === "futures";
  const shown = isFutures ? (sel ? [sel] : []) : snap.shots;
  const saves = snap.shots.filter((s) => s.at >= START && s.outcome === "Saved");
  const pair =
    !isFutures && saves.length >= 2 &&
    saves[saves.length - 1].at - saves[saves.length - 2].at <= 5
      ? [saves[saves.length - 2], saves[saves.length - 1]]
      : null;
  const keeperName = useMemo(() => {
    if (!sel?.keeper) return "Van der Sar";
    const k = sel.frame.find(
      (p) => !p.teammate && Math.hypot(p.x - sel.keeper!.x, p.y - sel.keeper!.y) < 0.6
    );
    return k?.name ?? "Van der Sar";
  }, [sel]);
  const shiftedY = sel?.keeper ? sel.keeper.y + (shift * 80) / 68 : null;

  return (
    <svg
      className={styles.pitch}
      viewBox={`-8 -38 ${VB_W + 16} ${VB_H + 46}`}
      role="group"
      aria-label="Attacking third, goal at top"
      preserveAspectRatio="xMidYMid meet"
    >
      {/* alternating mowed bands across the width */}
      {Array.from({ length: 8 }, (_, i) => (
        <rect key={i} x={i * 100} y={-38} width={100} height={VB_H + 46}
          fill={i % 2 ? "var(--grass-b)" : "var(--grass-a)"} />
      ))}
      {/* goal + crosshatch net */}
      <defs>
        <pattern id="net" width="7" height="7" patternUnits="userSpaceOnUse">
          <path d="M0 0L7 7M7 0L0 7" stroke="rgba(245,245,235,0.28)" strokeWidth="0.8" />
        </pattern>
      </defs>
      <rect x={sx(GOAL_L)} y={-30} width={(GOAL_R - GOAL_L) * PX} height={30}
        fill="url(#net)" stroke="rgba(245,245,235,0.65)" strokeWidth={3} />
      <line x1={0} y1={0} x2={VB_W} y2={0} stroke="rgba(245,245,235,0.65)" strokeWidth={3} />
      <rect x={sx(30.16)} y={0} width={(49.84 - 30.16) * PX} height={(120 - 114) * PX}
        fill="none" stroke="rgba(245,245,235,0.34)" strokeWidth={2} />
      <rect x={sx(18)} y={0} width={(62 - 18) * PX} height={(120 - 102) * PX}
        fill="none" stroke="rgba(245,245,235,0.34)" strokeWidth={2} />
      <clipPath id="belowBox"><rect x={-8} y={180} width={VB_W + 16} height={VB_H} /></clipPath>
      <ellipse cx={sx(40)} cy={sy(108)} rx={104.6} ry={107.6}
        fill="none" stroke="rgba(245,245,235,0.34)" strokeWidth={2} clipPath="url(#belowBox)" />
      <circle cx={sx(40)} cy={sy(108)} r={4} fill="rgba(245,245,235,0.4)" />
      <rect x={0} y={0} width={VB_W} height={VB_H}
        fill="none" stroke="rgba(245,245,235,0.45)" strokeWidth={2} />

      {/* Futures: translucent shot cone from shooter to the posts */}
      {isFutures && sel && (
        <polygon
          points={`${sx(sel.y)},${sy(sel.x)} ${sx(GOAL_L)},0 ${sx(GOAL_R)},0`}
          fill="rgba(255,207,67,0.10)" stroke="rgba(255,207,67,0.4)" strokeWidth={1.5} />
      )}

      {/* quiet historical position links (not trajectories) */}
      {!isFutures && snap.shots
        .filter((s) => s.keeper && s.index !== shotId)
        .map((s) => (
          <line key={`p${s.index}`}
            x1={sx(s.y)} y1={sy(s.x)} x2={sx(s.keeper!.y)} y2={sy(s.keeper!.x)}
            stroke="rgba(245,245,235,0.14)" strokeWidth={1.5} strokeDasharray="4 7" />
        ))}

      {/* 4s link between the double saves */}
      {pair && (
        <g>
          <path
            d={`M${sx(pair[0].y)} ${sy(pair[0].x)} Q ${(sx(pair[0].y) + sx(pair[1].y)) / 2} ${Math.min(sy(pair[0].x), sy(pair[1].x)) - 34} ${sx(pair[1].y)} ${sy(pair[1].x)}`}
            fill="none" stroke="#ffcf43" strokeWidth={2} strokeDasharray="2 6" strokeLinecap="round" />
          <text x={(sx(pair[0].y) + sx(pair[1].y)) / 2}
            y={Math.min(sy(pair[0].x), sy(pair[1].x)) - 26}
            textAnchor="middle" fontSize={18} fontWeight={800} fill="#ffcf43"
            fontFamily="'Barlow Condensed',sans-serif"
            stroke="#07100d" strokeWidth={4} paintOrder="stroke">
            {pair[1].at - pair[0].at}s
          </text>
        </g>
      )}

      {/* Investigate: subdued freeze frame behind a selected saved shot */}
      {!isFutures && sel && sel.outcome === "Saved" && sel.frame
        .filter((p) => !(sel.keeper && !p.teammate &&
          Math.hypot(p.x - sel.keeper.x, p.y - sel.keeper.y) < 0.6))
        .map((p, i) => (
          <circle key={`if${i}`} cx={sx(p.y)} cy={sy(p.x)} r={6}
            fill={p.teammate ? "#4d7d96" : "#a3844a"} fillOpacity={0.55}
            stroke="#06140f" strokeWidth={1.2}>
            <title>{p.name}</title>
          </circle>
        ))}

      {/* Futures: freeze frame — keeper's own dot omitted (square below) */}
      {isFutures && sel && sel.frame
        .filter((p) => !(sel.keeper && !p.teammate &&
          Math.hypot(p.x - sel.keeper.x, p.y - sel.keeper.y) < 0.6))
        .map((p, i) => (
          <circle key={`f${i}`} cx={sx(p.y)} cy={sy(p.x)} r={7}
            fill={p.teammate ? "#38bdf8" : "#f59e0b"} fillOpacity={0.9}
            stroke="#06140f" strokeWidth={1.5}>
            <title>{p.name}</title>
          </circle>
        ))}

      {/* attempt markers — interactive on Investigate */}
      {shown.map((s) => {
        const isSel = s.index === shotId;
        const isHover = s.index === hoverIndex;
        const saved = s.outcome === "Saved" || s.outcome === "Saved To Post";
        const marker = (
          <>
            {isSel && <circle key={`r${s.id}`} cx={sx(s.y)} cy={sy(s.x)} r={22}
              className={styles.ringOnce} fill="none" stroke="#ffcf43" strokeWidth={3} />}
            {saved ? (
              <circle cx={sx(s.y)} cy={sy(s.x)} r={isSel ? 10 : 7}
                fill={isSel ? "#06140f" : "#38bdf8"}
                stroke={isSel ? "#ffcf43" : "#06140f"}
                strokeWidth={isSel ? 3.5 : 1.5} />
            ) : (
              <circle cx={sx(s.y)} cy={sy(s.x)} r={isSel ? 10 : 6.5}
                fill="none"
                stroke={isSel ? "#ffcf43" : "rgba(245,245,235,0.45)"}
                strokeWidth={isSel ? 3.5 : 1.8} />
            )}
          </>
        );
        const label = `${mmss(s.at)} ${s.player} — ${outcomeLabel(s.outcome)}`;
        const tag = isSel && (
          <g className={styles.pitchTag} transform={`translate(${Math.min(Math.max(sx(s.y) - 40, 4), VB_W - 136)} ${Math.min(sy(s.x) + 16, VB_H - 32)})`}>
            <rect width={132} height={27} rx={4} fill="#ffcf43" />
            <text x={8} y={19} fontSize={17} fontWeight={800} fill="#07100d"
              fontFamily="'Barlow Condensed',sans-serif">
              {mmss(s.at)} · {s.player.split(" ").pop()}
            </text>
          </g>
        );
        if (isFutures) {
          return (
            <g key={s.index}>
              {marker}
              <title>{label}</title>
              {tag}
            </g>
          );
        }
        return (
          <g key={s.index} className={styles.spotBtn} role="button" tabIndex={0}
            style={!isSel && s.at < START ? { opacity: 0.4 } : undefined}
            aria-label={label}
            onClick={() => onSelect(s.index)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(s.index);
              }
            }}>
            {/* 32px hit target */}
            <circle cx={sx(s.y)} cy={sy(s.x)} r={16} fill="transparent" />
            <g style={{ transform: isHover && !isSel ? "scale(1.35)" : undefined,
              transformBox: "fill-box", transformOrigin: "center" }}>
              {marker}
            </g>
            {tag}
          </g>
        );
      })}

      {/* selected saved shot: chalked position link to the observed keeper */}
      {sel?.keeper && sel.outcome === "Saved" && (
        <line key={`link-${sel.id}`} className={styles.chalkLink} pathLength={1}
          x1={sx(sel.y)} y1={sy(sel.x)} x2={sx(sel.keeper.y)} y2={sy(sel.keeper.x)}
          stroke="#ffcf43" strokeWidth={2.5} />
      )}
      {isFutures && sel?.keeper && sel.outcome !== "Saved" && (
        <line x1={sx(sel.y)} y1={sy(sel.x)} x2={sx(sel.keeper.y)} y2={sy(sel.keeper.x)}
          stroke="rgba(255,207,67,0.5)" strokeWidth={2} strokeDasharray="6 5" />
      )}

      {/* keeper square — only the selected shot's observed position */}
      {sel?.keeper && (
        <g>
          <rect x={sx(sel.keeper.y) - 7} y={sy(sel.keeper.x) - 7} width={14} height={14}
            fill="#f59e0b" stroke="#06140f" strokeWidth={1.5} />
          {isFutures && (
            <text x={sx(sel.keeper.y)} y={sy(sel.keeper.x) - 14} textAnchor="middle"
              fontSize={12} fontWeight={700} fill="#f59e0b"
              fontFamily="'Barlow Condensed',sans-serif"
              stroke="#06140f" strokeWidth={4} paintOrder="stroke">
              {keeperName}
            </text>
          )}
        </g>
      )}

      {/* Futures only: fine link + distinct shifted keeper ring */}
      {isFutures && sel?.keeper && shiftedY != null && (
        <g>
          <line x1={sx(sel.keeper.y)} y1={sy(sel.keeper.x)}
            x2={sx(shiftedY)} y2={sy(sel.keeper.x)}
            stroke="#ffcf43" strokeWidth={1.5} />
          <circle cx={sx(shiftedY)} cy={sy(sel.keeper.x)} r={10}
            fill="rgba(255,207,67,0.18)" stroke="#ffcf43" strokeWidth={3}
            strokeDasharray="4 4" />
        </g>
      )}
    </svg>
  );
}

function CurveChart({ sim, shift }: { sim: Simulation; shift: number }) {
  const W = 560;
  const H = 150;
  const PAD = 26;
  const cx = (offset: number) => PAD + ((offset + 2) / 4) * (W - 2 * PAD);
  const cy = (v: number) => H - PAD - v * (H - 2 * PAD);
  const pts = sim.curve.map((v, i) => `${cx(-2 + i * 0.05)},${cy(v)}`).join(" ");
  const shiftX = Math.max(PAD + 24, Math.min(W - PAD - 24, cx(shift)));
  const anchor = shift >= 1.5 ? "end" : shift <= -1.5 ? "start" : "middle";
  return (
    <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label="Keeper reach vs lateral shift, zero extra delay">
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g key={v}>
          <line x1={PAD} y1={cy(v)} x2={W - PAD} y2={cy(v)}
            stroke="rgba(245,245,235,0.08)" />
          <text x={4} y={cy(v) + 4} fontSize={9} fill="rgba(175,195,183,0.9)"
            fontFamily="ui-monospace,monospace">{Math.round(v * 100)}</text>
        </g>
      ))}
      <polyline points={pts} fill="none" stroke="#38bdf8" strokeWidth={2} />
      <line x1={cx(0)} y1={PAD} x2={cx(0)} y2={H - PAD}
        stroke="rgba(245,245,235,0.45)" strokeDasharray="3 4" />
      <circle cx={cx(0)} cy={cy(sim.curve[40])} r={4} fill="rgba(245,245,235,0.85)" />
      <text x={cx(0)} y={PAD - 8} textAnchor="middle" fontSize={10}
        fill="rgba(245,245,235,0.8)" fontFamily="ui-monospace,monospace">observed</text>
      <line x1={cx(shift)} y1={PAD} x2={cx(shift)} y2={H - PAD}
        stroke="#ffcf43" strokeDasharray="3 4" />
      <text x={shiftX} y={H - 6} textAnchor={anchor} fontSize={10}
        fill="#ffcf43" fontFamily="ui-monospace,monospace">
        {shift > 0 ? `+${shift.toFixed(2)}` : shift.toFixed(2)}m
      </text>
      <text x={W - 4} y={PAD - 8} textAnchor="end" fontSize={9}
        fill="rgba(175,195,183,0.9)" fontFamily="ui-monospace,monospace">
        lateral shift (m) →
      </text>
    </svg>
  );
}

function KickoffInner({ mode }: { mode: "investigate" | "futures" }) {
  const params = useSearchParams();
  const [at, setAt] = useState(() => {
    const q = Math.trunc(Number(params.get("at")));
    return Number.isInteger(q) && q >= START && q <= END
      ? q
      : mode === "futures" ? 3663 : START;
  });
  const [selected, setSelected] = useState<number | null>(() => {
    const q = Math.trunc(Number(params.get("shot")));
    return Number.isInteger(q) && params.get("shot") != null ? q : null;
  });
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [fetched, setFetched] = useState<Snapshot | null>(null);
  const [nonce, setNonce] = useState(0);
  const [snapError, setSnapError] = useState<string | null>(null);

  const [draft, setDraft] = useState(DEFAULT_QUESTION);
  const submitted = useRef({ question: DEFAULT_QUESTION, challenge: false });
  const [response, setResponse] = useState<Answer | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [pendingSource, setPendingSource] = useState<"claude" | "local" | null>(null);

  const [shift, setShift] = useState(1);
  const [delay, setDelay] = useState(0);
  const [result, setResult] = useState<Simulation | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const [opened, setOpened] = useState(false);
  const [expandedLabel, setExpandedLabel] = useState<string | null>(null);

  const askSeq = useRef(0);
  const simSeq = useRef(0);
  const snapSeq = useRef(0);
  const askAbort = useRef<AbortController | null>(null);
  const simAbort = useRef<AbortController | null>(null);
  const simTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const atRef = useRef(at);
  atRef.current = at;
  const pitchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // --- derived view state ---
  const snap = useMemo(() => {
    if (!fetched) return null;
    if (fetched.at <= at) return fetched;
    // rewound below the fetched slice: trim locally so the pitch never shows later evidence
    const shots = fetched.shots.filter((s) => s.at <= at);
    if (!shots.length) return null;
    const xgAll = shots.every((s) => s.xg != null);
    return {
      ...fetched,
      at,
      shots,
      saves: shots.filter((s) => s.outcome === "Saved" || s.outcome === "Saved To Post").length,
      off_target: shots.filter((s) => s.outcome === "Off T").length,
      xg: xgAll ? Math.round(shots.reduce((a, s) => a + (s.xg ?? 0), 0) * 100) / 100 : null,
    };
  }, [fetched, at]);
  const effectiveAt = snap?.at ?? at;
  const selShot =
    snap?.shots.find((s) => s.index === selected) ?? snap?.shots.at(-1) ?? null;
  const shotId = selShot?.index ?? null;
  const pinned =
    response?.source === "claude" && snap != null && response.at <= snap.at;
  const answer = snap && (pinned || response?.at === snap.at) ? response : null;
  const sim =
    snap && result && result.index === shotId && result.shift === shift &&
    result.delay === delay
      ? result
      : null;

  const navQuery = `?at=${effectiveAt}${shotId != null ? `&shot=${shotId}` : ""}`;
  const broadcastHref = `/?match=${snap?.match_id ?? "sb_3749192"}&at=${effectiveAt}`;
  const newShots = useMemo(
    () => (snap ? snap.shots.filter((s) => s.at >= START) : []),
    [snap]
  );
  const before = snap?.shots.filter((s) => s.at <= START) ?? [];
  const priorShots = before.length;
  const priorSaves = before.filter((s) => ["Saved", "Saved To Post"].includes(s.outcome)).length;
  const priorOff = before.filter((s) => s.outcome === "Off T").length;

  useEffect(
    () => () => {
      askAbort.current?.abort();
      simAbort.current?.abort();
    },
    []
  );

  // --- snapshot fetch: integer clock only, stale ignored, aborted on unmount ---
  useEffect(() => {
    const my = ++snapSeq.current;
    const ctrl = new AbortController();
    fetch(`${BASE}/replay?at=${at}`, { signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
        return r.json() as Promise<Snapshot>;
      })
      .then((s) => {
        if (snapSeq.current !== my) return;
        setFetched(s);
        setSnapError(null);
      })
      .catch((e) => {
        if (e.name === "AbortError" || snapSeq.current !== my) return;
        setSnapError(e.message || "Match unavailable. Check connection and retry.");
      });
    return () => ctrl.abort();
  }, [at, nonce]);

  // --- playback clock: 1x; stop at END without setPlaying inside setAt ---
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setAt((a) => Math.min(END, a + 1)), 1000);
    return () => clearInterval(t);
  }, [playing]);
  useEffect(() => {
    if (at >= END) setPlaying(false);
  }, [at]);

  const invalidate = useCallback((target: number) => {
    askSeq.current += 1;
    simSeq.current += 1;
    askAbort.current?.abort();
    simAbort.current?.abort();
    setAsking(false);
    setPendingSource(null);
    setRunning(false);
    if (simTimer.current) clearTimeout(simTimer.current);
    // a Claude verdict stays pinned while the clock stays at/after its timestamp
    setResponse((old) => (old?.source === "claude" && old.at <= target ? old : null));
    setAskError(null);
    setResult(null);
    setSimError(null);
  }, []);

  const seek = useCallback((next: number) => {
    const target = Math.max(START, Math.min(END, Math.trunc(next)));
    if (target !== atRef.current) invalidate(target);
    setSelected(null);
    setPlaying(false);
    setAt(target);
  }, [invalidate]);
  const rewind = () => seek(START);

  const togglePlay = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    setSelected(null);
    if (atRef.current >= END) {
      invalidate(START);
      setAt(START);
    }
    setPlaying(true);
  }, [playing, invalidate]);

  const post = useCallback(
    async (body: Record<string, unknown>, path: string, ctrl: AbortController) => {
      const r = await fetch(`${BASE}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
      return r.json();
    },
    []
  );

  const ask = useCallback(
    (challenge: boolean, claude: boolean, auto = false, atOverride?: number, reassess = false) => {
      const question = (auto || reassess ? submitted.current.question : draft).trim();
      if (!question) {
        if (!auto) setAskError("Type a question first.");
        return;
      }
      if (!auto) setPlaying(false); // never let a tick interrupt explicit asks
      const my = ++askSeq.current;
      askAbort.current?.abort();
      const ctrl = new AbortController();
      askAbort.current = ctrl;
      if (!auto) {
        setAskError(null);
        setAsking(true);
        setPendingSource(claude ? "claude" : "local");
      }
      const at = atOverride ?? effectiveAt;
      const body: Record<string, unknown> = { at, question, challenge, claude };
      // carry the previous Claude verdict into a challenge/reassess when it is still in the past
      if (!auto && claude && (challenge || reassess) && response?.source === "claude" && response.at <= at) {
        body.previous = response.verdict.slice(0, 500);
        body.previous_at = response.at;
      }
      post(body, "/investigate", ctrl)
        .then((a: Answer) => {
          if (askSeq.current === my) {
            submitted.current = { question, challenge };
            setResponse(a);
            if (!auto) setOpened(true);
          }
        })
        .catch((e) => {
          if (e.name === "AbortError" || askSeq.current !== my) return;
          if (!auto) setAskError(e.message || "Investigation unavailable. Use local evidence.");
        })
        .finally(() => {
          if (!auto && askSeq.current === my) {
            setAsking(false);
            setPendingSource(null);
          }
        });
    },
    [draft, post, effectiveAt, response]
  );

  // Auto local replay of the submitted question as the visible slice advances —
  // never while a pinned Claude answer stands.
  const snapAt = snap?.at;
  const hasPinned = pinned;
  useEffect(() => {
    if (mode !== "investigate" || snapAt == null || !snap?.shots.length) return;
    if (hasPinned || asking) return;
    if (response?.at === snapAt) return;
    ask(submitted.current.challenge, false, true, snapAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, snapAt, hasPinned, asking, response]);

  const runSim = useCallback(
    (engine: "cpu" | "modal", auto = false) => {
      if (shotId == null || !snap) return;
      if (simTimer.current) clearTimeout(simTimer.current); // manual run cancels pending auto
      if (!auto) setPlaying(false); // never let a tick interrupt remote work
      const my = ++simSeq.current;
      simAbort.current?.abort();
      const ctrl = new AbortController();
      simAbort.current = ctrl;
      setRunning(true);
      setSimError(null);
      post(
        { at: snap.at, index: shotId, shift, delay, engine },
        "/simulate",
        ctrl
      )
        .then((s: Simulation) => {
          if (simSeq.current === my) setResult(s);
        })
        .catch((e) => {
          if (e.name === "AbortError" || simSeq.current !== my) return;
          setResult(null);
          setSimError(e.message || "Simulation failed.");
        })
        .finally(() => {
          if (simSeq.current === my) setRunning(false);
        });
    },
    [shotId, snap, shift, delay, post]
  );

  // Futures: debounced CPU re-run whenever the effective shot or parameters change.
  useEffect(() => {
    if (mode !== "futures" || !snap || shotId == null) return;
    const shot = snap.shots.find((s) => s.index === shotId);
    if (!shot?.keeper) return;
    if (sim) return; // current params already have a valid result
    simTimer.current = setTimeout(() => runSim("cpu", true), 130);
    return () => {
      if (simTimer.current) clearTimeout(simTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, shotId, shift, delay, snap]);

  const focusShot = useCallback(
    (index: number) => {
      setSelected(index);
      setPlaying(false);
      pitchRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "nearest",
      });
    },
    []
  );

  const attempts = useMemo(
    () => (snap ? [...snap.shots].sort((a, b) => b.at - a.at) : []),
    [snap]
  );
  const shotByIndex = useMemo(
    () => new Map((snap?.shots ?? []).map((s) => [s.index, s])),
    [snap]
  );
  const showVerdict = !!answer && !asking && (opened || (effectiveAt > START && pick === null));
  const diff = sim ? (sim.alternate - sim.baseline) * 100 : null;
  const enabled = snap?.enabled ?? { claude: false, modal: false };
  const busy = asking || running;
  const hasNewerEvidence =
    answer && newShots.some((s) => s.at > answer.at) ? newShots.filter((s) => s.at > answer!.at).at(-1) : null;

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <span className={styles.brand}>
          <Mark />
          <span className={styles.wordmark}>Panna</span>
        </span>
        <nav className={styles.tabs} aria-label="Panna">
          {mode === "investigate" ? (
            <span className={`${styles.tab} ${styles.tabActive}`}>Investigate</span>
          ) : (
            <a href={`/investigate${navQuery}`} className={styles.tab}>Investigate</a>
          )}
          {mode === "futures" ? (
            <span className={`${styles.tab} ${styles.tabActive}`}>Futures</span>
          ) : (
            <a href={`/futures${navQuery}`} className={styles.tab}>Futures</a>
          )}
          <a href={broadcastHref} className={styles.tab}>Broadcast</a>
        </nav>
        <div className={styles.scorebug}>
          <span className={styles.scoreLine}>
            <span className={styles.kit} aria-hidden="true">
              <i style={{ background: "#ef0107" }} /><i style={{ background: "#fff" }} /><i style={{ background: "#ef0107" }} />
            </span>{" "}
            Arsenal&nbsp;&nbsp;0 – 0&nbsp;&nbsp;Fulham{" "}
            <span className={styles.kit} aria-hidden="true">
              <i style={{ background: "#fff" }} /><i style={{ background: "#111" }} /><i style={{ background: "#fff" }} />
            </span>
          </span>
          <span className={styles.scoreMeta}>
            Highbury · 30 Nov 2003
            <br />{" "}
            historical replay
          </span>
        </div>
      </header>

      <main className={styles.hero}>
        <section className={styles.stage}>
          <div className={styles.stageMain}>
          {mode === "investigate" && (
            <div className={styles.kicker}>Match file 01&nbsp;&nbsp;/&nbsp;&nbsp;Highbury · 30 Nov 2003</div>
          )}
          <h1 className={styles.headline}>
            {mode === "investigate" ? (
              <>Who stopped the <em>Invincibles?</em></>
            ) : (
              "One metre either way."
            )}
          </h1>
          {snap && (
            <div className={styles.dataRibbon}>
              <span className={styles.dataRibbonTeam}>Arsenal:</span>
              <span><b key={snap.shots.length}>{snap.shots.length}</b> shots</span>
              <span><b key={snap.saves}>{snap.saves}</b> saved</span>
              <span><b key={snap.off_target}>{snap.off_target}</b> off target</span>
              <span><b key={snap.xg}>{snap.xg != null ? snap.xg.toFixed(2) : "—"}</b> xG</span>
            </div>
          )}
          <div className={styles.clockRow}>
            <span className={styles.clock} aria-live="polite">{mmss(effectiveAt)}</span>
            <div className={styles.controls}>
              <button className={styles.btnGold} onClick={togglePlay}
                disabled={!snap || busy}>
                {playing ? <>{Icon.pause} Pause</> : at >= END ? <>{Icon.play} Replay</> : at <= START ? <>{Icon.play} Play 10s</> : <>{Icon.play} Play</>}
              </button>
              <button className={styles.iconBtn} onClick={rewind} disabled={busy}
                aria-label="Rewind to 61:00" title="Rewind">
                {Icon.rewind}
              </button>
              <button className={styles.iconBtn} onClick={() => seek(at - 1)}
                disabled={busy} aria-label="Step back one second">{Icon.prev}</button>
              <button className={styles.iconBtn} onClick={() => seek(at + 1)}
                disabled={busy} aria-label="Step forward one second">{Icon.next}</button>
            </div>
            <div className={styles.scrubWrap}>
              <input
                className={styles.scrub}
                type="range"
                min={START}
                max={END}
                step={1}
                value={at}
                aria-label="Replay clock"
                disabled={asking}
                onChange={(e) => seek(Number(e.target.value))}
              />
              {[3663, 3667].map((t) => (
                <button
                  key={t}
                  className={styles.tick}
                  style={{ left: `${((t - START) / (END - START)) * 100}%` }}
                  title={`Jump to ${mmss(t)}`}
                  aria-label={`Jump to ${mmss(t)}`}
                  disabled={asking}
                  onClick={() => seek(t)}
                />
              ))}
            </div>
          </div>
          <div className={styles.pitchWrap} ref={pitchRef}>
            {snap ? (
              <>
                <PitchSvg snap={snap} shotId={shotId} shift={shift} mode={mode}
                  hoverIndex={hoverIndex} onSelect={focusShot} />
                {selShot && (
                  <div className={styles.spotlight} aria-hidden="true" style={{
                    left: `${((sx(selShot.y) + 8) / (VB_W + 16)) * 100}%`,
                    top: `${((sy(selShot.x) + 38) / (VB_H + 46)) * 100}%`,
                  }} />
                )}
                {mode === "investigate" && snap && (
                  <div key={selShot?.index ?? -1} className={styles.lowerThird} aria-live="polite">
                    {selected === selShot?.index && selShot ? (
                      <>
                        <span className={styles.ltClock}>{mmss(selShot.at)} · {outcomeLabel(selShot.outcome).toUpperCase()}</span>
                        <span className={styles.ltName}>{surname(selShot.player).toUpperCase()}</span>
                        <span key={snap.saves} className={styles.ltCount}>{snap.saves} SAVES</span>
                      </>
                    ) : newShots.filter((s) => s.outcome === "Saved").length >= 2 ? (
                      <>
                        <span className={styles.ltClock}>TWO SAVES. FOUR SECONDS.</span>
                        <span className={styles.ltName}>
                          {surname(newShots[newShots.length - 2].player)} · {surname(newShots[newShots.length - 1].player)}
                        </span>
                        <span key={snap.saves} className={styles.ltCount}>{snap.saves} SAVES</span>
                      </>
                    ) : newShots.length === 1 ? (
                      <>
                        <span className={styles.ltClock}>{mmss(newShots[0].at)} · SAVED</span>
                        <span className={styles.ltName}>{surname(newShots[0].player).toUpperCase()}</span>
                        <span key={snap.saves} className={styles.ltCount}>{snap.saves} SAVES</span>
                      </>
                    ) : (
                      <>
                        <span className={styles.ltClock}>{snap.shots.length} ATTEMPTS. NO GOALS.</span>
                        <span key={snap.saves} className={styles.ltCount}>{snap.saves} SAVES</span>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div style={{ padding: 24 }} className={styles.status}>
                {snapError ? "Pitch unavailable" : "Loading replay…"}
              </div>
            )}
          </div>
          {selShot && (
            <div key={selShot.index} className={styles.caption}>
              <span className={styles.captionTime}>{mmss(selShot.at)}</span>
              <span className={styles.captionName}>{selShot.player}</span>
              <span className={styles.captionMeta}>{outcomeLabel(selShot.outcome)}</span>
              <span className={styles.captionXg}>
                {selShot.xg != null ? `${selShot.xg.toFixed(2)} xG` : "no xG recorded"}
              </span>
              {mode === "investigate" && (
                <a className={styles.compareLink}
                  href={`/futures${navQuery}`}>
                  Compare position →
                </a>
              )}
            </div>
          )}
          <div className={styles.liveLine}>
            {newShots.length === 0 && (
              <span>Play the next ten seconds to test the verdict.</span>
            )}
            {newShots.length === 1 && (
              <span>
                <strong>Save at {mmss(newShots[0].at)}</strong> · {surname(newShots[0].player)}
              </span>
            )}
            {newShots.length >= 2 && (
              <>
                <strong>Two saves, four seconds apart</strong>
                {newShots.slice(-2).map((s) => (
                  <button key={s.index}
                    className={`${styles.timeChip} ${s.index === shotId ? styles.timeChipActive : ""}`}
                    onClick={() => focusShot(s.index)}>
                    {mmss(s.at)}
                  </button>
                ))}
              </>
            )}
          </div>
          </div>
          <div className={styles.pitchNotes}>
          <div className={styles.legend}>
            <span><i style={{ background: "#38bdf8" }} /> {mode === "futures" ? "Arsenal" : "Saved attempt"}</span>
            {mode === "investigate" && (
              <span><i style={{ background: "transparent", border: "1.8px solid rgba(245,245,235,0.45)" }} /> Off target</span>
            )}
            <span><i style={{ background: "#f59e0b", borderRadius: 2 }} /> Fulham / keeper</span>
            {mode === "futures" && (
              <>
                <span><i style={{ background: "rgba(255,207,67,0.25)" }} /> Shot cone</span>
                <span><i style={{ background: "transparent", border: "2px dashed #ffcf43" }} /> Shifted keeper</span>
              </>
            )}
            <span><i style={{ background: "transparent", border: "2px solid #ffcf43" }} /> Selected</span>
            {mode === "investigate" && (
              <>
                <span>Line connects positions, not ball flight.</span>
                <span><i style={{ background: "#4d7d96", opacity: 0.55 }} /> Subdued discs = players in the freeze frame</span>
              </>
            )}
          </div>
          <div className={styles.credit}>
            Event data:{" "}
            <a href="https://github.com/statsbomb/open-data" target="_blank" rel="noreferrer">
              <img src="/statsbomb-open-data.png" alt="" className={styles.dataLogo} />
              StatsBomb Open Data
            </a>
          </div>
          <details className={styles.drawer} open={drawerOpen}
            onToggle={(e) => setDrawerOpen((e.target as HTMLDetailsElement).open)}>
            <summary>All {attempts.length} attempts to {mmss(effectiveAt)}</summary>
            <div className={styles.attempts}>
              {attempts.map((s) => (
                <button
                  key={s.index}
                  className={`${styles.attempt} ${s.index === shotId ? styles.attemptSel : ""}`}
                  onClick={() => focusShot(s.index)}
                >
                  <span className={styles.attemptTime}>{mmss(s.at)}</span>
                  <span>{s.player}</span>
                  <span className={styles.attemptMeta}>
                    {outcomeLabel(s.outcome)}
                    {s.xg != null ? ` · ${s.xg.toFixed(2)}` : ""}
                  </span>
                </button>
              ))}
            </div>
          </details>
          </div>
        </section>

        <aside className={styles.panel}>
          {snapError && (
            <div className={styles.error} role="alert">
              {snapError}{" "}
              <button className={styles.btn} onClick={() => { setSnapError(null); setNonce((n) => n + 1); }}>
                Retry
              </button>
            </div>
          )}

          {mode === "investigate" ? (
            <>
              {newShots.length > 0 && snap && (
                <div key={newShots.length} className={styles.reopened}>
                  <span className={styles.reopenedTitle}>The case reopened</span>
                  <span className={styles.reopenedClock}>61:00 → {mmss(effectiveAt)}</span>
                  <div className={styles.reopenedCols}>
                    <span><label>Shots</label><i>{priorShots}</i><b className={snap.shots.length !== priorShots ? styles.newVal : ""}>{snap.shots.length}</b></span>
                    <span><label>Saves</label><i>{priorSaves}</i><b className={snap.saves !== priorSaves ? styles.newVal : ""}>{snap.saves}</b></span>
                    <span><label>Off target</label><i>{priorOff}</i><b className={snap.off_target !== priorOff ? styles.newVal : ""}>{snap.off_target}</b></span>
                  </div>
                </div>
              )}
              <div>
                <h2 className={styles.panelTitle}>Pick a side.</h2>
                <p className={styles.panelSub}>It's still 0–0. Who gets the credit?</p>
                <div className={styles.ballots}>
                  {SIDES.map(([label, q], i) => (
                    <button key={label}
                      className={`${styles.ballot} ${pick === i ? styles.ballotOn : ""}`}
                      aria-pressed={pick === i}
                      disabled={asking}
                      onClick={() => {
                        setPick(i);
                        setDraft(q);
                        setOpened(false);
                        setAskError(null);
                        if (!asking && response) {
                          submitted.current = { question: q, challenge: false };
                          setResponse(null);
                        }
                      }}>
                      <svg width="32" height="32" viewBox={i === 1 ? "0 0 32 32" : "0 0 26 26"} aria-hidden="true"
                        fill="none" stroke="currentColor" strokeWidth="1.8"
                        strokeLinecap="round" strokeLinejoin="round">
                        {i === 0 && <path d="M8 22v-2L3 12c-1-2 1-3 2-2l3 3V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v9l-2 5v2ZM8 19h10" />}
                        {i === 1 && <><path d="M16 4l9 3v7c0 6-4 10.5-9 13-5-2.5-9-7-9-13V7z" /><path d="M12 14.5l3 3 5.5-6" /></>}
                        {i === 2 && <><path d="M3 21V8h17v13M4 12h15M4 16h15M8 9v11m6-11v11" /><circle cx="22" cy="4" r="2.5" /></>}
                      </svg>
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <input
                  ref={inputRef}
                  className={styles.textInput}
                  value={draft}
                  maxLength={300}
                  onChange={(e) => { setDraft(e.target.value); setPick(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter" && !asking) ask(false, false); }}
                  aria-label="Question"
                />
                <div className={styles.controls} style={{ marginTop: 12 }}>
                  {enabled.claude ? (
                    <>
                      <button className={styles.btnGold} disabled={asking}
                        onClick={() => ask(false, true)}>Ask Claude</button>
                      {showVerdict && (
                        <button className={styles.btn} disabled={asking}
                          title="Challenge the verdict — uses Claude"
                          onClick={() => ask(true, true)}>Challenge via Claude</button>
                      )}
                      <button className={styles.btn} disabled={!snap || asking}
                        onClick={() => ask(false, false)}>Local check</button>
                    </>
                  ) : (
                    <>
                      <button className={styles.btnGold} disabled={!snap || asking}
                        onClick={() => ask(false, false)}>Local check</button>
                      <button className={styles.btn} disabled={!snap || asking}
                        onClick={() => ask(true, false)}>Challenge</button>
                      <span className={styles.status}>Claude off — local evidence</span>
                    </>
                  )}
                </div>
                <div className={styles.prompts}>
                  {PROMPTS.map((q) => (
                    <button key={q} className={styles.prompt}
                      onClick={() => { setDraft(q); setPick(null); inputRef.current?.focus(); }}>
                      {q}
                    </button>
                  ))}
                </div>
                {asking && (
                  <div className={styles.status} role="status" style={{ marginTop: 8 }}>
                    {pendingSource === "claude" ? "Claude is checking the match evidence…" : "Checking evidence…"}
                  </div>
                )}
                {askError && <div className={styles.error} role="alert">{askError}</div>}
                {mode === "investigate" && effectiveAt === START && !opened && !asking && (
                  <div className={styles.illustration}>
                    <svg viewBox="0 0 320 74" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
                      <g stroke="rgba(175,195,183,0.45)" strokeWidth="1.2" fill="none" strokeLinecap="round">
                        <path d="M8 66h304" />
                        <path d="M14 58h292M14 52h292" />
                        <path d="M16 58v-6M40 58v-6M64 58v-6M88 58v-6M112 58v-6M136 58v-6M184 58v-6M208 58v-6M232 58v-6M256 58v-6M280 58v-6M304 58v-6" />
                      </g>
                      <g fill="rgba(175,195,183,0.5)">
                        {Array.from({ length: 24 }, (_, i) => (
                          <circle key={i} cx={20 + (i * 280) / 23} cy={i % 2 ? 48.5 : 45.5} r={1.4} />
                        ))}
                      </g>
                      <g stroke="#ffcf43" strokeWidth="1.5" fill="none" strokeLinecap="round">
                        <path d="M40 66V26M32 66L40 26l8 40M34 48l12-8M46 48l-12-8" />
                        <path d="M284 66V26M276 66l8-40 8 40M278 48l12-8M290 48l-12-8" />
                      </g>
                      <g fill="#ffcf43">
                        {[0, 1, 2, 3].map((c) => [0, 1].map((r) => (
                          <circle key={`l${c}${r}`} cx={33 + c * 4.7} cy={12 + r * 6} r={1.7} />
                        )))}
                        {[0, 1, 2, 3].map((c) => [0, 1].map((r) => (
                          <circle key={`r${c}${r}`} cx={277 + c * 4.7} cy={12 + r * 6} r={1.7} />
                        )))}
                      </g>
                      <g stroke="rgba(245,245,235,0.7)" strokeWidth="1.3" fill="none">
                        <circle cx="160" cy="26" r="10" />
                        <path d="M160 19v-3M160 33v3M153 26h-3M167 26h3" />
                      </g>
                      <path d="M160 26l4.5-3M160 26v5" stroke="rgba(245,245,235,0.7)" strokeWidth="1.3" strokeLinecap="round" />
                      <g stroke="rgba(175,195,183,0.45)" strokeWidth="1.2" fill="none">
                        <path d="M160 66V38" />
                      </g>
                    </svg>
                    <p className={styles.pullQuote}>
                      Would <em>seven seconds</em> change your mind?
                    </p>
                  </div>
                )}
              </div>

              {showVerdict && answer && (
                <div className={`${styles.verdict} ${answer.source === "local" ? styles.verdictLocal : ""}`}>
                  <div className={styles.verdictSource}>
                    {answer.source === "claude" ? `Claude · ${mmss(answer.at)}` : `Local read · ${mmss(answer.at)}`}
                  </div>
                  <p className={styles.verdictQ}>“{submitted.current.question}”</p>
                  <p className={styles.verdictText}>{answer.verdict}</p>
                  {answer.source === "claude" && effectiveAt > answer.at && (
                    <div className={styles.reassess}>
                      <button className={hasNewerEvidence ? styles.btnGold : styles.btn} disabled={asking}
                        onClick={() => ask(false, true, false, undefined, true)}>
                        Reassess with Claude
                      </button>
                      {hasNewerEvidence && (
                        <span className={styles.newEvidence}>
                          New evidence at {mmss(hasNewerEvidence.at)}
                        </span>
                      )}
                    </div>
                  )}
                  {answer.trace && answer.trace.steps.length > 0 && (
                    <details className={styles.disclosure}>
                      <summary>How Claude checked</summary>
                      {answer.trace.steps.map((st, i) => (
                        <div key={i} className={styles.traceRow}>
                          <b>{st.name}</b>
                          <span>{st.ms} ms</span>
                        </div>
                      ))}
                      <div className={styles.traceRow} style={{ borderTop: "1px solid var(--rule)" }}>
                        <span>
                          {answer.trace.model}
                          {answer.trace.verified
                            ? " · figures and visible event links checked"
                            : " · checks not verified"}
                        </span>
                        <span>
                          {answer.trace.elapsed_ms} ms
                          {answer.trace.cost_usd != null ? ` · $${answer.trace.cost_usd.toFixed(4)}` : ""}
                        </span>
                      </div>
                      {answer.trace.langfuse_id && (
                        <div className={styles.traceRow}>
                          {answer.trace.langfuse_url ? (
                            <a className={styles.compareLink} href={answer.trace.langfuse_url} target="_blank" rel="noreferrer">Open in Langfuse</a>
                          ) : <span>Langfuse trace ID</span>}
                          <code style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{answer.trace.langfuse_id}</code>
                        </div>
                      )}
                    </details>
                  )}
                  {answer.facts.length > 0 && (
                    <div className={styles.facts}>
                      {answer.facts.map((f, i) => {
                        const expanded = expandedLabel === f.label;
                        const shown = expanded ? f.indices : f.indices.slice(0, 3);
                        return (
                          <div key={i} className={styles.fact}>
                            <span className={styles.factLabel}>{f.label}</span>
                            {f.text}
                            {shown.length > 0 && (
                              <div className={styles.cites}>
                                {shown.map((idx) => {
                                  const s = shotByIndex.get(idx);
                                  return (
                                    <button key={idx}
                                      className={`${styles.cite} ${idx === shotId ? styles.citeActive : ""}`}
                                      title={s ? `${s.player} #${idx}` : `#${idx}`}
                                      onMouseEnter={() => setHoverIndex(idx)}
                                      onMouseLeave={() => setHoverIndex(null)}
                                      onFocus={() => setHoverIndex(idx)}
                                      onBlur={() => setHoverIndex(null)}
                                      onClick={() => focusShot(idx)}>
                                      {s ? mmss(s.at) : `#${idx}`}
                                    </button>
                                  );
                                })}
                                {!expanded && f.indices.length > 3 && (
                                  <button className={styles.moreBtn}
                                    onClick={() => setExpandedLabel(f.label)}>
                                    Show {f.indices.length - 3} more
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div>
                <h2 className={styles.panelTitle}>
                  Scenario — {selShot ? `${selShot.player} ${mmss(selShot.at)}` : "no shot visible"}
                </h2>
                <div className={styles.sliderRow}>
                  <label htmlFor="shift">Keeper shift</label>
                  <input id="shift" type="range" min={-2} max={2} step={0.05}
                    value={shift} onChange={(e) => setShift(Number(e.target.value))} />
                  <span className={styles.sliderVal}>{shift > 0 ? "+" : ""}{shift.toFixed(2)} m</span>
                </div>
                <div className={styles.sliderRow}>
                  <label htmlFor="delay">Extra reaction</label>
                  <input id="delay" type="range" min={0} max={200} step={10}
                    value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
                  <span className={styles.sliderVal}>+{delay} ms</span>
                </div>
                <div className={styles.controls} style={{ marginTop: 12 }}>
                  <button className={styles.btnGold}
                    disabled={!selShot?.keeper || running}
                    onClick={() => runSim("cpu")}>
                    {running ? "Running…" : "Run simulation"}
                  </button>
                  {enabled.modal ? (
                    <button className={styles.btn} disabled={!selShot?.keeper || running}
                      onClick={() => runSim("modal")}>Run on Modal GPU</button>
                  ) : (
                    <span className={styles.status}>Modal off — CPU only</span>
                  )}
                </div>
                {!selShot && (
                  <p className={styles.note} style={{ marginTop: 8 }}>
                    Advance to a saved attempt to compare keeper positions.
                  </p>
                )}
                {selShot && !selShot.keeper && (
                  <p className={styles.note} style={{ marginTop: 8 }}>
                    No keeper frame recorded for this shot — comparison declined.
                  </p>
                )}
                {simError && <div className={styles.error} role="alert">{simError}</div>}
              </div>

              {sim && (
                <>
                  <div className={styles.badge}>{sim.engine === "cpu" ? "Local" : "Modal"}{sim.engine === "modal" && sim.sandbox_id ? " · sandbox" : ""} · {sim.device} · {sim.elapsed_ms} ms</div>
                  <p className={styles.note}>
                    Share of simulated shots within reach, not save probability.
                  </p>
                  <div className={styles.readout}>
                    <div><b>{pct(sim.baseline)}</b><span>model at actual position</span></div>
                    <div><b>{pct(sim.alternate)}</b><span>
                      shifted {sim.shift > 0 ? "+" : ""}{sim.shift.toFixed(2)}m
                      {sim.delay ? ` · +${sim.delay}ms` : ""}
                    </span></div>
                    <div><b style={{ color: diff != null && diff > 0 ? "#2ea043" : diff != null && diff < 0 ? "#f85149" : undefined }}>
                      {diff != null ? `${diff > 0 ? "+" : ""}${diff.toFixed(1)} pp` : "—"}
                    </b><span>paired difference</span></div>
                  </div>
                  <div className={styles.readout} style={{ gridTemplateColumns: "1fr 1fr" }}>
                    <div><b>{pct(sim.reference)}</b><span>bisector policy reach</span></div>
                    <div><b>{sim.reference_shift > 0 ? "+" : ""}{sim.reference_shift.toFixed(2)} m</b><span>bisector offset</span></div>
                  </div>
                  <div>
                    <div className={styles.kicker}>Reach vs shift · zero extra delay</div>
                    <CurveChart sim={sim} shift={shift} />
                  </div>
                  <details className={styles.disclosure}>
                    <summary>Run receipt</summary>
                    <div className={styles.receipt}>
                      {`event      #${sim.index}
engine     ${sim.engine}${sim.sandbox_id ? ` · sandbox ${sim.sandbox_id}` : ""}
device     ${sim.device}
model      ${sim.version}
seed       ${sim.seed}
samples    ${sim.samples.toLocaleString()} paired draws
latency    ${sim.elapsed_ms} ms`}
                    </div>
                  </details>
                  <p className={styles.note}>
                    Hypothetical flat shots at a positioned keeper — uniform targets across a
                    7.32 m goal, 18–30 m/s, 150–250 ms reaction, 0.65 m reach + capped dive.
                    Not a goal probability, an xG model, or any injury/fatigue claim.
                  </p>
                </>
              )}
            </>
          )}
        </aside>
      </main>
    </div>
  );
}

export default function Kickoff({ mode }: { mode: "investigate" | "futures" }) {
  return (
    <Suspense fallback={null}>
      <KickoffInner mode={mode} />
    </Suspense>
  );
}
