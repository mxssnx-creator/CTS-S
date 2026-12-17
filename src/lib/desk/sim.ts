import { isReplayProfileDisabled } from "./replay-profile-policy.ts";
import {
  BASE_LONG_NS,
  checkStageGrid,
  stageGrid,
  stageProgress,
  type Stage,
  type StageGrid,
  type StageWindow,
} from "./stage-tree.ts";
import { DEFAULT_STEP_PF, stepPfFloor, type StepPfRules } from "./step-pf.ts";
import {
  autoIndicationCooldownMinutes,
  autoMaxHoldMinutes,
  rangePerMinute,
} from "./runtime-policy.ts";
import {
  NEW_SIGNALS,
  PORTABLE_SIGNALS,
  RANGE_SIGNALS,
  researchDirection,
  type Experiment,
} from "./research-indications.ts";
import {
  BASE_SHORT_NS,
  DEFAULT_MIN_PF,
  DISABLED_STAGE_LAST,
  EXEC_END_SHORT_N,
  evidenceAt,
  evidencePrefix,
  REPLAY_EVIDENCE,
  REPLAY_MAX_STOP_RATE,
  REPLAY_WARMUP_BARS,
  type EvidenceRule,
  type StageLast,
} from "./evidence.ts";
import {
  AXIS_PREVIOUS,
  BLOCK_COUNTS,
  BLOCK_WINDOW,
  coordinateAxis,
  evaluateBlockCounts,
} from "./progression.ts";
import type {
  ExecReplay,
  SimFill,
  SimGate,
  SimHour,
  SimLane,
  SimReport,
  SimStage,
  SimStats,
  Side,
} from "./types.ts";
import {
  AXIS_VOLUME,
  DYN_RATIOS,
  TYPE_VOLUME,
  pfBetween,
  profitFactorOf,
  pfOrderScore,
  positionCostRate,
  sequentialStages,
  NEUTRAL_PF,
  lastFloor,
  clearsNeutral,
  effectiveMinPf,
  sleeveScales,
  tightenStop,
  trailStop,
  type TrailMode,
} from "./coords.ts";
import {
  directionalMovement,
  efficiencyRatio,
  macdLines,
  MTF_MINUTES,
  parabolicSar,
  resampleCandles,
  wilderRsi,
} from "./indications.ts";

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

interface ReplayRisk {
  /** Stop cap as a fraction of entry price. Trades with a wider initial stop are skipped. */
  maxStopRate?: number;
  /** Scale the ATR stop and target together while keeping their reward ratio. */
  distanceScale?: number;
  /** Explicit quorum candidates for a controlled replay. */
  posNeeds?: number[];
  blockPauseBars?: number;
  maxHoldBars?: number;
  tightTpHoldBars?: number;
  tightTpAtr?: number;
  tightTpCostFloor?: boolean;
  indicationWinPauseMin?: number;
  indicationLossPauseMin?: number;
  autoIndicationPause?: boolean;
  maxHoldMin?: number;
  holdMin?: number;
  autoMaxHold?: boolean;
}

export const POSITION_RANGES = [
  "Micro",
  "Minimal",
  "Short",
  "LowRange",
] as const;
export type PositionRange = (typeof POSITION_RANGES)[number];
interface StepBracket {
  range: PositionRange;
  target: number;
  stop: number;
  activate: number;
  gap: number;
}
const PRICE_STEP = 0.001;
const POSITION_GEOMETRY: Record<
  PositionRange,
  readonly {
    target: number;
    stop: number;
    hold: number;
    activate: number;
    gap: number;
  }[]
> = {
  Micro: [
    { target: 3, stop: 3, hold: 2, activate: 1, gap: 1 },
    { target: 4, stop: 4, hold: 3, activate: 2, gap: 1 },
    { target: 6, stop: 4, hold: 4, activate: 2, gap: 2 },
  ],
  Minimal: [
    { target: 5, stop: 4, hold: 3, activate: 2, gap: 2 },
    { target: 8, stop: 6, hold: 6, activate: 3, gap: 2 },
    { target: 10, stop: 8, hold: 8, activate: 4, gap: 3 },
  ],
  LowRange: [
    { target: 4, stop: 3, hold: 4, activate: 2, gap: 1 },
    { target: 6, stop: 4, hold: 6, activate: 2, gap: 2 },
    { target: 8, stop: 6, hold: 8, activate: 3, gap: 2 },
  ],
  Short: [
    { target: 8, stop: 9, hold: 6, activate: 3, gap: 3 },
    { target: 12, stop: 15, hold: 8, activate: 4, gap: 4 },
    { target: 14, stop: 10, hold: 12, activate: 5, gap: 4 },
  ],
};

export interface SimInput extends ReplayRisk {
  bases: string[];
  series: Candle[][];
  intervalMin: number;
  feeRate?: number;
  slipRate?: number;
  notional?: number;
  forwardDays?: number;
  equity?: number;
  taker?: number;
  maker?: number;
  slipOfFees?: number;
  minPf?: number;
  stepPf?: Partial<StepPfRules>;
  pfOrderRatio?: number;
  volumeRatio?: number;
  dynRatio?: number;
  longN?: number;
  shortN?: number;
  lastN?: number;
  /** Minimum quorum among the four position evidence windows. */
  posNeed?: number;
  minDistMult?: number;
  axisVolume?: number;
  /** Closed 1-minute tapes for the CTS indication pack. Selection never reads that pack's own forward bars. */
  fine?: { bases: string[]; series: Candle[][]; intervalMin: number };
  /** 15-minute tape. Its pre-history is three times the 1-minute range. */
  mid?: { bases: string[]; series: Candle[][]; intervalMin: number };
  rankLabel?: string;
  keepAll?: boolean;
  /** Compare the sequential gate with a lane qualified on chronological fit and validation. */
  entryPolicy?: "windows" | "validated" | "evidence";
  evidence?: EvidenceRule;
  baseShortNs?: readonly number[];
  stageWindows?: StageGrid;
  axisPrevious?: readonly number[];
  blockVolumeRatio?: number;
  blockPfRatio?: number;
  maxConcurrent?: number;
  stageLast?: StageLast;
  researchSignals?: boolean;
  crossProjectSignals?: boolean;
  auditWindows?: boolean;
  positionRanges?: readonly PositionRange[];
  /** Compare the measured production exclusions with the full catalog. */
  includeWeakConfigs?: boolean;
  /** Reproduce the historical holdout shortlist for research comparisons. */
  historicalSelection?: boolean;
  symbolScoped?: boolean;
  researchPositions?: boolean;
  autoHold?: boolean;
  autoHoldLocal?: boolean;
  qualificationSlipOfFees?: number;
  validationCostBuffer?: number;
  execAligned?: number;
  directionalBlock?: boolean;
  execConfirmN?: number;
  tightTpEqualVolume?: boolean;
}

type TypeId =
  | Experiment
  | "mom"
  | "rev"
  | "brk"
  | "pull"
  | "xsec"
  | "arb"
  | "sqz"
  | "rel"
  | "stretch"
  | "rsi"
  | "sar"
  | "eff"
  | "retest"
  | "macd"
  | "reclaim"
  | "rsifade";
type SideMode = "both" | "long" | "short";
type ReplayTrail = TrailMode | "chandelier" | "breakeven";

interface Config {
  id: string;
  type: TypeId;
  lookback: number;
  side: SideMode;
  stopAtr: number;
  tpAtr: number;
  fixedBracket?: number;
  stepBracket?: StepBracket;
  hold: number;
  trail: ReplayTrail;
  dynRatio: number;
  /** RSI band, SAR step in hundredths (100+step = flip only), or efficiency floor. */
  param: number;
  volumeRatio: number;
  /** CTS-C / CTS-A-O pack lane. Routed through packAt, not the 30-minute family grid. */
  pack: boolean;
}

interface Market {
  focus?: number;
  nextSignals?: Map<string, Int32Array>;
  crossSignals?: Map<string, (Sig | null | undefined)[]>;
  bases: string[];
  t: number[];
  basketAtr: number[];
  wideAtr: number[];
  signals: Map<string, (Sig | null | undefined)[]>;
  open: number[][];
  high: number[][];
  low: number[][];
  close: number[][];
  atr: number[][];
  emaF: number[][];
  emaS: number[][];
  ret: Record<number, number[][]>;
  hh: Record<number, number[][]>;
  ll: Record<number, number[][]>;
  atrSlow: number[][];
  beta: Record<number, number[][]>;
  rsi: Record<number, number[][]>;
  sarDir: Record<number, number[][]>;
  er: Record<number, number[][]>;
  macd: number[][];
  macdSig: number[][];
  btc: number;
  dmi?: (ReturnType<typeof directionalMovement> | undefined)[];
}

interface ClosedTrade {
  entryBar: number;
  exitBar: number;
  base: number;
  side: Side;
  net: number;
  hour: number;
  reason: string;
  stopRate: number;
  targetRate: number;
}

interface LaneBook {
  cfg: Config;
  trades: ClosedTrade[];
  exitBars: number[];
  prefixWin: number[];
  prefixLoss: number[];
  posCounts: number[];
  entryRejects?: EntryRejects;
}

function laneTpStepPf(
  lane: LaneBook,
  beforeBar: number,
  floor: number,
  rules: StepPfRules,
): number {
  if (!rules.enabled) return floor;
  const targets: number[] = [];
  const ratios: number[] = [];
  for (const trade of lane.trades) {
    if (
      trade.exitBar >= beforeBar ||
      !finite(trade.targetRate) ||
      trade.targetRate <= 0
    )
      continue;
    targets.push(trade.targetRate * 100);
    if (finite(trade.stopRate) && trade.stopRate > 0)
      ratios.push(trade.stopRate / trade.targetRate);
  }
  if (!targets.length) return floor;
  targets.sort((a, b) => a - b);
  ratios.sort((a, b) => a - b);
  const middle = Math.floor(targets.length / 2);
  const tpPercent =
    targets.length % 2
      ? targets[middle]!
      : (targets[middle - 1]! + targets[middle]!) / 2;
  const ratioMiddle = Math.floor(ratios.length / 2);
  const slRatio = ratios.length
    ? ratios.length % 2
      ? ratios[ratioMiddle]!
      : (ratios[ratioMiddle - 1]! + ratios[ratioMiddle]!) / 2
    : undefined;
  return stepPfFloor(floor, tpPercent, rules, slRatio);
}

type EntryRejects = {
  invalid: number;
  stopCost: number;
  targetCost: number;
  stopCap: number;
};

interface DeskTrade {
  axisPriority?: number;
  pooledValidationPf?: number;
  pooledValidationSamples?: number;
  config?: string;
  entryBar: number;
  exitBar: number;
  base: number;
  side: Side;
  net: number;
  hour: number;
  reason: string;
  lane: string;
  notional: number;
  entryTs?: number;
  exitTs?: number;
  stopRate: number;
  targetRate: number;
}

interface ReplayContinuationOptions {
  minPf: number;
  recentMinPf?: number;
  autoPf?: boolean;
  autoMargin?: number;
  minSamples?: number;
  maxSamples?: number;
  seeds?: ReadonlyMap<string, readonly { exitBar: number; net: number }[]>;
  floors?: ReadonlyMap<string, { minPf: number; recentMinPf: number }>;
}

function replayContinuationKey(lane: string, side: Side) {
  return `${lane}\u0000${side}`;
}

interface ReplayAllocationResult {
  allocation: {
    duplicate: number;
    occupied: number;
    concurrent: number;
    notional: number;
  };
  overlap: number;
  continuation?: NonNullable<ExecReplay["continuation"]>;
}

const LOOKBACKS = [8, 16, 32];
const RET_LBS = [4, 8, 16, 32];
const SIDES: SideMode[] = ["both", "long", "short"];
const PROFILES = [
  { stopAtr: 1.2, tpAtr: 2.2, hold: 6 },
  { stopAtr: 1.8, tpAtr: 3.2, hold: 12 },
  { stopAtr: 2.4, tpAtr: 4.6, hold: 18 },
];
const TYPES: TypeId[] = [
  "mom",
  "rev",
  "brk",
  "pull",
  "xsec",
  "arb",
  "sqz",
  "rel",
  "stretch",
];
const WARMUP = REPLAY_WARMUP_BARS;
const MIN_PF_LIFT = [0, 0.15, 0.35];
const LONG_GRID = [8, 16, 24, 32];
const SHORT_GRID = BASE_SHORT_NS;
const LAST_GRID = [2, 3, 4];
const POS_GRID = [2, 3, 4];
const BASELINE_ID = "mom-L8-both-s1.2-t2.2-h6";
const PACK: TypeId[] = ["rsi", "sar", "eff", "retest", "macd"];

export function profitFactor(nets: number[]): number | null {
  if (!nets.length) return null;
  let win = 0;
  let loss = 0;
  for (const n of nets) {
    if (n > 0) win += n;
    else if (n < 0) loss -= n;
  }
  if (win === 0 && loss === 0) return null;
  if (loss === 0) return Number.POSITIVE_INFINITY;
  return win / loss;
}

export function barExit(
  side: Side,
  open: number,
  high: number,
  low: number,
  stop: number,
  tp: number,
): { price: number; reason: "stop" | "tp" } | null {
  if (side === "long") {
    if (open <= stop) return { price: open, reason: "stop" };
    if (open >= tp) return { price: open, reason: "tp" };
    if (low <= stop) return { price: stop, reason: "stop" };
    if (high >= tp) return { price: tp, reason: "tp" };
    return null;
  }
  if (open >= stop) return { price: open, reason: "stop" };
  if (open <= tp) return { price: open, reason: "tp" };
  if (high >= stop) return { price: stop, reason: "stop" };
  if (low <= tp) return { price: tp, reason: "tp" };
  return null;
}

function windowSign(nets: number[], a: number, b: number): "pos" | "neg" {
  let s = 0;
  for (let i = a; i <= b; i++) s += nets[i] ?? 0;
  return s > 0 ? "pos" : "neg";
}

/** How many of the last-1..4 windows independently pass, after `count` closed trades. */
export function precomputePosCounts(nets: number[]): number[] {
  const n = nets.length;
  const out = new Array<number>(n + 1).fill(0);
  const buckets = [1, 2, 3, 4].map(() => ({
    pos: { win: 0, loss: 0, n: 0 },
    neg: { win: 0, loss: 0, n: 0 },
  }));
  for (let count = 0; count <= n; count++) {
    if (count >= 1) {
      const j = count - 1;
      for (let ki = 0; ki < 4; ki++) {
        const k = ki + 1;
        if (j < k) continue;
        const sign = windowSign(nets, j - k, j - 1);
        const b = buckets[ki]![sign];
        const net = nets[j] ?? 0;
        if (net > 0) b.win += net;
        else if (net < 0) b.loss -= net;
        b.n += 1;
      }
    }
    if (count < 4) continue;
    let pass = 0;
    for (let ki = 0; ki < 4; ki++) {
      const k = ki + 1;
      const sign = windowSign(nets, count - k, count - 1);
      const b = buckets[ki]![sign];
      if (b.n < 4) {
        if (sign === "pos") pass += 1;
      } else {
        const pf =
          b.loss === 0
            ? b.win > 0
              ? Number.POSITIVE_INFINITY
              : 0
            : b.win / b.loss;
        if (pf > NEUTRAL_PF) pass += 1;
      }
    }
    out[count] = pass;
  }
  return out;
}

function ema(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(Number.NaN);
  if (!closes.length) return out;
  const k = 2 / (period + 1);
  let prev = closes[0] ?? 0;
  out[0] = prev;
  for (let i = 1; i < closes.length; i++) {
    const c = closes[i] ?? prev;
    prev = c * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function atr(
  high: number[],
  low: number[],
  close: number[],
  period: number,
): number[] {
  const out = new Array<number>(close.length).fill(Number.NaN);
  let a = 0;
  for (let i = 1; i < close.length; i++) {
    const prev = close[i - 1] ?? 0;
    const tr = Math.max(
      high[i]! - low[i]!,
      Math.abs(high[i]! - prev),
      Math.abs(low[i]! - prev),
    );
    a = i === 1 ? tr : (a * (period - 1) + tr) / period;
    out[i] = a;
  }
  return out;
}

function rolling(values: number[], lb: number, max: boolean): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  for (let i = lb + 1; i < values.length; i++) {
    let m = max ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
    for (let j = i - 1 - lb; j <= i - 2; j++) {
      const v = values[j]!;
      m = max ? Math.max(m, v) : Math.min(m, v);
    }
    out[i] = m;
  }
  return out;
}

function returns(close: number[], lb: number): number[] {
  const out = new Array<number>(close.length).fill(Number.NaN);
  for (let i = lb + 1; i < close.length; i++) {
    const a = close[i - 1]!;
    const b = close[i - 1 - lb]!;
    if (b > 0 && a > 0) out[i] = a / b - 1;
  }
  return out;
}

function atrSma(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  const q: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    q.push(v);
    sum += v;
    if (q.length > period) sum -= q.shift()!;
    if (q.length === period) out[i] = sum / period;
  }
  return out;
}

function finite(n: number | undefined): n is number {
  return n !== undefined && Number.isFinite(n);
}

/** Beta of base returns to BTC using only indexes up to and including i. */
function rollingBeta(
  baseRet: number[],
  btcRet: number[],
  lb: number,
): number[] {
  const out = new Array<number>(baseRet.length).fill(Number.NaN);
  for (let i = lb; i < baseRet.length; i++) {
    let mb = 0;
    let mc = 0;
    let n = 0;
    const start = i - lb + 1;
    for (let j = start; j <= i; j++) {
      const a = baseRet[j];
      const b = btcRet[j];
      if (!finite(a) || !finite(b)) continue;
      mb += a;
      mc += b;
      n += 1;
    }
    if (n < Math.max(6, Math.floor(lb * 0.6))) continue;
    mb /= n;
    mc /= n;
    let cov = 0;
    let v = 0;
    for (let j = start; j <= i; j++) {
      const a = baseRet[j];
      const b = btcRet[j];
      if (!finite(a) || !finite(b)) continue;
      const da = a - mb;
      const db = b - mc;
      cov += da * db;
      v += db * db;
    }
    if (!(v > 1e-12)) continue;
    const beta = cov / v;
    if (Number.isFinite(beta)) out[i] = Math.max(-1, Math.min(3, beta));
  }
  return out;
}

export function buildMarket(bases: string[], series: Candle[][]): Market {
  const close = series.map((s) => s.map((b) => b.c));
  const high = series.map((s) => s.map((b) => b.h));
  const low = series.map((s) => s.map((b) => b.l));
  const ret: Record<number, number[][]> = {};
  const hh: Record<number, number[][]> = {};
  const ll: Record<number, number[][]> = {};
  for (const lb of RET_LBS) {
    ret[lb] = close.map((c) => returns(c, lb));
    hh[lb] = high.map((row) => rolling(row, lb, true));
    ll[lb] = low.map((row) => rolling(row, lb, false));
  }
  hh[10] = high.map((row) => rolling(row, 10, true));
  ll[10] = low.map((row) => rolling(row, 10, false));
  hh[20] = high.map((row) => rolling(row, 20, true));
  ll[20] = low.map((row) => rolling(row, 20, false));
  const btc = Math.max(0, bases.indexOf("BTC"));
  const atrRows = close.map((row, b) => atr(high[b]!, low[b]!, row, 14));
  const t = series[0]!.map((bar) => bar.t);
  const basketAtr = new Array<number>(t.length).fill(Number.NaN);
  const wideAtr = new Array<number>(t.length).fill(Number.NaN);
  const atrPcts: number[] = [];
  for (let i = 1; i < t.length; i++) {
    atrPcts.length = 0;
    for (let b = 0; b < bases.length; b++) {
      const px = close[b]![i - 1]!;
      const a = atrRows[b]![i - 1]!;
      if (finite(a) && finite(px) && px > 0) atrPcts.push(a / px);
    }
    atrPcts.sort((a, b) => a - b);
    wideAtr[i] =
      atrPcts.length >= 4 ? atrPcts[atrPcts.length >> 1]! : Number.NaN;
    const zero = atrPcts.findIndex((value) => value > 0);
    if (zero !== -1) basketAtr[i] = atrPcts[(zero + atrPcts.length) >> 1]!;
  }
  const beta: Record<number, number[][]> = {};
  const btcRet = ret[8]?.[btc] ?? ret[16]?.[btc] ?? [];
  for (const lb of RET_LBS) {
    const rows = ret[lb] ?? [];
    beta[lb] = rows.map((seriesRet) =>
      rollingBeta(seriesRet, rows[btc] ?? btcRet, lb),
    );
  }
  const rsi: Record<number, number[][]> = {
    5: close.map((c) => wilderRsi(c, 5)),
    8: close.map((c) => wilderRsi(c, 8)),
  };
  const sarDir: Record<number, number[][]> = {};
  for (const step of [2, 4]) {
    sarDir[step] = high.map(
      (row, b) => parabolicSar(row, low[b]!, step / 100, 0.1).dir,
    );
  }
  const er: Record<number, number[][]> = {
    10: close.map((c) => efficiencyRatio(c, 10)),
  };
  const macd = close.map(() => [] as number[]);
  const macdSig = close.map(() => [] as number[]);
  close.forEach((c, i) => {
    const lines = macdLines(c);
    macd[i] = lines.macd;
    macdSig[i] = lines.sig;
  });
  return {
    bases,
    t,
    basketAtr,
    wideAtr,
    signals: new Map(),
    open: series.map((s) => s.map((b) => b.o)),
    high,
    low,
    close,
    atr: atrRows,
    atrSlow: atrRows.map((row) => atrSma(row, 48)),
    emaF: close.map((c) => ema(c, 8)),
    emaS: close.map((c) => ema(c, 21)),
    ret,
    hh,
    ll,
    beta,
    rsi,
    sarDir,
    er,
    macd,
    macdSig,
    btc,
  };
}

