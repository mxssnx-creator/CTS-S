import type { Side } from "./types.ts";

/** Frames the CTS-A-O / CTS-C / CTS-X books actually scored. */
export const MTF_MINUTES = [1, 5, 15, 30] as const;

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * Wilder RSI. Index i uses closes through i only.
 * The CTS-C momentum book enters as RSI leaves 35/65 with the trend, not as a fade.
 */
export function wilderRsi(close: number[], period: number): number[] {
  const out = new Array<number>(close.length).fill(Number.NaN);
  if (period < 2 || close.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = close[i]! - close[i - 1]!;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let ag = gain / period;
  let al = loss / period;
  const at = (i: number) => {
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  };
  at(period);
  for (let i = period + 1; i < close.length; i++) {
    const d = close[i]! - close[i - 1]!;
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
    at(i);
  }
  return out;
}

/** Kaufman efficiency. 1 is a straight trend, 0 is noise. CTS-C armed this from 0.30. */
export function efficiencyRatio(close: number[], period: number): number[] {
  const out = new Array<number>(close.length).fill(Number.NaN);
  if (period < 2) return out;
  for (let i = period; i < close.length; i++) {
    let path = 0;
    for (let j = i - period + 1; j <= i; j++) path += Math.abs(close[j]! - close[j - 1]!);
    if (path > 0) out[i] = Math.abs(close[i]! - close[i - period]!) / path;
  }
  return out;
}

/**
 * Parabolic SAR. dir +1 is long. Values at i use high/low through i.
 * Step 0.02 and 0.04 with a 0.10 cap are the CTS-C profiles that kept PF above 1.
 */
export function parabolicSar(
  high: number[],
  low: number[],
  step = 0.02,
  maxAf = 0.1,
): { sar: number[]; dir: number[] } {
  const n = high.length;
  const sar = new Array<number>(n).fill(Number.NaN);
  const dir = new Array<number>(n).fill(0);
  if (n < 3 || !(step > 0) || !(maxAf >= step)) return { sar, dir };
  let up = high[1]! >= high[0]!;
  let af = step;
  let ep = up ? high[1]! : low[1]!;
  let s = up ? low[0]! : high[0]!;
  sar[1] = s;
  dir[1] = up ? 1 : -1;
  for (let i = 2; i < n; i++) {
    s = s + af * (ep - s);
    if (up) {
      s = Math.min(s, low[i - 1]!, low[i - 2]!);
      if (low[i]! < s) {
        up = false;
        s = ep;
        ep = low[i]!;
        af = step;
      } else if (high[i]! > ep) {
        ep = high[i]!;
        af = Math.min(maxAf, af + step);
      }
    } else {
      s = Math.max(s, high[i - 1]!, high[i - 2]!);
      if (high[i]! > s) {
        up = true;
        s = ep;
        ep = high[i]!;
        af = step;
      } else if (low[i]! < ep) {
        ep = low[i]!;
        af = Math.min(maxAf, af + step);
      }
    }
    sar[i] = s;
    dir[i] = up ? 1 : -1;
  }
  return { sar, dir };
}

function ema(close: number[], period: number): number[] {
  const out = new Array<number>(close.length).fill(Number.NaN);
  if (!close.length || period < 1) return out;
  const k = 2 / (period + 1);
  let prev = close[0] ?? 0;
  out[0] = prev;
  for (let i = 1; i < close.length; i++) {
    prev = close[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** MACD 12/26/9. Signal starts once the slow EMA exists. Crosses are read on closed bars. */
export function macdLines(close: number[]): { macd: number[]; sig: number[] } {
  const fast = ema(close, 12);
  const slow = ema(close, 26);
  const macd = close.map((_, i) => {
    const a = fast[i]!;
    const b = slow[i]!;
    return Number.isFinite(a) && Number.isFinite(b) ? a - b : Number.NaN;
  });
  const sig = new Array<number>(close.length).fill(Number.NaN);
  const k = 2 / 10;
  let prev = Number.NaN;
  let warm = 0;
  for (let i = 0; i < macd.length; i++) {
    const v = macd[i]!;
    if (!Number.isFinite(v)) continue;
    if (!Number.isFinite(prev)) {
      prev = v;
      warm = 1;
      continue;
    }
    prev = v * k + prev * (1 - k);
    warm += 1;
    if (warm >= 9) sig[i] = prev;
  }
  return { macd, sig };
}

/**
 * Collapse `fromMin` bars into `toMin` bars.
 * The last bucket is kept only when the tape has reached its end, so an open higher-timeframe bar is never used.
 */
export function resampleCandles<T extends Bar>(bars: T[], fromMin: number, toMin: number): T[] {
  if (!(fromMin > 0) || !(toMin >= fromMin) || toMin % fromMin !== 0) return [];
  if (toMin === fromMin) return bars.slice();
  const span = toMin * 60_000;
  const fromMs = fromMin * 60_000;
  const out: T[] = [];
  let bucket = Number.NaN;
  let cur: T | null = null;
  const flush = (closed: boolean) => {
    if (cur && closed) out.push(cur);
    cur = null;
  };
  for (const bar of bars) {
    const id = Math.floor(bar.t / span);
    if (cur && id !== bucket) flush(true);
    bucket = id;
    if (!cur) cur = { ...bar };
    else {
      cur.h = Math.max(cur.h, bar.h);
      cur.l = Math.min(cur.l, bar.l);
      cur.c = bar.c;
    }
  }
  if (cur && Number.isFinite(bucket)) {
    const lastT = bars[bars.length - 1]?.t ?? 0;
    flush(lastT + fromMs >= (bucket + 1) * span);
  }
  return out;
}

/** Live mid buffer. Same RSI-extreme momentum and efficiency rules, on whatever prints we already have. */
export function indicationsFromMids(mids: number[]): { side: Side; score: number; kind: string }[] {
  if (mids.length < 12) return [];
  const found: { side: Side; score: number; kind: string }[] = [];
  const rsi = wilderRsi(mids, 8);
  const prev = rsi[rsi.length - 2];
  const now = rsi[rsi.length - 1];
  if (Number.isFinite(prev) && Number.isFinite(now)) {
    if (prev! <= 35 && now! > 35) found.push({ side: "long", score: (now! - 35) / 100, kind: "rsi" });
    if (prev! >= 65 && now! < 65) found.push({ side: "short", score: (65 - now!) / 100, kind: "rsi" });
  }
  const er = efficiencyRatio(mids, 8);
  const e = er[er.length - 1];
  const base = mids[mids.length - 9];
  const last = mids[mids.length - 1];
  if (Number.isFinite(e) && base && base > 0 && last && last > 0) {
    const chg = last / base - 1;
    if (e! >= 0.3 && chg > 0.001) found.push({ side: "long", score: e!, kind: "eff" });
    if (e! >= 0.3 && chg < -0.001) found.push({ side: "short", score: e!, kind: "eff" });
  }
  return found;
}

export function indicationFromMids(mids: number[]) {
  return indicationsFromMids(mids)[0] ?? null;
}

/**
 * Live read of the CTS pack on closed 1-minute bars.
 * 1m enters only when the last closed 5m and 15m bars agree. 15m can enter when 30m agrees.
 * The open minute must already have been dropped by the caller.
 */
export function packSidesFromBars(bars: Bar[]): { side: Side; score: number; kind: string }[] {
  if (bars.length < 80) return [];
  const dirOf = (frame: number): Side | null => {
    const rows = resampleCandles(bars, 1, frame);
    if (rows.length < 12) return null;
    const i = rows.length - 1;
    const close = rows.map((b) => b.c);
    const high = rows.map((b) => b.h);
    const low = rows.map((b) => b.l);
    const sar = parabolicSar(high, low, 0.02, 0.1).dir[i];
    const rsi = wilderRsi(close, 8);
    const prev = rsi[i - 1];
    const now = rsi[i];
    const er = efficiencyRatio(close, 10)[i];
    const older = close[i - 10];
    let rsiSide: Side | null = null;
    if (Number.isFinite(prev) && Number.isFinite(now)) {
      if ((prev! <= 35 && now! > 35) || (now! > 55 && now! >= prev!)) rsiSide = "long";
      else if ((prev! >= 65 && now! < 65) || (now! < 45 && now! <= prev!)) rsiSide = "short";
    }
    let effSide: Side | null = null;
    if (Number.isFinite(er) && older && older > 0 && er! >= 0.3) {
      if (close[i]! > older) effSide = "long";
      else if (close[i]! < older) effSide = "short";
    }
    const sarSide: Side | null = sar === 1 ? "long" : sar === -1 ? "short" : null;
    const votes = [sarSide, rsiSide, effSide];
    const long = votes.filter((v) => v === "long").length;
    const short = votes.filter((v) => v === "short").length;
    if (long >= 2 && long > short) return "long";
    if (short >= 2 && short > long) return "short";
    return null;
  };
  const one = dirOf(1);
  const five = dirOf(5);
  const fifteen = dirOf(15);
  const thirty = dirOf(30);
  const found: { side: Side; score: number; kind: string }[] = [];
  if (one && one === five && one === fifteen) {
    if (thirty === one) found.push({ side: one, score: 0.9, kind: "mtf 1+5+15+30" });
    found.push({ side: one, score: 0.7, kind: "mtf 1+5+15" });
  }
  if (fifteen && fifteen === thirty) found.push({ side: fifteen, score: 0.6, kind: "mtf 15+30" });
  return found;
}

export function packSideFromBars(bars: Bar[]) {
  return packSidesFromBars(bars)[0] ?? null;
}

/** Wilder directional movement. Each index uses only bars through that index. */
export function directionalMovement(high: number[], low: number[], close: number[], period = 14) {
  const adx = new Float64Array(close.length).fill(NaN);
  const direction = new Int8Array(close.length);
  if (!Number.isInteger(period) || period < 2) return { adx, direction };
  let tr = 0;
  let plus = 0;
  let minus = 0;
  let dx = 0;
  for (let i = 1; i < close.length; i++) {
    const up = high[i]! - high[i - 1]!;
    const down = low[i - 1]! - low[i]!;
    const range = Math.max(high[i]! - low[i]!, Math.abs(high[i]! - close[i - 1]!), Math.abs(low[i]! - close[i - 1]!));
    const smoothing = i <= period ? 1 : (period - 1) / period;
    tr = tr * smoothing + range;
    plus = plus * smoothing + (up > down && up > 0 ? up : 0);
    minus = minus * smoothing + (down > up && down > 0 ? down : 0);
    if (i < period) continue;
    direction[i] = Math.sign(plus - minus);
    const total = plus + minus;
    const value = tr > 0 && total > 0 ? 100 * Math.abs(plus - minus) / total : 0;
    if (i < 2 * period) {
      dx += value;
      if (i === 2 * period - 1) adx[i] = dx / period;
    } else {
      adx[i] = (adx[i - 1]! * (period - 1) + value) / period;
    }
  }
  return { adx, direction };
}
