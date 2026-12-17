import {
  appendClosedOutcome,
  evaluateRealizedContinuation,
  liveStageEvidence,
  pooledContinuationGate,
  rankPooledExecutionCandidates,
  REALIZED_CONTINUATION_MIN_SAMPLES,
  type ClosedOutcome,
} from "./progression";
import { BASE_LONG_NS, stageGrid } from "./stage-tree";
import { closedMinuteHistory, nextScanBatch, syncScanQueue } from "./scan";
import { BASE_SHORT_NS, REPLAY_EVIDENCE } from "./evidence";
import { stepPfRulesFromSettings, tpStepFloor } from "./step-pf";
import {
  autoIndicationCooldownMinutes,
  autoMaxHoldMinutes,
  indicationCooldownMs,
} from "./runtime-policy";
import { DEFAULT_SETTINGS, clampSettings, venueCost } from "./settings";
import { runSelfTests } from "./selftest";
import {
  arbPlan,
  axisFraction,
  betaOf,
  btcIndication,
  reverseIndication,
  sequentialOnNets,
  sizedFraction,
  tightenStop,
  trailStop,
  TYPE_VOLUME,
  type TrailMode,
} from "./coords";
import {
  indicationsFromMids,
  packSidesFromBars,
  type Bar,
} from "./indications";
import {
  decide,
  fitHawkes,
  hhmmss,
  marketModeOf,
  nextStreak,
  parseGoLive,
  proposeLesson,
  qualityScore,
  roundQty,
  spreadBps,
  stopPrice,
  upnl,
  walkBook,
  type DecisionInput,
} from "./math";
import type {
  ActionResult,
  AgentId,
  AgentView,
  Base,
  DeskSnapshot,
  LessonRule,
  LogLine,
  MarketMode,
  PositionView,
  Settings,
  Side,
  VenueId,
} from "./types";
import { BASES } from "./types";
import {
  bingxBook,
  bingxFunding,
  bingxTickers,
  bingxTime,
  bingxTrades,
  bybitBook,
  bybitProbe,
  bybitSigned,
  bybitTrades,
  readBingxBalance,
  bingxPositions,
  bingxOpenOrders,
  bingxContract,
  floorToContract,
  bingxBookOf,
  type Book,
  type KeyPair,
  type TopQuote,
  type TradePrint,
} from "./venues.server";

interface Pos {
  id: string;
  venue: VenueId;
  base: Base;
  side: Side;
  qty: number;
  originalQty: number;
  entry: number;
  stop: number;
  margin: number;
  leverage: number;
  tier: number;
  tierTargetQty?: number;
  tierFilledQty?: number;
  openedTs: number;
  maxHoldMs: number;
  fundingAtEntry: number;
  fees: number;
  exitNet?: number;
  peak: number;
  blindSince: number;
  entrySpread: number;
  tag: string;
  baseDist: number;
  trail: TrailMode;
  pairId: string;
  evidence?: { key: string; paper: boolean; net: number; valid: boolean };
  reconcilePending?: boolean;
  signedBook?: ReturnType<typeof bingxBookOf>;
}

interface VenueRt {
  ok: boolean;
  lastTs: number;
  latencyMs: number | null;
  error: string;
  last4: string;
  quotes: Partial<Record<Base, TopQuote>>;
}

interface Desk {
  settings: Settings;
  mode: "PAPER" | "LIVE";
  killed: boolean;
  killReason: string;
  cash: number;
  dayStart: number;
  dayKey: string;
  realized: number;
  fees: number;
  wins: number;
  losses: number;
  trades: number;
  longs: number;
  shorts: number;
  skips: number;
  lossStreak: number;
  pauseUntil: number;
  cleanNights: number;
  dayErrors: boolean;
  liveMax: number | null;
  pendingLive: number | null;
  positions: Pos[];
  logs: LogLine[];
  lessons: LessonRule[];
  skipCounts: Map<string, number>;
  equityCurve: { t: number; e: number }[];
  agents: Record<AgentId, AgentView>;
  bingx: VenueRt;
  bybit: VenueRt;
  books: Record<string, Book>;
  prints: Record<string, TradePrint[]>;
  funding: Record<
    string,
    { rate: number; mark: number; index: number; ts: number }
  >;
  btc1h: number | null;
  sol1h: number | null;
  clockSkewMs: number | null;
  keys: Partial<Record<VenueId, KeyPair>>;
  notes: string[];
  startedTs: number;
  lastTickTs: number;
  scanQueue: Base[];
  scanStatus: Map<
    Base,
    { state: "evaluated" | "blocked" | "error"; reason: string; ts: number }
  >;
  seq: number;
  lessonSeq: number;
  best: string;
  worst: string;
  bestPnl: number | null;
  worstPnl: number | null;
  lastClock: number;
  lastTicker: number;
  lastKline: number;
  lastBybit: number;
  lastSample: number;
  firstFillDay: string;
  lock: boolean;
  executionEvidence: Map<string, { ts: number; net: number }[]>;
  indicationResults: Map<string, ClosedOutcome[]>;
  indicationPauseUntil: Map<string, number>;
  executionEvidenceGcAt?: number;
  indicationResultsGcAt?: number;
  mids: Partial<Record<Base, number[]>>;
  rets: Partial<Record<Base, number[]>>;
  /** Closed and current 1-minute bars. The open minute is dropped before a pack read. */
  minutes: Partial<Record<Base, Bar[]>>;
  minuteBoot: boolean;
  lastMinuteBoot: number;
  namesPending: boolean;
  evaluatedNames: Set<Base>;
  axisPauseBySet: Map<string, number>;
  ideaCursor: Partial<Record<Base, number>>;
  arbLogAt: number;
  /** Live scan list. Forced majors first, then the ranked extras, up to symbolCount. */
  names: Base[];
  namesAt: number;
  nameWant: number;
}

const AGENTS: AgentId[] = [
  "HOUND",
  "VAULT",
  "FLASH",
  "SHADOW",
  "ALARM",
  "CASHOUT",
  "ECHO",
  "CHIEF",
];

function blankVenue(): VenueRt {
  return {
    ok: false,
    lastTs: 0,
    latencyMs: null,
    error: "unknown",
    last4: "",
    quotes: {},
  };
}

function createDesk(): Desk {
  const now = Date.now();
  const settings = { ...DEFAULT_SETTINGS };
  const agents = {} as Record<AgentId, AgentView>;
  for (const id of AGENTS) {
    agents[id] = { id, line: "warming up", lastTs: now, tone: "wait" };
  }
  return {
    settings,
    mode: "PAPER",
    killed: false,
    killReason: "",
    cash: settings.paperEquity,
    dayStart: settings.paperEquity,
    dayKey: new Date(now).toISOString().slice(0, 10),
    realized: 0,
    fees: 0,
    wins: 0,
    losses: 0,
    trades: 0,
    longs: 0,
    shorts: 0,
    skips: 0,
    lossStreak: 0,
    pauseUntil: 0,
    cleanNights: 0,
    dayErrors: false,
    liveMax: null,
    pendingLive: null,
    positions: [],
    logs: [],
    lessons: [],
    skipCounts: new Map(),
    equityCurve: [{ t: now, e: settings.paperEquity }],
    agents,
    bingx: blankVenue(),
    bybit: blankVenue(),
    books: {},
    prints: {},
    funding: {},
    btc1h: null,
    sol1h: null,
    clockSkewMs: null,
    keys: {},
    notes: [],
    startedTs: now,
    lastTickTs: 0,
    scanQueue: [],
    scanStatus: new Map(),
    seq: 1,
    lessonSeq: 1,
    best: "unknown",
    worst: "unknown",
    bestPnl: null,
    worstPnl: null,
    lastClock: 0,
    lastTicker: 0,
    lastKline: 0,
    lastBybit: 0,
    lastSample: 0,
    firstFillDay: "",
    lock: false,
    executionEvidence: new Map(),
    indicationResults: new Map(),
    mids: {},
    rets: {},
    minutes: {},
    minuteBoot: false,
    lastMinuteBoot: 0,
    namesPending: false,
    evaluatedNames: new Set(),
    axisPauseBySet: new Map(),
    indicationPauseUntil: new Map(),
    ideaCursor: {},
    arbLogAt: 0,
    names: [...BASES],
    namesAt: 0,
    nameWant: 0,
  };
}

function bag(): { desk: Desk; timer?: ReturnType<typeof setInterval> } {
  const g = globalThis as unknown as {
    __cts?: { desk: Desk; timer?: ReturnType<typeof setInterval> };
  };
  if (!g.__cts) g.__cts = { desk: createDesk() };
  return g.__cts;
}

function desk(): Desk {
  return bag().desk;
}

function log(d: Desk, text: string, tone: LogLine["tone"] = "info") {
  const line = `${hhmmss(Date.now())} ${text}`;
  const prev = d.logs[0];
  if (prev && prev.text === line) return;
  d.logs.unshift({ ts: Date.now(), text: line, tone });
  if (d.logs.length > 400) d.logs.length = 400;
  if (tone === "kill" || tone === "down") d.dayErrors = true;
}

function agent(d: Desk, id: AgentId, line: string, tone: AgentView["tone"]) {
  d.agents[id] = { id, line, lastTs: Date.now(), tone };
}

function countSkip(d: Desk, reason: string) {
  d.skips += 1;
  const key = reason.slice(0, 80);
  d.skipCounts.set(key, (d.skipCounts.get(key) ?? 0) + 1);
}

function markPx(d: Desk, venue: VenueId, base: Base): number | null {
  const q = (venue === "bingx" ? d.bingx : d.bybit).quotes[base];
  if (!q || Date.now() - q.ts > 15_000) return null;
  return q.last;
}

function equityOf(d: Desk): number {
  let u = 0;
  for (const p of d.positions) {
    const m = markPx(d, p.venue, p.base);
    if (m === null) continue;
    u += upnl(p.side, p.entry, m, p.qty);
  }
  return d.cash + u;
}

const EVIDENCE_MAX_AGE_MS = 14 * 86_400_000;
const EVIDENCE_LIMIT = 600;

function executionKey(
  d: Desk,
  venue: VenueId,
  base: Base,
  side: Side,
  strategy: string,
  trail: TrailMode,
) {
  const s = d.settings;
  const venueSettings =
    venue === "bingx"
      ? [s.bingxEnv, s.bingxTaker, s.bingxMaker]
      : [s.bybitTaker, s.bybitMaker];
  return JSON.stringify([
    venue,
    base,
    side,
    strategy,
    ...venueSettings,
    s.stopLoss,
    s.holdMin,
    s.maxHoldMin,
    s.autoMaxHold,
    s.trailMode,
    s.trailDyn,
    s.tp1,
    s.tp2,
    s.tp3,
    s.tp1Frac,
    s.tp2Frac,
    s.stepPfEnabled,
    s.stepPfMode,
    s.stepPfRatio,
    s.stepPfMax,
    s.stepPfMaxStepPct,
    s.stepPfAutoRatio,
    s.stepPfByStep,
    s.stepPfBySlRatio,
    s.slipOfFees,
    s.leverage,
    s.maxPerTrade,
    s.gate,
    s.maxSlippage,
    s.maxSpreadBps,
    ...(s.trailMode === 3 && strategy !== "arb" ? [trail] : []),
  ]);
}

/** Close a position through the venue it was actually opened on, even if the desk mode changes. */
function positionIsSigned(p: Pos) {
  return p.evidence ? !p.evidence.paper : p.signedBook !== undefined;
}

function stageGridOf(s: Settings) {
  const grid = stageGrid(BASE_SHORT_NS, BASE_LONG_NS);
  if (s.stageMainShort) grid.main.short = [0, s.stageMainShort];
  if (s.stageRealShort) grid.real.short = [0, s.stageRealShort];
  if (s.stageMainLong) grid.main.long = [0, s.stageMainLong];
  if (s.stageRealLong) grid.real.long = [0, s.stageRealLong];
  if (s.stageExecLong) grid.exec.long = [0, s.stageExecLong];
  return grid;
}

