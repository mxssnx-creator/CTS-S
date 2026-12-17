export const BASES = [
  "BTC",
  "ETH",
  "SOL",
  "DOGE",
  "XRP",
  "SUI",
  "AVAX",
  "LINK",
] as const;
/** Any USDT-perp name. The eight majors in BASES are always kept. */
export type Base = string;
export type VenueId = "bybit" | "bingx";
export type Side = "long" | "short";
export type Lean = "long" | "short" | "neutral";
export type MarketMode = "CALM" | "CAREFUL" | "NO_BUYS" | "UNKNOWN";
export type DeskMode = "PAPER" | "LIVE";
export type AgentId =
  | "HOUND"
  | "VAULT"
  | "FLASH"
  | "SHADOW"
  | "ALARM"
  | "CASHOUT"
  | "ECHO"
  | "CHIEF";

export interface Settings {
  maxPerTrade: number;
  maxOpen: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  maxSlippage: number;
  cancelUnfilledS: number;
  dailyLossLimit: number;
  lossStreakPause: number;
  pauseMin: number;
  echoMaxWeight: number;
  leverage: number;
  paperEquity: number;
  marketCarefulBtc: number;
  marketNoBuysBtc: number;
  marketNoBuysSol: number;
  carefulCap: number;
  blindExitS: number;
  maxSpreadBps: number;
  gate: number;
  holdMin: number;
  maxHoldMin: number;
  autoMaxHold: number;
  indicationWinPauseMin: number;
  indicationLossPauseMin: number;
  autoIndicationPause: number;
  bingxTaker: number;
  bingxMaker: number;
  bybitTaker: number;
  bybitMaker: number;
  /** Slippage as a fraction of (taker + maker). 0.2 = 20%. */
  slipOfFees: number;
  minPf: number;
  stepPfEnabled: number;
  stepPfMode: number;
  stepPfRatio: number;
  stepPfMax: number;
  stepPfMaxStepPct: number;
  stepPfAutoRatio: number;
  stepPfByStep: string;
  stepPfBySlRatio: string;
  /** 1–10. Default 4 weighs profit factor four times the order-count term. */
  pfOrderRatio: number;
  volumeRatio: number;
  /** Axis sleeve. Default 0.42, above every signal family, so Axis owns the book. */
  axisVolume: number;
  minDistMult: number;
  longN: number;
  shortN: number;
  lastN: number;
  evidenceHistory: number;
  evidenceLast: number;
  stageMainLong: number;
  stageMainShort: number;
  stageRealLong: number;
  stageRealShort: number;
  stageExecLong: number;
  execShortN: number;
  blockPauseBars: number;
  researchSignals: number;
  crossProjectSignals: number;
  replayMicro: number;
  replayMinimal: number;
  replayShort: number;
  replayLowRange: number;
  researchPositions: number;
  replayStopCap: number;
  replayAutoHold: number;
  replayHoldCapBars: number;
  replayTightTpHoldBars: number;
  replayTightTpAtr: number;
  replayCostBuffer: number;
  replayExecAligned: number;
  replayDirectionalBlock: number;
  replayExecConfirmN: number;
  replayTightTpEqualVolume: number;
  replayTightTpCostFloor: number;
  replayQualificationSlip: number;
  autoPf: number;
  /** Max same-direction positions the axis will add. 1–8. */
  axisCont: number;
  /** Losing closes that arm a one-at-a-time cooldown. 1–8. */
  axisPause: number;
  /** 0 off, 1 fixed, 2 dynamic, 3 both (independent, side by side). */
  trailMode: number;
  /** Dynamic trail extension from the peak. 0.2–0.6, step 0.1. */
  trailDyn: number;
  batchSize: number;
  tp1Frac: number;
  tp2Frac: number;
  arbMinBps: number;
  /** How many symbols the sim and the live scan walk. Forced majors always stay. 8–120, default 120. */
  symbolCount: number;
  /** 0 = 1h change, 1 = 24h volume, 2 = 1h volatility, 3 = exchange order. */
  rankMode: number;
  /** Forward window of the sim, in days. */
  forwardDays: number;
  preHistoryDays: number;
  /** How many of the last-1..4 outcome windows must pass. 2–4. */
  posNeed: number;
  /** 0 = real BingX signed host. 1 = x02 simulated (VST). Default 1. */
  bingxEnv: number;
}

export interface LessonRule {
  id: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED" | "PROPOSED" | "REFUSED";
  text: string;
  field: string;
  op: ">";
  value: number;
  blocks: number;
  createdTs: number;
  note: string;
}