function isPack(type: TypeId): boolean {
  return PACK.includes(type);
}

function configs(
  volumeScale: number,
  dynDefault: number,
  packOnly = false,
  research = false,
  researchPositions = false,
  autoHold = false,
  tightTpAtr = 2.2,
  autoHoldLocal = false,
  crossProject = false,
  positionRanges: readonly PositionRange[] = [],
): Config[] {
  const trails: { trail: TrailMode; dynRatio: number }[] = [
    { trail: "off", dynRatio: 0 },
    { trail: "fixed", dynRatio: 0 },
    { trail: "dyn", dynRatio: dynDefault },
  ];
  const out: Config[] = [];
  const ids = new Set<string>();
  const push = (
    cfg: Omit<Config, "id" | "volumeRatio" | "param" | "pack"> & {
      param?: number;
      pack?: boolean;
    },
  ) => {
    const trailBit =
      cfg.trail === "off"
        ? ""
        : cfg.trail === "fixed"
          ? "-fix"
          : cfg.trail === "dyn"
            ? `-dyn${cfg.dynRatio}`
            : cfg.trail === "chandelier"
              ? `-atr${cfg.dynRatio}`
              : "-breakeven";
    const param = cfg.param ?? 0;
    const paramBit =
      cfg.type === "sar"
        ? param >= 100
          ? `-flip${param - 100}`
          : `-af${param}`
        : cfg.type === "rsi"
          ? `-b${param}`
          : cfg.type === "eff"
            ? `-e${param}`
            : "";
    const stepBit = cfg.stepBracket
      ? `-${cfg.stepBracket.range.toLowerCase()}-sl${cfg.stepBracket.stop}-tp${cfg.stepBracket.target}`
      : "";
    const id = `${cfg.type}-L${cfg.lookback}-${cfg.side}-s${cfg.stopAtr}-t${cfg.tpAtr}-h${cfg.hold}${cfg.fixedBracket ? `-pct${cfg.fixedBracket * 100}` : ""}${paramBit}${stepBit}${trailBit}`;
    if (ids.has(id)) return;
    ids.add(id);
    out.push({
      ...cfg,
      param,
      pack: cfg.pack ?? false,
      volumeRatio: (TYPE_VOLUME[cfg.type] ?? 0.1) * volumeScale,
      id,
    });
  };
  if (!packOnly) {
    for (const type of TYPES) {
      for (const lookback of LOOKBACKS) {
        for (const side of SIDES) {
          for (const profile of PROFILES) {
            for (const trail of trails)
              push({ type, lookback, side, ...profile, ...trail });
          }
        }
      }
    }
    for (const dynRatio of DYN_RATIOS) {
      if (Math.abs(dynRatio - dynDefault) < 1e-9) continue;
      push({
        type: "mom",
        lookback: 16,
        side: "both",
        stopAtr: 1.8,
        tpAtr: 3.2,
        hold: 12,
        trail: "dyn",
        dynRatio,
      });
    }
  }
  if (research && !packOnly) {
    for (const type of [
      "reclaim",
      "rsifade",
      ...NEW_SIGNALS.filter(
        (type) => !PORTABLE_SIGNALS.some((port) => port === type),
      ),
    ] as const) {
      for (const lookback of LOOKBACKS) {
        for (const side of ["long", "short"] as const) {
          for (const profile of PROFILES) {
            for (const trail of trails)
              push({ type, lookback, side, ...profile, ...trail });
          }
        }
      }
    }
  }
  if (crossProject && !packOnly) {
    for (const type of PORTABLE_SIGNALS)
      for (const lookback of LOOKBACKS)
        for (const side of ["long", "short"] as const) {
          for (const profile of PROFILES)
            for (const trail of trails)
              push({ type, lookback, side, ...profile, ...trail });
          if (type === "cts-kn-momentum") {
            for (const hold of [4, 8, 12])
              push({
                type,
                lookback,
                side,
                hold,
                stopAtr: 0,
                tpAtr: 0,
                fixedBracket: 0.018,
                trail: "off",
                dynRatio: 0,
              });
          }
        }
  }
  const rangeIndications = new Set<TypeId>([
    "mom",
    "brk",
    "sqz",
    "rsi",
    "eff",
    "sar",
    "retest",
    "cts-c-donchian",
    "cts-ao-reclaim-confirmed",
  ]);
  if (crossProject)
    for (const type of PORTABLE_SIGNALS) rangeIndications.add(type);
  if (research) {
    rangeIndications.add("rev");
    for (const type of NEW_SIGNALS) {
      if (!PORTABLE_SIGNALS.some((port) => port === type) || crossProject)
        rangeIndications.add(type);
    }
  }
  if (!packOnly)
    for (const range of positionRanges) {
      for (const type of rangeIndications) {
        const pack =
          type === "rsi" ||
          type === "eff" ||
          type === "sar" ||
          type === "retest";
        const param =
          type === "rsi" ? 35 : type === "eff" ? 0.3 : type === "sar" ? 4 : 0;
        const periods = pack
          ? [type === "rsi" ? 5 : type === "sar" ? 8 : 10]
          : [8, 16];
        for (const lookback of periods)
          for (const side of ["long", "short"] as const) {
            for (const {
              hold,
              target,
              stop,
              activate,
              gap,
            } of POSITION_GEOMETRY[range])
              for (const trail of trails) {
                push({
                  type,
                  lookback,
                  side,
                  hold,
                  pack,
                  param,
                  stopAtr: 0,
                  tpAtr: 0,
                  stepBracket: { range, target, stop, activate, gap },
                  ...trail,
                });
              }
          }
      }
    }
  if (researchPositions && !packOnly) {
    const sweepTrails: { trail: ReplayTrail; dynRatio: number }[] = [
      { trail: "off", dynRatio: 0 },
      { trail: "fixed", dynRatio: 0 },
      ...[0.25, 0.4, 0.55].map((dynRatio) => ({
        trail: "dyn" as const,
        dynRatio,
      })),
      { trail: "chandelier", dynRatio: 2.5 },
      { trail: "breakeven", dynRatio: 0 },
    ];
    for (const type of [
      "sqz",
      "rel",
      "rev",
      "channel",
      "fibonacci",
      "trend-combo",
      ...RANGE_SIGNALS,
    ] as const) {
      for (const lookback of LOOKBACKS)
        for (const side of ["long", "short"] as const) {
          const hold = lookback === 8 ? 6 : lookback === 16 ? 12 : 18;
          for (const stopAtr of [1.2, 1.8, 2.4])
            for (const tpAtr of [2.2, 3.2, 4.6]) {
              for (const trailing of sweepTrails)
                push({
                  type,
                  lookback,
                  side,
                  hold,
                  stopAtr,
                  tpAtr,
                  ...trailing,
                });
            }
        }
    }
  }
  const pack: {
    type: TypeId;
    lookback: number;
    stopAtr: number;
    tpAtr: number;
    hold: number;
    param: number;
  }[] = [
    { type: "rsi", lookback: 8, stopAtr: 1.4, tpAtr: 2.2, hold: 4, param: 35 },
    { type: "rsi", lookback: 5, stopAtr: 1.3, tpAtr: 2.0, hold: 4, param: 35 },
    { type: "sar", lookback: 8, stopAtr: 1.6, tpAtr: 2.0, hold: 6, param: 2 },
    { type: "sar", lookback: 8, stopAtr: 1.6, tpAtr: 2.0, hold: 6, param: 4 },
    {
      type: "eff",
      lookback: 10,
      stopAtr: 1.6,
      tpAtr: 2.0,
      hold: 6,
      param: 0.3,
    },
    {
      type: "retest",
      lookback: 10,
      stopAtr: 1.6,
      tpAtr: 2.2,
      hold: 8,
      param: 0,
    },
    { type: "macd", lookback: 16, stopAtr: 1.6, tpAtr: 2.4, hold: 8, param: 0 },
    { type: "sar", lookback: 8, stopAtr: 1.6, tpAtr: 2.2, hold: 6, param: 102 },
    { type: "sar", lookback: 8, stopAtr: 1.6, tpAtr: 2.2, hold: 6, param: 104 },
    { type: "brk", lookback: 20, stopAtr: 1.6, tpAtr: 2.4, hold: 8, param: 0 },
  ];
  for (const row of pack) {
    for (const side of SIDES) {
      push({ ...row, side, trail: "off", dynRatio: 0, pack: true });
      push({ ...row, side, trail: "fixed", dynRatio: 0, pack: true });
    }
  }
  if (autoHold && !packOnly) {
    for (const cfg of out.slice()) {
      // Tight targets are tested at shorter horizons as well as their native hold.
      const durations = autoHoldLocal
        ? [Math.max(2, cfg.hold - 2), cfg.hold + 2]
        : cfg.tpAtr <= tightTpAtr
          ? [2, 3, 4, 6, 8, 12]
          : [4, 6, 8, 12, 16, 24];
      for (const hold of durations) push({ ...cfg, hold });
    }
  }
  return out;
}

function tooWild(m: Market, b: number, i: number): boolean {
  const px = m.close[b]?.[i - 1];
  const a = m.atr[b]?.[i - 1];
  if (!finite(px) || !finite(a) || !(px > 0)) return true;
  const mine = a / px;
  if (mine > 0.05) return true;
  const med = m.wideAtr[i];
  return finite(med) && mine > Math.max(0.015, med * 3);
}

interface Sig {
  base: number;
  side: Side;
  score: number;
}

function signalAt(
  m: Market,
  cfg: Config,
  i: number,
  sharedRanking = false,
): Sig | null {
  if (i < 2) return null;
  if (cfg.type === "xsec" && m.focus !== undefined && !sharedRanking) {
    const cache = (m.crossSignals ??= new Map());
    const key = `${cfg.lookback}:${cfg.side}`;
    let source = cache.get(key);
    if (!source) {
      source = new Array<Sig | null | undefined>(m.t.length);
      cache.set(key, source);
    }
    const candidate =
      source[i] === undefined
        ? (source[i] = signalAt(m, cfg, i, true))
        : source[i];
    return candidate?.base === m.focus ? candidate : null;
  }
  if (cfg.pack || isPack(cfg.type)) return packAt(m, cfg, i);
  const lb = cfg.lookback;
  const rets = m.ret[lb];
  const halfLb = lb / 2;
  const halfs = m.ret[halfLb];
  if (!rets || !halfs) return null;
  const btcRet = m.ret[8]?.[m.btc]?.[i];
  if (!finite(btcRet)) return null;
  const med = m.basketAtr[i];

  const experimental = (NEW_SIGNALS as readonly string[]).includes(cfg.type);
  const one = (b: number): { side: Side; score: number } | null => {
    const r = rets[b]?.[i];
    const atr = m.atr[b]?.[i - 1];
    const px = m.close[b]?.[i - 1];
    const ef = m.emaF[b]?.[i - 1];
    const es = m.emaS[b]?.[i - 1];
    const rh = halfs[b]?.[i];
    if (
      !finite(r) ||
      !finite(atr) ||
      !finite(px) ||
      !finite(ef) ||
      !finite(es) ||
      !(px > 0) ||
      !(atr > 0)
    )
      return null;
    const atrPct = atr / px;
    if (!(atrPct > 0)) return null;
    if (finite(med) && atrPct > med * 3) return null;
    const up = ef > es;
    const down = ef < es;
    const range = Math.abs(ef - es) / px < 0.6 * atrPct;
    let side: Side | null = null;
    if (experimental) {
      const needsDmi =
        cfg.type === "adx-breakout" || cfg.type === "sar-adx-flip";
      const dmi = needsDmi
        ? ((m.dmi ??= [])[b] ??= directionalMovement(
            m.high[b]!,
            m.low[b]!,
            m.close[b]!,
          ))
        : undefined;
      const beta =
        cfg.type === "beta-fade" ? m.beta[lb]?.[b]?.[i - 1] : undefined;
      const benchmark = cfg.type === "beta-fade" ? rets[m.btc]?.[i] : undefined;
      side = researchDirection(
        cfg.type as Experiment,
        lb,
        m.close[b]!,
        m.high[b]!,
        m.low[b]!,
        i,
        atr,
        ef,
        es,
        {
          adx: dmi?.adx[i - 1],
          di: dmi?.direction[i - 1],
          rsi: m.rsi[8]?.[b]?.[i - 1],
          priorRsi: m.rsi[8]?.[b]?.[i - 2],
          sar: m.sarDir[2]?.[b]?.[i - 1],
          priorSar: m.sarDir[2]?.[b]?.[i - 2],
          residual:
            finite(beta) && finite(benchmark)
              ? r - beta * benchmark
              : undefined,
        },
      );
    } else if (cfg.type === "mom") {
      const th = Math.max(0.0012, 0.85 * atrPct * Math.sqrt(lb / 8));
      if (!finite(rh) || Math.sign(r) !== Math.sign(rh) || rh === 0)
        return null;
      if (r > th && btcRet > -0.012 && up) side = "long";
      else if (r < -th && btcRet < 0.012 && down) side = "short";
    } else if (cfg.type === "rev") {
      const th = Math.max(0.002, 1.15 * atrPct * Math.sqrt(lb / 8));
      if (!range) return null;
      if (r < -th && btcRet > -0.02) side = "long";
      else if (r > th && btcRet < 0.02) side = "short";
    } else if (cfg.type === "brk") {
      const hi = m.hh[lb]?.[b]?.[i];
      const lo = m.ll[lb]?.[b]?.[i];
      const c = m.close[b]?.[i - 1];
      if (!finite(hi) || !finite(lo) || !finite(c)) return null;
      if (c > hi && r > 0 && up) side = "long";
      else if (c < lo && r < 0 && down) side = "short";
    } else if (cfg.type === "pull") {
      if (up && r < -0.55 * atrPct && btcRet > -0.02) side = "long";
      else if (down && r > 0.55 * atrPct && btcRet < 0.02) side = "short";
    } else if (cfg.type === "reclaim") {
      const prev = m.close[b]?.[i - 2];
      const prevEma = m.emaF[b]?.[i - 2];
      if (!finite(prev) || !finite(prevEma) || !finite(rh)) return null;
      if (up && r > 0 && rh > 0 && prev <= prevEma && px > ef && btcRet > -0.01)
        side = "long";
      else if (
        down &&
        r < 0 &&
        rh < 0 &&
        prev >= prevEma &&
        px < ef &&
        btcRet < 0.01
      )
        side = "short";
    } else if (cfg.type === "rsifade") {
      const prev = m.rsi[8]?.[b]?.[i - 2];
      const now = m.rsi[8]?.[b]?.[i - 1];
      const band = lb === 8 ? 25 : lb === 16 ? 30 : 35;
      if (!finite(prev) || !finite(now) || Math.abs(ef - es) > 1.4 * atr)
        return null;
      if (prev <= band && now > band && r < 0 && btcRet > -0.015) side = "long";
      else if (
        prev >= 100 - band &&
        now < 100 - band &&
        r > 0 &&
        btcRet < 0.015
      )
        side = "short";
    } else if (cfg.type === "arb") {
      const benchmark = rets[m.btc]?.[i];
      if (!finite(benchmark)) return null;
      const gap = r - benchmark;
      const th = Math.max(0.004, 1.25 * atrPct);
      if (gap < -th && btcRet > -0.01 && up) side = "long";
      else if (gap > th && btcRet < 0.01 && down) side = "short";
    } else if (cfg.type === "sqz") {
      const hi = m.hh[lb]?.[b]?.[i];
      const lo = m.ll[lb]?.[b]?.[i];
      const c = m.close[b]?.[i - 1];
      const slow = m.atrSlow[b]?.[i - 1];
      const prevAtr = m.atr[b]?.[i - 3];
      if (
        !finite(hi) ||
        !finite(lo) ||
        !finite(c) ||
        !finite(slow) ||
        !finite(prevAtr) ||
        !(slow > 0)
      )
        return null;
      const wasTight = prevAtr < 0.78 * slow;
      const releasing = atr > prevAtr * 1.04;
      if (wasTight && releasing && c > hi && r > 0 && up) side = "long";
      else if (wasTight && releasing && c < lo && r < 0 && down) side = "short";
    } else if (cfg.type === "rel") {
      const beta = m.beta[lb]?.[b]?.[i];
      const benchmark = rets[m.btc]?.[i];
      if (!finite(beta) || !finite(benchmark)) return null;
      const resid = r - beta * benchmark;
      const th = Math.max(0.0032, 1.05 * atrPct);
      if (btcRet > 0.0018 && resid < -th && up) side = "long";
      else if (btcRet < -0.0018 && resid > th && down) side = "short";
    } else if (cfg.type === "stretch") {
      const z = (px - es) / atr;
      const th = 1.35 + lb / 120;
      if (z >= th && down && r > 0.4 * atrPct) side = "short";
      else if (z <= -th && up && r < -0.4 * atrPct) side = "long";
    }
    if (!side) return null;
    if (cfg.side === "long" && side !== "long") return null;
    if (cfg.side === "short" && side !== "short") return null;
    const btcFast = m.ret[4]?.[m.btc]?.[i];
    if (side === "short" && finite(btcFast) && btcFast > 0.004) return null;
    if (side === "long" && finite(btcFast) && btcFast < -0.004) return null;
    return { side, score: Math.abs(r) / atrPct };
  };

  if (cfg.type === "xsec") {
    let best = Number.NEGATIVE_INFINITY;
    let worst = Number.POSITIVE_INFINITY;
    let bi = -1;
    let wi = -1;
    for (let b = 0; b < m.bases.length; b++) {
      const r = rets[b]?.[i];
      if (!finite(r)) continue;
      if (r > best) {
        best = r;
        bi = b;
      }
      if (r < worst) {
        worst = r;
        wi = b;
      }
    }
    const atrB = m.atr[m.btc]?.[i - 1];
    const pxB = m.close[m.btc]?.[i - 1];
    if (!finite(atrB) || !finite(pxB) || !(pxB > 0) || bi < 0 || wi < 0)
      return null;
    const atrPct = atrB / pxB;
    if (best - worst < Math.max(0.003, atrPct * 2)) return null;
    const th = Math.max(0.0015, atrPct);
    let pick: Sig | null = null;
    if (Math.abs(best) >= Math.abs(worst) && best > th)
      pick = { base: bi, side: "long", score: best / atrPct };
    else if (worst < -th)
      pick = { base: wi, side: "short", score: Math.abs(worst) / atrPct };
    if (!pick) return null;
    const ef = m.emaF[pick.base]?.[i - 1];
    const es = m.emaS[pick.base]?.[i - 1];
    if (!finite(ef) || !finite(es)) return null;
    if (pick.side === "long" && !(ef > es)) return null;
    if (pick.side === "short" && !(ef < es)) return null;
    if (cfg.side === "long" && pick.side !== "long") return null;
    if (cfg.side === "short" && pick.side !== "short") return null;
    if (
      (!sharedRanking && m.focus !== undefined && pick.base !== m.focus) ||
      tooWild(m, pick.base, i)
    )
      return null;
    return pick;
  }

  if (m.focus !== undefined) {
    const signal = one(m.focus);
    return signal && !tooWild(m, m.focus, i)
      ? { base: m.focus, ...signal }
      : null;
  }

  let best: Sig | null = null;
  for (let b = 0; b < m.bases.length; b++) {
    const s = one(b);
    if (!s) continue;
    if (!best || s.score > best.score)
      best = { base: b, side: s.side, score: s.score };
  }
  if (!best || tooWild(m, best.base, i)) return null;
  return best;
}