function exactNets(d: Desk, key: string, now: number) {
  return (d.executionEvidence.get(key) ?? [])
    .filter(({ ts }) => ts > now - EVIDENCE_MAX_AGE_MS && ts <= now)
    .map(({ net }) => net);
}

function configuredMinPf(d: Desk) {
  const stepPfRules = stepPfRulesFromSettings(d.settings);
  return tpStepFloor(
    d.settings.minPf,
    [d.settings.tp1, d.settings.tp2, d.settings.tp3].map((tp) => ({
      tpPercent: tp * 100,
      slRatio: d.settings.stopLoss / tp,
    })),
    stepPfRules,
  );
}

function stageEvidenceOf(d: Desk, key: string, now: number) {
  return liveStageEvidence(
    exactNets(d, key, now),
    key,
    {
      history: d.settings.evidenceHistory,
      last: d.settings.evidenceLast,
      autoPf: d.settings.autoPf === 1,
    },
    configuredMinPf(d),
    stageGridOf(d.settings),
  );
}

function realizedContinuationOf(d: Desk, key: string, now: number) {
  const outcomes = (d.indicationResults.get(key) ?? []).filter(
    ({ ts }) => ts > now - EVIDENCE_MAX_AGE_MS && ts <= now,
  );
  return evaluateRealizedContinuation(
    outcomes,
    configuredMinPf(d),
    d.settings.autoPf === 1,
  );
}

function eligibleEvidence(d: Desk, key: string, now: number) {
  const eligibleExec = stageEvidenceOf(d, key, now).filter(
    (set) => set.stage === "exec" && set.eligible,
  );
  if (!eligibleExec.length || !realizedContinuationOf(d, key, now).passed)
    return false;
  const pooled = eligibleExec[0]!;
  return pooledContinuationGate(
    pooled.pooledPf,
    pooled.pooledSamples,
    configuredMinPf(d),
    d.settings.autoPf === 1,
  ).passed;
}

function axisPauseRemaining(d: Desk, key: string) {
  const count = d.axisPauseBySet.get(key) ?? 0;
  if (count === 1) d.axisPauseBySet.delete(key);
  else if (count > 1) d.axisPauseBySet.set(key, count - 1);
  return count;
}

function accrueEvidence(
  d: Desk,
  p: Pos,
  qty: number,
  price: number | null,
  final: boolean,
) {
  const evidence = p.evidence;
  if (!evidence) return;
  if (price === null || !Number.isFinite(price) || price <= 0)
    evidence.valid = false;
  else {
    const { taker } = venueCost(d.settings, p.venue);
    evidence.net +=
      upnl(p.side, p.entry, price, qty) -
      price * qty * taker * (1 + d.settings.slipOfFees);
  }
  if (!final) return;
  if (!evidence.paper) {
    // Signed outcomes are kept in the realized-close ledger below. Only an
    // unknown close invalidates the independent paper qualification chain.
    if (!evidence.valid || !Number.isFinite(evidence.net))
      d.executionEvidence.delete(evidence.key);
    return;
  }
  if (!evidence.valid || !Number.isFinite(evidence.net)) {
    // Unknown closes invalidate the proof chain. A known loss is a sample and
    // must remain in the PF denominator instead of erasing prior history.
    d.executionEvidence.delete(evidence.key);
    return;
  }
  const ts = Date.now();
  const prior = d.executionEvidence.get(evidence.key) ?? [];
  const next = appendClosedOutcome(
    prior.map((row) => ({ ...row, source: "paper" as const })),
    { ts, net: evidence.net, source: "paper" as const },
    EVIDENCE_LIMIT,
  );
  if (next)
    d.executionEvidence.set(
      evidence.key,
      next.map(({ ts, net }) => ({ ts, net })),
    );
  if (ts - (d.executionEvidenceGcAt ?? 0) >= 60_000) {
    d.executionEvidenceGcAt = ts;
    for (const [key, rows] of d.executionEvidence) {
      if ((rows.at(-1)?.ts ?? 0) > ts - EVIDENCE_MAX_AGE_MS) continue;
      d.executionEvidence.delete(key);
      d.axisPauseBySet.delete(key);
    }
  }
}

function keyOf(venue: VenueId, base: Base): string {
  return `${venue}:${base}`;
}

function heal(d: Desk) {
  d.settings = clampSettings({ ...DEFAULT_SETTINGS, ...d.settings });
  if (!d.executionEvidence) d.executionEvidence = new Map();
  if (!d.indicationResults) d.indicationResults = new Map();
  if (!d.mids) d.mids = {};
  if (!d.rets) d.rets = {};
  if (!d.minutes) d.minutes = {};
  if (typeof d.minuteBoot !== "boolean") d.minuteBoot = false;
  if (!Number.isFinite(d.lastMinuteBoot)) d.lastMinuteBoot = 0;
  if (!d.evaluatedNames) d.evaluatedNames = new Set();
  if (!d.scanQueue) d.scanQueue = [];
  if (!d.scanStatus) d.scanStatus = new Map();
  if (!d.ideaCursor) d.ideaCursor = {};
  if (!d.axisPauseBySet) d.axisPauseBySet = new Map();
  if (!d.indicationPauseUntil) d.indicationPauseUntil = new Map();
  if (!Array.isArray(d.names)) d.names = [...BASES];
  if (!Number.isFinite(d.namesAt)) d.namesAt = 0;
  if (!Number.isFinite(d.nameWant)) d.nameWant = 0;
}

function pushMid(d: Desk, base: Base, px: number) {
  if (!(px > 0)) return;
  const arr = d.mids[base] ?? [];
  const prev = arr[arr.length - 1];
  arr.push(px);
  if (arr.length > 24) arr.shift();
  d.mids[base] = arr;
  if (prev && prev > 0) {
    const rets = d.rets[base] ?? [];
    rets.push(px / prev - 1);
    if (rets.length > 24) rets.shift();
    d.rets[base] = rets;
  }
}

function trailsFor(d: Desk): TrailMode[] {
  const mode = d.settings.trailMode;
  if (mode <= 0) return ["off"];
  if (mode === 1) return ["fixed"];
  if (mode === 2) return ["dyn"];
  return ["fixed", "dyn"];
}

function ideasOf(
  d: Desk,
  base: Base,
  now: number,
): { side: Side; score: number; kind: string }[] {
  const bars = closedMinuteHistory(d.minutes[base] ?? [], now);
  const pack = bars ? packSidesFromBars(bars) : [];
  const mids = d.mids[base];
  if (!mids || mids.length < 8) return pack;
  const a = mids[mids.length - 8]!;
  const b = mids[mids.length - 1]!;
  if (!(a > 0) || !(b > 0)) return pack;
  const ret = b / a - 1;
  let lo = a;
  let hi = a;
  for (const px of mids) {
    lo = Math.min(lo, px);
    hi = Math.max(hi, px);
  }
  const atrPct = (hi - lo) / a;
  const btcM = d.mids.BTC;
  const btcRet =
    btcM && btcM.length >= 8 && btcM[btcM.length - 8]! > 0
      ? btcM[btcM.length - 1]! / btcM[btcM.length - 8]! - 1
      : (d.btc1h ?? 0);
  const beta = betaOf(d.rets[base] ?? [], d.rets.BTC ?? []);
  const btc = btcIndication(ret, btcRet, beta);
  const rev = reverseIndication(ret, btcRet, atrPct / 4);
  const moves: { side: Side; score: number; kind: string }[] = [];
  if (btc.side)
    moves.push({ side: btc.side, score: btc.score, kind: `btc ${btc.note}` });
  if (rev.side) moves.push({ side: rev.side, score: rev.score, kind: "rev" });
  moves.sort((a, b) => b.score - a.score);
  return [...moves, ...indicationsFromMids(mids), ...pack];
}

function ensureTimer() {
  const b = bag();
  if (b.timer) return;
  b.timer = setInterval(() => {
    void tick();
  }, 3000);
}

export async function tickAndSnapshot(): Promise<DeskSnapshot> {
  ensureTimer();
  if (Date.now() - desk().lastTickTs > 2000) await tick();
  return snapshot();
}

async function bootMinutes(d: Desk) {
  try {
    const { loadBaseMinutes } = await import("./history.server");
    const names = [...d.names].sort(
      (a, b) => (d.minutes[a]?.at(-1)?.t ?? 0) - (d.minutes[b]?.at(-1)?.t ?? 0),
    );
    for (let i = 0; i < names.length; i += 4) {
      const current = names
        .slice(i, i + 4)
        .filter((base) => d.names.includes(base));
      const rows = await loadBaseMinutes(current);
      for (const { base, rows: closed } of rows) {
        if (d.names.includes(base)) d.minutes[base] = closed;
      }
    }
  } catch {
    /* The minute pack waits for the next closed bar. */
  } finally {
    d.minuteBoot = false;
    d.lastMinuteBoot = Date.now();
  }
}

async function tick() {
  const d = desk();
  if (d.lock) return;
  d.lock = true;
  try {
    const now = Date.now();
    heal(d);
    rollDay(d, now);
    if (now - d.lastClock > 10_000) await refreshClock(d);
    if (
      !d.namesPending &&
      (now - d.namesAt > 5 * 60_000 || d.nameWant !== d.settings.symbolCount)
    )
      void refreshNames(d);
    if (now - d.lastTicker > 2500) await refreshBingx(d);
    if (now - d.lastKline > 60_000) void refreshHours(d);
    if (d.names.length && !d.minuteBoot && now - d.lastMinuteBoot >= 1000) {
      d.minuteBoot = true;
      void bootMinutes(d);
    }
    if (now - d.lastBybit > 30_000) void refreshBybit(d);
    await managePositions(d);
    const batch = Math.max(1, d.settings.batchSize);
    const bases = nextScanBatch(d.scanQueue, d.names, batch);
    const tapeResults = await Promise.allSettled(
      bases.map((base) => pollTape(d, "bingx", base)),
    );
    tapeResults.forEach((result, index) => {
      if (result.status === "rejected")
        log(d, `ERROR ${bases[index]} trade tape refresh`, "down");
    });
    if (d.bybit.ok && !d.bingx.ok) {
      await Promise.allSettled(
        bases
          .filter((base) => markPx(d, "bybit", base) !== null)
          .map((base) => pollTape(d, "bybit", base)),
      );
    }
    for (const base of bases) {
      if (!d.names.includes(base)) continue;
      try {
        await consider(d, base);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "evaluation failed";
        d.scanStatus.set(base, { state: "error", reason, ts: Date.now() });
        d.evaluatedNames.delete(base);
        log(d, `ERROR ${base} evaluation ${reason}`, "down");
      }
    }
    await scanArb(d);
    archiveLessons(d);
    if (now - d.lastSample > 15_000) {
      d.equityCurve.push({ t: Date.now(), e: round2(equityOf(d)) });
      if (d.equityCurve.length > 240)
        d.equityCurve.splice(0, d.equityCurve.length - 240);
      d.lastSample = Date.now();
    }
    if (d.logs.length === 0 || Date.now() - d.logs[0]!.ts > 50_000) {
      log(d, "HEARTBEAT desk alive, waiting on the tape");
    }
    paintAgents(d);
    d.lastTickTs = Date.now();
  } catch (err) {
    d.dayErrors = true;
    log(
      d,
      `ERROR tick ${err instanceof Error ? err.message : "unknown"}`,
      "down",
    );
  } finally {
    d.lock = false;
  }
}

