import type { Side, VenueId } from "./types.ts";

/** Position-count windows. Each stage is checked after the previous one, never as a nested window. */
export const LONG_NS = [10, 20, 30, 40] as const;
export const SHORT_NS = [6, 9, 12] as const;
export const LAST_NS = [1, 2, 3, 4, 5] as const;
export const DYN_RATIOS = [0.2, 0.3, 0.4, 0.5, 0.6] as const;

/** Per-type size tilt. Axis is the sleeve that must dominate; the others stay smaller. */
export const TYPE_VOLUME: Record<string, number> = {
  axis: 0.42,
  mom: 0.15,
  rsi: 0.14,
  sar: 0.13,
  brk: 0.12,
  eff: 0.12,
  macd: 0.11,
  sqz: 0.11,
  pull: 0.1,
  stretch: 0.1,
  retest: 0.1,
  rel: 0.09,
  xsec: 0.08,
  rev: 0.06,
  arb: 0.05,
};

/** Default Axis sleeve. Larger than every signal family so Axis owns the book. */
export const AXIS_VOLUME = 0.42;

export function snapStep(n: number, min: number, max: number, step: number): number {
  if (!Number.isFinite(n) || !(step > 0)) return min;
  const c = Math.max(min, Math.min(max, n));
  const steps = Math.round((c - min) / step);
  const hi = Math.floor((max - min) / step + 1e-9);
  const k = Math.max(0, Math.min(hi, steps));
  return Number((min + k * step).toFixed(10));
}

/** Gross wins equal gross losses. Below this the book is losing. Above it there is an edge. */
export const NEUTRAL_PF = 1;

/**
 * Newest block may sit a little under the full minimum.
 * It still has to clear breakeven. A factor of 1 is not a pass.
 */
export function lastFloor(minPf: number): number {
  const eased = Math.max(NEUTRAL_PF + 0.08, minPf - 0.1);
  return Math.min(minPf, eased);
}

export function clearsNeutral(pf: number | null, minPf: number): boolean {
  if (pf === null || pf !== pf) return false;
  if (pf === Number.POSITIVE_INFINITY) return true;
  if (!Number.isFinite(pf)) return false;
  return pf > NEUTRAL_PF && pf >= minPf;
}

export function profitFactorOf(nets: number[]): number | null {
  if (!nets.length) return null;
  let win = 0;
  let loss = 0;
  for (const n of nets) {
    if (!Number.isFinite(n)) return null;
    if (n > 0) win += n;
    else if (n < 0) loss -= n;
  }
  if (win === 0 && loss === 0) return null;
  if (loss === 0) return Number.POSITIVE_INFINITY;
  return win / loss;
}

export function pfFromPrefix(win: number[], loss: number[], count: number, n: number): number | null {
  if (n <= 0 || count < n) return null;
  return pfBetween(win, loss, count - n, count);
}

/** Profit factor of closes in [start, end). */
export function pfBetween(win: number[], loss: number[], start: number, end: number): number | null {
  if (end <= start || start < 0 || end > win.length - 0) return null;
  if (end >= win.length || start >= win.length) return null;
  const w = win[end]! - win[start]!;
  const l = loss[end]! - loss[start]!;
  if (w === 0 && l === 0) return null;
  if (l === 0) return Number.POSITIVE_INFINITY;
  return w / l;
}

export function effectiveMinPf(floor: number, samples: number, auto: boolean, margin = 0.04): number {
  return floor + (auto ? margin * Math.sqrt(12 / Math.max(1, samples)) : 0);
}

export interface StagePf {
  ok: boolean;
  stage: "long" | "short" | "last" | "open";
  passed: number;
  longPf: number | null;
  shortPf: number | null;
  lastPf: number | null;
}

/**
 * Three disjoint blocks, checked in order: long, then short, then last.
 * Last is the newest closes. Short is the block before that. Long is the block before short.
 * A later block is not consulted when an earlier one exists and fails.
 * `live` leaves a block unbound when there are not enough closes yet.
 */