/** CTS-C indications that kept a profit factor above 1 with a real number of orders: RSI momentum, SAR, efficiency, retest, MACD. */
function packAt(m: Market, cfg: Config, i: number): Sig | null {
  const btcRet = m.ret[8]?.[m.btc]?.[i];
  if (!finite(btcRet)) return null;
  const btcFast = m.ret[4]?.[m.btc]?.[i];
  const med = m.basketAtr[i];
  const lb = cfg.lookback;
  let best: Sig | null = null;
  for (
    let b = m.focus ?? 0;
    b < (m.focus === undefined ? m.bases.length : m.focus + 1);
    b++
  ) {
    const atr = m.atr[b]?.[i - 1];
    const px = m.close[b]?.[i - 1];
    const ef = m.emaF[b]?.[i - 1];
    const es = m.emaS[b]?.[i - 1];
    if (
      !finite(atr) ||
      !finite(px) ||
      !finite(ef) ||
      !finite(es) ||
      !(px > 0) ||
      !(atr > 0)
    )
      continue;
    const atrPct = atr / px;
    if (finite(med) && atrPct > med * 3) continue;
    const up = ef > es;
    const down = ef < es;
    let side: Side | null = null;
    if (cfg.type === "rsi") {
      const period = lb <= 6 ? 5 : 8;
      const rsi = m.rsi[period]?.[b]?.[i - 1];
      const prev = m.rsi[period]?.[b]?.[i - 2];
      if (!finite(rsi) || !finite(prev)) continue;
      const band = cfg.param > 1 ? cfg.param : 35;
      const crossLong = prev <= band && rsi > band;
      const crossShort = prev >= 100 - band && rsi < 100 - band;
      if ((crossLong || (rsi > 55 && rsi >= prev)) && up) side = "long";
      else if ((crossShort || (rsi < 45 && rsi <= prev)) && down)
        side = "short";
    } else if (cfg.type === "sar") {
      const flip = cfg.param >= 100;
      const step = flip ? cfg.param - 100 : cfg.param;
      const key = step >= 3 ? 4 : 2;
      const dir = m.sarDir[key]?.[b]?.[i - 1];
      const prev = m.sarDir[key]?.[b]?.[i - 2];
      if (flip) {
        if (dir === 1 && prev === -1 && up) side = "long";
        else if (dir === -1 && prev === 1 && down) side = "short";
      } else if (dir === 1 && up) side = "long";
      else if (dir === -1 && down) side = "short";
    } else if (cfg.type === "brk") {
      const hi = m.hh[lb]?.[b]?.[i];
      const lo = m.ll[lb]?.[b]?.[i];
      const c = m.close[b]?.[i - 1];
      if (!finite(hi) || !finite(lo) || !finite(c)) continue;
      if (c > hi && up) side = "long";
      else if (c < lo && down) side = "short";
    } else if (cfg.type === "eff") {
      const er = m.er[10]?.[b]?.[i - 1];
      const older = m.close[b]?.[i - 1 - 10];
      if (!finite(er) || !finite(older)) continue;
      const floor = cfg.param > 0 ? cfg.param : 0.3;
      if (er >= floor && px > older && up) side = "long";
      else if (er >= floor && px < older && down) side = "short";
    } else if (cfg.type === "retest") {
      const hi = m.hh[lb]?.[b]?.[i - 1];
      const lo = m.ll[lb]?.[b]?.[i - 1];
      const brokeHi = m.hh[lb]?.[b]?.[i - 3];
      const brokeLo = m.ll[lb]?.[b]?.[i - 3];
      const prior = m.close[b]?.[i - 4];
      const low = m.low[b]?.[i - 1];
      const high = m.high[b]?.[i - 1];
      if (
        !finite(hi) ||
        !finite(lo) ||
        !finite(prior) ||
        !finite(brokeHi) ||
        !finite(brokeLo) ||
        !finite(low) ||
        !finite(high)
      )
        continue;
      if (prior > brokeHi && low <= hi + 0.35 * atr && px > hi && up)
        side = "long";
      else if (prior < brokeLo && high >= lo - 0.35 * atr && px < lo && down)
        side = "short";
    } else if (cfg.type === "macd") {
      const now = m.macd[b]?.[i - 1];
      const sig = m.macdSig[b]?.[i - 1];
      const was = m.macd[b]?.[i - 2];
      const prevSig = m.macdSig[b]?.[i - 2];
      if (!finite(now) || !finite(sig) || !finite(was) || !finite(prevSig))
        continue;
      const hist = now - sig;
      const prevHist = was - prevSig;
      if (hist > 0 && hist >= prevHist && up) side = "long";
      else if (hist < 0 && hist <= prevHist && down) side = "short";
    }
    if (!side) continue;
    if (cfg.side === "long" && side !== "long") continue;
    if (cfg.side === "short" && side !== "short") continue;
    if (side === "short" && finite(btcFast) && btcFast > 0.004) continue;
    if (side === "long" && finite(btcFast) && btcFast < -0.004) continue;
    const r = m.ret[8]?.[b]?.[i];
    const score = finite(r) ? Math.abs(r) / atrPct : 1;
    if (!best || score > best.score) best = { base: b, side, score };
  }
  if (!best || tooWild(m, best.base, i)) return null;
  return best;
}

function simulateLane(
  m: Market,
  cfg: Config,
  costRate: number,
  notional: number,
  minDistMult: number,
  risk: ReplayRisk,
  allow?: (i: number, base: number, side: Side) => boolean,
): LaneBook {
  const result = walkLane(
    m,
    cfg,
    costRate,
    notional,
    minDistMult,
    risk,
    allow,
  ).next();
  return result.value;
}

function* walkLane(
  m: Market,
  cfg: Config,
  costRate: number,
  notional: number,
  minDistMult: number,
  risk: ReplayRisk,
  allow?: (i: number, base: number, side: Side) => boolean,
  checkpoint?: number,
  collectRejects = false,
): Generator<LaneBook, LaneBook> {
  const trades: ClosedTrade[] = [];
  const rejected: EntryRejects | undefined = collectRejects
    ? { invalid: 0, stopCost: 0, targetCost: 0, stopCap: 0 }
    : undefined;
  const cap = (n: number | undefined) =>
    n !== undefined && Number.isInteger(n) && n > 0 ? n : Infinity;
  const tightHold =
    !cfg.fixedBracket &&
    !cfg.stepBracket &&
    cfg.tpAtr <= (risk.tightTpAtr ?? 2.2)
      ? cap(risk.tightTpHoldBars)
      : Infinity;
  let pos: {
    base: number;
    side: Side;
    entry: number;
    stop: number;
    initialStop: number;
    tp: number;
    hold: number;
    bar: number;
    peak: number;
    baseDist: number;
  } | null = null;
  const last = m.t.length - 1;
  const pauseUntilBar = { long: 0, short: 0 };
  const sideResults: Record<Side, number[]> = { long: [], short: [] };
  const signalKey = [
    cfg.type,
    cfg.lookback,
    cfg.side,
    cfg.param,
    cfg.pack,
  ].join(":");
  let signals = m.signals.get(signalKey);
  if (!signals) {
    signals = new Array<Sig | null | undefined>(m.t.length);
    m.signals.set(signalKey, signals);
  }
  let nextSignal: Int32Array | undefined;
  if (m.focus !== undefined) {
    const cache = (m.nextSignals ??= new Map());
    nextSignal = cache.get(signalKey);
    if (!nextSignal) {
      // Scan the full symbol tape once per indicator. Every geometry can
      // then skip empty bars without skipping another symbol or the cutoff.
      nextSignal = new Int32Array(m.t.length);
      let nearest = last;
      for (let b = last - 1; b >= WARMUP; b--) {
        const signal = (signals[b] = signalAt(m, cfg, b));
        if (signal) nearest = b;
        nextSignal[b] = nearest;
      }
      nextSignal[last] = last;
      cache.set(signalKey, nextSignal);
    }
  }
  function updateTrail(current: NonNullable<typeof pos>, bar: number) {
    if (cfg.trail === "off") return;
    if (
      cfg.stepBracket &&
      Math.abs(current.peak - current.entry) <
        current.entry * (cfg.stepBracket.activate * PRICE_STEP + costRate)
    )
      return;
    let next: number;
    const sign = current.side === "long" ? 1 : -1;
    if (cfg.trail === "chandelier") {
      const distance = m.atr[current.base]?.[bar];
      if (!finite(distance) || !(distance > 0)) return;
      next = current.peak - sign * cfg.dynRatio * distance;
    } else if (cfg.trail === "breakeven") {
      if (sign * (current.peak - current.entry) < current.baseDist) return;
      next = current.entry * (1 + sign * costRate);
    } else {
      const gap = cfg.stepBracket
        ? current.entry * (cfg.stepBracket.gap * PRICE_STEP + costRate)
        : current.baseDist;
      next = trailStop(
        current.side,
        current.entry,
        current.peak,
        gap,
        cfg.trail,
        cfg.dynRatio,
      );
    }
    current.stop = tightenStop(current.side, current.stop, next);
  }
  const closeAt = (i: number, price: number, reason: string) => {
    if (!pos) return;
    const move =
      pos.side === "long"
        ? (price - pos.entry) / pos.entry
        : (pos.entry - price) / pos.entry;
    const net = notional * move - notional * costRate;
    trades.push({
      entryBar: pos.bar,
      exitBar: i,
      base: pos.base,
      side: pos.side,
      net,
      hour: Math.floor(m.t[i]! / 3_600_000),
      reason,
      stopRate: pos.baseDist / pos.entry,
      targetRate: Math.abs(pos.tp - pos.entry) / pos.entry,
    });
    sideResults[pos.side].push(net);
    if (sideResults[pos.side].length > 60) sideResults[pos.side].shift();
    const configuredPause = autoIndicationCooldownMinutes(
      net >= 0,
      sideResults[pos.side],
      risk.indicationWinPauseMin ?? 0,
      risk.indicationLossPauseMin ?? 0,
      risk.autoIndicationPause ?? false,
    );
    const barMs = Math.max(1, m.t[i]! - (m.t[i - 1] ?? m.t[i]! - 60_000));
    const cooldownBars =
      configuredPause > 0
        ? Math.max(1, Math.ceil((configuredPause * 60_000) / barMs))
        : 0;
    const lossPauseBars = net < 0 ? (risk.blockPauseBars ?? 0) : 0;
    pauseUntilBar[pos.side] = i + 1 + cooldownBars + lossPauseBars;
    pos = null;
  };
  for (let i = WARMUP; i <= last; i++) {
    if (i === checkpoint)
      yield summarizeLane(cfg, trades.slice(), rejected && { ...rejected });
    if (pos) {
      const open = m.open[pos.base]![i]!;
      const high = m.high[pos.base]![i]!;
      const low = m.low[pos.base]![i]!;
      const hit = barExit(pos.side, open, high, low, pos.stop, pos.tp);
      if (hit)
        closeAt(
          i,
          hit.price,
          hit.reason === "stop" && pos.stop !== pos.initialStop
            ? "trail"
            : hit.reason,
        );
      else {
        const peak =
          pos.side === "long"
            ? Math.max(pos.peak, high)
            : Math.min(pos.peak, low);
        pos.peak = peak;
        updateTrail(pos, i);
        const expired = i - pos.bar + 1 >= pos.hold;
        if (expired || i === last)
          closeAt(i, m.close[pos.base]![i]!, expired ? "time" : "mark");
      }
      // The next open is the first entry price available after an intrabar exit.
      continue;
    }
    if (i === last) continue;
    if (nextSignal) {
      const next = nextSignal[i]!;
      if (checkpoint !== undefined && i < checkpoint && next >= checkpoint) {
        i = checkpoint - 1;
        continue;
      }
      if (next >= last) break;
      i = next;
    }
    let sig = signals[i];
    if (sig === undefined) {
      sig = signalAt(m, cfg, i);
      signals[i] = sig;
    }
    if (!sig || i < pauseUntilBar[sig.side]) continue;
    if (allow && !allow(i, sig.base, sig.side)) continue;
    const atr = m.atr[sig.base]?.[i - 1];
    const entry = m.open[sig.base]?.[i];
    if (!finite(atr) || !finite(entry) || !(entry > 0) || !(atr > 0)) {
      if (rejected) rejected.invalid++;
      continue;
    }
    const minPx = entry * costRate * minDistMult;
    const scale = risk.distanceScale ?? 1;
    const fixed = cfg.fixedBracket ? cfg.fixedBracket * entry : undefined;
    const steps = cfg.stepBracket;
    let dist =
      (steps
        ? entry * (steps.stop * PRICE_STEP + costRate)
        : (fixed ?? cfg.stopAtr * atr)) * scale;
    let tpDist =
      (steps
        ? entry * (steps.target * PRICE_STEP + costRate)
        : (fixed ?? cfg.tpAtr * atr)) * scale;
    if (
      !steps &&
      (cfg.pack ||
        (risk.tightTpCostFloor &&
          !cfg.fixedBracket &&
          cfg.tpAtr <= (risk.tightTpAtr ?? 2.2))) &&
      dist > 0 &&
      (dist < minPx || tpDist < minPx)
    ) {
      const reward = tpDist / dist;
      dist = Math.max(dist, minPx);
      tpDist = Math.max(
        minPx * (Number.isFinite(reward) ? reward : 1.4),
        tpDist,
      );
    }
    if (
      tpDist < minPx ||
      dist < minPx ||
      dist > entry * (risk.maxStopRate ?? 0.05)
    ) {
      if (rejected) {
        if (dist < minPx) rejected.stopCost++;
        else if (tpDist < minPx) rejected.targetCost++;
        else rejected.stopCap++;
      }
      continue;
    }
    const stop = sig.side === "long" ? entry - dist : entry + dist;
    const tp = sig.side === "long" ? entry + tpDist : entry - tpDist;
    if (!(stop > 0) || !(tp > 0)) continue;
    const baseBars = m.high[sig.base]!;
    const baseLows = m.low[sig.base]!;
    const baseCloses = m.close[sig.base]!;
    const rangeStart = Math.max(0, i - 24);
    let rangeTotal = 0;
    let rangeCount = 0;
    for (let bar = rangeStart; bar < i; bar++) {
      const close = baseCloses[bar]!;
      if (close > 0) {
        rangeTotal += (baseBars[bar]! - baseLows[bar]!) / close;
        rangeCount++;
      }
    }
    const avgRange = rangeCount ? rangeTotal / rangeCount : 0;
    const barMs = Math.max(1, m.t[i + 1]! - m.t[i]!);
    const avgMinuteRange = rangePerMinute(avgRange, barMs / 60_000);
    const maxHoldMin = Math.max(risk.holdMin ?? 1, risk.maxHoldMin ?? 1440);
    const configuredHoldMin = risk.autoMaxHold
      ? autoMaxHoldMinutes(
          tpDist / entry,
          avgMinuteRange,
          costRate,
          risk.holdMin ?? 1,
          maxHoldMin,
        )
      : maxHoldMin;
    const settingsHoldBars = Math.max(
      1,
      Math.ceil((configuredHoldMin * 60_000) / barMs),
    );
    const hold = Math.min(
      cfg.hold,
      cap(risk.maxHoldBars),
      tightHold,
      settingsHoldBars,
    );
    pos = {
      base: sig.base,
      side: sig.side,
      entry,
      stop,
      initialStop: stop,
      tp,
      hold,
      bar: i,
      peak: sig.side === "long" ? m.high[sig.base]![i]! : m.low[sig.base]![i]!,
      baseDist: dist,
    };
    const hit = barExit(
      sig.side,
      entry,
      m.high[sig.base]![i]!,
      m.low[sig.base]![i]!,
      stop,
      tp,
    );
    if (hit) closeAt(i, hit.price, hit.reason);
    else if (hold === 1) closeAt(i, m.close[pos.base]![i]!, "time");
    else updateTrail(pos, i);
  }
  return summarizeLane(cfg, trades, rejected);
}

function summarizeLane(
  cfg: Config,
  trades: ClosedTrade[],
  entryRejects?: EntryRejects,
): LaneBook {
  const exitBars = trades.map((t) => t.exitBar);
  const prefixWin = [0];
  const prefixLoss = [0];
  for (const t of trades) {
    prefixWin.push(prefixWin[prefixWin.length - 1]! + (t.net > 0 ? t.net : 0));
    prefixLoss.push(
      prefixLoss[prefixLoss.length - 1]! + (t.net < 0 ? -t.net : 0),
    );
  }
  return {
    cfg,
    trades,
    exitBars,
    prefixWin,
    prefixLoss,
    posCounts: precomputePosCounts(trades.map((t) => t.net)),
    entryRejects,
  };
}

interface ExecProjection {
  key: string;
  realKey: string;
  window: StageWindow;
  side: Side;
  real: ClosedTrade[];
  exec: ClosedTrade[];
  allCore: readonly ClosedTrade[];
  allExec: readonly ClosedTrade[];
  execThin: number;
}

/** Seed continuation with closed core outcomes from this exact Exec child. */
export function closedExecContinuationSeed(
  rows: readonly ClosedTrade[],
  cutoff: number,
  maxSamples = 60,
) {
  return rows
    .filter(
      (row) => row.exitBar < cutoff && Number.isFinite(row.net),
    )
    .slice(-maxSamples)
    .map(({ exitBar, net }) => ({ exitBar, net }));
}

export function replayExecStage(
  lane: Pick<LaneBook, "trades" | "posCounts">,
  rule: EvidenceRule,
  quorum: number,
  from: number,
  directional: boolean,
  confirmN = 0,
  last = DISABLED_STAGE_LAST,
  grid = stageGrid([rule.short ?? rule.last], [rule.history], last),
  relation = "",
  permitted?: ReadonlySet<string>,
  auditWindows = false,
) {
  const blockHistory =
    directional && lane.trades.some((row) => row.side !== lane.trades[0]?.side)
      ? {
          long: lane.trades.filter((trade) => trade.side === "long"),
          short: lane.trades.filter((trade) => trade.side === "short"),
        }
      : null;
  const incoming = new Set<ClosedTrade>();
  const passed = new Set<ClosedTrade>();
  const owners = new Map<ClosedTrade, string>();
  const ownerPriorities = new Map<ClosedTrade, number>();
  const pending = new Set<ClosedTrade>();
  const rejected = new Set<ClosedTrade>();
  const endCandidates = new Set<ClosedTrade>();
  const endRejected = new Set<ClosedTrade>();
  const base = new Set<ClosedTrade>();
  const main = new Set<ClosedTrade>();
  const real = new Set<ClosedTrade>();
  const projections: ExecProjection[] = [];
  const evaluated = { base: 0, main: 0, real: 0, exec: 0 };
  const reached = { ...evaluated };
  const shortages = { ...evaluated };
  const passedByStage = { base, main, real, exec: passed };
  const ranking = permitted
    ? new Map([...permitted].map((key, rank) => [key, rank]))
    : null;
  const windows = new Map<
    string,
    {
      stage: Stage;
      window: StageWindow;
      evaluated: number;
      reached: number;
      thin: number;
      inputs: number;
      rows: Set<ClosedTrade>;
    }
  >();
  const inRange = (row: ClosedTrade) => row.entryBar >= from;
  // Sibling Exec windows read the same Real input. Keep only the most recent
  // parent's forward slice, since its windows are visited consecutively.
  let realInput: readonly ClosedTrade[] | undefined;
  let inputs: ClosedTrade[] = [];
  for (const rows of blockHistory
    ? Object.values(blockHistory)
    : [lane.trades]) {
    const stream = rows.at(-1)?.reason === "mark" ? rows.slice(0, -1) : rows;
    const counts = blockHistory
      ? precomputePosCounts(stream.map((row) => row.net))
      : lane.posCounts;
    if (!stream.length) continue;
    const progress = stageProgress(
      stream,
      JSON.stringify([relation, stream[0]!.side]),
      rule,
      grid,
      {
        allowAfterBase:
          quorum > 0 ? (i) => (counts[i] ?? 0) >= quorum : undefined,
        include: inRange,
        confirm: confirmN,
        inspectEnd: confirmN
          ? (key, row, outcome) => {
              if (permitted && !permitted.has(key)) return;
              endCandidates.add(row);
              if (outcome === "below-pf") endRejected.add(row);
            }
          : undefined,
        inspect: auditWindows
          ? (stage, window, rows, reachedCount, thin, inputCount) => {
              const key = `${stage}:${window.long}:${window.short}:${window.last}`;
              let audit = windows.get(key);
              if (!audit) {
                audit = {
                  stage,
                  window,
                  evaluated: 0,
                  reached: 0,
                  thin: 0,
                  inputs: 0,
                  rows: new Set(),
                };
                windows.set(key, audit);
              }
              audit.evaluated++;
              audit.reached += reachedCount;
              audit.thin += thin;
              audit.inputs += inputCount;
              for (const row of rows) if (inRange(row)) audit.rows.add(row);
            }
          : undefined,
        visit: (child) => {
          if (child.stage !== "exec") {
            for (const row of child.rows)
              if (inRange(row)) passedByStage[child.stage].add(row);
            return;
          }
          if (child.input !== realInput) {
            realInput = child.input;
            inputs = child.input.filter(inRange);
          }
          if (!inputs.length) return;
          const exec = child.rows.filter(inRange);
          projections.push({
            key: child.key,
            realKey: child.parentKey,
            window: child.window,
            side: stream[0]!.side,
            real: inputs,
            exec,
            allCore: child.coreRows
              .filter((row) => row.exitBar < from && Number.isFinite(row.net))
              .slice(-60),
            allExec: child.rows,
            execThin: child.pending.length,
          });
          if (permitted && !permitted.has(child.key)) return;
          for (const row of inputs) incoming.add(row);
          for (const row of exec) {
            passed.add(row);
            const prior = owners.get(row);
            const score = child.priorities.get(row) ?? 0;
            const priorScore = ownerPriorities.get(row) ?? -Infinity;
            if (
              ranking
                ? !prior ||
                  (ranking.get(child.key) ?? Infinity) <
                    (ranking.get(prior) ?? Infinity)
                : !prior ||
                  score > priorScore ||
                  (score === priorScore && child.key < prior)
            ) {
              owners.set(row, child.key);
              ownerPriorities.set(row, score);
            }
          }
          for (const row of child.pending) pending.add(row);
          for (const row of child.rejected) rejected.add(row);
        },
      },
    );
    for (const stage of ["base", "main", "real", "exec"] as const) {
      evaluated[stage] += progress.evaluated[stage];
      reached[stage] += progress.reached[stage];
      shortages[stage] += progress.insufficient[stage];
    }
  }
  const belowPf = [...rejected].filter((row) => !passed.has(row)).length;
  const insufficient = [...pending].filter(
    (row) => !passed.has(row) && !rejected.has(row),
  ).length;
  const chronological = (a: ClosedTrade, b: ClosedTrade) =>
    a.exitBar - b.exitBar || a.entryBar - b.entryBar;
  const stageCounts = { base: base.size, main: main.size, real: real.size };
  const endBelowPf = [...endRejected].filter((row) => !passed.has(row)).length;
  const end = confirmN
    ? {
        short: confirmN,
        candidates: endCandidates.size,
        belowPf: endBelowPf,
        insufficient: endCandidates.size - passed.size - endBelowPf,
      }
    : undefined;
  return {
    end,
    incoming: [...incoming].sort(chronological),
    passed: [...passed].sort(chronological),
    insufficient,
    belowPf,
    stageCounts,
    projections,
    owners,
    priorities: ownerPriorities,
    evaluated,
    reached,
    shortages,
    stageRows: passedByStage,
    windows: [...windows.values()],
  };
}

