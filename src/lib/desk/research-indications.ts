import type { Side } from './types.ts';

export const NEW_SIGNALS = [
  'fibonacci', 'retracement-control', 'double-turn', 'channel', 'forecast', 'bollinger-stoch', 'trend-combo',
  'swing-reclaim', 'inside-expansion', 'forecast-persistence',
] as const;
export type Experiment = typeof NEW_SIGNALS[number];

export function researchDirection(type: Experiment, lookback: number,
  closes: number[], highs: number[], lows: number[], bar: number,
  atr: number, fast: number, slow: number): Side | null {
  const end = bar - 1;
  const previous = closes[end - 1]!;
  const price = closes[end]!;
  const start = end - lookback;
  if (start < 1 || !(atr > 0) || !(price > 0)) return null;
  if (type === 'inside-expansion') {
    const parent = end - 2;
    const inside = end - 1;
    const upper = highs[parent]!;
    const lower = lows[parent]!;
    if (highs[inside]! > upper || lows[inside]! < lower ||
        highs[inside]! - lows[inside]! > .65 * (upper - lower) ||
        upper - lower > 2 * atr) return null;
    const trend = previous - closes[start]!;
    if (fast > slow && trend > 0 && price > upper && price - upper <= atr) return 'long';
    if (fast < slow && trend < 0 && price < lower && lower - price <= atr) return 'short';
    return null;
  }
  if (type === 'forecast-persistence') {
    const drift = (previous - closes[start]!) / (lookback - 1);
    const estimate = previous + 4 * drift;
    if (fast > slow && estimate - price > .65 * atr && price > previous) return 'long';
    if (fast < slow && price - estimate > .65 * atr && price < previous) return 'short';
    return null;
  }
  let high = -Infinity;
  let low = Infinity;
  let mean = 0;
  let squares = 0;
  let xTimesY = 0;
  let path = 0;
  for (let j = start; j < end; j++) {
    high = Math.max(high, highs[j]!);
    low = Math.min(low, lows[j]!);
    const y = closes[j]! - previous;
    mean += y;
    squares += y * y;
    xTimesY += (j - start) * y;
    if (j > start) path += Math.abs(closes[j]! - closes[j - 1]!);
  }
  const span = high - low;
  if (!(span > 0)) return null;
  const up = fast > slow;
  const down = fast < slow;
  const n = lookback;
  const midpoint = (n - 1) / 2;
  const slope = (xTimesY - midpoint * mean) / (n * (n * n - 1) / 12);
  const average = previous + mean / n;
  const deviation = Math.sqrt(Math.max(0, squares / n - (mean / n) ** 2));
  if (type === 'swing-reclaim') {
    if (span < 2 * atr) return null;
    if (lows[end]! < low && price > low + .15 * atr && price > previous && !down) return 'long';
    if (highs[end]! > high && price < high - .15 * atr && price < previous && !up) return 'short';
    return null;
  }
  if (type === 'fibonacci' || type === 'retracement-control') {
    const ratios = type === 'fibonacci' ? [0.382, 0.50, 0.618] : [0.425, 0.55, 0.675];
    const ratio = ratios[lookback === 8 ? 0 : lookback === 16 ? 1 : 2]!;
    if (span < 2 * atr) return null;
    const support = high - span * ratio;
    const resistance = low + span * ratio;
    if (up && previous <= support && price > support && price - support < 0.8 * atr) return 'long';
    if (down && previous >= resistance && price < resistance && resistance - price < 0.8 * atr) return 'short';
  } else if (type === 'double-turn') {
    const recentHigh = highs[end]!;
    const recentLow = lows[end]!;
    if (span < 2 * atr) return null;
    if (Math.abs(recentLow - low) <= .25 * atr && price >= low + .75 * atr && price > previous) return 'long';
    if (Math.abs(recentHigh - high) <= .25 * atr && price <= high - .75 * atr && price < previous) return 'short';
  } else if (type === 'channel') {
    const fitted = average + slope * (n - midpoint);
    if (slope > .04 * atr && price > fitted - .5 * atr && previous < fitted - .5 * atr && up) return 'long';
    if (slope < -.04 * atr && price < fitted + .5 * atr && previous > fitted + .5 * atr && down) return 'short';
  } else if (type === 'forecast') {
    const estimate = average + slope * (n + 3 - midpoint);
    if (slope > 0 && estimate - price > .65 * atr && price > previous && up) return 'long';
    if (slope < 0 && price - estimate > .65 * atr && price < previous && down) return 'short';
  } else if (type === 'bollinger-stoch') {
    if (!(deviation > 0) || Math.abs(fast - slow) > 1.1 * atr) return null;
    const k = (price - low) / span;
    if (previous < average - 1.6 * deviation && price > previous && k < .33) return 'long';
    if (previous > average + 1.6 * deviation && price < previous && k > .67) return 'short';
  } else {
    const move = previous - closes[start]!;
    if (!(path > 0) || Math.abs(move / path) < .35) return null;
    if (up && slope > .06 * atr && move > 0 && price > previous) return 'long';
    if (down && slope < -.06 * atr && move < 0 && price < previous) return 'short';
  }
  return null;
}