export function sequentialStages(
  win: number[],
  loss: number[],
  count: number,
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  live: boolean,
  autoPf = false,
): StagePf {
  const lastStart = count - lastN;
  const shortStart = lastStart - shortN;
  const longStart = shortStart - longN;
  const out: StagePf = {
    ok: true,
    stage: "open",
    passed: 0,
    longPf: longStart >= 0 ? pfBetween(win, loss, longStart, shortStart) : null,
    shortPf: shortStart >= 0 ? pfBetween(win, loss, shortStart, lastStart) : null,
    lastPf: lastStart >= 0 ? pfBetween(win, loss, lastStart, count) : null,
  };
  const check = (pf: number | null, have: boolean, samples: number, stage: StagePf["stage"]) => {
    if (!out.ok) return;
    if (!have) {
      if (!live) {
        out.ok = false;
        out.stage = stage;
      }
      return;
    }
    if (pf === null || pf < effectiveMinPf(minPf, samples, autoPf)) {
      out.ok = false;
      out.stage = stage;
      return;
    }
    out.passed += 1;
  };
  check(out.longPf, longStart >= 0, longN, "long");
  check(out.shortPf, shortStart >= 0, shortN, "short");
  check(out.lastPf, lastStart >= 0, lastN, "last");
  return out;
}

export function prefixOf(nets: number[]): { win: number[]; loss: number[] } {
  const win = [0];
  const loss = [0];
  for (const n of nets) {
    win.push(win[win.length - 1]! + (n > 0 ? n : 0));
    loss.push(loss[loss.length - 1]! + (n < 0 ? -n : 0));
  }
  return { win, loss };
}

export function sequentialOnNets(
  nets: number[],
  longN: number,
  shortN: number,
  lastN: number,
  minPf: number,
  live: boolean,
  autoPf = false,
): StagePf {
  const { win, loss } = prefixOf(nets);
  return sequentialStages(win, loss, nets.length, longN, shortN, lastN, minPf, live, autoPf);
}

/**
 * ratio 1..10. Default 4.
 * The factor stays heavier than a pile of near-breakeven orders.
 * Once PF is already a real edge, extra orders outrank a hotter book with only a handful of closes.
 */
export function pfOrderScore(pf: number, orders: number, ratio: number): number {
  if (!(orders > 0) || !(pf > NEUTRAL_PF) || !Number.isFinite(pf)) return Number.NEGATIVE_INFINITY;
  const r = Math.min(10, Math.max(1, ratio));
  const capped = Math.min(pf, 1.8);
  const pfTerm = Math.log(capped);
  const edge = Math.min(0.8, pf - NEUTRAL_PF);
  const ordTerm = Math.log1p(Math.min(orders, 80)) / Math.log(11);
  return r * 0.55 * pfTerm + (11 - r) * 0.15 * ordTerm + 7.5 * edge * ordTerm;
}

/** taker + maker, plus slippage as a fraction of that sum. Default slip fraction is 0.20. */
export function positionCostRate(taker: number, maker: number, slipOfFees: number): number {
  const fees = Math.max(0, taker) + Math.max(0, maker);
  const slip = Math.max(0, slipOfFees) * fees;
  return fees + slip;
}

export function volumeMult(passedStages: number, typeRatio: number, cap = 1.75): number {
  return Math.min(cap, 1 + Math.max(0, passedStages) * Math.max(0, typeRatio));
}

/** Base size sits under the hard cap and only reaches it after the three axis stages pass. */
export function sizedFraction(maxPerTrade: number, passed: number, ratio: number): number {
  const capMult = 1 + 3 * Math.max(0, ratio);
  const base = maxPerTrade / capMult;
  return Math.min(maxPerTrade, Math.max(0, base * (1 + Math.max(0, passed) * ratio)));
}

/**
 * Axis notional. A higher axis volume fills more of the hard cap than a signal-family ratio.
 * Cold is already most of the cap. Two passed stages pin it.
 */
export function axisFraction(maxPerTrade: number, passed: number, axisVolume: number): number {
  if (!(maxPerTrade > 0)) return 0;
  const v = Math.min(0.6, Math.max(0, axisVolume));
  const cold = Math.min(0.94, 0.5 + v);
  const hot = cold + (1 - cold) * Math.min(1, Math.max(0, passed) / 2);
  return Math.min(maxPerTrade, maxPerTrade * Math.min(1, Math.max(0, hot)));
}

/**
 * Notional scales for a coordinated book. Index 0 is the Axis sleeve and keeps at least 68%.
 * Later sleeves add orders but do not outgrow Axis.
 */