function blockProgress(
  projections: ExecProjection[],
  floor: number,
  volumeRatio: number,
  pfRatio: number,
  from: number,
  details: boolean,
  pauseBars = 0,
) {
  const counts = BLOCK_COUNTS.map((count) => ({
    count,
    qualified: 0,
    insufficient: 0,
    belowPf: 0,
    paused: 0,
    modeledClosed: 0,
  }));
  const idle = new Set<number>();
  const relations = new Map<
    string,
    { market: number; side: Side; rows: ReturnType<typeof evaluateBlockCounts> }
  >();
  for (const standard of projections) {
    const books = new Map<
      number,
      {
        parent: number[];
        own: Map<number, number[]>;
        pausedUntil: Map<number, number>;
      }
    >();
    for (const row of standard.allExec) {
      let book = books.get(row.base);
      if (!book) {
        book = { parent: [], own: new Map(), pausedUntil: new Map() };
        books.set(row.base, book);
      }
      const paused = new Set(
        BLOCK_COUNTS.filter(
          (n) => (book.pausedUntil.get(n) ?? -1) >= row.entryBar,
        ),
      );
      const relation = JSON.stringify([standard.key, row.base, row.side]);
      const results = evaluateBlockCounts(
        relation,
        book.parent,
        book.own,
        idle,
        paused,
        floor,
        volumeRatio,
        pfRatio,
      );
      if (details && row.entryBar >= from)
        relations.set(relation, {
          market: row.base,
          side: row.side,
          rows: results,
        });
      for (const result of results) {
        const summary = counts[result.count - 1]!;
        if (row.entryBar >= from) {
          if (result.state === "qualified") summary.qualified++;
          else if (result.state === "insufficient") summary.insufficient++;
          else if (result.state === "paused") summary.paused++;
          else summary.belowPf++;
        }
        // A qualifying Count opens only an independent replay shadow here. The
        // parent tape is serial, so this settlement is known at the next entry.
        if (result.state !== "qualified" || row.reason === "mark") continue;
        const outcomes = book.own.get(result.count) ?? [];
        outcomes.push(row.net);
        if (outcomes.length > BLOCK_WINDOW) outcomes.shift();
        book.own.set(result.count, outcomes);
        if (row.entryBar >= from) summary.modeledClosed++;
        if (row.net < 0 && pauseBars)
          book.pausedUntil.set(result.count, row.exitBar + pauseBars);
      }
      if (row.reason === "mark") continue;
      book.parent.push(row.net);
      if (book.parent.length > BLOCK_WINDOW) book.parent.shift();
    }
  }
  return { counts, relations: [...relations.values()] };
}

function countClosedBefore(exitBars: number[], bar: number): number {
  let lo = 0;
  let hi = exitBars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (exitBars[mid]! < bar) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function passesGate(
  lane: LaneBook,
  count: number,
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  posNeed: number,
): boolean {
  const lastStart = count - lastN;
  const shortStart = lastStart - shortN;
  const longStart = shortStart - longN;
  if (longStart < 0) return false;
  const longPf = pfBetween(
    lane.prefixWin,
    lane.prefixLoss,
    longStart,
    shortStart,
  );
  const shortPf = pfBetween(
    lane.prefixWin,
    lane.prefixLoss,
    shortStart,
    lastStart,
  );
  const lastPf = pfBetween(lane.prefixWin, lane.prefixLoss, lastStart, count);
  if (longPf === null || shortPf === null || lastPf === null) return false;
  if (
    !clearsNeutral(longPf, minPf) ||
    !clearsNeutral(shortPf, minPf) ||
    !clearsNeutral(lastPf, lastFloor(minPf))
  )
    return false;
  return (lane.posCounts[count] ?? 0) >= posNeed;
}

function gatedRows(
  lane: LaneBook,
  from: number,
  to: number,
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  posNeed: number,
  scale: number,
): ClosedTrade[] {
  const out: ClosedTrade[] = [];
  for (const t of lane.trades) {
    if (t.exitBar >= to) break;
    if (t.entryBar < from) continue;
    const count = countClosedBefore(lane.exitBars, t.entryBar);
    if (!passesGate(lane, count, longN, shortN, lastN, minPf, posNeed))
      continue;
    out.push(scale === 1 ? t : { ...t, net: t.net * scale });
  }
  return out;
}

interface GatePick {
  lane: number;
  longN: number;
  shortN: number;
  lastN: number;
  posNeed: number;
  minPf: number;
  score: number;
  loPf: number;
  recentPf: number;
  pooledValidationPf?: number;
  pooledValidationSamples?: number;
  validated?: boolean;
  evidenceRows?: ClosedTrade[];
  permittedSets?: ReadonlySet<string>;
  setOwners?: ReadonlyMap<ClosedTrade, string>;
  setPriorities?: ReadonlyMap<ClosedTrade, number>;

  fit: ClosedTrade[];
  val: ClosedTrade[];
}

type Rejections = Record<NonNullable<RawSlice["fail"]> | "shut", number>;

function sliceRows(lane: LaneBook, from: number, to: number): ClosedTrade[] {
  const out: ClosedTrade[] = [];
  for (const t of lane.trades) {
    if (t.exitBar >= to) break;
    if (t.entryBar >= from) out.push(t);
  }
  return out;
}

interface RawSlice {
  fit: ClosedTrade[];
  val: ClosedTrade[];
  fitPf: number;
  valPf: number;
  loPf: number;
  recentPf: number;
  recentTrades: number;
  hour: number;
  trades: number;
  fail: "thin" | "pnl" | "recent" | "hours" | "spike" | null;
  sliceNeed: number;
  recentMin: number;
  recentFloor: number;
  hourNeed: number;
  fromBar: number;
  fitEnd: number;
  preEnd: number;
  minPf: number;
}

const rawCache = new WeakMap<LaneBook, RawSlice>();

function rawOf(
  lane: LaneBook,
  fitEnd: number,
  preEnd: number,
  equity0: number,
  minPf0: number,
  opts?: {
    sliceNeed?: number;
    recentMin?: number;
    recentFloor?: number;
    hourNeed?: number;
    fromBar?: number;
  },
): RawSlice {
  const sliceNeed = opts?.sliceNeed ?? 8;
  const recentMin = opts?.recentMin ?? sliceNeed;
  const recentFloor = opts?.recentFloor ?? 1.35;
  const hourNeed = opts?.hourNeed ?? 3;
  const fromBar = opts?.fromBar ?? WARMUP;
  const hit = rawCache.get(lane);
  if (
    hit &&
    hit.sliceNeed === sliceNeed &&
    hit.recentMin === recentMin &&
    hit.recentFloor === recentFloor &&
    hit.hourNeed === hourNeed &&
    hit.fromBar === fromBar &&
    hit.fitEnd === fitEnd &&
    hit.preEnd === preEnd &&
    hit.minPf === minPf0
  ) {
    return hit;
  }
  const mid = fitEnd + Math.floor((preEnd - fitEnd) / 2);
  const fit = sliceRows(lane, fromBar, fitEnd);
  const val = sliceRows(lane, fitEnd, preEnd);
  const recent = sliceRows(lane, mid, preEnd);
  const fitS = statsOf(fit, equity0, true);
  const valS = statsOf(val, equity0, true);
  const recentS = statsOf(recent, equity0, true);
  const recentEdge = Math.max(minPf0, recentFloor);
  const valEdge = Math.max(lastFloor(minPf0), 1.1);
  let fail: RawSlice["fail"] = null;
  const loPf = Math.min(fitS.pf, valS.pf);
  if (
    fitS.trades < sliceNeed ||
    valS.trades < sliceNeed ||
    recentS.trades < recentMin
  )
    fail = "thin";
  else if (recentS.net <= 0 || !clearsNeutral(recentS.pf, recentEdge))
    fail = "recent";
  else if (valS.net <= 0 || !clearsNeutral(valS.pf, valEdge)) fail = "pnl";
  else if (!clearsNeutral(fitS.pf, NEUTRAL_PF + 0.02)) fail = "pnl";
  else if (
    Number.isFinite(fitS.pf) &&
    fitS.pf >= 2.5 &&
    fitS.pf > recentS.pf * 2.2
  )
    fail = "spike";
  else if (valS.hours < hourNeed || valS.winHours / valS.hours < 0.5)
    fail = "hours";
  const row: RawSlice = {
    fit,
    val,
    fitPf: fitS.pf,
    valPf: valS.pf,
    loPf,
    recentPf: recentS.pf,
    recentTrades: recentS.trades,
    hour: valS.winHours / Math.max(1, valS.hours),
    trades: valS.trades,
    fail,
    sliceNeed,
    recentMin,
    recentFloor,
    hourNeed,
    fromBar,
    fitEnd,
    preEnd,
    minPf: minPf0,
  };
  rawCache.set(lane, row);
  return row;
}

function gateAlive(
  lane: LaneBook,
  count: number,
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  posNeed: number,
): boolean {
  const back = Math.min(2, Math.max(0, lastN - 1));
  for (let k = 0; k <= back; k++) {
    if (count - k < longN + shortN + lastN) break;
    if (passesGate(lane, count - k, longN, shortN, lastN, minPf, posNeed))
      return true;
  }
  return false;
}

function bestGate(
  lane: LaneBook,
  idx: number,
  fitEnd: number,
  preEnd: number,
  equity0: number,
  minPf0: number,
  ratio: number,
  longN: number,
  shortN: number,
  lastN: number,
  posNeed: number,
  opts?: {
    sliceNeed?: number;
    recentMin?: number;
    recentFloor?: number;
    hourNeed?: number;
    fromBar?: number;
  },
  closedAtBoundary = countClosedBefore(lane.exitBars, preEnd),
): GatePick | null {
  const raw = rawOf(lane, fitEnd, preEnd, equity0, minPf0, opts);
  if (raw.fail) return null;
  let best: GatePick | null = null;
  const mins = MIN_PF_LIFT.map((lift) => Math.min(2.5, minPf0 + lift));
  for (const minPf of mins) {
    if (
      !gateAlive(lane, closedAtBoundary, longN, shortN, lastN, minPf, posNeed)
    )
      continue;
    const gatedVal = gatedRows(
      lane,
      fitEnd,
      preEnd,
      longN,
      shortN,
      lastN,
      minPf,
      posNeed,
      1,
    );
    const gatedS = statsOf(gatedVal, equity0);
    const held = Math.min(raw.valPf, raw.recentPf, gatedS.pf);
    const bar = Math.max(minPf0, 1.25);
    const gatedMin = Math.max(2, Math.min(4, opts?.recentMin ?? 4));
    if (
      gatedS.trades < gatedMin ||
      gatedS.net <= 0 ||
      !clearsNeutral(held, bar)
    )
      continue;
    const scored = Math.min(held, 1.8);
    let score = pfOrderScore(scored, gatedS.trades, ratio) + raw.hour * 0.2;
    if (held > 2.2) score -= 1.2;
    if (lane.cfg.trail !== "off") score += 0.08;
    if (!best || score > best.score) {
      best = {
        lane: idx,
        longN,
        shortN,
        lastN,
        posNeed,
        minPf,
        score,
        loPf: held,
        recentPf: raw.recentPf,
        fit: raw.fit,
        val: gatedVal,
      };
    }
  }
  return best;
}

function stageMarks(
  lane: LaneBook,
  from: number,
  to: number,
  times: number[],
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  posNeed: number,
  step: number,
): SimStage[] {
  const stages: SimStage[] = [];
  const nets = lane.trades.map((t) => t.net);
  for (let i = from; i < to; i += step) {
    const count = countClosedBefore(lane.exitBars, i);
    const open = passesGate(lane, count, longN, shortN, lastN, minPf, posNeed);
    const sign = (start: number, end: number, name: string) => {
      if (start < 0) return `${name}?`;
      let s = 0;
      for (let k = start; k < end; k++) s += nets[k] ?? 0;
      return `${name}${s > 0 ? "+" : "-"}`;
    };
    const lastStart = count - lastN;
    const shortStart = lastStart - shortN;
    const longStart = shortStart - longN;
    const longPf =
      longStart >= 0
        ? pfBetween(lane.prefixWin, lane.prefixLoss, longStart, shortStart)
        : null;
    const pos = lane.posCounts[count] ?? 0;
    stages.push({
      ts: times[i] ?? 0,
      lane: open ? lane.cfg.id : "FLAT",
      pf: longPf === null ? null : roundPf(longPf),
      pos: `${sign(longStart, shortStart, "L")} ${sign(shortStart, lastStart, "S")} ${sign(lastStart, count, "N")} ${pos}/4`,
    });
  }
  return stages;
}

function uniqNums(values: number[]): number[] {
  return [...new Set(values.map((n) => Math.round(n)))].sort((a, b) => a - b);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function roundPf(n: number): number {
  if (Number.isNaN(n)) return Number.NaN;
  if (!Number.isFinite(n)) return n > 0 ? 99 : -99;
  return Math.round(n * 100) / 100;
}

function fmtPf(pf: number): string {
  if (!Number.isFinite(pf)) return "—";
  if (pf >= 99) return "99+";
  return pf.toFixed(2);
}

function statsOf(
  trades: { net: number; hour: number }[],
  equity0: number,
  exact = false,
): SimStats {
  let wins = 0;
  let losses = 0;
  let net = 0;
  let grossWin = 0;
  let grossLoss = 0;
  const byHour = new Map<number, number>();
  let eq = equity0;
  let peak = equity0;
  let maxDd = 0;
  for (const t of trades) {
    net += t.net;
    if (t.net > 0) {
      wins += 1;
      grossWin += t.net;
    } else if (t.net < 0) {
      losses += 1;
      grossLoss -= t.net;
    }
    byHour.set(t.hour, (byHour.get(t.hour) ?? 0) + t.net);
    eq += t.net;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak - eq);
  }
  let winHours = 0;
  for (const v of byHour.values()) if (v > 0) winHours += 1;
  const pf =
    grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : NaN;
  return {
    trades: trades.length,
    wins,
    losses,
    pf: exact || Number.isNaN(pf) ? pf : roundPf(pf),
    net: exact ? net : round2(net),
    winHours,
    hours: byHour.size,
    maxDd: exact ? maxDd : round2(maxDd),
  };
}

function auditRows(
  windows: ReturnType<typeof replayExecStage>["windows"],
  equity0: number,
) {
  return windows.map(({ rows, ...window }) => {
    const closes = [...rows].sort(
      (a, b) => a.exitBar - b.exitBar || a.entryBar - b.entryBar,
    );
    const stats = statsOf(closes, equity0, true);
    let gains = 0;
    let losses = 0;
    for (const row of closes) {
      gains += Math.max(0, row.net);
      losses += Math.max(0, -row.net);
    }
    return { ...window, stats, gains, losses };
  });
}

function stageStats(
  rows: ReturnType<typeof replayExecStage>["stageRows"],
  equity0: number,
) {
  const closeOrder = (a: ClosedTrade, b: ClosedTrade) =>
    a.exitBar - b.exitBar || a.entryBar - b.entryBar;
  return {
    base: statsOf([...rows.base].sort(closeOrder), equity0),
    main: statsOf([...rows.main].sort(closeOrder), equity0),
    real: statsOf([...rows.real].sort(closeOrder), equity0),
    exec: statsOf([...rows.exec].sort(closeOrder), equity0),
  };
}

function hourRows(trades: { net: number; hour: number }[]): SimHour[] {
  const map = new Map<number, { net: number; trades: number }>();
  for (const t of trades) {
    const row = map.get(t.hour) ?? { net: 0, trades: 0 };
    row.net += t.net;
    row.trades += 1;
    map.set(t.hour, row);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, v]) => ({ hour, net: round2(v.net), trades: v.trades }));
}

function equityCurve(
  trades: DeskTrade[],
  times: number[],
  fromTs: number,
  toTs: number,
  equity0: number,
): { t: number; e: number }[] {
  const pts: { t: number; e: number }[] = [{ t: fromTs, e: equity0 }];
  let eq = equity0;
  for (const t of trades) {
    eq += t.net;
    pts.push({ t: t.exitTs ?? times[t.exitBar] ?? toTs, e: round2(eq) });
  }
  if (pts[pts.length - 1]!.t < toTs) pts.push({ t: toTs, e: round2(eq) });
  return pts;
}

function money(n: number): string {
  const abs = Math.abs(n).toFixed(2);
  return n > 0 ? `+$${abs}` : n < 0 ? `-$${abs}` : `$${abs}`;
}

function daysBetween(a: number, b: number): string {
  return ((b - a) / 86_400_000).toFixed(1);
}

function alignSeries(
  bases: string[],
  series: Candle[][],
): { bases: string[]; series: Candle[][] } | null {
  if (bases.length !== series.length || bases.length < 2) return null;
  const maps = series.map((rows) => new Map(rows.map((bar) => [bar.t, bar])));
  let times = [...maps[0]!.keys()];
  for (const map of maps.slice(1)) times = times.filter((t) => map.has(t));
  times.sort((a, b) => a - b);
  if (times.length < 80) return null;
  return { bases, series: maps.map((map) => times.map((t) => map.get(t)!)) };
}

export interface MtfInput extends ReplayRisk {
  /** Align all frames to this forward boundary when combining books. */
  forwardFromTs?: number;
  forwardToTs?: number;
  bases: string[];
  series: Candle[][];
  intervalMin: number;
  forwardDays?: number;
  /** Bars of the source interval in one day. Production omits this. */
  dayBars?: number;
  taker?: number;
  maker?: number;
  slipOfFees?: number;
  minPf?: number;
  pfOrderRatio?: number;
  equity?: number;
  notional?: number;
  minDistMult?: number;
  longN?: number;
  shortN?: number;
  lastN?: number;
  posNeed?: number;
  /** 15m and 30m tapes. Pre-history on those frames is three times the 1-minute range and ends at the same forward clock. */
  longFrames?: { intervalMin: number; bases: string[]; series: Candle[][] }[];
}

export interface MtfPack {
  frames: number[];
  selectedFrames: number;
  preToTs: number;
  fwdFromTs: number;
  trades: {
    entryTs: number;
    exitTs: number;
    base: number;
    side: Side;
    net: number;
    hour: number;
    reason: string;
    lane: string;
    stopRate: number;
    targetRate: number;
    preToTs: number;
  }[];
  pf: number;
  net: number;
  n: number;
  label: string;
  type: string;
  note: string;
  /** Scored pre-history span per frame. 15 and 30 are three times the 1-minute span. */
  preMs: { frame: number; ms: number }[];
}