function rollDay(d: Desk, now: number) {
  const key = new Date(now).toISOString().slice(0, 10);
  if (key === d.dayKey) return;
  if (!d.dayErrors) d.cleanNights += 1;
  d.dayKey = key;
  d.dayStart = equityOf(d);
  d.dayErrors = false;
  d.firstFillDay = "";
  log(d, `MODE new UTC day · clean nights ${d.cleanNights}`, "info");
}

async function refreshNames(d: Desk) {
  d.namesAt = Date.now();
  d.namesPending = true;
  const settings = d.settings;
  d.nameWant = settings.symbolCount;
  const current = () =>
    d.settings.symbolCount === settings.symbolCount &&
    d.settings.rankMode === settings.rankMode &&
    d.settings.bingxEnv === settings.bingxEnv;
  const installNames = (names: Base[]) => {
    const active = new Set(names);
    if (names.some((name) => !d.names.includes(name))) d.lastTicker = 0;
    d.scanQueue = syncScanQueue(d.scanQueue, d.names, names);
    d.names = names;
    for (const base of d.scanStatus.keys())
      if (!active.has(base)) d.scanStatus.delete(base);
    for (const base of Object.keys(d.minutes))
      if (!active.has(base)) delete d.minutes[base];
    d.evaluatedNames = new Set(
      names.filter((name) => d.evaluatedNames.has(name)),
    );
  };
  try {
    const { loadTradeNames } = await import("./history.server");
    const { rankModeOf } = await import("./universe");
    const got = await loadTradeNames(
      settings.symbolCount,
      rankModeOf(settings.rankMode),
      bingxBookOf(settings.bingxEnv),
      (names) => {
        if (current() && names.length > d.names.length) {
          installNames(names);
          log(
            d,
            `UNIVERSE ${names.length}/${settings.symbolCount} · scanning while hourly ranks load`,
          );
        }
      },
    );
    if (!current()) {
      d.namesAt = 0;
      return;
    }
    if ("error" in got) {
      log(d, `UNIVERSE ${got.error}`, "down");
      return;
    }
    const prev = d.names.join(",");
    installNames(got.names);
    if (
      d.names.join(",") !== prev ||
      got.names.length !== settings.symbolCount
    ) {
      log(
        d,
        `UNIVERSE ${got.note}`,
        got.names.length === settings.symbolCount ? "info" : "warn",
      );
    }
  } catch (err) {
    log(
      d,
      `UNIVERSE ${err instanceof Error ? err.message : "unknown"}`,
      "down",
    );
  } finally {
    d.namesPending = false;
  }
}

async function refreshClock(d: Desk) {
  const r = await bingxTime();
  d.lastClock = Date.now();
  if ("error" in r) {
    d.clockSkewMs = null;
    log(d, `ERROR clock unknown · ${r.error}`, "down");
    return;
  }
  d.clockSkewMs = r.server - Date.now();
  if (Math.abs(d.clockSkewMs) > 2000) {
    log(
      d,
      `ERROR clock drift ${d.clockSkewMs}ms · new entries stopped`,
      "down",
    );
  }
}

async function refreshBingx(d: Desk) {
  const names = [
    ...new Set([
      ...(d.names.length ? d.names : BASES),
      ...d.positions.filter((p) => p.venue === "bingx").map((p) => p.base),
    ]),
  ];
  const r = await bingxTickers(names);
  d.lastTicker = Date.now();
  if ("error" in r) {
    d.bingx.ok = false;
    d.bingx.error = r.error;
    d.bingx.latencyMs = r.ms;
    log(d, `ERROR BINGX ticker ${r.error}`, "down");
    return;
  }
  d.bingx.ok = true;
  d.bingx.error = "";
  d.bingx.lastTs = Date.now();
  d.bingx.latencyMs = r.ms;
  d.bingx.quotes = r.quotes;
}

async function refreshHours(d: Desk) {
  d.lastKline = Date.now();
  const { loadHourCloses } = await import("./history.server");
  const [btc, sol] = await Promise.all([
    loadHourCloses("BTC"),
    loadHourCloses("SOL"),
  ]);
  d.btc1h = "error" in btc ? null : (btc.last - btc.prev) / btc.prev;
  d.sol1h = "error" in sol ? null : (sol.last - sol.prev) / sol.prev;
  const mode = modeOf(d);
  log(
    d,
    `MODE ${mode} BTC 1h ${fmtPct(d.btc1h)} SOL 1h ${fmtPct(d.sol1h)}`,
    mode === "NO_BUYS" || mode === "UNKNOWN" ? "warn" : "info",
  );
  if (mode === "NO_BUYS") tightenStops(d, 0.03);
}

async function refreshBybit(d: Desk) {
  d.lastBybit = Date.now();
  const r = await bybitProbe("BTC");
  if ("error" in r) {
    d.bybit.ok = false;
    d.bybit.error = r.error;
    d.bybit.latencyMs = r.ms;
    d.bybit.lastTs = Date.now();
    return;
  }
  d.bybit.ok = true;
  d.bybit.error = "";
  d.bybit.latencyMs = r.ms;
  d.bybit.lastTs = Date.now();
  d.bybit.quotes.BTC = r.quote;
  for (const base of BASES) {
    if (base === "BTC") continue;
    const one = await bybitProbe(base);
    if (!("error" in one)) d.bybit.quotes[base] = one.quote;
  }
}

async function pollTape(d: Desk, venue: VenueId, base: Base) {
  const r =
    venue === "bingx" ? await bingxTrades(base) : await bybitTrades(base);
  if ("error" in r) {
    log(d, `ERROR ${venue.toUpperCase()} ${base} trades ${r.error}`, "down");
    return;
  }
  const k = keyOf(venue, base);
  const buf = d.prints[k] ?? [];
  const identity = (trade: TradePrint) =>
    `${trade.ts}:${trade.price}:${trade.qty}:${trade.buy}`;
  const seen = new Set(buf.map(identity));
  for (const t of r.trades) {
    const id = identity(t);
    if (seen.has(id)) continue;
    seen.add(id);
    buf.push(t);
  }
  buf.sort((a, b) => a.ts - b.ts);
  if (buf.length > 240) buf.splice(0, buf.length - 240);
  d.prints[k] = buf;
}

function tapeLean(prints: TradePrint[]): {
  lean: "long" | "short" | "neutral";
  p: number | null;
  echo: number;
  whales: number;
  lambda: number;
  mu: number;
} {
  const now = Date.now();
  const recent = prints.filter((t) => now - t.ts < 180_000);
  const buys = recent.filter((t) => t.buy);
  const sells = recent.filter((t) => !t.buy);
  const fitB = fitHawkes(
    buys.map((t) => t.ts),
    now,
  );
  const fitS = fitHawkes(
    sells.map((t) => t.ts),
    now,
  );
  const buyQ = buys.reduce((s, t) => s + t.quote, 0);
  const sellQ = sells.reduce((s, t) => s + t.quote, 0);
  const tot = buyQ + sellQ;
  let lean: "long" | "short" | "neutral" = "neutral";
  let p: number | null = null;
  if (recent.length >= 12 && tot > 0) {
    if (buyQ / tot >= 0.65 && fitB.lambda > fitB.mu * 2) {
      lean = "long";
      p = Math.min(0.8, 0.55 + buyQ / tot / 5);
    } else if (sellQ / tot >= 0.65 && fitS.lambda > fitS.mu * 2) {
      lean = "short";
      p = Math.min(0.8, 0.55 + sellQ / tot / 5);
    }
  }
  const last60 = prints.filter((t) => now - t.ts <= 60_000).length;
  const prev60 = prints.filter(
    (t) => now - t.ts > 60_000 && now - t.ts <= 120_000,
  ).length;
  const echo =
    prev60 === 0
      ? last60 > 8
        ? 0.4
        : 0
      : Math.max(0, Math.min(1, last60 / prev60 / 3));
  const quotes = recent.map((t) => t.quote).sort((a, b) => a - b);
  const med = quotes[Math.floor(quotes.length / 2)] ?? 0;
  const large = med > 0 ? recent.filter((t) => t.quote >= med * 8) : [];
  const largeBuy = large.filter((t) => t.buy).length;
  const largeSell = large.length - largeBuy;
  const whales =
    large.length >= 3 && (largeBuy >= 3 || largeSell >= 3)
      ? 1
      : large.length
        ? 0.3
        : 0;
  const lambda = Math.max(fitB.lambda, fitS.lambda);
  const mu = Math.max(fitB.mu, fitS.mu);
  return { lean, p, echo, whales, lambda, mu };
}

function maxHoldMs(d: Desk, base: Base, venue: VenueId): number {
  const { maxHoldMin, holdMin, autoMaxHold, tp1 } = d.settings;
  if (!autoMaxHold) return maxHoldMin * 60_000;
  const bars =
    closedMinuteHistory(d.minutes[base] ?? [], Date.now())?.slice(-24) ?? [];
  const avgRange = bars.length
    ? bars.reduce(
        (sum, bar) => sum + (bar.h - bar.l) / Math.max(bar.c, 1e-12),
        0,
      ) / bars.length
    : 0;
  const cost = venueCost(d.settings, venue).roundTrip;
  return autoMaxHoldMinutes(tp1, avgRange, cost, holdMin, maxHoldMin) * 60_000;
}

async function managePositions(d: Desk) {
  for (const p of [...d.positions]) {
    const mark = markPx(d, p.venue, p.base);
    if (mark === null) {
      if (!p.blindSince) p.blindSince = Date.now();
      if (Date.now() - p.blindSince >= d.settings.blindExitS * 1000) {
        log(
          d,
          `ERROR ${p.base} blind ${d.settings.blindExitS}s · book unknown, cannot mark a price`,
          "down",
        );
        p.blindSince = Date.now();
      }
      continue;
    }
    p.blindSince = 0;
    if (Date.now() - p.openedTs >= p.maxHoldMs) {
      await flatten(d, p, mark, "maximum hold", "warn");
      const mate = p.pairId
        ? d.positions.find((row) => row.pairId === p.pairId)
        : undefined;
      if (mate)
        await flatten(
          d,
          mate,
          markPx(d, mate.venue, mate.base) ?? mate.entry,
          "maximum hold",
          "warn",
        );
      continue;
    }
    if (p.side === "long") p.peak = Math.max(p.peak, mark);
    else p.peak = Math.min(p.peak, mark);
    if (p.trail !== "off" && p.baseDist > 0) {
      const next = trailStop(
        p.side,
        p.entry,
        p.peak,
        p.baseDist,
        p.trail,
        d.settings.trailDyn,
      );
      p.stop = tightenStop(p.side, p.stop, next);
    }
    const fund = d.funding[keyOf(p.venue, p.base)];
    if (
      fund &&
      Date.now() - fund.ts < 60_000 &&
      Math.sign(fund.rate) !== Math.sign(p.fundingAtEntry) &&
      Math.abs(fund.rate) > 0.00005 &&
      Math.abs(p.fundingAtEntry) > 0.00005
    ) {
      await flatten(d, p, mark, "funding flip", "warn");
      continue;
    }
    const hitStop = p.side === "long" ? mark <= p.stop : mark >= p.stop;
    if (hitStop) {
      await flatten(d, p, mark, "stop", "down");
      continue;
    }
    const gain =
      p.side === "long"
        ? (mark - p.entry) / p.entry
        : (p.entry - mark) / p.entry;
    const tiers = [d.settings.tp1, d.settings.tp2, d.settings.tp3];
    if (p.pairId && p.tag.startsWith("arb")) {
      const other =
        p.venue === "bingx" ? d.bybit.quotes[p.base] : d.bingx.quotes[p.base];
      const mine = (p.venue === "bingx" ? d.bingx : d.bybit).quotes[p.base];
      if (other && mine && other.last > 0 && mine.last > 0) {
        const gap =
          (Math.abs(other.last - mine.last) / ((other.last + mine.last) / 2)) *
          10_000;
        if (gap <= 3) {
          await flatten(d, p, mark, "arb close", "up");
          const mate = d.positions.find((x) => x.pairId === p.pairId);
          if (mate) {
            const matePx = markPx(d, mate.venue, mate.base) ?? mate.entry;
            await flatten(d, mate, matePx, "arb close", "up");
          }
          continue;
        }
      }
    }
    if (p.tier < 3 && gain >= tiers[p.tier]!) {
      await takeTier(d, p, mark);
    } else if (p.tier >= 1) {
      const trailed =
        p.side === "long"
          ? p.peak * (1 - d.settings.stopLoss)
          : p.peak * (1 + d.settings.stopLoss);
      if (p.side === "long" && trailed > p.stop)
        p.stop = Math.max(trailed, p.entry);
      if (p.side === "short" && trailed < p.stop)
        p.stop = Math.min(trailed, p.entry);
    }
  }
  const eq = equityOf(d);
  const dayPct = d.dayStart > 0 ? (eq - d.dayStart) / d.dayStart : 0;
  if (!d.killed && dayPct <= -d.settings.dailyLossLimit) {
    await kill(d, `daily loss ${(dayPct * 100).toFixed(1)}%`);
  }
}