export function sleeveScales(axisVolume: number, typeVolumes: number[]): number[] {
  if (!typeVolumes.length) return [];
  const vols = typeVolumes.map((v, i) => (i === 0 ? Math.max(axisVolume, v) : Math.max(0.04, v)));
  let sum = vols.reduce((a, b) => a + b, 0);
  if (vols.length > 1 && sum > 0 && vols[0]! / sum < 0.68) {
    const rest = sum - vols[0]!;
    const lead = 0.68 * sum;
    const scale = rest > 0 ? (sum - lead) / rest : 0;
    vols[0] = lead;
    for (let i = 1; i < vols.length; i++) vols[i] = vols[i]! * scale;
    sum = vols.reduce((a, b) => a + b, 0);
  }
  return vols.map((v, i) => {
    const share = sum > 0 ? v / sum : 0;
    const mult = volumeMult(3, i === 0 ? Math.max(axisVolume, v) : v);
    return Math.min(1.35, share * mult);
  });
}

export type TrailMode = "off" | "fixed" | "dyn";

/**
 * Fixed keeps the entry distance off the peak.
 * Dynamic extends that distance by `dynRatio` of the move from entry to peak (0.1 = 10%).
 */
export function trailStop(
  side: Side,
  entry: number,
  peak: number,
  baseDist: number,
  mode: TrailMode,
  dynRatio: number,
): number {
  const run = Math.abs(peak - entry);
  const dist = mode === "dyn" ? baseDist + Math.max(0, dynRatio) * run : baseDist;
  return side === "long" ? peak - dist : peak + dist;
}

export function tightenStop(side: Side, current: number, next: number): number {
  if (!Number.isFinite(next)) return current;
  if (side === "long") return Math.max(current, next);
  return Math.min(current, next);
}

export function arbPlan(
  bingx: number,
  bybit: number,
  costRate: number,
  minBps: number,
): { cheap: VenueId; rich: VenueId; bps: number; need: number } | null {
  if (!(bingx > 0) || !(bybit > 0)) return null;
  const mid = (bingx + bybit) / 2;
  const bps = (Math.abs(bingx - bybit) / mid) * 10_000;
  const need = Math.max(0, minBps) + Math.max(0, costRate) * 2 * 10_000;
  if (!(bps > need)) return null;
  const cheap: VenueId = bingx <= bybit ? "bingx" : "bybit";
  return { cheap, rich: cheap === "bingx" ? "bybit" : "bingx", bps, need };
}

export function betaOf(baseRets: number[], btcRets: number[]): number {
  const n = Math.min(baseRets.length, btcRets.length);
  if (n < 8) return 1;
  let mb = 0;
  let mc = 0;
  for (let i = 0; i < n; i++) {
    mb += baseRets[i]!;
    mc += btcRets[i]!;
  }
  mb /= n;
  mc /= n;
  let cov = 0;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const db = baseRets[i]! - mb;
    const dc = btcRets[i]! - mc;
    cov += db * dc;
    v += dc * dc;
  }
  if (!(v > 1e-12)) return 1;
  const b = cov / v;
  if (!Number.isFinite(b)) return 1;
  return Math.max(-1, Math.min(3, b));
}

export function btcIndication(
  baseRet: number,
  btcRet: number,
  beta: number,
): { side: Side | null; score: number; note: string } {
  if (!Number.isFinite(baseRet) || !Number.isFinite(btcRet)) return { side: null, score: 0, note: "flat" };
  const expected = beta * btcRet;
  const resid = baseRet - expected;
  const th = 0.0035;
  if (btcRet > 0.0015 && resid < -th) return { side: "long", score: -resid, note: "lag vs BTC" };
  if (btcRet < -0.0015 && resid > th) return { side: "short", score: resid, note: "rich vs BTC" };
  if (btcRet > 0.004 && baseRet > 0) return { side: "long", score: baseRet, note: "BTC confirms" };
  if (btcRet < -0.004 && baseRet < 0) return { side: "short", score: -baseRet, note: "BTC confirms down" };
  return { side: null, score: 0, note: "flat" };
}

/** Fade an extension only when BTC does not confirm it. */
export function reverseIndication(
  ret: number,
  btcRet: number,
  atrPct: number,
): { side: Side | null; score: number } {
  if (!Number.isFinite(ret) || !Number.isFinite(btcRet)) return { side: null, score: 0 };
  const th = Math.max(0.004, 1.1 * Math.max(0, atrPct));
  if (ret < -th && btcRet > -0.004) return { side: "long", score: Math.abs(ret) };
  if (ret > th && btcRet < 0.004) return { side: "short", score: Math.abs(ret) };
  return { side: null, score: 0 };
}