function lastClosed(times: number[], spanMs: number, entryTs: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! + spanMs <= entryTs) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Higher-timeframe trend. SAR direction and the EMA have to agree. Uses that bar's close only. */
function trendDir(m: Market, b: number, i: number): number {
  const ef = m.emaF[b]?.[i];
  const es = m.emaS[b]?.[i];
  const dir = m.sarDir[2]?.[b]?.[i];
  if (!finite(ef) || !finite(es)) return 0;
  if (dir === 1 && ef > es) return 1;
  if (dir === -1 && ef < es) return -1;
  return 0;
}

function projectBases(
  want: string[],
  tape: { bases: string[]; series: Candle[][] } | undefined,
): Candle[][] | null {
  if (!tape || tape.bases.length !== tape.series.length || !tape.series.length)
    return null;
  const ix = new Map(tape.bases.map((base, i) => [base, i]));
  const out: Candle[][] = [];
  for (const base of want) {
    const i = ix.get(base);
    const rows = i === undefined ? undefined : tape.series[i];
    if (!rows || rows.length < 80) return null;
    out.push(rows);
  }
  return out;
}

/**
 * Few-day walk-forward of the CTS indication pack on 1, 5, 15 and 30 minute bars.
 * The lane is chosen on pre-history only. Forward prices are not a vote.
 * 15m and 30m score a pre-history three times the 1-minute range, ending at the same clock.
 * 1m must agree with closed 5m and 15m, 5m with 15m, 15m with 30m. 30m stands alone.
 */
function* scanMtfPack(input: MtfInput): Generator<void, MtfPack> {
  const intervalMin = input.intervalMin;
  const frames = MTF_MINUTES.filter(
    (frame) => frame >= intervalMin && frame % intervalMin === 0,
  );
  const taker = input.taker ?? 0.00055;
  const maker = input.maker ?? taker;
  const costRate = positionCostRate(taker, maker, input.slipOfFees ?? 0.2);
  const notional = input.notional ?? 6000;
  const equity0 = input.equity ?? 10_000;
  const minPf0 = input.minPf ?? 1.15;
  const ratio = input.pfOrderRatio ?? 4;
  const minDistMult = input.minDistMult ?? 1.5;
  const forwardDays = input.forwardDays ?? 2;
  const lines: string[] = [];
  const preMs: { frame: number; ms: number }[] = [];
  const chosen: {
    trades: MtfPack["trades"];
    label: string;
    type: string;
    preToTs: number;
    fwdFromTs: number;
    score: number;
  }[] = [];

  {
    const longByMin = new Map(
      (input.longFrames ?? []).map((row) => [row.intervalMin, row]),
    );
    const built: {
      frame: number;
      m: Market;
      dirs: Int8Array[];
      slow: boolean;
    }[] = [];
    for (const frame of frames) {
      const slow =
        frame >= 15 ? projectBases(input.bases, longByMin.get(frame)) : null;
      const source =
        slow ??
        input.series.map((rows) => resampleCandles(rows, intervalMin, frame));
      const series =
        input.forwardToTs === undefined
          ? source
          : source.map((rows) =>
              rows.filter(
                (bar) => bar.t + frame * 60_000 <= input.forwardToTs!,
              ),
            );
      const aligned = alignSeries(input.bases, series);
      if (!aligned || aligned.bases.join("|") !== input.bases.join("|")) {
        lines.push(`${frame}m skipped, tape too short`);
        continue;
      }
      const m = buildMarket(aligned.bases, aligned.series);
      const dirs = aligned.bases.map((_, b) => {
        const row = new Int8Array(m.t.length);
        for (let i = 2; i < m.t.length; i++) row[i] = trendDir(m, b, i);
        return row;
      });
      built.push({ frame, m, dirs, slow: Boolean(slow) });
      yield;
    }
    const byFrame = new Map(built.map((row) => [row.frame, row]));
    const need = (frame: number): number[] =>
      frame === 1 ? [5, 15] : frame === 5 ? [15] : frame === 15 ? [30] : [];

    let shortPreMs = 0;
    let shortFwdFrom = 0;
    for (const book of built) {
      const frame = book.frame;
      const m = book.m;
      const nBars = m.t.length;
      if (!(m.t[0]! > 0)) {
        lines.push(`${frame}m skipped, tape too short`);
        continue;
      }
      if (frame >= 15 && !book.slow) {
        lines.push(
          `${frame}m skipped, needs a pre-history three times the 1-minute range`,
        );
        continue;
      }
      let fromBar = WARMUP;
      let preEnd = 0;
      let fitEnd = 0;
      if (frame >= 15) {
        if (!(shortPreMs > 0) || !(shortFwdFrom > 0)) {
          lines.push(
            `${frame}m skipped, 1-minute pre-history is missing so 3× is undefined`,
          );
          continue;
        }
        while (preEnd < nBars && (m.t[preEnd] ?? 0) < shortFwdFrom) preEnd += 1;
        const preStartTs = shortFwdFrom - shortPreMs * 3;
        while (fromBar < preEnd && (m.t[fromBar] ?? 0) < preStartTs)
          fromBar += 1;
        if (fromBar < WARMUP) fromBar = WARMUP;
        const got = (m.t[preEnd - 1] ?? 0) - (m.t[fromBar] ?? 0);
        const valBars = Math.max(8, Math.round((preEnd - fromBar) * 0.38));
        fitEnd = preEnd - valBars;
        if (
          preEnd < WARMUP + 24 ||
          nBars - preEnd < 4 ||
          fitEnd <= fromBar + 4 ||
          got < shortPreMs * 3 * 0.9
        ) {
          lines.push(
            `${frame}m skipped, pre-history ${(got / 86_400_000).toFixed(1)}d is under 3× the 1-minute range`,
          );
          continue;
        }
      } else {
        const dayBars = Math.max(
          8,
          Math.round(
            ((input.dayBars ?? (24 * 60) / intervalMin) * intervalMin) / frame,
          ),
        );
        const histDays = (nBars * frame) / 1440;
        const fwdDays = Math.min(forwardDays, Math.max(0.5, histDays * 0.3));
        const forwardBars = Math.max(
          8,
          Math.min(nBars - WARMUP - 16, Math.round(dayBars * fwdDays)),
        );
        preEnd =
          input.forwardFromTs === undefined
            ? nBars - forwardBars
            : m.t.findIndex((ts) => ts >= input.forwardFromTs!);
        const valBars = Math.max(8, Math.round((nBars - preEnd) * 0.55));
        fitEnd = Math.min(
          preEnd - valBars,
          WARMUP + Math.floor((preEnd - WARMUP) * 0.55),
        );
        if (!(forwardBars > 0) || fitEnd <= WARMUP + 4 || preEnd - fitEnd < 8) {
          lines.push(`${frame}m skipped, not enough pre-history`);
          continue;
        }
        if (!(shortPreMs > 0)) {
          shortPreMs = (m.t[preEnd - 1] ?? 0) - (m.t[fromBar] ?? 0);
          shortFwdFrom = m.t[preEnd] ?? 0;
        }
      }
      const span = (m.t[preEnd - 1] ?? 0) - (m.t[fromBar] ?? 0);
      preMs.push({ frame, ms: span });
      const higher = need(frame);
      const allow = (i: number, base: number, side: Side): boolean => {
        const want = side === "long" ? 1 : -1;
        const entryTs = m.t[i] ?? 0;
        for (const h of higher) {
          const up = byFrame.get(h);
          if (!up) return false;
          const idx = lastClosed(up.m.t, h * 60_000, entryTs);
          if (idx < 0) return false;
          if ((up.dirs[base]?.[idx] ?? 0) !== want) return false;
        }
        return true;
      };
      const lanes: LaneBook[] = [];
      for (const cfg of configs(1, 0.4, true)) {
        lanes.push(
          simulateLane(
            m,
            cfg,
            costRate,
            notional,
            minDistMult,
            input,
            higher.length ? allow : undefined,
          ),
        );
        yield;
      }
      m.signals.clear();
      const sliceNeed = frame >= 15 ? 4 : 6;
      const gateOpts = {
        sliceNeed,
        recentMin: frame >= 15 ? 3 : Math.max(3, sliceNeed - 2),
        recentFloor: frame >= 15 ? 1.25 : 1.3,
        hourNeed: 3,
        fromBar,
      };
      const windows: [number, number, number, number][] =
        frame >= 15
          ? [
              [10, 4, 2, 2],
              [8, 4, 2, 2],
              [6, 3, 1, 1],
            ]
          : [
              [10, 4, 2, 2],
              [8, 4, 2, 2],
              [16, 8, 3, 2],
            ];
      let frameBest: GatePick | null = null;
      lanes.forEach((lane, idx) => {
        for (const [ln, sn, nn, pn] of windows) {
          for (const quorum of input.posNeeds ?? [pn]) {
            const pick = bestGate(
              lane,
              idx,
              fitEnd,
              preEnd,
              equity0,
              minPf0,
              ratio,
              ln,
              sn,
              nn,
              quorum,
              gateOpts,
            );
            if (pick && (!frameBest || pick.score > frameBest.score))
              frameBest = pick;
          }
        }
      });
      if (!frameBest) {
        const mult = shortPreMs > 0 ? span / shortPreMs : 1;
        lines.push(
          `${frame}m no lane cleared ${minPf0.toFixed(2)} on ${(span / 86_400_000).toFixed(1)}d pre-history${frame >= 15 ? ` (${mult.toFixed(1)}× 1m)` : ""}`,
        );
        continue;
      }
      const picked: GatePick = frameBest;
      const lane = lanes[picked.lane]!;
      const rows = gatedRows(
        lane,
        preEnd,
        nBars,
        picked.longN,
        picked.shortN,
        picked.lastN,
        picked.minPf,
        picked.posNeed,
        1,
      );
      const stats = statsOf(rows, equity0);
      const preToTs = m.t[preEnd - 1] ?? 0;
      const mult = shortPreMs > 0 ? span / shortPreMs : 1;
      lines.push(
        `${frame}m ${lane.cfg.id} pre ${picked.loPf.toFixed(2)} over ${(span / 86_400_000).toFixed(1)}d${frame >= 15 ? ` (${mult.toFixed(1)}× 1m)` : ""} · forward PF ${fmtPf(stats.pf)} on ${stats.trades} trades, net ${money(stats.net)}`,
      );
      chosen.push({
        score: picked.score,
        trades: rows.map((t) => ({
          entryTs: m.t[t.entryBar] ?? m.t[preEnd]!,
          exitTs: m.t[t.exitBar] ?? m.t[nBars - 1]!,
          base: t.base,
          side: t.side,
          net: t.net,
          hour: t.hour,
          reason: t.reason,
          lane: `${frame}m ${lane.cfg.id}`,
          stopRate: t.stopRate,
          targetRate: t.targetRate,
          preToTs,
        })),
        label: `${frame}m ${lane.cfg.id}`,
        type: lane.cfg.type,
        preToTs,
        fwdFromTs: m.t[preEnd] ?? 0,
      });
    }
  }

  const trades = chosen
    .flatMap((row) => row.trades)
    .sort((a, b) => a.exitTs - b.exitTs || a.entryTs - b.entryTs);
  const stats = statsOf(trades, equity0);
  chosen.sort((a, b) => b.score - a.score);
  const lead = chosen[0];
  if (!lead) {
    return {
      frames,
      selectedFrames: 0,
      preToTs: 0,
      fwdFromTs: 0,
      trades: [],
      pf: Number.NaN,
      net: 0,
      n: 0,
      label: "FLAT",
      type: "rsi",
      preMs,
      note: `MTF pack 1/5/15/30 stayed flat. 15m and 30m need three times the 1-minute pre-history. ${lines.join(" · ") || "No frame had enough closes."}`,
    };
  }
  return {
    frames,
    selectedFrames: chosen.length,
    preToTs: Math.max(...chosen.map((row) => row.preToTs)),
    fwdFromTs: Math.min(...chosen.map((row) => row.fwdFromTs)),
    trades,
    pf: stats.pf,
    net: stats.net,
    n: trades.length,
    label: chosen.map((row) => row.label).join(" + "),
    type: lead.type,
    preMs,
    note: `MTF pack kept every frame that cleared pre-history. 15m and 30m use three times the 1-minute pre-history and stop at the same forward clock. Higher frames have to agree before a faster bar can enter. Selection did not look at the forward window. Axis still sizes the lead sleeve. ${lines.join(" · ")}`,
  };
}

function finishScan<T>(scan: Generator<void, T>): T {
  for (;;) {
    const next = scan.next();
    if (next.done) return next.value;
  }
}

export function runMtfPack(input: MtfInput): MtfPack {
  return finishScan(scanMtfPack(input));
}

function indexAt(times: number[], ts: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < ts) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(times.length - 1, Math.max(0, lo));
}

interface SymbolPass {
  market: Market;
  proposals: DeskTrade[];
  baseline: ClosedTrade[];
  execIncoming: ClosedTrade[];
  execPassed: ClosedTrade[];
  continuationSeeds: Map<string, { exitBar: number; net: number }[]>;
  continuationFloors: Map<string, { minPf: number; recentMinPf: number }>;
}

export function allocateReplay(
  trades: DeskTrade[],
  markets: number,
  notional: number,
  cap: number,
  ranked = false,
  continuation?: ReplayContinuationOptions,
): ReplayAllocationResult {
  const priorityOrder = (a?: number, b?: number) => {
    const left =
      a === undefined || Number.isNaN(a) ? Number.NEGATIVE_INFINITY : a;
    const right =
      b === undefined || Number.isNaN(b) ? Number.NEGATIVE_INFINITY : b;
    return left === right ? 0 : left > right ? -1 : 1;
  };
  const turn = (trade: DeskTrade) =>
    (trade.base + markets - (trade.entryBar % markets)) % markets;
  const candidates = [...trades].sort(
    (a, b) =>
      a.entryBar - b.entryBar ||
      turn(a) - turn(b) ||
      a.lane.localeCompare(b.lane),
  );
  const observations = [...candidates].sort(
    (a, b) =>
      a.exitBar - b.exitBar ||
      a.entryBar - b.entryBar ||
      a.lane.localeCompare(b.lane),
  );
  const historyLimit = continuation?.maxSamples ?? 60;
  const minimumSamples = continuation?.minSamples ?? 12;
  const observed = new Map<string, { exitBar: number; net: number }[]>();
  for (const [key, rows] of continuation?.seeds ?? []) {
    observed.set(
      key,
      rows.filter((row) => Number.isFinite(row.net)).slice(-historyLimit),
    );
  }
  const allocated = new Map<string, { exitBar: number; net: number }[]>();
  const continuationStats = continuation
    ? {
        minSamples: minimumSamples,
        maxSamples: historyLimit,
        candidates: 0,
        mature: 0,
        unseasoned: 0,
        blocked: 0,
        requalified: 0,
        actualRanked: 0,
      }
    : undefined;
  const pfCheck = (
    rows: readonly { net: number }[],
    floor: number,
    recentFloor0 = continuation?.recentMinPf ?? floor,
  ) => {
    if (rows.length < minimumSamples)
      return {
        mature: false,
        passed: false,
        pf: null as number | null,
        recentPf: null as number | null,
      };
    const sample = rows.slice(-historyLimit);
    const recent = sample.slice(-minimumSamples);
    const pf = profitFactorOf(sample.map((row) => row.net));
    const recentPf = profitFactorOf(recent.map((row) => row.net));
    const fullFloor = effectiveMinPf(
      floor,
      sample.length,
      continuation?.autoPf ?? false,
      continuation?.autoMargin,
    );
    const recentFloor = effectiveMinPf(
      recentFloor0,
      minimumSamples,
      continuation?.autoPf ?? false,
      continuation?.autoMargin,
    );
    return {
      mature: true,
      passed:
        clearsNeutral(pf, fullFloor) && clearsNeutral(recentPf, recentFloor),
      pf,
      recentPf,
    };
  };
  const pathKey = (trade: DeskTrade) =>
    replayContinuationKey(trade.lane, trade.side);
  const historyPf = (rows: readonly { net: number }[]) =>
    rows.length
      ? profitFactorOf(rows.slice(-historyLimit).map((row) => row.net))
      : null;
  const dynamicRank = (trade: DeskTrade) => {
    if (!continuation)
      return {
        tier: 0,
        pf: trade.pooledValidationPf ?? Number.NEGATIVE_INFINITY,
        samples: trade.pooledValidationSamples ?? 0,
      };
    const key = pathKey(trade);
    const actual = allocated.get(key) ?? [];
    if (actual.length >= minimumSamples) {
      return {
        tier: 3,
        pf: historyPf(actual) ?? Number.NEGATIVE_INFINITY,
        samples: actual.length,
      };
    }
    const shadow = observed.get(key) ?? [];
    if (shadow.length >= minimumSamples) {
      return {
        tier: 2,
        pf: historyPf(shadow) ?? Number.NEGATIVE_INFINITY,
        samples: shadow.length,
      };
    }
    return {
      tier: 1,
      pf: trade.pooledValidationPf ?? Number.NEGATIVE_INFINITY,
      samples: trade.pooledValidationSamples ?? 0,
    };
  };
  const open = new Map<number, DeskTrade>();
  const seen = new Map<number, Set<string>>();
  const allocation = { duplicate: 0, occupied: 0, concurrent: 0, notional: 0 };
  const selected: DeskTrade[] = [];
  let observedCursor = 0;
  for (let from = 0; from < candidates.length;) {
    const entryBar = candidates[from]!.entryBar;
    let to = from + 1;
    while (to < candidates.length && candidates[to]!.entryBar === entryBar)
      to++;
    const group = candidates.slice(from, to);
    seen.clear();
    for (const [market, position] of open) {
      if (position.exitBar < entryBar) {
        const key = pathKey(position);
        const rows = allocated.get(key) ?? [];
        rows.push({ exitBar: position.exitBar, net: position.net });
        allocated.set(key, rows.slice(-historyLimit));
        open.delete(market);
      }
    }
    while (
      observedCursor < observations.length &&
      observations[observedCursor]!.exitBar < entryBar
    ) {
      const row = observations[observedCursor++]!;
      const key = pathKey(row);
      const rows = observed.get(key) ?? [];
      rows.push({ exitBar: row.exitBar, net: row.net });
      observed.set(key, rows.slice(-historyLimit));
    }
    let reserved = 0;
    for (const position of open.values()) reserved += position.notional;
    if (ranked) {
      group.sort((a, b) => {
        const left = dynamicRank(a);
        const right = dynamicRank(b);
        return (
          priorityOrder(a.pooledValidationPf, b.pooledValidationPf) ||
          priorityOrder(
            a.pooledValidationSamples,
            b.pooledValidationSamples,
          ) ||
          right.tier - left.tier ||
          priorityOrder(left.pf, right.pf) ||
          right.samples - left.samples ||
          priorityOrder(a.axisPriority, b.axisPriority) ||
          turn(a) - turn(b) ||
          a.lane.localeCompare(b.lane)
        );
      });
    } else {
      group.sort((a, b) => turn(a) - turn(b) || a.lane.localeCompare(b.lane));
    }
    for (const trade of group) {
      if (continuation) {
        continuationStats!.candidates++;
        const key = pathKey(trade);
        const shadow = observed.get(key) ?? [];
        const actual = allocated.get(key) ?? [];
        const floors = continuation.floors?.get(key);
        const floor = floors?.minPf ?? continuation.minPf;
        const recentFloor =
          floors?.recentMinPf ?? continuation.recentMinPf ?? floor;
        const shadowGate = pfCheck(shadow, floor, recentFloor);
        const actualGate = pfCheck(actual, floor, recentFloor);
        if (shadowGate.mature || actualGate.mature) continuationStats!.mature++;
        const latestActualExit =
          actual.at(-1)?.exitBar ?? Number.NEGATIVE_INFINITY;
        const freshShadow = shadow.filter(
          (row) => row.exitBar > latestActualExit,
        );
        const recoveryGate = pfCheck(freshShadow, floor, recentFloor);
        if (
          actualGate.mature &&
          !actualGate.passed &&
          recoveryGate.passed &&
          recoveryGate.mature
        )
          continuationStats!.requalified++;
        const passes = actualGate.mature
          ? actualGate.passed || (recoveryGate.mature && recoveryGate.passed)
          : shadowGate.mature && shadowGate.passed;
        if (!shadowGate.mature && !actualGate.mature)
          continuationStats!.unseasoned++;
        if (!passes) {
          continuationStats!.blocked++;
          continue;
        }
        if (actual.length >= minimumSamples) continuationStats!.actualRanked++;
      }
      if (trade.config) {
        let market = seen.get(trade.base);
        if (!market) seen.set(trade.base, (market = new Set()));
        const key = `${trade.config}:${trade.side}:${trade.notional}`;
        if (market.has(key)) {
          allocation.duplicate++;
          continue;
        }
        market.add(key);
      }
      if (open.has(trade.base)) allocation.occupied++;
      else if (open.size >= cap) allocation.concurrent++;
      else if (reserved + trade.notional > notional + 1e-8)
        allocation.notional++;
      else {
        open.set(trade.base, trade);
        reserved += trade.notional;
        selected.push(trade);
      }
    }
    from = to;
  }
  trades.length = 0;
  for (const trade of selected) trades.push(trade);
  const result = {
    allocation,
    overlap:
      allocation.duplicate +
      allocation.occupied +
      allocation.concurrent +
      allocation.notional,
  };
  return continuationStats
    ? { ...result, continuation: continuationStats }
    : result;
}