async function consider(d: Desk, base: Base) {
  const venue: VenueId = d.bingx.ok ? "bingx" : d.bybit.ok ? "bybit" : "bingx";
  const q = (venue === "bingx" ? d.bingx : d.bybit).quotes[base];
  const record = (state: "evaluated" | "blocked", reason: string) => {
    d.scanStatus.set(base, { state, reason, ts: Date.now() });
    if (state === "evaluated") d.evaluatedNames.add(base);
    else d.evaluatedNames.delete(base);
  };
  if (!q || markPx(d, venue, base) === null) {
    const reason = q ? "stale quote" : "missing quote";
    record("blocked", reason);
    countSkip(d, reason);
    return;
  }
  record("evaluated", "checking signal");
  const skip = (reason: string) => {
    record("evaluated", reason);
    countSkip(d, reason);
  };
  const prints = d.prints[keyOf(venue, base)] ?? [];
  const tape = tapeLean(prints);
  const ratio = tape.mu > 0 ? tape.lambda / tape.mu : 0;
  agent(
    d,
    "HOUND",
    prints.length
      ? `${base} λ ${tape.lambda.toFixed(3)}/s vs μ ${tape.mu.toFixed(3)} · ${tape.lean}`
      : `${base} tape unknown`,
    prints.length ? "run" : "wait",
  );
  agent(
    d,
    "SHADOW",
    tape.whales > 0
      ? `${base} large prints vs this tape · bonus ${tape.whales}`
      : `${base} no cluster · print tape, not wallets`,
    "run",
  );
  agent(
    d,
    "ECHO",
    `${base} echo ${tape.echo.toFixed(2)} · weight cap ${(d.settings.echoMaxWeight * 100).toFixed(0)}%`,
    "run",
  );

  pushMid(d, base, q.last);
  const spr = spreadBps(q.bid, q.ask);
  const now = Date.now();
  const signals = ideasOf(d, base, now).map((idea) => ({
    side: idea.side,
    kind: idea.kind,
    probability: Math.min(0.72, 0.56 + Math.min(0.12, idea.score)) as
      number | null,
  }));
  if (tape.lean !== "neutral")
    signals.unshift({ side: tape.lean, kind: "tape", probability: tape.p });
  const trails = trailsFor(d);
  const openCount = { long: 0, short: 0 };
  for (const pos of d.positions) openCount[pos.side]++;
  const checks = signals.flatMap((signal) =>
    trails.map((trail) => {
      const key = executionKey(d, venue, base, signal.side, signal.kind, trail);
      const closes = exactNets(d, key, now);
      const sets = stageEvidenceOf(d, key, now);
      const eligibleExec = sets.filter(
        (set) => set.stage === "exec" && set.eligible,
      );
      const passed = eligibleExec.length > 0;
      const pooled = eligibleExec[0];
      const continuation = realizedContinuationOf(d, key, now);
      const pooledGate = pooledContinuationGate(
        pooled?.pooledPf ?? null,
        pooled?.pooledSamples ?? 0,
        configuredMinPf(d),
        d.settings.autoPf === 1,
      );
      const cooldown = (d.indicationPauseUntil.get(key) ?? 0) > now;
      if (!cooldown) d.indicationPauseUntil.delete(key);
      return {
        ...signal,
        trail,
        key,
        closes,
        passed,
        pooledPf: pooled?.pooledPf ?? null,
        pooledSamples: pooled?.pooledSamples ?? 0,
        pooledPassed: pooledGate.passed,
        pooledMinPf: pooledGate.minPf,
        realizedPf: continuation.pf,
        realizedSamples: continuation.samples,
        realizedPassed: continuation.passed,
        realizedState: continuation.state,
        realizedRecentPf: continuation.recentPf,
        realizedMinPf: continuation.minPf,
        realizedRecentMinPf: continuation.recentMinPf,
        recentPriority: eligibleExec.reduce(
          (best, set) => Math.max(best, set.priority),
          0,
        ),
        cooldown,
        pause: axisPauseRemaining(d, key),
        space: openCount[signal.side] < d.settings.axisCont,
      };
    }),
  );
  const ready = checks.filter(
    (check) =>
      check.pause === 0 &&
      !check.cooldown &&
      check.space &&
      (d.mode !== "LIVE" || check.pooledPassed) &&
      (d.mode !== "LIVE" || check.realizedPassed) &&
      (d.mode === "PAPER" || (venue === "bingx" && check.passed)),
  );
  const cursor = d.ideaCursor[base] ?? 0;
  const next = rankPooledExecutionCandidates(ready, cursor)[0];
  if (!next) {
    const samples = checks.reduce(
      (max, row) => Math.max(max, row.closes.length),
      0,
    );
    const minimum = BASE_LONG_NS[0] + BASE_SHORT_NS[0];
    const realizedBlocked =
      d.mode === "LIVE" &&
      checks.find((row) => row.passed && !row.realizedPassed);
    const pooledBlocked =
      d.mode === "LIVE" && checks.find((row) => row.passed && !row.pooledPassed);
    const reason = !checks.length
      ? "no active signal"
      : d.mode === "LIVE" && venue !== "bingx"
        ? "venue not enabled for signed entry"
        : realizedBlocked
          ? `realized continuation PF ${realizedBlocked.realizedPf === null ? "—" : Number.isFinite(realizedBlocked.realizedPf) ? realizedBlocked.realizedPf.toFixed(2) : "∞"} (recent ${realizedBlocked.realizedRecentPf === null ? "—" : Number.isFinite(realizedBlocked.realizedRecentPf) ? realizedBlocked.realizedRecentPf.toFixed(2) : "∞"}) on ${realizedBlocked.realizedSamples} closes is below ${realizedBlocked.realizedMinPf?.toFixed(2) ?? "minimum"}/${realizedBlocked.realizedRecentMinPf?.toFixed(2) ?? "minimum"}; fresh paper revalidation required`
          : d.mode === "LIVE" && !checks.some((row) => row.passed)
            ? samples < minimum
              ? `Base samples ${samples}/${minimum} across ${checks.length} exact lanes`
              : `Stage Last-N failed on ${checks.length} exact lanes`
            : pooledBlocked
              ? `pooled Exec PF ${pooledBlocked.pooledPf === null ? "—" : Number.isFinite(pooledBlocked.pooledPf) ? pooledBlocked.pooledPf.toFixed(2) : "∞"} on ${pooledBlocked.pooledSamples} closes is below ${pooledBlocked.pooledMinPf.toFixed(2)} or needs ${REALIZED_CONTINUATION_MIN_SAMPLES} samples`
              : checks.every((row) => !row.space)
              ? "axis count"
              : checks.some((row) => row.cooldown)
                ? "indication cooldown"
                : "axis pause";
    log(d, `SKIP ${venue.toUpperCase()} ${base} ${reason}`);
    skip(reason);
    agent(d, "FLASH", "waiting", "wait");
    return;
  }
  d.ideaCursor[base] = cursor + 1;
  const {
    side: lean,
    probability: leanP,
    kind,
    trail,
    key: proofKey,
    closes: exactCloses,
  } = next;
  agent(
    d,
    "VAULT",
    `${base} ${kind} ${trail} → ${lean} · Exec PF ${next.pooledPf === null ? "—" : Number.isFinite(next.pooledPf) ? next.pooledPf.toFixed(2) : "∞"} on ${next.pooledSamples} proof closes · live PF ${next.realizedPf === null ? "—" : Number.isFinite(next.realizedPf) ? next.realizedPf.toFixed(2) : "∞"} (recent ${next.realizedRecentPf === null ? "—" : Number.isFinite(next.realizedRecentPf) ? next.realizedRecentPf.toFixed(2) : "∞"}) on ${next.realizedSamples} closes (${next.realizedState}) · ${checks.length} lanes evaluated`,
    "run",
  );
  const axis = sequentialOnNets(
    exactCloses,
    d.settings.longN,
    d.settings.shortN,
    d.settings.lastN,
    d.settings.minPf,
    true,
    d.settings.autoPf === 1,
  );
  const riskFraction = axisFraction(
    d.settings.maxPerTrade,
    axis.ok ? axis.passed : 0,
    d.settings.axisVolume,
  );
  const production =
    d.mode === "LIVE" &&
    venue === "bingx" &&
    bingxBookOf(d.settings.bingxEnv) === "prod";
  const requested = production
    ? Math.min(riskFraction, d.settings.carefulCap)
    : riskFraction;
  const contract = production ? await bingxContract(base, "prod") : null;
  if (contract && "error" in contract) {
    skip("production contract unavailable");
    return;
  }

  const [bookR, fundR] = await Promise.all([
    venue === "bingx" ? bingxBook(base) : bybitBook(base),
    venue === "bingx"
      ? bingxFunding(base)
      : { error: "bybit funding not read on this tick" as const },
  ]);
  let book: Book | null = null;
  if (!("error" in bookR)) {
    book = bookR.book;
    d.books[keyOf(venue, base)] = book;
  }
  if (!("error" in fundR)) d.funding[keyOf(venue, base)] = fundR.funding;

  const touch = lean === "long" ? q.ask : q.bid;
  const trialMargin =
    d.cash *
    (modeOf(d) === "CAREFUL"
      ? Math.min(requested, d.settings.carefulCap)
      : requested);
  const targetQty = touch > 0 ? (trialMargin * d.settings.leverage) / touch : 0;
  const rawQty = contract
    ? floorToContract(targetQty, contract)
    : roundQty(touch, targetQty);
  if (
    contract &&
    (!(rawQty >= contract.minQty) || rawQty * touch < contract.minUsdt)
  ) {
    skip("production size below contract minimum");
    return;
  }
  const levels = book ? (lean === "long" ? book.asks : book.bids) : [];
  const walk = walkBook(
    lean === "long" ? "buy" : "sell",
    rawQty,
    levels,
    d.settings.maxSlippage,
    touch,
  );
  const depthOk = book ? walk.ok && walk.filled >= rawQty * 0.999 : null;
  const fund = d.funding[keyOf(venue, base)];
  const indexDev =
    fund && fund.index > 0 ? (fund.mark - fund.index) / fund.index : null;
  const other = venue === "bingx" ? d.bybit.quotes[base] : d.bingx.quotes[base];
  let quality: number | null = null;
  if (other && other.last > 0 && q.last > 0) {
    const gap = Math.min(
      1,
      ((Math.abs(other.last - q.last) / q.last) * 10_000) / 20,
    );
    const liq = Math.min(1, (q.bidQty * q.bid + q.askQty * q.ask) / 50_000);
    quality = qualityScore({
      gap,
      liq,
      speed: Math.min(1, ratio / 4),
      whales: tape.whales,
      echo: tape.echo,
    });
  }
  const activeLessons = d.lessons
    .filter((l) => l.status === "ACTIVE")
    .map((l) => ({ field: l.field, op: l.op, value: l.value, id: l.id }));
  const locked = d.positions.reduce((sum, p) => sum + p.margin, 0);
  const free = equityOf(d) - locked;
  const cost = venueCost(d.settings, venue);
  const input: DecisionInput = {
    now: Date.now(),
    killed: d.killed,
    pauseUntil: d.pauseUntil,
    marketMode: modeOf(d),
    openCount: d.positions.length,
    maxOpen: d.settings.maxOpen,
    dayPnlPct: d.dayStart > 0 ? (equityOf(d) - d.dayStart) / d.dayStart : 0,
    dailyLossLimit: d.settings.dailyLossLimit,
    equity: Math.max(0, free),
    requestedPct: requested,
    maxPerTrade: d.settings.maxPerTrade,
    carefulCap: d.settings.carefulCap,
    leverage: d.settings.leverage,
    stopLoss: d.settings.stopLoss,
    tp1: d.settings.tp1,
    feeRate: cost.roundTrip / 2,
    holdMin: d.settings.holdMin,
    echo: tape.echo,
    echoMaxWeight: d.settings.echoMaxWeight,
    spreadBps: spr,
    maxSpreadBps: d.settings.maxSpreadBps,
    bookAgeMs: book ? Date.now() - book.ts : null,
    funding: fund ? fund.rate : null,
    depthOk,
    indexDev,
    hound: lean,
    houndP: leanP,
    shadow: kind === "tape" ? (tape.whales >= 1 ? tape.lean : "neutral") : lean,
    shadowP: kind === "tape" ? (tape.whales >= 1 ? tape.p : null) : leanP,
    alarmVeto: false,
    alarmReason: "",
    quality,
    gate: d.settings.gate,
    clockSkewMs: d.clockSkewMs,
    lessons: activeLessons,
    features: {
      spread_bps: spr ?? 0,
      echo: tape.echo,
      funding: fund?.rate ?? 0,
      lambda_ratio: ratio,
    },
  };
  if (d.positions.some((p) => p.base === base && p.venue === venue)) {
    log(d, `SKIP ${venue.toUpperCase()} ${base} already open`);
    skip("already open");
    return;
  }
  const decision = decide(input);
  if (decision.action !== "FIRE" || !decision.side || !decision.margin) {
    const tone = decision.action === "REJECTED" ? "warn" : "info";
    log(
      d,
      `${decision.action} ${venue.toUpperCase()} ${base} ${decision.reason}`,
      tone,
    );
    skip(decision.reason);
    agent(
      d,
      "VAULT",
      `${base} ${decision.reason}`,
      decision.action === "REJECTED" ? "down" : "idle",
    );
    agent(d, "FLASH", "no order", "wait");
    if (decision.action === "LESSON" && decision.lessonId) {
      const lesson = d.lessons.find((l) => l.id === decision.lessonId);
      if (lesson) lesson.blocks += 1;
    }
    return;
  }
  if (decision.side !== lean) {
    skip("decision side differs from evaluated lane");
    return;
  }
  if (
    !trailsFor(d).includes(trail) ||
    executionKey(d, venue, base, lean, kind, trail) !== proofKey
  ) {
    skip("configuration changed during entry checks");
    return;
  }
  if (!book || !walk.ok) {
    skip("book walk failed");
    log(d, `REJECTED ${venue.toUpperCase()} ${base} book walk failed`, "warn");
    return;
  }
  const qty0 = contract
    ? floorToContract(walk.filled, contract)
    : roundQty(touch, walk.filled);
  if (!(qty0 > 0)) {
    skip("size rounds to zero");
    log(d, `SKIP ${venue.toUpperCase()} ${base} size rounds to 0`);
    return;
  }
  let qty = qty0;
  let fillPx = walk.vwap;
  if (d.mode === "LIVE") {
    const live = await sendLive(
      d,
      venue,
      base,
      decision.side,
      qty,
      proofKey,
      walk.vwap,
    );
    if ("error" in live) {
      log(d, `ERROR LIVE ${venue.toUpperCase()} ${base} ${live.error}`, "down");
      agent(d, "FLASH", live.error, "down");
      return;
    }
    qty = live.qty;
    if (live.avgPrice && live.avgPrice > 0) fillPx = live.avgPrice;
  }
  const stop = stopPrice(decision.side, fillPx, d.settings.stopLoss);
  if (!(stop > 0)) {
    log(d, `ERROR ${base} stop missing · no trade`, "down");
    return;
  }
  const costNow = venueCost(d.settings, venue);
  const fee = fillPx * qty * costNow.taker;
  d.cash -= fee;
  d.fees += fee;
  const pos: Pos = {
    id: `p${d.seq++}`,
    venue,
    base,
    side: decision.side,
    qty,
    originalQty: qty,
    entry: fillPx,
    stop,
    margin: decision.margin,
    leverage: d.settings.leverage,
    tier: 0,
    openedTs: Date.now(),
    maxHoldMs: maxHoldMs(d, base, venue),
    fundingAtEntry: fund?.rate ?? 0,
    fees: fee,
    peak: fillPx,
    blindSince: 0,
    entrySpread: spr ?? Number.NaN,
    tag: `${kind} ${trail}`,
    baseDist: Math.abs(fillPx - stop),
    trail,
    pairId: "",
    evidence: {
      key: proofKey,
      paper: d.mode === "PAPER",
      net: -fee * (1 + d.settings.slipOfFees),
      valid: true,
    },
    signedBook:
      d.mode === "LIVE" && venue === "bingx"
        ? bingxBookOf(d.settings.bingxEnv)
        : undefined,
  };
  d.positions.push(pos);
  record("evaluated", "order opened");
  if (decision.side === "long") d.longs += 1;
  else d.shorts += 1;
  log(
    d,
    `FIRE ${venue.toUpperCase()} ${base} ${decision.side} qty ${qty} entry ${fillPx} stop ${stop.toFixed(4)} slip ${(walk.slip * 100).toFixed(3)}% ${decision.reason}`,
    "up",
  );
  agent(d, "VAULT", `${base} PASS spread ${spr?.toFixed(2)} bps`, "run");
  agent(d, "FLASH", `${d.mode} ${base} ${decision.side} stop set`, "run");
  agent(d, "ALARM", `watching ${d.positions.length}`, "run");
  if (d.firstFillDay !== d.dayKey) {
    d.firstFillDay = d.dayKey;
    const ping = `FIRST FILL ${d.mode} ${base} ${decision.side} entry ${fillPx}`;
    d.notes.unshift(ping);
    agent(d, "CHIEF", ping, "run");
    log(d, `CHIEF ${ping}`, "up");
  }
}