export interface PositionView {
  id: string;
  venue: VenueId;
  base: Base;
  side: Side;
  qty: number;
  entry: number;
  stop: number;
  mark: number;
  margin: number;
  leverage: number;
  tier: number;
  upnl: number;
  openedTs: number;
  fundingAtEntry: number;
  tag: string;
}

export interface AgentView {
  id: AgentId;
  line: string;
  lastTs: number;
  tone: "run" | "idle" | "wait" | "down";
}

export interface LogLine {
  ts: number;
  text: string;
  tone: "info" | "up" | "down" | "warn" | "kill";
}

export interface VenueHealth {
  id: VenueId;
  ok: boolean;
  lastTs: number;
  latencyMs: number | null;
  error: string;
  last4: string;
}

export interface SkipStat {
  reason: string;
  count: number;
}

export interface QuoteRow {
  base: Base;
  bingx: number | null;
  bybit: number | null;
  bid: number | null;
  ask: number | null;
  scanState?: "evaluated" | "blocked" | "error" | "pending";
  scanReason?: string;
}

export interface DeskSnapshot {
  mode: DeskMode;
  killed: boolean;
  killReason: string;
  marketMode: MarketMode;
  btc1h: number | null;
  sol1h: number | null;
  clockSkewMs: number | null;
  equity: number;
  dayStart: number;
  cash: number;
  dayPnl: number;
  realized: number;
  fees: number;
  wins: number;
  losses: number;
  trades: number;
  longs: number;
  shorts: number;
  skips: number;
  winRate: number | null;
  lossStreak: number;
  pauseUntil: number;
  cleanNights: number;
  liveMax: number | null;
  pendingLive: number | null;
  leverage: number;
  positions: PositionView[];
  agents: AgentView[];
  logs: LogLine[];
  venues: VenueHealth[];
  lessons: LessonRule[];
  skipTop: SkipStat[];
  equityCurve: { t: number; e: number }[];
  best: string;
  worst: string;
  startedTs: number;
  lastTickTs: number;
  settings: Settings;
  notes: string[];
  scan?: {
    requested: number;
    active: number;
    evaluated: number;
    warmed: number;
    pending?: number;
    blocked?: number;
    errors?: number;
  };
  quotes: QuoteRow[];
}

export interface TestRow {
  n: number;
  name: string;
  pass: boolean;
  line: string;
}

export interface SimStats {
  trades: number;
  wins: number;
  losses: number;
  pf: number;
  net: number;
  winHours: number;
  hours: number;
  maxDd: number;
}

export interface StagePathStats {
  key: string;
  window: { long: number; short: number; last: number };
  side: Side;
  real: number;
  exec: number;
  execThin: number;
  pf: number;
  pfSource: "real" | "exec";
  realPf: number;
  execPf: number;
  minPf: number;
  reason: string;
}

type StageTally = { base: number; main: number; real: number; exec: number };

export interface StageWindowAudit {
  stage: keyof StageTally;
  window: { long: number; short: number; last: number };
  evaluated: number;
  reached: number;
  thin: number;
  inputs: number;
  stats: SimStats;
  gains: number;
  losses: number;
}

export interface BlockCountStats {
  paused: number;
  modeledClosed: number;
  count: number;
  qualified: number;
  insufficient: number;
  belowPf: number;
}