function summarizeEnd(
  short: number,
  rows: ExecReplay["end"][],
): ExecReplay["end"] {
  if (!short) return undefined;
  const total = { short, candidates: 0, insufficient: 0, belowPf: 0 };
  for (const row of rows) {
    total.candidates += row?.candidates ?? 0;
    total.insufficient += row?.insufficient ?? 0;
    total.belowPf += row?.belowPf ?? 0;
  }
  return total;
}

function checkSimTape(input: SimInput) {
  const intervalMin = input.intervalMin;
  if (intervalMin === 60) throw new Error("60-minute execution is disabled.");
  const reference = input.series[0];
  const span = intervalMin * 60_000;
  if (
    !(intervalMin > 0) ||
    !reference?.length ||
    input.bases.length !== input.series.length ||
    new Set(input.bases).size !== input.bases.length ||
    input.series.some(
      (rows) =>
        rows.length !== reference.length ||
        rows.some((bar, i) => bar.t !== reference[0]!.t + i * span),
    )
  ) {
    throw new Error(
      "Simulation requires unique symbols and aligned candles with no missing intervals.",
    );
  }
}

function* scanSim(
  input: SimInput,
  scope?: SymbolPass,
): Generator<void, SimReport> {
  const intervalMin = input.intervalMin;
  const span = intervalMin * 60_000;
  if (!scope) checkSimTape(input);
  const m = scope?.market ?? buildMarket(input.bases, input.series);
  const continuationSeeds =
    scope?.continuationSeeds ??
    new Map<string, { exitBar: number; net: number }[]>();
  const continuationFloors =
    scope?.continuationFloors ??
    new Map<string, { minPf: number; recentMinPf: number }>();
  const nBars = m.t.length;
  const dayBars = Math.max(1, Math.round((24 * 60) / intervalMin));
  const forwardDays = input.forwardDays ?? 5;
  const forwardBars = dayBars * forwardDays;
  const preEnd = nBars - forwardBars;
  const fitEnd = Math.min(
    preEnd - dayBars,
    WARMUP + Math.floor((preEnd - WARMUP) * 0.62),
  );
  if (
    !(m.t[0]! > 0) ||
    !Number.isInteger(forwardBars) ||
    !(forwardBars > 0) ||
    fitEnd <= WARMUP + 10 ||
    preEnd - fitEnd < dayBars / 2
  ) {
    throw new Error(
      "Not enough aligned history for a pre-history pass and a few forward days.",
    );
  }
  const taker = input.taker ?? input.feeRate ?? 0.00055;
  const maker = input.maker ?? taker;
  const slipOfFees = input.slipOfFees ?? 0.2;
  const bookedCostRate = positionCostRate(taker, maker, slipOfFees);
  const qualificationSlip =
    input.entryPolicy === "evidence"
      ? Math.max(slipOfFees, input.qualificationSlipOfFees ?? slipOfFees)
      : slipOfFees;
  if (!Number.isFinite(qualificationSlip) || qualificationSlip > 1)
    throw new Error("Qualification slippage must be within 0–1 of fees.");
  const costRate = positionCostRate(taker, maker, qualificationSlip);
  const notional = input.notional ?? 6000;
  const equity0 = input.equity ?? 10_000;
  const minPf0 = input.minPf ?? DEFAULT_MIN_PF;
  const stepPfRules: StepPfRules = { ...DEFAULT_STEP_PF, ...input.stepPf };
  const ratio = input.pfOrderRatio ?? 4;
  const volumeScale = (input.volumeRatio ?? 0.12) / 0.12;
  const dynDefault = input.dynRatio ?? 0.4;
  const longN = input.longN ?? 20;
  const shortN = input.shortN ?? 9;
  const lastN = input.lastN ?? 3;
  const posNeed0 = input.posNeed ?? 2;
  const minDistMult = input.minDistMult ?? 1.5;
  const axisVol = input.axisVolume ?? AXIS_VOLUME;
  const longGrid = uniqNums([...LONG_GRID, longN]);
  const shortGrid = uniqNums([...SHORT_GRID, shortN]);
  const lastGrid = uniqNums([...LAST_GRID, lastN]);
  const posGrid = uniqNums(
    input.posNeeds ?? POS_GRID.filter((quorum) => quorum >= posNeed0),
  );
  const reject: Rejections = {
    thin: 0,
    pnl: 0,
    recent: 0,
    hours: 0,
    spike: 0,
    shut: 0,
  };
  const configuredEvidence = input.evidence ?? REPLAY_EVIDENCE;
  const evidenceRule =
    input.entryPolicy === "evidence"
      ? {
          ...configuredEvidence,
          minPf: Math.max(minPf0, configuredEvidence.minPf),
          lastPf: Math.max(minPf0, configuredEvidence.lastPf),
        }
      : null;
  const baseShortNs = evidenceRule
    ? (input.baseShortNs ??
      input.stageWindows?.base.short ??
      (input.evidence ? [input.evidence.short ?? 0] : BASE_SHORT_NS))
    : [0];
  if (
    !baseShortNs.length ||
    new Set(baseShortNs).size !== baseShortNs.length ||
    baseShortNs.some(
      (n) => n !== 0 && !BASE_SHORT_NS.some((short) => short === n),
    )
  ) {
    throw new Error(
      "Base Short accepts independent windows of 6, 9, or 12 closes (0 for a control).",
    );
  }
  const all = configs(
    volumeScale,
    dynDefault,
    false,
    input.researchSignals,
    input.researchPositions,
    input.autoHold,
    input.tightTpAtr,
    input.autoHoldLocal,
    input.crossProjectSignals,
    input.positionRanges,
  );
  const independentDirections = baseShortNs.some((n) => n > 0);
  const walkConfigs = new Map<string, Config>();
  for (const cfg of all) {
    if (independentDirections && cfg.side === "both") {
      if (cfg.id === BASELINE_ID) walkConfigs.set(cfg.id, cfg);
      for (const side of ["long", "short"] as const) {
        const id = cfg.id.replace("-both-", `-${side}-`);
        walkConfigs.set(id, { ...cfg, id, side });
      }
    } else {
      walkConfigs.set(cfg.id, cfg);
    }
  }
  const excludedProfiles: string[] = [];
  if (evidenceRule && input.includeWeakConfigs === false) {
    for (const [id, config] of walkConfigs) {
      if (
        id !== BASELINE_ID &&
        isReplayProfileDisabled(config.type, id, intervalMin)
      ) {
        excludedProfiles.push(id);
        walkConfigs.delete(id);
      }
    }
  }
  const shortByLane: number[] = [];
  const stageLast = input.stageLast ?? DISABLED_STAGE_LAST;
  const stageGrids = new Map(
    baseShortNs.map((short) => [
      short,
      input.stageWindows
        ? {
            ...input.stageWindows,
            base: { ...input.stageWindows.base, short: [short] },
          }
        : stageGrid(
            [short],
            input.evidence ? [configuredEvidence.history] : BASE_LONG_NS,
            input.stageLast,
          ),
    ]),
  );
  for (const grid of stageGrids.values()) checkStageGrid(grid);
  const productionGrid = (index: number) =>
    stageGrids.get(shortByLane[index] ?? baseShortNs[0]!)!;
  if (
    Object.keys(DISABLED_STAGE_LAST).some((key) => {
      const count = stageLast[key as keyof StageLast];
      return !Number.isInteger(count) || count < 0 || count > 5;
    })
  )
    throw new Error("Stage Last windows must be integers from 0 to 5.");
  const axes =
    input.axisPrevious ?? (independentDirections ? AXIS_PREVIOUS : [0]);
  if (
    !axes.length ||
    new Set(axes).size !== axes.length ||
    axes.some((n) => !AXIS_PREVIOUS.some((valid) => valid === n))
  )
    throw new Error("Invalid Axis Previous windows.");
  const directionalBlock =
    (input.directionalBlock ?? false) ||
    independentDirections ||
    Object.values(stageLast).some(Boolean);
  const risk =
    evidenceRule && input.maxStopRate === undefined
      ? { ...input, maxStopRate: REPLAY_MAX_STOP_RATE }
      : input;
  const endShort = input.execConfirmN ?? EXEC_END_SHORT_N;
  if (!Number.isInteger(endShort) || endShort < 0 || endShort > 24) {
    throw new Error("Exec confirmation must be a window of 0–24 samples.");
  }
  const buffer = input.validationCostBuffer ?? 0;
  if (!Number.isFinite(buffer) || buffer < 0 || buffer > 0.5)
    throw new Error("Validation cost buffer must be within 0–0.5 of fees.");
  const extraCost =
    positionCostRate(taker, maker, qualificationSlip + buffer) - costRate;
  const coordinationFloor = (floor: number, n: number, minPf = minPf0) =>
    effectiveMinPf(
      Math.max(minPf, floor),
      n,
      evidenceRule?.autoPf ?? false,
      evidenceRule?.autoMargin,
    );
  const lanes: LaneBook[] = [];
  const paused: {
    indices: number[];
    walk: Generator<LaneBook, LaneBook>;
    baseline: boolean;
  }[] = [];
  const configsByLane: Config[] = [];
  let baselineIndex = 0;
  let baselineHistory: LaneBook | undefined;
  for (const cfg of walkConfigs.values()) {
    if (evidenceRule) {
      // The raw close tape depends on signal and risk settings. Each Short and
      // direction owns its admission stream and only shares this immutable tape.
      const walk = walkLane(
        m,
        cfg,
        costRate,
        notional,
        minDistMult,
        risk,
        undefined,
        preEnd,
        input.keepAll,
      );
      const history = walk.next().value;
      const isBaseline = cfg.id === BASELINE_ID;
      if (isBaseline) baselineHistory = history;
      const indices = (
        isBaseline && independentDirections ? [] : baseShortNs
      ).map((short) => {
        const index = lanes.length;
        lanes.push(history);
        shortByLane.push(short);
        configsByLane.push({
          ...cfg,
          id: short ? `${cfg.id} · B-S${short}` : cfg.id,
        });
        return index;
      });
      if (isBaseline && indices.length) baselineIndex = indices[0]!;
      paused.push({ indices, walk, baseline: isBaseline });
    } else {
      if (cfg.id === BASELINE_ID) baselineIndex = lanes.length;
      lanes.push(simulateLane(m, cfg, costRate, notional, minDistMult, input));
      configsByLane.push(cfg);
    }
    yield;
  }
  const baseLane = baselineHistory ?? lanes[baselineIndex]!;

  const grid =
    longGrid.length *
    shortGrid.length *
    lastGrid.length *
    posGrid.length *
    MIN_PF_LIFT.length;
  let passed = 0;
  const laneBest = new Map<number, GatePick>();
  const historicalSelection = input.historicalSelection === true;
  const axisEntries = new Map<
    number,
    Map<ClosedTrade, { key: string; pf: number }>
  >();
  const forwardExecLedgers: {
    incoming: ClosedTrade[];
    passed: ClosedTrade[];
    insufficient: number;
    belowPf: number;
    end?: ExecReplay["end"];
  }[] = [];
  const block = new Map<number, NonNullable<SimLane["block"]>>();
  const eligible: number[] = [];
  lanes.forEach((lane, idx) => {
    if (evidenceRule || countClosedBefore(lane.exitBars, preEnd) >= 8)
      eligible.push(idx);
  });
  for (const li of eligible) {
    const lane = lanes[li]!;
    const laneMinPf = laneTpStepPf(lane, preEnd, minPf0, stepPfRules);
    const laneCoordinationFloor = (floor: number, n: number) =>
      coordinationFloor(floor, n, laneMinPf);
    const raw = rawOf(lane, fitEnd, preEnd, equity0, laneMinPf);
    if (raw.fail) reject[raw.fail] += 1;
    if (raw.fail && !evidenceRule) continue;
    if (evidenceRule) {
      const rule = {
        ...evidenceRule,
        minPf: laneTpStepPf(lane, preEnd, evidenceRule.minPf, stepPfRules),
        lastPf: laneTpStepPf(lane, preEnd, evidenceRule.lastPf, stepPfRules),
        short: shortByLane[li],
      };
      const boundary = directionalBlock
        ? null
        : evidenceAt(
            evidencePrefix(lane.trades.map((trade) => trade.net)),
            lane.trades.length,
            rule,
          );
      const directionalEvidence = directionalBlock
        ? (["long", "short"] as const)
            .filter(
              (side) => lane.cfg.side === "both" || lane.cfg.side === side,
            )
            .map((side) => {
              const nets = lane.trades
                .filter((trade) => trade.side === side)
                .map((trade) => trade.net);
              const result = evidenceAt(
                evidencePrefix(nets),
                nets.length,
                rule,
              );
              return {
                side,
                samples: nets.length,
                ok: result.ok,
                historyPf: result.historyPf,
                recentPf: result.recentPf,
                shortPf: result.shortPf,
              };
            })
        : undefined;
      const alignment = input.execAligned ?? 0;
      const aligned = replayExecStage(
        lane,
        rule,
        historicalSelection ? posNeed0 : 0,
        fitEnd,
        directionalBlock,
        endShort,
        stageLast,
        productionGrid(li),
        m.focus === undefined
          ? configsByLane[li]!.id
          : `${m.bases[m.focus]} · ${configsByLane[li]!.id}`,
        undefined,
        input.auditWindows,
      );
      let previousReal: readonly ClosedTrade[] | undefined;
      let realVal: SimStats | undefined;
      let realStress: SimStats | null = null;
      const validations = aligned.projections.map((stage) => {
        const useExec = Boolean(alignment && stage.exec.length >= 4);
        const rows = useExec ? stage.exec : stage.real;
        const sameReal = !useExec && rows === previousReal;
        const val = sameReal ? realVal! : statsOf(rows, equity0, true);
        const stress = sameReal
          ? realStress
          : extraCost > 0 && val.trades >= 4
            ? statsOf(
                rows.map((trade) => ({
                  ...trade,
                  net: trade.net - notional * extraCost,
                })),
                equity0,
                true,
              )
            : null;
        if (!useExec && !sameReal) {
          previousReal = rows;
          realVal = val;
          realStress = stress;
        }
        const held = Math.min(raw.recentPf, raw.valPf, raw.fitPf, val.pf);
        const reason =
          raw.fail ??
          (alignment >= 2 && !useExec
            ? "exec-validation-samples"
            : val.trades < 4
              ? "validation-samples"
              : val.net <= 0
                ? "validation-net"
                : val.winHours / val.hours < 0.5
                  ? "validation-hours"
                  : !clearsNeutral(
                        held,
                        laneCoordinationFloor(1.25, val.trades),
                      )
                    ? "validation-pf"
                    : stress && !clearsNeutral(stress.pf, laneMinPf)
                      ? "validation-cost-pf"
                      : "qualified");
        const score =
          reason === "qualified"
            ? pfOrderScore(
                Math.min(held, stress?.pf ?? Infinity, 1.8),
                val.trades,
                ratio,
              ) -
              Math.log1p(
                Math.max(
                  val.maxDd / val.net,
                  stress ? stress.maxDd / stress.net : 0,
                ),
              ) -
              (alignment === 1 && !useExec ? 0.25 : 0)
            : -Infinity;
        return {
          stage,
          rows,
          val,
          stress,
          held,
          reason,
          score,
          pfSource: useExec ? ("exec" as const) : ("real" as const),
        };
      });
      const qualifiedSets = validations
        .filter((row) => row.reason === "qualified")
        .sort((a, b) => b.score - a.score);
      const pooledExecRows = [
        ...new Set(qualifiedSets.flatMap(({ stage }) => stage.exec)),
      ].sort((a, b) => a.exitBar - b.exitBar || a.entryBar - b.entryBar);
      const pooledExecValidation = statsOf(pooledExecRows, equity0, true);
      const pick =
        qualifiedSets[0] ??
        validations.find((row) => row.stage.real.length) ??
        validations[0];
      const val = pick?.val ?? statsOf(aligned.incoming, equity0, true);
      const reason = pick?.reason ?? raw.fail ?? "validation-samples";
      const qualified = reason === "qualified";
      block.set(li, {
        qualified,
        reason,
        stepPfFloor: laneMinPf,
        baseShortN: rule.short,
        baseRequired:
          Math.min(...productionGrid(li).base.long) +
          (rule.short ?? 0) +
          Math.min(...productionGrid(li).base.last),
        baseValidationAdmissions: aligned.stageCounts.base,
        validationStageCounts: aligned.stageCounts,
        samples: {
          baseThin: aligned.shortages.base,
          fit: raw.fit.length,
          validation: raw.val.length,
          recent: raw.recentTrades,
          rawRequired: raw.sliceNeed,
          holdoutRequired: 4,
        },
        stageEvaluated: aligned.evaluated,
        stageReached: aligned.reached,
        stageShortages: aligned.shortages,
        stageValidationStats: stageStats(aligned.stageRows, equity0),
        validationWindows: input.auditWindows
          ? auditRows(aligned.windows, equity0)
          : undefined,
        stageValidation:
          input.keepAll && !input.auditWindows
            ? qualifiedSets.map(({ stage, val, reason, pfSource }) => ({
                key: stage.key,
                side: stage.side,
                window: stage.window,
                real: stage.real.length,
                exec: stage.exec.length,
                pf: roundPf(val.pf),
                pfSource,
                realPf: roundPf(statsOf(stage.real, equity0).pf),
                execPf: roundPf(statsOf(stage.exec, equity0).pf),
                minPf:
                  pfSource === "exec"
                    ? Math.max(
                        effectiveMinPf(
                          rule.lastPf,
                          stage.window.short,
                          rule.autoPf ?? false,
                          rule.autoMargin,
                        ),
                        effectiveMinPf(
                          rule.lastPf,
                          endShort,
                          rule.autoPf ?? false,
                          rule.autoMargin,
                        ),
                      )
                    : laneCoordinationFloor(1.25, val.trades),
                execThin: stage.execThin,
                reason,
              }))
            : undefined,
        entryRejects: lane.entryRejects,
        execValidationTrades: pooledExecValidation.trades,
        execValidationPf: pooledExecValidation.trades
          ? roundPf(pooledExecValidation.pf)
          : undefined,
        stressValidationPf: pick?.stress ? roundPf(pick.stress.pf) : undefined,
        directionalEvidence,
        historyPf: directionalEvidence
          ? directionalEvidence.length === 1
            ? directionalEvidence[0]!.historyPf
            : null
          : (boundary?.historyPf ?? null),
        recentPf: directionalEvidence
          ? directionalEvidence.length === 1
            ? directionalEvidence[0]!.recentPf
            : null
          : (boundary?.recentPf ?? null),
        validationTrades: val.trades,
        validationPf: roundPf(val.pf),
        forwardSignals: 0,
        forwardEvaluated: false,
      });
      if (qualified && pick) {
        const status = block.get(li)!;
        status.blockValidation = blockProgress(
          qualifiedSets.map((row) => row.stage),
          rule.lastPf,
          input.blockVolumeRatio ?? 1,
          input.blockPfRatio ?? 1.1,
          fitEnd,
          false,
        ).counts;
        laneBest.set(li, {
          lane: li,
          score: pick.score,
          loPf: pick.held,
          recentPf: raw.recentPf,
          pooledValidationPf:
            pooledExecValidation.trades >= 4 &&
            !Number.isNaN(pooledExecValidation.pf)
              ? pooledExecValidation.pf
              : pick.val.pf,
          pooledValidationSamples:
            pooledExecValidation.trades >= 4
              ? pooledExecValidation.trades
              : pick.val.trades,
          longN: evidenceRule.history,
          shortN: rule.short ?? 0,
          lastN: evidenceRule.last,
          posNeed: posNeed0,
          minPf: rule.minPf,
          fit: raw.fit,
          val: pick.rows,
          evidenceRows: [],
          permittedSets: new Set(qualifiedSets.map((row) => row.stage.key)),
        });
        passed++;
      }
      yield;
      continue;
    }
    if (input.entryPolicy === "validated") {
      const val = statsOf(raw.val, equity0);
      const held = Math.min(raw.loPf, raw.recentPf);
      if (
        clearsNeutral(held, Math.max(laneMinPf, 1.25)) &&
        val.winHours / val.hours >= 0.5
      ) {
        const risk = val.maxDd / Math.max(1, val.net);
        const score =
          pfOrderScore(Math.min(held, 1.8), val.trades, ratio) -
          Math.log1p(risk);
        laneBest.set(li, {
          lane: li,
          score,
          loPf: held,
          recentPf: raw.recentPf,
          pooledValidationPf: val.pf,
          pooledValidationSamples: val.trades,
          longN,
          shortN,
          lastN,
          posNeed: posNeed0,
          minPf: minPf0,
          fit: raw.fit,
          val: raw.val,
          validated: true,
        });
        passed += 1;
      }
      yield;
      continue;
    }
    const closedAtBoundary = countClosedBefore(lane.exitBars, preEnd);
    for (const ln of longGrid) {
      for (const sn of shortGrid) {
        for (const nn of lastGrid) {
          for (const pn of posGrid) {
            const pick = bestGate(
              lane,
              li,
              fitEnd,
              preEnd,
              equity0,
              laneMinPf,
              ratio,
              ln,
              sn,
              nn,
              pn,
              undefined,
              closedAtBoundary,
            );
            if (!pick) continue;
            passed += 1;
            const prev = laneBest.get(li);
            if (!prev || pick.score > prev.score) laneBest.set(li, pick);
          }
        }
      }
    }
    if (!laneBest.has(li)) reject.shut += 1;
    yield;
  }
  // The baseline remains an independent comparison. Holdout eligibility affects allocation only.
  let baselineForwardLane = baseLane;
  if (evidenceRule) {
    for (const { indices, walk, baseline } of paused) {
      // Every configuration updates the stage tree. The holdout controls allocation only.
      const end = walk.next().value;
      if (baseline) baselineForwardLane = end;
      for (const index of indices) {
        let candidate = laneBest.get(index);
        const lane = lanes[index]!;
        const rule = {
          ...evidenceRule,
          minPf: laneTpStepPf(lane, preEnd, evidenceRule.minPf, stepPfRules),
          lastPf: laneTpStepPf(lane, preEnd, evidenceRule.lastPf, stepPfRules),
          short: shortByLane[index],
        };
        const stage = replayExecStage(
          end,
          rule,
          historicalSelection ? posNeed0 : 0,
          preEnd,
          directionalBlock,
          endShort,
          stageLast,
          productionGrid(index),
          m.focus === undefined
            ? configsByLane[index]!.id
            : `${m.bases[m.focus]} · ${configsByLane[index]!.id}`,
          historicalSelection ? candidate?.permittedSets : undefined,
          input.auditWindows,
        );
        const status = block.get(index)!;
        status.execEnd = stage.end;
        status.forwardStageEvaluated = stage.evaluated;
        status.forwardStageReached = stage.reached;
        status.stageForwardStats = stageStats(stage.stageRows, equity0);
        if (input.auditWindows)
          status.forwardWindows = auditRows(stage.windows, equity0);
        status.forwardStageCounts = stage.stageCounts;
        status.forwardBaseAdmissions = stage.stageCounts.base;
        status.forwardEvaluated = true;
        if (!historicalSelection) {
          status.qualified = stage.passed.length > 0;
          status.reason = status.qualified
            ? "last-n-qualified"
            : "no-forward-last-n-pass";
          if (status.qualified && !candidate) {
            candidate = {
              lane: index,
              score: 0,
              loPf: Number.NaN,
              recentPf: Number.NaN,
              pooledValidationPf: status.execValidationPf,
              pooledValidationSamples: status.execValidationTrades,
              longN: 0,
              shortN: rule.short ?? 0,
              lastN: 0,
              posNeed: posNeed0,
              minPf: rule.minPf,
              fit: [],
              val: [],
            };
            laneBest.set(index, candidate);
          } else if (!status.qualified && candidate) {
            laneBest.delete(index);
            candidate = undefined;
          }
        }
        if (input.keepAll || candidate) lanes[index] = end;
        const eligibleSets = stage.projections.filter(
          (row) => row.exec.length > 0,
        );
        for (const set of eligibleSets) {
          const key = replayContinuationKey(set.key, set.side);
          continuationSeeds.set(
            key,
            closedExecContinuationSeed(set.allCore, preEnd),
          );
          continuationFloors.set(key, {
            minPf: Math.max(1.35, rule.minPf, rule.lastPf),
            recentMinPf: Math.max(1.25, rule.lastPf),
          });
        }
        const allocatedSets = historicalSelection
          ? eligibleSets.filter((row) => candidate?.permittedSets?.has(row.key))
          : eligibleSets;
        status.stageForward =
          input.keepAll && !input.auditWindows
            ? allocatedSets.map((row) => ({
                key: row.key,
                window: row.window,
                side: row.side,
                real: row.real.length,
                exec: row.exec.length,
                pf: statsOf(row.exec, equity0).pf,
                pfSource: "exec" as const,
                realPf: statsOf(row.real, equity0).pf,
                execPf: statsOf(row.exec, equity0).pf,
                minPf: Math.max(
                  effectiveMinPf(
                    rule.lastPf,
                    row.window.short,
                    rule.autoPf ?? false,
                    rule.autoMargin,
                  ),
                  effectiveMinPf(
                    rule.lastPf,
                    endShort,
                    rule.autoPf ?? false,
                    rule.autoMargin,
                  ),
                ),
                execThin: row.execThin,
                reason: "qualified",
              }))
            : undefined;
        status.axisCoordination = { sets: 0, entries: 0, qualifiedSets: 0 };
        const axisAllocation = new Map<
          ClosedTrade,
          { key: string; pf: number }
        >();
        for (const parent of eligibleSets) {
          const coordinated = coordinateAxis(
            parent.allExec,
            parent.key,
            rule,
            axes,
          );
          for (const child of coordinated) {
            const rows = child.rows.filter((row) => row.entryBar >= preEnd);
            if (!rows.length) continue;
            const key = replayContinuationKey(child.key, rows[0]!.side);
            continuationSeeds.set(
              key,
              child.rows
                .filter(
                  (row) => row.exitBar < preEnd && Number.isFinite(row.net),
                )
                .slice(-60)
                .map(({ exitBar, net }) => ({ exitBar, net })),
            );
            continuationFloors.set(key, {
              minPf: Math.max(1.35, rule.minPf, rule.lastPf),
              recentMinPf: Math.max(1.25, rule.lastPf),
            });
            status.axisCoordination.sets++;
            status.axisCoordination.entries += rows.length;
            const holdout = historicalSelection
              ? statsOf(
                  child.rows.filter(
                    (row) => row.entryBar >= fitEnd && row.exitBar < preEnd,
                  ),
                  equity0,
                  true,
                )
              : null;
            if (
              holdout &&
              (holdout.trades < 4 ||
                holdout.net <= 0 ||
                holdout.winHours / holdout.hours < 0.5 ||
                !clearsNeutral(
                  holdout.pf,
                  coordinationFloor(1.25, holdout.trades),
                ))
            )
              continue;
            const score = holdout?.pf ?? 0;
            status.axisCoordination.qualifiedSets++;
            for (const row of rows) {
              const previous = axisAllocation.get(row);
              if (
                !previous ||
                (historicalSelection
                  ? score > previous.pf
                  : child.key < previous.key)
              ) {
                axisAllocation.set(row, { key: child.key, pf: score });
              }
            }
          }
        }
        if (axisAllocation.size) axisEntries.set(index, axisAllocation);
        if (candidate) {
          candidate.evidenceRows = stage.passed;
          candidate.setOwners = stage.owners;
          candidate.setPriorities = stage.priorities;
          status.forwardSignals = stage.passed.length;
        }
        const countProgress = blockProgress(
          eligibleSets,
          rule.lastPf,
          input.blockVolumeRatio ?? 1,
          input.blockPfRatio ?? 1.1,
          preEnd,
          Boolean(input.keepAll && !input.auditWindows && candidate),
          input.blockPauseBars,
        );
        status.blockForward = countProgress.counts;
        if (input.keepAll)
          status.blockRelations = countProgress.relations.map((row) => ({
            market: m.bases[row.market]!,
            side: row.side,
            rows: row.rows,
          }));
        if (input.keepAll && candidate)
          status.exec = statsOf(stage.passed, equity0);
        if (!historicalSelection || candidate)
          forwardExecLedgers.push({
            incoming: stage.incoming,
            passed: stage.passed,
            insufficient: stage.insufficient,
            belowPf: stage.belowPf,
            end: stage.end,
          });
      }
      yield;
    }
  }
  m.signals.clear();
  m.nextSignals?.clear();
  const baseFwd = baselineForwardLane.trades.filter(
    (trade) => trade.entryBar >= preEnd,
  );
  const bookCostDelta = costRate - bookedCostRate;
  const baselineRows =
    bookCostDelta === 0
      ? baseFwd
      : baseFwd.map((trade) => ({
          ...trade,
          net: trade.net + notional * bookCostDelta,
        }));
  const baseline = statsOf(baselineRows, equity0);
  if (scope) for (const row of baselineRows) scope.baseline.push(row);
  const candidates =
    (input.entryPolicy === "validated" || evidenceRule ? 1 : grid) *
    lanes.length;

  const families = new Map<string, GatePick>();
  for (const candidate of laneBest.values()) {
    const type = lanes[candidate.lane]!.cfg.type;
    const previous = families.get(type);
    if (!previous || candidate.score > previous.score)
      families.set(type, candidate);
  }
  const ranked = [...families.values()].sort((a, b) => b.score - a.score);
  const portfolio: GatePick[] = [];
  const lead = ranked[0];
  if (evidenceRule) {
    portfolio.push(
      ...(historicalSelection
        ? [...laneBest.values()].sort((a, b) => b.score - a.score)
        : laneBest.values()),
    );
  } else if (
    lead &&
    clearsNeutral(
      lead.loPf,
      coordinationFloor(1.3, lead.val.length, lead.minPf),
    )
  ) {
    portfolio.push(lead);
    const leadConfig = configsByLane[lead.lane]!;
    const second = ranked.slice(1).find((candidate) => {
      const config = configsByLane[candidate.lane]!;
      const stacked =
        leadConfig.side !== "both" && leadConfig.side === config.side;
      return (
        !stacked &&
        candidate.loPf >= lead.loPf * 0.9 &&
        clearsNeutral(
          candidate.loPf,
          coordinationFloor(1.25, candidate.val.length, candidate.minPf),
        )
      );
    });
    if (second) portfolio.push(second);
  }
  for (const [index, item] of block.entries()) {
    if (!item.qualified) continue;
    const candidate = laneBest.get(index)!;
    const cfg = lanes[index]!.cfg;
    const leadCfg = lead && lanes[lead.lane]!.cfg;
    item.coordination = portfolio.some((pick) => pick.lane === index)
      ? "selected"
      : !portfolio.length || !lead || !leadCfg
        ? "lead-pf"
        : portfolio.some((pick) => lanes[pick.lane]!.cfg.type === cfg.type)
          ? "family-already-selected"
          : leadCfg.side !== "both" && leadCfg.side === cfg.side
            ? "direction-overlap"
            : candidate.loPf < lead.loPf * 0.9 ||
                !clearsNeutral(
                  candidate.loPf,
                  coordinationFloor(1.25, candidate.val.length),
                )
              ? "partner-pf"
              : "lower-rank";
  }
  const best = portfolio[0] ?? null;

  let coordinated: SimStats | null = null;
  let gate: SimGate | null = null;
  let bookTrades: DeskTrade[] = baseFwd.map((t) => ({
    ...t,
    lane: baseLane.cfg.id,
    notional,
  }));
  let stages: SimStage[] = [];
  let mode: "baseline" | "coordinated" = "baseline";
  let label = BASELINE_ID;
  let fitNote = "";
  let overlap = 0;
  let allocation: ExecReplay["allocation"];
  let continuationSummary: ExecReplay["continuation"];

  const volumeFor = (cfg: Config) => {
    const volume =
      input.tightTpEqualVolume &&
      !cfg.fixedBracket &&
      !cfg.stepBracket &&
      cfg.tpAtr <= (input.tightTpAtr ?? 2.2)
        ? Math.max(cfg.volumeRatio, input.volumeRatio ?? 0.12)
        : cfg.volumeRatio;
    return Math.min(1, Math.max(0.04, (volume * axisVol) / AXIS_VOLUME));
  };

  if ((best && portfolio.length) || axisEntries.size) {
    const scales = evidenceRule
      ? []
      : sleeveScales(
          axisVol,
          portfolio.map((c) => {
            const cfg = lanes[c.lane]!.cfg;
            return input.tightTpEqualVolume &&
              !cfg.fixedBracket &&
              !cfg.stepBracket &&
              cfg.tpAtr <= (input.tightTpAtr ?? 2.2)
              ? Math.max(cfg.volumeRatio, input.volumeRatio ?? 0.12)
              : cfg.volumeRatio;
          }),
        );
    const totalScale = Math.max(
      1,
      scales.reduce((total, scale) => total + scale, 0),
    );
    const fwd: DeskTrade[] = [];
    const fwdStages: SimStage[] = [];
    for (let k = 0; k < portfolio.length; k++) {
      const cand = portfolio[k]!;
      const lane = lanes[cand.lane]!;
      const scale = evidenceRule
        ? volumeFor(lane.cfg)
        : (scales[k] ?? 1) / totalScale;
      const step = Math.max(4, dayBars >> 1);
      const rows =
        cand.evidenceRows ??
        (cand.validated
          ? sliceRows(lane, preEnd, nBars)
          : gatedRows(
              lane,
              preEnd,
              nBars,
              cand.longN,
              cand.shortN,
              cand.lastN,
              cand.minPf,
              cand.posNeed,
              1,
            ));
      for (const t of rows) {
        const label = configsByLane[cand.lane]!.id;
        fwd.push({
          ...t,
          net: t.net * scale,
          lane: cand.setOwners?.get(t) ?? label,
          notional: notional * scale,
          axisPriority: cand.setPriorities?.get(t) ?? 0,
          pooledValidationPf: cand.pooledValidationPf,
          pooledValidationSamples: cand.pooledValidationSamples,
          config: lane.cfg.id,
        });
      }
      if (!cand.validated && !cand.evidenceRows) {
        fwdStages.push(
          ...stageMarks(
            lane,
            preEnd,
            nBars,
            m.t,
            cand.longN,
            cand.shortN,
            cand.lastN,
            cand.minPf,
            cand.posNeed,
            step,
          ),
        );
      }
    }
    for (const [index, entries] of axisEntries) {
      const scale = volumeFor(configsByLane[index]!);
      const lane = lanes[index]!;
      const candidate = laneBest.get(index);
      const priorities = candidate?.setPriorities;
      for (const [trade, set] of entries)
        fwd.push({
          ...trade,
          net: trade.net * scale,
          lane: set.key,
          notional: notional * scale,
          axisPriority: Math.max(priorities?.get(trade) ?? 0, set.pf),
          pooledValidationPf: candidate?.pooledValidationPf,
          pooledValidationSamples: candidate?.pooledValidationSamples,
          config: lane.cfg.id,
        });
    }
    if (evidenceRule) {
      if (scope) {
        for (const trade of fwd) {
          if (bookCostDelta !== 0) trade.net += trade.notional * bookCostDelta;
          scope.proposals.push(trade);
        }
        fwd.length = 0;
      } else {
        ({
          allocation,
          overlap,
          continuation: continuationSummary,
        } = allocateReplay(
          fwd,
          m.bases.length,
          notional,
          input.maxConcurrent ?? 4,
          historicalSelection || evidenceRule !== null,
          evidenceRule
            ? {
                minPf: Math.max(1.35, evidenceRule.minPf, evidenceRule.lastPf),
                recentMinPf: Math.max(1.25, evidenceRule.lastPf),
                autoPf: evidenceRule.autoPf,
                autoMargin: evidenceRule.autoMargin,
                minSamples: 12,
                maxSamples: 60,
                seeds: continuationSeeds,
                floors: continuationFloors,
              }
            : undefined,
        ));
      }
    }
    fwd.sort((a, b) => a.exitBar - b.exitBar || a.entryBar - b.entryBar);
    fwdStages.sort((a, b) => a.ts - b.ts || a.lane.localeCompare(b.lane));
    coordinated = statsOf(fwd, equity0);
    stages = fwdStages;
    bookTrades = fwd;
    mode = "coordinated";
    label = evidenceRule
      ? `${portfolio.length} eligible configurations · ${new Set(fwd.map((row) => row.lane)).size} allocated sets`
      : portfolio.map((c) => configsByLane[c.lane]!.id).join(" + ");
    if (best) {
      const valStats = statsOf(best.val, equity0);
      const fitStats = statsOf(best.fit, equity0);
      const lead = lanes[best.lane]!.cfg;
      gate =
        best.validated || best.evidenceRows
          ? null
          : {
              n: best.longN,
              minPf: best.minPf,
              stageBars: Math.max(4, dayBars >> 1),
              posNeed: best.posNeed,
              hourFilter: false,
              hours: [],
              valPf: valStats.pf,
              valNet: valStats.net,
              valTrades: valStats.trades,
              valWinHours: valStats.winHours,
              valHours: valStats.hours,
              longN: best.longN,
              shortN: best.shortN,
              lastN: best.lastN,
              trail: lead.trail === "dyn" ? `dyn ${lead.dynRatio}` : lead.trail,
              dynRatio: lead.dynRatio,
              pfOrderRatio: ratio,
            };
      const partner = portfolio[1]
        ? configsByLane[portfolio[1].lane]!.id
        : "none";
      fitNote =
        evidenceRule && !historicalSelection
          ? `${portfolio.length} configurations qualified through Last-N.`
          : evidenceRule
            ? `Highest-ranked fit PF ${fitStats.pf} on ${fitStats.trades} trades. ${portfolio.length} qualified configurations reached allocation.`
            : `Lead fit PF ${fitStats.pf} on ${fitStats.trades} trades, net ${money(fitStats.net)}. Second family ${partner}.`;
    } else {
      fitNote = `${axisEntries.size} configurations reached allocation through independent Axis evidence.`;
    }
  } else {
    const fit = statsOf(sliceRows(baseLane, WARMUP, fitEnd), equity0);
    const val = statsOf(sliceRows(baseLane, fitEnd, preEnd), equity0);
    if (
      evidenceRule ||
      ![fit, val].every(
        (stats) =>
          stats.trades >= 6 &&
          stats.net > 0 &&
          clearsNeutral(stats.pf, Math.max(minPf0, 1.25)),
      )
    ) {
      bookTrades = [];
      label = "FLAT";
    }
  }

  let mtfNote = evidenceRule
    ? "Evidence-qualified execution only uses the requested execution bars. The separate multi-timeframe pack cannot bypass this gate."
    : "No 1-minute tape was attached, so the RSI, SAR, efficiency, retest and MACD pack ran on the execution bars only.";
  if (!evidenceRule && input.fine && input.fine.series.length >= 2) {
    const names = new Map(
      input.fine.bases.map((base, i) => [base, input.fine!.series[i]!]),
    );
    const fineBases = input.bases.filter((base) => names.has(base));
    const common = input.mid
      ? fineBases.filter((base) => input.mid!.bases.includes(base))
      : [];
    const shared =
      common.length >= 4 && common.includes("BTC") ? common : fineBases;
    if (shared.length >= 4 && shared.includes("BTC")) {
      const longFrames: NonNullable<MtfInput["longFrames"]> = [];
      if (input.intervalMin >= 15)
        longFrames.push({
          intervalMin: input.intervalMin,
          bases: input.bases,
          series: input.series,
        });
      if (
        input.mid &&
        input.mid.intervalMin >= 15 &&
        input.mid.intervalMin !== input.intervalMin
      )
        longFrames.push(input.mid);
      const pack = yield* scanMtfPack({
        bases: shared,
        series: shared.map((base) => names.get(base)!),
        intervalMin: input.fine.intervalMin,
        forwardDays,
        forwardFromTs: m.t[preEnd],
        forwardToTs: m.t[nBars - 1]! + intervalMin * 60_000,
        maxStopRate: input.maxStopRate,
        distanceScale: input.distanceScale,
        posNeeds: input.posNeeds,
        taker,
        maker,
        slipOfFees,
        minPf: minPf0,
        pfOrderRatio: ratio,
        equity: equity0,
        notional,
        minDistMult,
        longFrames,
      });
      mtfNote = pack.note;
      const mainStart = m.t[preEnd]!;
      if (mode === "coordinated" || label === "FLAT") {
        const typeVol = TYPE_VOLUME[pack.type] ?? 0.1;
        const packShare =
          mode === "coordinated"
            ? Math.min(0.32, typeVol / (axisVol + typeVol))
            : 1;
        const scale = packShare / Math.max(1, pack.selectedFrames);
        const baseOf = new Map(m.bases.map((base, i) => [base, i]));
        const extra: DeskTrade[] = [];
        let blocked = 0;
        for (const t of pack.trades) {
          if (
            !(t.preToTs > 0) ||
            t.preToTs > mainStart ||
            t.entryTs < mainStart
          ) {
            blocked += 1;
            continue;
          }
          const name = shared[t.base];
          const base = name ? baseOf.get(name) : undefined;
          if (base === undefined) continue;
          extra.push({
            entryBar: indexAt(m.t, t.entryTs),
            exitBar: indexAt(m.t, t.exitTs),
            entryTs: t.entryTs,
            exitTs: t.exitTs,
            base,
            side: t.side,
            net: t.net * scale,
            hour: t.hour,
            reason: t.reason,
            lane: t.lane,
            notional: notional * scale,
            stopRate: t.stopRate,
            targetRate: t.targetRate,
          });
        }
        if (pack.selectedFrames && !blocked) {
          if (label === "FLAT") {
            bookTrades = extra;
            mode = "coordinated";
            label = pack.label;
          } else {
            bookTrades = [
              ...bookTrades.map((trade) => ({
                ...trade,
                net: trade.net * (1 - packShare),
                notional: trade.notional * (1 - packShare),
              })),
              ...extra,
            ].sort(
              (a, b) =>
                a.exitBar - b.exitBar ||
                (a.exitTs ?? m.t[a.exitBar]!) - (b.exitTs ?? m.t[b.exitBar]!) ||
                a.entryBar - b.entryBar,
            );
            label = `${label} + ${pack.label}`;
          }
          mtfNote = `${pack.note} Forward closes whose pre-history ended before this window were added under the Axis sleeve.`;
        } else if (pack.n >= 6 && blocked > 0) {
          mtfNote = `${pack.note} Not mixed into the forward book: its pre-history does not finish before this forward window.`;
        }
      }
    }
  }

  const picks = new Map<string, number>();
  for (const s of stages)
    if (s.lane !== "FLAT") picks.set(s.lane, (picks.get(s.lane) ?? 0) + 1);
  const laneRows: SimLane[] = lanes.map((lane, index) => {
    const pre = sliceRows(lane, WARMUP, preEnd);
    const fwd = lane.trades.filter((t) => t.entryBar >= preEnd);
    const ps = statsOf(pre, equity0);
    const fs = statsOf(fwd, equity0);
    const endCount = lane.trades.length;
    const axis = sequentialStages(
      lane.prefixWin,
      lane.prefixLoss,
      endCount,
      longN,
      shortN,
      lastN,
      minPf0,
      true,
    );
    return {
      id:
        m.focus === undefined
          ? configsByLane[index]!.id
          : `${m.bases[m.focus]} · ${configsByLane[index]!.id}`,
      type: lane.cfg.type,
      range: lane.cfg.stepBracket?.range,
      preTrades: ps.trades,
      prePf: ps.pf,
      preNet: ps.net,
      fwdTrades: fs.trades,
      fwdPf: fs.pf,
      fwdNet: fs.net,
      fwdWinHours: fs.winHours,
      fwdHours: fs.hours,
      stages: picks.get(lane.cfg.id) ?? 0,
      axisLongPf: axis.longPf === null ? Number.NaN : roundPf(axis.longPf),
      axisShortPf: axis.shortPf === null ? Number.NaN : roundPf(axis.shortPf),
      axisLastPf: axis.lastPf === null ? Number.NaN : roundPf(axis.lastPf),
      ...(evidenceRule ? { block: block.get(index) } : {}),
    };
  });
  laneRows.sort(
    (a, b) =>
      b.stages - a.stages ||
      (Number.isFinite(b.prePf) ? b.prePf : -1) -
        (Number.isFinite(a.prePf) ? a.prePf : -1) ||
      b.preNet - a.preNet,
  );
  const top = laneRows.filter((l) => l.preTrades >= 4).slice(0, 16);
  const adoptedIds =
    mode === "coordinated"
      ? portfolio.map((c) => configsByLane[c.lane]!.id)
      : [];
  for (const id of adoptedIds.reverse()) {
    if (top.some((l) => l.id === id)) continue;
    const row = laneRows.find((l) => l.id === id);
    if (row) top.unshift(row);
  }

  const fromTs = m.t[0]!;
  const toTs = m.t[nBars - 1]!;
  const preFromTs = m.t[WARMUP]!;
  const preToTs = m.t[preEnd - 1]!;
  const fwdFromTs = m.t[preEnd]!;
  // The conservative validation path stays fixed across fee scenarios. Charge the
  // actual replay rate once on each allocated position, after its sleeve scale.
  if (bookCostDelta !== 0 && evidenceRule) {
    for (const trade of bookTrades) trade.net += trade.notional * bookCostDelta;
    if (coordinated) coordinated = statsOf(bookTrades, equity0);
  }
  const bookStats = statsOf(bookTrades, equity0);
  const byExit = (a: ClosedTrade, b: ClosedTrade) =>
    a.exitBar - b.exitBar || a.entryBar - b.entryBar;
  const incoming = forwardExecLedgers
    .flatMap((ledger) => ledger.incoming)
    .sort(byExit);
  const passedExec = forwardExecLedgers
    .flatMap((ledger) => ledger.passed)
    .sort(byExit);
  if (scope) {
    for (const row of incoming) scope.execIncoming.push(row);
    for (const row of passedExec) scope.execPassed.push(row);
  }
  const exec: ExecReplay | undefined = evidenceRule
    ? {
        end: summarizeEnd(
          endShort,
          forwardExecLedgers.map((row) => row.end),
        ),
        shortN: Math.min(...productionGrid(0).exec.short),
        shortWindows: [...productionGrid(0).exec.short],
        qualifiedLanes: laneBest.size,
        incomingLanes: forwardExecLedgers.filter(
          (ledger) => ledger.incoming.length > 0,
        ).length,
        incoming: statsOf(incoming, equity0),
        passed: statsOf(passedExec, equity0),
        executed: bookStats,
        insufficient: forwardExecLedgers.reduce(
          (total, ledger) => total + ledger.insufficient,
          0,
        ),
        belowPf: forwardExecLedgers.reduce(
          (total, ledger) => total + ledger.belowPf,
          0,
        ),
        overlap,
        allocation,
        continuation: continuationSummary,
      }
    : undefined;
  const book = { ...bookStats, mode, label };
  const fills: SimFill[] = (
    input.keepAll ? bookTrades : bookTrades.slice(-40)
  ).map((t) => ({
    entryTs: t.entryTs ?? m.t[t.entryBar] ?? fwdFromTs,
    exitTs: t.exitTs ?? m.t[t.exitBar] ?? toTs,
    base: m.bases[t.base] ?? "?",
    side: t.side,
    net: round2(t.net),
    reason: t.reason,
    lane: t.lane,
    notional: t.notional,
    stopRate: t.stopRate,
    targetRate: t.targetRate,
  }));
  const hourRate = book.hours ? book.winHours / book.hours : 0;
  const headline = [
    mode === "coordinated"
      ? "Coordinated book"
      : label === "FLAT"
        ? "Flat book"
        : "Baseline book",
    `${daysBetween(fwdFromTs, toTs + span)}d forward`,
    money(book.net),
    `PF ${fmtPf(book.pf)}`,
    book.hours ? `hours ${book.winHours}/${book.hours}` : "no closed hour",
    `${book.trades} trades`,
  ].join(" · ");
  const notes = [
    `Candles are ${intervalMin}m ${m.bases.join(" ")}. Pre-history ${daysBetween(preFromTs, preToTs)}d through ${new Date(preToTs).toISOString().slice(0, 16)}Z. Forward starts ${new Date(fwdFromTs).toISOString().slice(0, 16)}Z.`,
    `Walked ${walkConfigs.size} signal and position configurations. Evaluated ${eligible.length} configuration and window lanes before the forward cutoff. Added from CTS-A-O, CTS-C and CTS-X: RSI momentum (5 and 8, 35/65 continuation), parabolic SAR 0.02/0.10 and 0.04/0.10 plus the flip-only variants, trend efficiency 10 at 0.30, breakout continuation 20, breakout retest, and MACD 12/26/9. The 1, 5, 15 and 30 minute books use a few days of 1-minute pre-history. A faster bar enters only when the closed higher timeframe agrees. A name whose ATR is triple the basket is skipped.`,
    evidenceRule
      ? `Block checks independent older and recent samples per lane, with no qualifying-lane fallback. Every qualified set reaches Axis allocation. Duplicate physical entries and concurrent risk limits are applied after evaluation. Indication pauses are side-specific: ${input.indicationWinPauseMin ?? 0} minutes after wins, ${input.indicationLossPauseMin ?? 0} after losses; automatic adjustment ${input.autoIndicationPause ? "uses the last 12–60 closes per lane and direction" : "is off"}. Replay loss pause adds ${input.blockPauseBars ?? 0} bars.`
      : `Windows are disjoint: long, then short, then last. Neutral profit factor is ${NEUTRAL_PF.toFixed(2)} (wins equal losses). A block at 1.00 is not a pass. The last block may sit under the full minimum, but not under ${lastFloor(minPf0).toFixed(2)}. The recent half of validation has to clear ${Math.max(minPf0, 1.35).toFixed(2)}, and the gated slice has to clear ${Math.max(minPf0, 1.25).toFixed(2)}. Among lanes that already clear that bar, more orders rank above a hotter book with only a few closes. A print hotter than 2.2 loses rank. Forward entries still have to pass the same blocks. Chosen L${gate?.longN ?? longN} / S${gate?.shortN ?? shortN} / N${gate?.lastN ?? lastN} / pos ${gate?.posNeed ?? posNeed0}.`,
    evidenceRule
      ? `Realized continuation is checked per exact Exec set and direction on the latest 12–60 closed forward outcomes. Mature lanes must clear their pooled and recent PF floors. A failing actual lane can resume only after twelve newer closed lane outcomes requalify it; unallocated but valid lane outcomes continue to be monitored for recovery.`
      : `No realized-continuation gate is applied to this non-evidence replay.`,
    evidenceRule && !historicalSelection
      ? `Physical allocation permits ${input.maxConcurrent ?? 4} concurrent positions within one replay notional budget, after every enabled set has been evaluated.`
      : `The PF:orders ratio is ${ratio} (1–10, default 4). Comparison scoring uses the weakest validation component and caps its ranking PF at 1.8.`,
    mtfNote,
    `Replay holds use ${input.autoHold ? "independent candidate lanes" : "native lane durations"}, with a ${input.autoMaxHold ? "volatility- and target-based" : "fixed"} maximum hold of ${input.maxHoldMin ?? "unlimited"} minutes, a general cap of ${input.maxHoldBars || "none"} bars, and a tight-target cap of ${input.tightTpHoldBars || "none"} bars. TP-step PF floors are calculated separately for each configuration from its own closed prehistory trades. Additional validation slippage is ${(buffer * 100).toFixed(0)}% of fees.`,
    `Booked round-trip cost is ${(bookedCostRate * 100).toFixed(3)}%. Qualification uses ${(costRate * 100).toFixed(3)}% round-trip costs. Stop and target must clear ${minDistMult}× that cost. Stops above ${((risk.maxStopRate ?? 0.05) * 100).toFixed(2)}% of entry are skipped. Trailing updates apply to the next candle. If a bar hits both, the stop is the fill. The indication pack may lift a stop to that floor so a 1-minute bar is still allowed to trade.`,
    evidenceRule
      ? `Stage Last-N reads the exact preceding set. Each stage evaluates disjoint Long, Short and negative Last windows. Exec, Axis coordination and Block Count results have independent identities. ${historicalSelection ? "Historical shortlist comparison." : "Last-N alone determines which stage sets qualify."} ${fitNote}`
      : best?.validated
        ? `Selected on completed fit and validation trades. Held PF ${fmtPf(best.loPf)}. ${fitNote}`
        : gate
          ? `Gate min PF ${gate.minPf}, trail ${gate.trail}. Validation PF ${gate.valPf} on ${gate.valTrades} trades, hours ${gate.valWinHours}/${gate.valHours}. ${fitNote}`
          : label === "FLAT"
            ? "No lane or baseline qualified before the forward window."
            : "No lane cleared the sequential windows above breakeven. The ungated baseline qualified on fit and validation.",
    mode === "coordinated"
      ? `Forward book is the coordinated set: ${label}. Held PF ${fmtPf(best?.loPf ?? Number.NaN)}.`
      : label === "FLAT"
        ? `Forward book is flat. The reference baseline returned PF ${fmtPf(baseline.pf)} on ${baseline.trades} forward trades.`
        : `Forward book is ungated ${BASELINE_ID} (PF ${fmtPf(baseline.pf)}, ${baseline.trades} trades).`,
    `Forward hourly success ${book.winHours}/${book.hours || 0} (${(hourRate * 100).toFixed(0)}%). ${passed} selection settings passed. Rejects: thin ${reject.thin}, pnl ${reject.pnl}, recent ${reject.recent}, hours ${reject.hours}, spike ${reject.spike}, shut ${reject.shut}. ${input.rankLabel || "Symbols were supplied directly."}`,
    "RSI momentum joins a trend as RSI leaves 35 or 65, or while it stays beyond 55/45 and is still moving that way. SAR stays with the flip. Efficiency requires a 0.30 path ratio. Retest buys a held break of the prior channel. MACD wants a rising histogram with the trend. Research on public candles. Not a live fill.",
  ];
  return {
    intervalMin,
    fromTs,
    toTs,
    preFromTs,
    preToTs,
    fwdFromTs,
    bars: nBars,
    bases: [...m.bases],
    candidates,
    excludedProfiles,
    passed: evidenceRule && !historicalSelection ? laneBest.size : passed,
    processed: lanes.length,
    rank: input.rankLabel || m.bases.join(" "),
    baseline,
    coordinated,
    book,
    exec,
    gate,
    lanes: input.keepAll ? laneRows : top,
    equity: equityCurve(
      bookTrades,
      m.t,
      fwdFromTs,
      toTs + intervalMin * 60_000,
      equity0,
    ),
    hours: hourRows(bookTrades),
    stages: stages.slice(-36),
    fills,
    notes,
    headline,
  };
}