async function sendLive(
  d: Desk,
  venue: VenueId,
  base: Base,
  side: Side,
  qty: number,
  proofKey: string,
  mark?: number,
): Promise<
  { ok: true; qty: number; avgPrice: number | null } | { error: string }
> {
  if (
    d.mode !== "LIVE" ||
    d.killed ||
    venue !== "bingx" ||
    !eligibleEvidence(d, proofKey, Date.now())
  ) {
    return { error: "strategy execution evidence below minimum" };
  }
  if (d.liveMax === null) return { error: "live cap unknown" };
  if (equityOf(d) > d.liveMax * 1.02 && d.cash > d.liveMax) {
    return { error: "equity above the typed cap" };
  }
  const keys = d.keys.bingx;
  if (!keys) return { error: "bingx key missing" };
  const book = bingxBookOf(d.settings.bingxEnv);
  if (book === "prod") {
    const [positions, orders] = await Promise.all([
      bingxPositions(keys, book, base),
      bingxOpenOrders(keys, book, base),
    ]);
    if ("error" in positions || "error" in orders)
      return { error: "production order ownership could not be verified" };
    if (positions.rows.some((row) => row.qty > 0) || orders.count > 0)
      return { error: "production symbol has existing exchange exposure" };
    if (
      d.mode !== "LIVE" ||
      d.killed ||
      d.keys.bingx !== keys ||
      d.settings.bingxEnv !== 0 ||
      !eligibleEvidence(d, proofKey, Date.now())
    )
      return { error: "production activation changed during reconciliation" };
  }
  const { bingxMarketOrder } = await import("./venues.server");
  const r = await bingxMarketOrder({
    keys,
    base,
    side: side === "long" ? "BUY" : "SELL",
    qty,
    reduceOnly: false,
    book,
    mark,
    hedge: book === "x02",
  });
  if ("error" in r) {
    if (r.uncertain) {
      d.killed = true;
      d.killReason = r.error;
      d.executionEvidence.delete(proofKey);
    }
    return r;
  }
  if (!(r.qty > 0) || r.avgPrice === null)
    return { error: `order ${r.orderId} closed without a fill` };
  return { ok: true, qty: r.qty, avgPrice: r.avgPrice };
}

interface Reduction {
  qty: number;
  avgPrice: number | null;
}

function creditExit(
  d: Desk,
  position: Pos,
  price: number,
  qty: number,
  signed: boolean,
) {
  const pnl = upnl(position.side, position.entry, price, qty);
  const cost = venueCost(d.settings, position.venue);
  const fee = price * qty * (signed ? cost.taker : cost.maker + cost.slip);
  const net = pnl - fee;
  d.cash += net;
  d.fees += fee;
  d.realized += net;
  if (position.exitNet !== undefined || position.qty === position.originalQty) {
    position.exitNet = (position.exitNet ?? 0) + net;
  }
  return net;
}