export interface SimLane {
  id: string;
  type: string;
  range?: "Micro" | "Minimal" | "Short" | "LowRange";
  preTrades: number;
  prePf: number;
  preNet: number;
  fwdTrades: number;
  fwdPf: number;
  fwdNet: number;
  fwdWinHours: number;
  fwdHours: number;
  stages: number;
  axisLongPf: number;
  axisShortPf: number;
  axisLastPf: number;
  block?: {
    qualified: boolean;
    reason: string;
    stepPfFloor?: number;
    baseShortN?: number;
    baseRequired?: number;
    baseValidationAdmissions?: number;
    forwardBaseAdmissions?: number;
    validationWindows?: StageWindowAudit[];
    forwardWindows?: StageWindowAudit[];
    stageValidation?: StagePathStats[];
    stageForward?: StagePathStats[];
    stageEvaluated?: StageTally;
    stageReached?: StageTally;
    stageShortages?: StageTally;
    stageValidationStats?: Record<keyof StageTally, SimStats>;
    stageForwardStats?: Record<keyof StageTally, SimStats>;
    forwardStageEvaluated?: StageTally;
    forwardStageReached?: StageTally;
    axisCoordination?: { sets: number; entries: number; qualifiedSets: number };
    blockValidation?: BlockCountStats[];
    blockForward?: BlockCountStats[];
    blockRelations?: {
      market: string;
      side: Side;
      rows: {
        key: string;
        count: number;
        state: string;
        source: string;
        samples: number;
        ownSamples: number;
        pf: number | null;
        minPf: number;
        configuredFloor: number;
      }[];
    }[];
    samples?: {
      baseThin: number;
      fit: number;
      validation: number;
      recent: number;
      rawRequired: number;
      holdoutRequired: number;
    };
    validationStageCounts?: { base: number; main: number; real: number };
    forwardStageCounts?: { base: number; main: number; real: number };
    historyPf: number | null;
    recentPf: number | null;
    validationTrades: number;
    validationPf: number;
    forwardSignals: number;
    forwardEvaluated: boolean;
    exec?: SimStats;
    execEnd?: ExecReplay["end"];
    stressValidationPf?: number;
    execValidationTrades?: number;
    execValidationPf?: number;
    directionalEvidence?: {
      side: Side;
      samples: number;
      ok?: boolean;
      shortPf?: number | null;
      historyPf: number | null;
      recentPf: number | null;
    }[];
    entryRejects?: {
      invalid: number;
      stopCost: number;
      targetCost: number;
      stopCap: number;
    };
    coordination?:
      | "selected"
      | "lead-pf"
      | "family-already-selected"
      | "direction-overlap"
      | "partner-pf"
      | "lower-rank";
  };
}

export interface SimHour {
  /** UTC epoch hour of the exit candle. */
  hour: number;
  net: number;
  trades: number;
}

export interface SimStage {
  ts: number;
  lane: string;
  pf: number | null;
  pos: string;
}

export interface SimFill {
  entryTs: number;
  exitTs: number;
  base: string;
  side: Side;
  net: number;
  reason: string;
  lane?: string;
  notional?: number;
  stopRate?: number;
  targetRate?: number;
}

export interface SimGate {
  n: number;
  minPf: number;
  stageBars: number;
  posNeed: number;
  hourFilter: boolean;
  hours: number[];
  valPf: number;
  valNet: number;
  valTrades: number;
  valWinHours: number;
  valHours: number;
  longN: number;
  shortN: number;
  lastN: number;
  trail: string;
  dynRatio: number;
  pfOrderRatio: number;
}

export interface ExecReplay {
  end?: {
    short: number;
    candidates: number;
    insufficient: number;
    belowPf: number;
  };
  shortN: number;
  shortWindows: number[];
  qualifiedLanes: number;
  incomingLanes: number;
  incoming: SimStats;
  passed: SimStats;
  /** Deduplicated physical replay fills after ranking, exposure, and cost handling. */
  executed?: SimStats;
  insufficient: number;
  belowPf: number;
  overlap: number;
  allocation?: {
    duplicate: number;
    occupied: number;
    concurrent: number;
    notional: number;
  };
  continuation?: {
    minSamples: number;
    maxSamples: number;
    candidates: number;
    mature: number;
    unseasoned: number;
    blocked: number;
    requalified: number;
    actualRanked: number;
  };
}

export interface SimReport {
  symbolCoverage?: {
    base: string;
    throughTs: number;
    lanes: number;
    qualified: number;
    candidates: number;
    execInputs: number;
    execPassed: number;
    allocated: number;
  }[];
  exec?: ExecReplay;
  intervalMin: number;
  fromTs: number;
  toTs: number;
  preFromTs: number;
  preToTs: number;
  fwdFromTs: number;
  bars: number;
  bases: string[];
  candidates: number;
  excludedProfiles?: string[];
  passed: number;
  /** Configs that were walked as their own lane. */
  processed: number;
  rank: string;
  baseline: SimStats;
  coordinated: SimStats | null;
  book: SimStats & { mode: "baseline" | "coordinated"; label: string };
  gate: SimGate | null;
  lanes: SimLane[];
  equity: { t: number; e: number }[];
  hours: SimHour[];
  entryHours?: { hour: number; orders: number }[];
  stages: SimStage[];
  fills: SimFill[];
  notes: string[];
  headline: string;
}

export interface ActionResult {
  ok: boolean;
  say: string;
  snapshot?: DeskSnapshot;
  tests?: TestRow[];
  report?: string;
  sim?: SimReport;
}