function* scanSymbols(input: SimInput): Generator<void, SimReport> {
  if (
    input.entryPolicy !== "evidence" ||
    !(input.symbolScoped ?? !input.historicalSelection)
  ) {
    return yield* scanSim(input);
  }
  checkSimTape(input);
  const scope: SymbolPass = {
    market: buildMarket(input.bases, input.series),
    proposals: [],
    baseline: [],
    execIncoming: [],
    execPassed: [],
    continuationSeeds: new Map(),
    continuationFloors: new Map(),
  };
  let report: SimReport | undefined;
  const coverage: NonNullable<SimReport["symbolCoverage"]> = [];
  const endBySymbol: ExecReplay["end"][] = [];
  const lanes: SimLane[] = [];
  const excluded = new Set<string>();
  let processed = 0,
    passed = 0,
    candidates = 0,
    insufficient = 0,
    belowPf = 0,
    incomingLanes = 0;
  for (const [index, base] of input.bases.entries()) {
    scope.market.focus = index;
    const before = scope.proposals.length;
    const result = yield* scanSim(input, scope);
    report ??= result;
    processed += result.processed;
    passed += result.passed;
    candidates += result.candidates;
    for (const id of result.excludedProfiles ?? []) excluded.add(id);
    insufficient += result.exec?.insufficient ?? 0;
    belowPf += result.exec?.belowPf ?? 0;
    incomingLanes += result.exec?.incomingLanes ?? 0;
    endBySymbol.push(result.exec?.end);
    lanes.push(...result.lanes);
    coverage.push({
      base,
      throughTs: result.toTs,
      lanes: result.processed,
      qualified: result.passed,
      candidates: scope.proposals.length - before,
      execInputs: result.exec?.incoming.trades ?? 0,
      execPassed: result.exec?.passed.trades ?? 0,
      allocated: 0,
    });
    yield;
  }
  const result = report!;
  const equity = input.equity ?? 10_000;
  const barMs = input.intervalMin * 60_000;
  const { allocation, overlap, continuation } = allocateReplay(
    scope.proposals,
    input.bases.length,
    input.notional ?? 6000,
    input.maxConcurrent ?? 4,
    input.entryPolicy === "evidence",
    input.entryPolicy === "evidence"
      ? {
          minPf: Math.max(
            1.35,
            input.evidence?.minPf ?? REPLAY_EVIDENCE.minPf,
            input.evidence?.lastPf ?? REPLAY_EVIDENCE.lastPf,
          ),
          recentMinPf: Math.max(
            1.25,
            input.evidence?.lastPf ?? REPLAY_EVIDENCE.lastPf,
          ),
          autoPf: input.evidence?.autoPf ?? REPLAY_EVIDENCE.autoPf,
          autoMargin: input.evidence?.autoMargin ?? REPLAY_EVIDENCE.autoMargin,
          minSamples: 12,
          maxSamples: 60,
          seeds: scope.continuationSeeds,
          floors: scope.continuationFloors,
        }
      : undefined,
  );
  const byExit = (a: ClosedTrade, b: ClosedTrade) =>
    a.exitBar - b.exitBar || a.entryBar - b.entryBar;
  const bookTrades = scope.proposals.sort(byExit);
  const stats = statsOf(bookTrades, equity);
  const firstHour = Math.floor(result.fwdFromTs / 3_600_000);
  const lastHour = Math.floor(result.toTs / 3_600_000);
  const entryHours = Array.from(
    { length: lastHour - firstHour + 1 },
    (_, index) => ({ hour: firstHour + index, orders: 0 }),
  );
  for (const trade of bookTrades)
    entryHours[
      Math.floor(scope.market.t[trade.entryBar]! / 3_600_000) - firstHour
    ]!.orders++;
  for (const trade of bookTrades) coverage[trade.base]!.allocated++;
  const book: SimReport["book"] = {
    ...stats,
    mode: bookTrades.length ? "coordinated" : "baseline",
    label: bookTrades.length
      ? `${coverage.filter((row) => row.allocated > 0).length} symbols allocated`
      : "FLAT",
  };
  const fills = (input.keepAll ? bookTrades : bookTrades.slice(-40)).map(
    (t) => ({
      entryTs: scope.market.t[t.entryBar]!,
      exitTs: scope.market.t[t.exitBar]!,
      base: input.bases[t.base]!,
      side: t.side,
      net: round2(t.net),
      reason: t.reason,
      lane: t.lane,
      notional: t.notional,
      stopRate: t.stopRate,
      targetRate: t.targetRate,
    }),
  );
  return {
    ...result,
    book,
    coordinated: bookTrades.length ? stats : null,
    candidates,
    passed,
    processed,
    excludedProfiles: [...excluded],
    baseline: statsOf(scope.baseline.sort(byExit), equity),
    symbolCoverage: coverage,
    exec: result.exec
      ? {
          ...result.exec,
          qualifiedLanes: passed,
          incomingLanes,
          insufficient,
          belowPf,
          overlap,
          allocation,
          continuation,
          end: summarizeEnd(result.exec.end?.short ?? 0, endBySymbol),
          incoming: statsOf(scope.execIncoming.sort(byExit), equity),
          passed: statsOf(scope.execPassed.sort(byExit), equity),
          executed: stats,
        }
      : undefined,
    equity: equityCurve(
      bookTrades,
      scope.market.t,
      result.fwdFromTs,
      result.toTs + barMs,
      equity,
    ),
    hours: hourRows(bookTrades),
    entryHours,
    fills,
    stages: [],
    gate: null,
    lanes: input.keepAll
      ? lanes
      : lanes
          .sort(
            (a, b) => b.fwdTrades - a.fwdTrades || b.preTrades - a.preTrades,
          )
          .slice(0, 16),
    notes: [
      `All ${coverage.length} symbols were walked through the final candle. Evidence belongs to one market, direction and exact config. Physical allocation runs once after all symbol candidates are collected.`,
      ...result.notes.filter((note) =>
        /^(Physical allocation|Replay holds|Booked round-trip|Stage Last-N|Realized continuation)/.test(
          note,
        ),
      ),
    ],
    headline: `${coverage.length}/${input.bases.length} symbols processed · ${stats.trades} trades · PF ${fmtPf(stats.pf)} · ${money(stats.net)}`,
  };
}

export function runSim(input: SimInput): SimReport {
  return finishScan(scanSymbols(input));
}

export async function runSimAsync(input: SimInput): Promise<SimReport> {
  const scan = scanSymbols(input);
  let sliceStarted = performance.now();
  for (;;) {
    const next = scan.next();
    if (next.done) return next.value;
    if (performance.now() - sliceStarted < 12) continue;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    sliceStarted = performance.now();
  }
}