async function flatten(
  d: Desk,
  p: Pos,
  mark: number,
  why: string,
  tone: LogLine["tone"],
  priorReduction?: Reduction,
) {
  if (!d.positions.some((x) => x.id === p.id)) return;
  const book = d.books[keyOf(p.venue, p.base)];
  const levels = book ? (p.side === "long" ? book.bids : book.asks) : [];
  const touch = p.side === "long" ? mark : mark;
  const walked = walkBook(
    p.side === "long" ? "sell" : "buy",
    p.qty,
    levels,
    d.settings.maxSlippage,
    touch,
  );
  let px = walked.ok ? walked.vwap : mark;
  const slipNote = walked.ok
    ? `slip ${(walked.slip * 100).toFixed(2)}%`
    : "book walk unknown, last price";
  let proofPrice: number | null =
    p.evidence?.paper && walked.ok && book && Date.now() - book.ts <= 12_000
      ? walked.vwap
      : null;
  const signed = positionIsSigned(p);
  if (signed) {
    const closed = priorReduction ?? (await sendReduce(d, p, p.qty));
    if ("error" in closed) {
      log(
        d,
        `ERROR close ${p.base} ${closed.error} · local book still shows the position`,
        "kill",
      );
      return;
    }
    if (!(closed.qty > 0)) return;
    proofPrice = closed.avgPrice;
    px = proofPrice ?? px;
    if (closed.qty + 1e-12 < p.qty) {
      accrueEvidence(d, p, closed.qty, proofPrice, false);
      creditExit(d, p, px, closed.qty, signed);
      const oldQty = p.qty;
      p.qty = Number((p.qty - closed.qty).toFixed(12));
      p.margin *= p.qty / oldQty;
      log(
        d,
        `EXIT ${p.base} partial exchange close · ${p.qty} remaining`,
        "warn",
      );
      return;
    }
  }
  accrueEvidence(d, p, p.qty, proofPrice, true);
  creditExit(d, p, px, p.qty, signed);
  const net = (p.exitNet ?? 0) - p.fees;
  d.trades += 1;
  const lost = net < 0;
  if (lost) d.losses += 1;
  else d.wins += 1;
  const streak = nextStreak(d.lossStreak, lost, d.settings.lossStreakPause);
  d.lossStreak = streak.streak;
  if (streak.pause) {
    d.pauseUntil = Date.now() + d.settings.pauseMin * 60_000;
    log(
      d,
      `PAUSE ${d.settings.lossStreakPause} losses · ${d.settings.pauseMin} min`,
      "warn",
    );
  }
  if (p.evidence?.valid && Number.isFinite(p.evidence.net)) {
    const ts = Date.now();
    const prior = d.indicationResults.get(p.evidence.key) ?? [];
    const results = [
      ...prior.filter((row) => row.ts > ts - EVIDENCE_MAX_AGE_MS),
      {
        ts,
        net,
        source: p.evidence.paper ? ("paper" as const) : ("live" as const),
      },
    ].slice(-60);
    d.indicationResults.set(p.evidence.key, results);
    if (ts - (d.indicationResultsGcAt ?? 0) >= 60_000) {
      d.indicationResultsGcAt = ts;
      for (const [key, history] of d.indicationResults) {
        if ((history.at(-1)?.ts ?? 0) > ts - EVIDENCE_MAX_AGE_MS) continue;
        d.indicationResults.delete(key);
        d.indicationPauseUntil.delete(key);
      }
    }
    const pauseMinutes = autoIndicationCooldownMinutes(
      !lost,
      results.map((row) => row.net),
      d.settings.indicationWinPauseMin,
      d.settings.indicationLossPauseMin,
      d.settings.autoIndicationPause === 1,
    );
    if (pauseMinutes > 0)
      d.indicationPauseUntil.set(
        p.evidence.key,
        ts + indicationCooldownMs(!lost, pauseMinutes, pauseMinutes),
      );
  }
  if (d.bestPnl === null || net > d.bestPnl) {
    d.bestPnl = net;
    d.best = `${p.base} ${p.side} ${net >= 0 ? "+" : ""}${net.toFixed(2)} ${why}`;
  }
  if (d.worstPnl === null || net < d.worstPnl) {
    d.worstPnl = net;
    d.worst = `${p.base} ${p.side} ${net.toFixed(2)} ${why}`;
  }
  d.positions = d.positions.filter((x) => x.id !== p.id);
  if (lost && p.evidence)
    d.axisPauseBySet.set(p.evidence.key, d.settings.axisPause);
  log(
    d,
    `EXIT ${p.venue.toUpperCase()} ${p.base} ${p.side} ${net >= 0 ? "+" : ""}${net.toFixed(2)} ${why} · ${slipNote}`,
    tone,
  );
  if (net <= -100) {
    const ping = `LOSS ${p.base} ${p.side} ${net.toFixed(2)} · ${why}`;
    d.notes.unshift(ping);
    agent(d, "CHIEF", ping, "down");
    log(d, `CHIEF ${ping}`, "down");
  }
  if (lost) {
    const features: Record<string, number> = {};
    if (Number.isFinite(p.entrySpread)) features.spread_bps = p.entrySpread;
    const born = proposeLesson(
      features,
      d.lessons
        .filter((l) => l.status === "ACTIVE")
        .map((l) => ({ field: l.field, value: l.value })),
    );
    if (!born.ok) {
      log(d, `LESSON discarded · ${born.reason}`);
    } else {
      const lesson: LessonRule = {
        id: d.lessonSeq++,
        status: "ACTIVE",
        text: born.text,
        field: born.field,
        op: ">",
        value: born.value,
        blocks: 0,
        createdTs: Date.now(),
        note: "caught the loss that wrote it",
      };
      d.lessons.unshift(lesson);
      log(d, `LESSON ${p.base} ACTIVE ${born.field} > ${born.value}`, "warn");
    }
  }
  agent(
    d,
    "ALARM",
    `watching ${d.positions.length}`,
    d.positions.length ? "run" : "idle",
  );
  agent(
    d,
    "CASHOUT",
    why === "stop" ? `${p.base} stopped` : `${p.base} ${why}`,
    tone === "down" ? "down" : "run",
  );
}

async function takeTier(d: Desk, p: Pos, mark: number) {
  const signed = positionIsSigned(p);
  const frac =
    p.tier === 0 ? d.settings.tp1Frac : p.tier === 1 ? d.settings.tp2Frac : 1;
  const bookId = p.signedBook;
  const contract =
    signed && p.venue === "bingx" && bookId
      ? await bingxContract(p.base, bookId)
      : null;
  if (contract && "error" in contract) {
    log(d, `ERROR partial ${p.base} ${contract.error}`, "down");
    return;
  }
  const size = (n: number) =>
    contract ? floorToContract(n, contract) : roundQty(mark, n);
  p.tierTargetQty ??= size(Math.min(p.qty, p.originalQty * frac));
  const cut0 = size(
    Math.min(
      p.qty,
      Number((p.tierTargetQty - (p.tierFilledQty ?? 0)).toFixed(12)),
    ),
  );
  if (
    !(cut0 > 0) ||
    cut0 >= p.qty ||
    (contract &&
      (cut0 + 1e-12 < contract.minQty ||
        p.qty - cut0 + 1e-12 < contract.minQty))
  ) {
    await flatten(d, p, mark, `tier ${p.tier + 1}`, "up");
    return;
  }
  let cut = cut0;
  let proofPrice: number | null = null;
  if (p.evidence?.paper) {
    const book = d.books[keyOf(p.venue, p.base)];
    if (book && Date.now() - book.ts <= 12_000) {
      const walk = walkBook(
        p.side === "long" ? "sell" : "buy",
        cut,
        p.side === "long" ? book.bids : book.asks,
        d.settings.maxSlippage,
        mark,
      );
      if (walk.ok) proofPrice = walk.vwap;
    }
  }
  if (signed) {
    const closed = await sendReduce(d, p, cut);
    if ("error" in closed) {
      log(
        d,
        `ERROR partial ${p.base} ${closed.error} · size unchanged`,
        "down",
      );
      return;
    }
    if (!(closed.qty > 0)) return;
    if (closed.qty + 1e-12 >= p.qty) {
      await flatten(d, p, mark, `tier ${p.tier + 1}`, "up", closed);
      return;
    }
    cut = closed.qty;
    proofPrice = closed.avgPrice;
  }
  accrueEvidence(d, p, cut, proofPrice, false);
  const net = creditExit(d, p, proofPrice ?? mark, cut, signed);
  const prevQty = p.qty;
  p.qty = Number((p.qty - cut).toFixed(12));
  if (prevQty > 0) p.margin = p.margin * (p.qty / prevQty);
  const tierNumber = p.tier + 1;
  p.tierFilledQty = (p.tierFilledQty ?? 0) + cut;
  if (p.tierFilledQty + 1e-12 >= p.tierTargetQty) {
    p.tier = tierNumber;
    p.tierTargetQty = undefined;
    p.tierFilledQty = undefined;
    if (p.tier === 1) p.stop = p.entry;
  }
  log(
    d,
    `CASHOUT ${p.base} tier ${tierNumber} sold ${cut} · ${net >= 0 ? "+" : ""}${net.toFixed(2)} · stop ${p.stop}`,
    "up",
  );
  agent(d, "CASHOUT", `${p.base} tier ${p.tier} banked`, "run");
}

async function sendReduce(
  d: Desk,
  p: Pos,
  qty: number,
): Promise<Reduction | { error: string }> {
  if (p.reconcilePending) return { error: "exchange reconciliation pending" };
  if (p.venue === "bingx" && d.keys.bingx) {
    const book = bingxBookOf(d.settings.bingxEnv);
    if (book === "prod") {
      if (p.signedBook !== book)
        return { error: "position ownership is unknown" };
      const positions = await bingxPositions(d.keys.bingx, book, p.base);
      if ("error" in positions)
        return { error: `position check unavailable: ${positions.error}` };
      const unsettled = positions.rows.filter((row) => row.qty > 0);
      if (
        unsettled.length !== 1 ||
        unsettled[0]!.symbol !== `${p.base}-USDT` ||
        unsettled[0]!.side !== p.side.toUpperCase() ||
        Math.abs(unsettled[0]!.qty - p.qty) > 1e-10
      ) {
        p.reconcilePending = true;
        d.killed = true;
        d.killReason = "production position no longer matches the tracked fill";
        if (p.evidence) d.executionEvidence.delete(p.evidence.key);
        return { error: d.killReason };
      }
    }
    const { bingxMarketOrder } = await import("./venues.server");
    const mark = markPx(d, p.venue, p.base) ?? p.entry;
    const r = await bingxMarketOrder({
      keys: d.keys.bingx,
      base: p.base,
      side: p.side === "long" ? "SELL" : "BUY",
      qty,
      reduceOnly: true,
      book,
      mark,
      hedge: book === "x02",
    });
    if ("error" in r) {
      if (r.uncertain) {
        p.reconcilePending = true;
        d.killed = true;
        d.killReason = r.error;
        if (p.evidence) d.executionEvidence.delete(p.evidence.key);
      }
      return r;
    }
    return { qty: r.qty, avgPrice: r.avgPrice };
  }
  return { error: "live key missing" };
}

function tightenStops(d: Desk, pct: number) {
  for (const p of d.positions) {
    const mark = markPx(d, p.venue, p.base);
    if (mark === null) continue;
    if (p.side === "long") p.stop = Math.max(p.stop, mark * (1 - pct));
    else p.stop = Math.min(p.stop, mark * (1 + pct));
  }
  if (d.positions.length)
    log(
      d,
      `MODE stops tightened to ${(pct * 100).toFixed(0)}% on ${d.positions.length}`,
      "warn",
    );
}

function archiveLessons(d: Desk) {
  const week = 7 * 24 * 3600 * 1000;
  for (const l of d.lessons) {
    if (
      l.status === "ACTIVE" &&
      l.blocks === 0 &&
      Date.now() - l.createdTs > week
    ) {
      l.status = "ARCHIVED";
      log(d, `LESSON ${l.id} ARCHIVED · blocked nothing for 7 days`);
    }
  }
}

function paintAgents(d: Desk) {
  const mode = modeOf(d);
  if (d.agents.CHIEF.line === "warming up") {
    agent(
      d,
      "CHIEF",
      d.killed ? "kill switch is on" : `quiet · ${d.mode} · ${mode}`,
      d.killed ? "down" : "idle",
    );
  }
  agent(
    d,
    "ALARM",
    d.positions.length ? `watching ${d.positions.length}` : "no open positions",
    d.positions.length ? "run" : "idle",
  );
  if (d.agents.CASHOUT.line === "warming up") {
    agent(d, "CASHOUT", "no tier hit", "idle");
  }
  if (d.killed) agent(d, "FLASH", "stopped", "down");
}

function modeOf(d: Desk): MarketMode {
  return marketModeOf(
    d.btc1h,
    d.sol1h,
    d.settings.marketCarefulBtc,
    d.settings.marketNoBuysBtc,
    d.settings.marketNoBuysSol,
  );
}

async function kill(d: Desk, reason: string) {
  if (d.killed) return;
  d.killed = true;
  d.killReason = reason;
  d.pendingLive = null;
  log(
    d,
    `KILL SWITCH fired. Reason: ${reason}. Equity: ${equityOf(d).toFixed(2)}`,
    "kill",
  );
  for (const p of [...d.positions]) {
    const mark = markPx(d, p.venue, p.base) ?? p.entry;
    await flatten(d, p, mark, "kill", "kill");
  }
  const ping = `KILL SWITCH fired. Reason: ${reason}. Positions closed: flat.`;
  d.notes.unshift(ping);
  agent(d, "CHIEF", ping, "down");
  agent(d, "FLASH", "stopped", "down");
}

async function scanArb(d: Desk) {
  if (d.killed || d.pauseUntil > Date.now()) return;
  if (d.mode === "LIVE") return;
  if (!d.bingx.ok || !d.bybit.ok) {
    if (Date.now() - d.arbLogAt > 60_000) {
      d.arbLogAt = Date.now();
      log(
        d,
        `ARB idle · ${d.bybit.ok ? "BingX" : "Bybit"} book is not up. No spread is invented.`,
      );
    }
    return;
  }
  if (d.positions.length > d.settings.maxOpen - 2) return;
  const cost = venueCost(d.settings, "bybit");
  for (const base of BASES) {
    if (d.positions.length > d.settings.maxOpen - 2) return;
    if (d.positions.some((p) => p.base === base)) continue;
    const a = d.bingx.quotes[base];
    const b = d.bybit.quotes[base];
    if (!a || !b || Date.now() - a.ts > 15_000 || Date.now() - b.ts > 15_000)
      continue;
    const plan = arbPlan(a.last, b.last, cost.roundTrip, d.settings.arbMinBps);
    if (!plan) continue;
    const longKey = executionKey(d, plan.cheap, base, "long", "arb", "fixed");
    const shortKey = executionKey(d, plan.rich, base, "short", "arb", "fixed");
    const axes = [longKey, shortKey].map((key) =>
      sequentialOnNets(
        exactNets(d, key, Date.now()),
        d.settings.longN,
        d.settings.shortN,
        d.settings.lastN,
        d.settings.minPf,
        true,
        d.settings.autoPf === 1,
      ),
    );
    const onPause = [longKey, shortKey]
      .map((key) => axisPauseRemaining(d, key))
      .some(Boolean);
    if (axes.some((axis) => !axis.ok) || onPause) continue;
    const pairId = `arb${d.seq}`;
    const cheapPx = plan.cheap === "bingx" ? a.last : b.last;
    const richPx = plan.rich === "bingx" ? a.last : b.last;
    const requested =
      sizedFraction(
        d.settings.maxPerTrade,
        Math.min(...axes.map((axis) => axis.passed)),
        d.settings.volumeRatio * (TYPE_VOLUME.arb / 0.12),
      ) * 0.4;
    const margin = Math.max(0, equityOf(d)) * requested * 0.5;
    if (!(margin > 1)) return;
    const openLeg = async (venue: VenueId, side: Side, px0: number) => {
      const qty = roundQty(px0, (margin * d.settings.leverage) / px0);
      if (!(qty > 0)) return;
      const px = px0;
      const entryCost = venueCost(d.settings, venue);
      const fee = px * qty * entryCost.taker;
      d.cash -= fee;
      d.fees += fee;
      const stop = stopPrice(side, px, d.settings.stopLoss);
      const pos: Pos = {
        id: `p${d.seq++}`,
        venue,
        base,
        side,
        qty,
        originalQty: qty,
        entry: px,
        stop,
        margin,
        leverage: d.settings.leverage,
        tier: 0,
        openedTs: Date.now(),
        maxHoldMs: maxHoldMs(d, base, venue),
        fundingAtEntry: 0,
        fees: fee,
        peak: px,
        blindSince: 0,
        entrySpread: plan.bps,
        tag: "arb fixed",
        baseDist: Math.abs(px - stop),
        trail: "fixed",
        pairId,
        evidence: {
          key: executionKey(d, venue, base, side, "arb", "fixed"),
          paper: true,
          net: -fee * (1 + d.settings.slipOfFees),
          valid: true,
        },
      };
      d.positions.push(pos);
      if (side === "long") d.longs += 1;
      else d.shorts += 1;
    };
    await openLeg(plan.cheap, "long", cheapPx);
    await openLeg(plan.rich, "short", richPx);
    log(
      d,
      `ARB ${base} long ${plan.cheap.toUpperCase()} short ${plan.rich.toUpperCase()} gap ${plan.bps.toFixed(1)}bp need ${plan.need.toFixed(1)}bp`,
      "up",
    );
    agent(d, "FLASH", `arb ${base} ${plan.bps.toFixed(1)}bp`, "run");
    return;
  }
}

function snapshot(): DeskSnapshot {
  const d = desk();
  const equity = equityOf(d);
  const dayPnl = equity - d.dayStart;
  const positions: PositionView[] = d.positions.map((p) => {
    const mark = markPx(d, p.venue, p.base) ?? p.entry;
    return {
      id: p.id,
      venue: p.venue,
      base: p.base,
      side: p.side,
      qty: p.qty,
      entry: p.entry,
      stop: p.stop,
      mark,
      margin: p.margin,
      leverage: p.leverage,
      tier: p.tier,
      upnl: upnl(p.side, p.entry, mark, p.qty),
      openedTs: p.openedTs,
      fundingAtEntry: p.fundingAtEntry,
      tag: p.tag || "tape",
    };
  });
  const skipTop = [...d.skipCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({ reason, count }));
  const notes = [
    "PAPER fills walk the live book. Entry pays taker. Exit pays maker plus slippage, default 20% of taker+maker.",
    d.settings.bingxEnv >= 1
      ? "Signed BingX orders use the x02 simulated book. Public candles stay on the production host."
      : "Signed BingX orders use the real BingX book.",
    "A stop is a wish if the book gaps. Exits use the book when it is there.",
    "There is no withdraw function in this desk.",
    d.bybit.ok ? "Bybit book is live." : `Bybit: ${d.bybit.error || "unknown"}`,
  ];
  return {
    mode: d.mode,
    killed: d.killed,
    killReason: d.killReason,
    marketMode: modeOf(d),
    btc1h: d.btc1h,
    sol1h: d.sol1h,
    clockSkewMs: d.clockSkewMs,
    equity: round2(equity),
    dayStart: round2(d.dayStart),
    cash: round2(d.cash),
    dayPnl: round2(dayPnl),
    realized: round2(d.realized),
    fees: round2(d.fees),
    wins: d.wins,
    losses: d.losses,
    trades: d.trades,
    longs: d.longs,
    shorts: d.shorts,
    skips: d.skips,
    winRate: d.trades ? d.wins / d.trades : null,
    lossStreak: d.lossStreak,
    pauseUntil: d.pauseUntil,
    cleanNights: d.cleanNights,
    liveMax: d.liveMax,
    pendingLive: d.pendingLive,
    leverage: d.settings.leverage,
    positions,
    agents: AGENTS.map((id) => d.agents[id]!),
    logs: d.logs.slice(0, 24),
    venues: [
      {
        id: "bingx",
        ok: d.bingx.ok,
        lastTs: d.bingx.lastTs,
        latencyMs: d.bingx.latencyMs,
        error: d.bingx.error,
        last4: d.bingx.last4,
      },
      {
        id: "bybit",
        ok: d.bybit.ok,
        lastTs: d.bybit.lastTs,
        latencyMs: d.bybit.latencyMs,
        error: d.bybit.error,
        last4: d.bybit.last4,
      },
    ],
    lessons: d.lessons.slice(0, 20),
    skipTop,
    equityCurve: d.equityCurve,
    best: d.best,
    worst: d.worst,
    startedTs: d.startedTs,
    lastTickTs: d.lastTickTs,
    settings: d.settings,
    notes,
    scan: {
      requested: d.settings.symbolCount,
      active: d.names.length,
      evaluated: d.evaluatedNames?.size ?? 0,
      warmed: d.names.filter((name) =>
        closedMinuteHistory(d.minutes[name] ?? [], Date.now()),
      ).length,
      pending: d.names.filter((name) => !d.scanStatus?.has(name)).length,
      blocked: d.names.filter(
        (name) => d.scanStatus?.get(name)?.state === "blocked",
      ).length,
      errors: d.names.filter(
        (name) => d.scanStatus?.get(name)?.state === "error",
      ).length,
    },
    quotes: (d.names.length ? d.names : [...BASES]).map((base) => {
      const b = d.bingx.quotes[base];
      const y = d.bybit.quotes[base];
      return {
        base,
        bingx: b ? b.last : null,
        bybit: y ? y.last : null,
        bid: b ? b.bid : null,
        ask: b ? b.ask : null,
        scanState: d.scanStatus?.get(base)?.state ?? "pending",
        scanReason: d.scanStatus?.get(base)?.reason,
      };
    }),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fmtPct(n: number | null): string {
  if (n === null) return "unknown";
  return `${(n * 100).toFixed(2)}%`;
}

export async function handle(
  action: Record<string, unknown>,
): Promise<ActionResult> {
  ensureTimer();
  const d = desk();
  const kind = String(action.kind ?? "");
  try {
    if (kind === "kill") {
      await kill(d, "red KILL button");
      return {
        ok: true,
        say: "KILL SWITCH fired. Desk is quiet until you type restart.",
        snapshot: snapshot(),
      };
    }
    if (kind === "restart") {
      const phrase = String(action.phrase ?? "");
      if (phrase !== "restart") {
        return {
          ok: false,
          say: "That is not the restart phrase. Type restart exactly.",
          snapshot: snapshot(),
        };
      }
      if (d.mode === "LIVE" && d.positions.length)
        return {
          ok: false,
          say: "Reconcile the remaining signed positions before restarting.",
          snapshot: snapshot(),
        };
      if (!d.killed)
        return {
          ok: false,
          say: "The desk is already running.",
          snapshot: snapshot(),
        };
      d.killed = false;
      d.killReason = "";
      d.mode = "PAPER";
      d.liveMax = null;
      d.pendingLive = null;
      log(d, "MODE restart · PAPER", "up");
      agent(d, "FLASH", "PAPER waiting", "wait");
      agent(d, "CHIEF", "restarted in PAPER", "run");
      return {
        ok: true,
        say: "Desk is back, in PAPER. Nothing is live.",
        snapshot: snapshot(),
      };
    }
    if ((kind === "keys" || kind === "clear-keys") && d.mode === "LIVE") {
      return {
        ok: false,
        say: "Keys are locked while signed execution is active.",
        snapshot: snapshot(),
      };
    }
    if (kind === "keys") {
      const venue =
        action.venue === "bybit"
          ? "bybit"
          : action.venue === "bingx"
            ? "bingx"
            : null;
      const key = String(action.key ?? "").trim();
      const secret = String(action.secret ?? "").trim();
      if (!venue || key.length < 8 || secret.length < 8) {
        return {
          ok: false,
          say: "Key not stored. Venue, key and secret are required.",
          snapshot: snapshot(),
        };
      }
      d.keys[venue] = { key, secret };
      const rt = venue === "bingx" ? d.bingx : d.bybit;
      rt.last4 = key.slice(-4);
      log(d, `KEY ${venue.toUpperCase()} stored · last 4 ${rt.last4}`);
      return {
        ok: true,
        say: `${venue} key stored in memory only. Last 4: ${rt.last4}. It is never written to disk here.`,
        snapshot: snapshot(),
      };
    }
    if (kind === "clear-keys") {
      d.keys = {};
      d.bingx.last4 = "";
      d.bybit.last4 = "";
      if (d.mode === "LIVE") {
        d.mode = "PAPER";
        d.liveMax = null;
      }
      log(d, "KEY both cleared · PAPER");
      return {
        ok: true,
        say: "Keys cleared. Desk is in PAPER.",
        snapshot: snapshot(),
      };
    }
    if (kind === "go-live") {
      if (d.mode === "LIVE" || d.killed)
        return {
          ok: false,
          say: "The desk must be in active PAPER mode before arming.",
          snapshot: snapshot(),
        };
      const parsed = parseGoLive(String(action.phrase ?? ""));
      if (!parsed.ok) {
        d.pendingLive = null;
        return { ok: false, say: parsed.say, snapshot: snapshot() };
      }
      if (
        d.pendingLive === null ||
        Math.abs(d.pendingLive - parsed.amount) > 1e-9
      ) {
        d.pendingLive = parsed.amount;
        return {
          ok: true,
          say: `You typed a live cap of $${parsed.amount}. Is that right? Type the same phrase again.`,
          snapshot: snapshot(),
        };
      }
      if (d.cleanNights < 3) {
        d.pendingLive = null;
        return {
          ok: false,
          say: `Need 3 clean paper nights. The log has ${d.cleanNights}. We stay in PAPER.`,
          snapshot: snapshot(),
        };
      }
      if (d.positions.length) {
        d.pendingLive = null;
        return {
          ok: false,
          say: "Close open paper positions before switching modes.",
          snapshot: snapshot(),
        };
      }
      if (!d.keys.bingx) {
        d.pendingLive = null;
        return {
          ok: false,
          say: "A BingX trade key is required for evidence-gated entry.",
          snapshot: snapshot(),
        };
      }
      const activeKeys = d.keys.bingx;
      const activeBook = bingxBookOf(d.settings.bingxEnv);
      const bal = await readBingxBalance(activeKeys, activeBook);
      if (
        "error" in bal ||
        (activeBook === "prod" &&
          !(
            bal.availableMargin !== null &&
            bal.availableMargin > 0 &&
            bal.equity > 0
          ))
      ) {
        d.pendingLive = null;
        const reason =
          "error" in bal
            ? bal.error
            : "available margin is unavailable or zero";
        return {
          ok: false,
          say: `BingX balance unknown (${reason}). We stay in PAPER.`,
          snapshot: snapshot(),
        };
      }
      if (activeBook === "prod") {
        const [positions, orders] = await Promise.all([
          bingxPositions(activeKeys, activeBook),
          bingxOpenOrders(activeKeys, activeBook),
        ]);
        if (
          "error" in positions ||
          "error" in orders ||
          positions.rows.some((row) => row.qty > 0) ||
          orders.count > 0
        ) {
          d.pendingLive = null;
          return {
            ok: false,
            say: "Production readiness requires a verified flat account and no open orders.",
            snapshot: snapshot(),
          };
        }
      }
      log(
        d,
        `BINGX ${activeBook === "x02" ? "x02 simulated" : "real"} equity ${bal.equity.toFixed(2)}`,
      );
      if (d.keys.bybit) {
        const perm = await bybitSigned<{ result?: unknown }>({
          keys: d.keys.bybit,
          method: "GET",
          path: "/v5/user/query-api",
        });
        if ("error" in perm) {
          d.pendingLive = null;
          return {
            ok: false,
            say: `Bybit permission check unknown (${perm.error}). We stay in PAPER.`,
            snapshot: snapshot(),
          };
        }
        const blob = JSON.stringify(perm.json);
        if (/Withdraw/i.test(blob) || /AccountTransfer/i.test(blob)) {
          d.pendingLive = null;
          d.keys.bybit = undefined;
          d.bybit.last4 = "";
          return {
            ok: false,
            say: "That Bybit key can move money. It was dropped. Make a new key with trade only, withdraw off, transfer off. We stay in PAPER.",
            snapshot: snapshot(),
          };
        }
      }
      if (
        d.positions.length ||
        d.keys.bingx !== activeKeys ||
        bingxBookOf(d.settings.bingxEnv) !== activeBook ||
        d.pendingLive !== parsed.amount ||
        d.mode !== "PAPER" ||
        d.killed
      ) {
        d.pendingLive = null;
        return {
          ok: false,
          say: "Desk state changed while verifying the venue. Check the desk before arming.",
          snapshot: snapshot(),
        };
      }
      d.mode = "LIVE";
      d.liveMax = parsed.amount;
      d.pendingLive = null;
      d.cash = Math.min(
        d.cash,
        parsed.amount,
        activeBook === "prod" ? bal.availableMargin! : Infinity,
      );
      d.dayStart = d.cash;
      const where =
        bingxBookOf(d.settings.bingxEnv) === "x02"
          ? "x02 simulated"
          : "real BingX";
      log(d, `MODE LIVE cap $${parsed.amount} · ${where}`, "up");
      agent(d, "CHIEF", `LIVE cap $${parsed.amount}`, "run");
      return {
        ok: true,
        say: `LIVE. The desk will not size above $${parsed.amount}. It still cannot withdraw.`,
        snapshot: snapshot(),
      };
    }
    if (kind === "settings") {
      const next = { ...d.settings };
      const raw = action.values;
      if (!raw || typeof raw !== "object")
        return {
          ok: false,
          say: "Settings payload unknown.",
          snapshot: snapshot(),
        };
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (k in next && typeof v === "number" && Number.isFinite(v)) {
          (next as unknown as Record<string, number>)[k] = v;
        }
      }
      const clamped = clampSettings(next);
      if (d.mode === "LIVE" && clamped.bingxEnv !== d.settings.bingxEnv) {
        return {
          ok: false,
          say: "The BingX book is locked during signed execution.",
          snapshot: snapshot(),
        };
      }
      if (
        d.mode === "PAPER" &&
        d.trades === 0 &&
        d.positions.length === 0 &&
        clamped.paperEquity !== d.settings.paperEquity
      ) {
        d.cash = clamped.paperEquity;
        d.dayStart = clamped.paperEquity;
        d.equityCurve = [{ t: Date.now(), e: clamped.paperEquity }];
      } else if (clamped.paperEquity !== d.settings.paperEquity) {
        clamped.paperEquity = d.settings.paperEquity;
      }
      if (
        clamped.rankMode !== d.settings.rankMode ||
        clamped.bingxEnv !== d.settings.bingxEnv
      )
        d.namesAt = 0;
      d.settings = clamped;
      log(d, "SETTINGS updated by you");
      return {
        ok: true,
        say: "Settings saved. Agents cannot change them.",
        snapshot: snapshot(),
      };
    }
    if (kind === "tests") {
      const tests = runSelfTests();
      const failed = tests.filter((t) => !t.pass).length;
      log(
        d,
        failed ? `TEST ${failed} FAIL` : `TEST ${tests.length} PASS`,
        failed ? "down" : "up",
      );
      return {
        ok: failed === 0,
        say: failed
          ? `${failed} failed. Fix before live.`
          : "All rule tests passed.",
        tests,
        snapshot: snapshot(),
      };
    }
    if (kind === "report") {
      return {
        ok: true,
        say: "Report is from the in-memory book only.",
        report: report(snapshot()),
        snapshot: snapshot(),
      };
    }
    if (kind === "sim") {
      const next = { ...d.settings };
      if (action.values && typeof action.values === "object") {
        for (const [k, v] of Object.entries(
          action.values as Record<string, unknown>,
        )) {
          if (
            Object.hasOwn(next, k) &&
            typeof v === "number" &&
            Number.isFinite(v)
          ) {
            (next as unknown as Record<string, number>)[k] = v;
          }
        }
      }
      const s = clampSettings(next);
      const { loadSwapHistory } = await import("./history.server");
      const { runSimAsync } = await import("./sim");
      const { rankModeOf, rankLabel } = await import("./universe");
      const mode = rankModeOf(s.rankMode);
      const hist = await loadSwapHistory({
        symbolCount: s.symbolCount,
        rankMode: mode,
        forwardDays: s.forwardDays,
        preHistoryDays: s.preHistoryDays,
        includePack: false,
      });
      if ("error" in hist)
        return { ok: false, say: hist.error, snapshot: snapshot() };
      const sim = await runSimAsync({
        ...hist,
        entryPolicy: "evidence",
        symbolScoped: true,
        baseShortNs: BASE_SHORT_NS,
        stageWindows: stageGridOf(s),
        evidence: {
          ...REPLAY_EVIDENCE,
          history: s.evidenceHistory,
          last: s.evidenceLast,
          autoPf: s.autoPf === 1,
        },
        blockPauseBars: s.blockPauseBars,
        indicationWinPauseMin: s.indicationWinPauseMin,
        indicationLossPauseMin: s.indicationLossPauseMin,
        autoIndicationPause: s.autoIndicationPause === 1,
        maxHoldMin: s.maxHoldMin,
        holdMin: s.holdMin,
        autoMaxHold: s.autoMaxHold === 1,
        researchSignals: s.researchSignals === 1,
        crossProjectSignals: s.crossProjectSignals === 1,
        positionRanges: (
          ["Micro", "Minimal", "Short", "LowRange"] as const
        ).filter((range) => s[`replay${range}`] === 1),
        researchPositions: s.researchPositions === 1,
        autoHold: s.replayAutoHold > 0,
        autoHoldLocal: s.replayAutoHold === 2,
        maxHoldBars: s.replayHoldCapBars,
        tightTpHoldBars: s.replayTightTpHoldBars,
        tightTpAtr: s.replayTightTpAtr,
        validationCostBuffer: s.replayCostBuffer,
        execAligned: s.replayExecAligned,
        directionalBlock: s.replayDirectionalBlock === 1,
        execConfirmN: s.replayExecConfirmN,
        tightTpEqualVolume: s.replayTightTpEqualVolume === 1,
        tightTpCostFloor: s.replayTightTpCostFloor === 1,
        qualificationSlipOfFees: s.replayQualificationSlip,
        taker: Math.max(s.bingxTaker, s.bybitTaker),
        slipOfFees: s.slipOfFees,
        minPf: s.minPf,
        stepPf: stepPfRulesFromSettings(s),
        pfOrderRatio: s.pfOrderRatio,
        volumeRatio: s.volumeRatio,
        axisVolume: s.axisVolume,
        maxConcurrent: s.maxOpen,
        dynRatio: s.trailDyn,
        longN: s.longN,
        shortN: s.shortN,
        lastN: s.lastN,
        posNeed: s.posNeed,
        minDistMult: s.minDistMult,
        maxStopRate: Math.min(s.stopLoss, s.replayStopCap),
        notional: s.paperEquity * s.maxPerTrade,
        equity: s.paperEquity,
        forwardDays: s.forwardDays,
        rankLabel: `${rankLabel(mode)} · ${s.symbolCount} requested · ${hist.rank}`,
      });
      log(d, `SIM ${sim.headline}`, sim.book.net >= 0 ? "up" : "down");
      return { ok: true, say: sim.headline, sim, snapshot: snapshot() };
    }
    return { ok: false, say: "Unknown command.", snapshot: snapshot() };
  } catch (err) {
    const say = err instanceof Error ? err.message : "unknown";
    log(d, `ERROR ${say}`, "down");
    return { ok: false, say, snapshot: snapshot() };
  }
}

function report(s: DeskSnapshot): string {
  const mult = s.dayStart ? (s.equity / s.dayStart).toFixed(3) : "unknown";
  const wr =
    s.winRate === null ? "unknown" : `${(s.winRate * 100).toFixed(1)}%`;
  const skips =
    s.skipTop.map((x) => `${x.reason} (${x.count})`).join("; ") || "none yet";
  const lessons = s.lessons.filter((l) => l.status === "ACTIVE").length;
  return [
    `${s.mode} · Morning report · ${new Date().toISOString().slice(0, 10)}`,
    `Balance: $${s.dayStart.toFixed(2)} → $${s.equity.toFixed(2)} (x${mult})`,
    s.trades === 0
      ? s.positions.length
        ? `Closed trades: 0. ${s.positions.length} still open, so win rate is unknown.`
        : "Trades: 0. No fill is in the book, so win rate is unknown."
      : `Trades: ${s.trades} · wins ${s.wins} · losses ${s.losses} · win rate ${wr}`,
    `Longs ${s.longs} · shorts ${s.shorts}`,
    `Best: ${s.best}`,
    `Worst: ${s.worst}`,
    `Skipped: ${s.skips}. Top: ${skips}`,
    `Mode: ${s.marketMode}. BTC 1h ${fmtPct(s.btc1h)}. SOL 1h ${fmtPct(s.sol1h)}.`,
    `Active lessons: ${lessons}. Clean nights: ${s.cleanNights}.`,
    s.killed ? `KILL: ${s.killReason}` : "No KILL this session.",
    "Not financial advice. Paper numbers are not live fills.",
  ].join("\n");
}
