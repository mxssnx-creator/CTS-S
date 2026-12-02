import type { Lean, MarketMode, Side } from "./types.ts";

export interface Level {
  price: number;
  qty: number;
}

export interface WalkResult {
  ok: boolean;
  reason: string;
  vwap: number;
  filled: number;
  worst: number;
  slip: number;
}

/** Dollars per minute. Matches the worked example: 0.0155 on the published inputs. */
export function edgeScoreDollars(
  p: number,
  tpDollar: number,
  slDollar: number,
  fee: number,
  margin: number,
  holdMin: number,
): number {
  const hold = Math.max(holdMin, 1e-9);
  const m = Math.max(margin, 1e-9);
  return (p * tpDollar - (1 - p) * slDollar - fee) / (m * hold);
}

export function edgeFromRisk(opts: {
  p: number;
  margin: number;
  leverage: number;
  stopLoss: number;
  tp1: number;
  feeRate: number;
  holdMin: number;
  echo: number;
  echoMaxWeight: number;
}): { base: number; score: number } {
  const notional = opts.margin * opts.leverage;
  const base = edgeScoreDollars(
    opts.p,
    notional * opts.tp1,
    notional * opts.stopLoss,
    notional * opts.feeRate * 2,
    opts.margin,
    opts.holdMin,
  );
  if (base <= 0) return { base, score: base };
  const echo = clamp01(opts.echo);
  const w = Math.min(0.15, Math.max(0, opts.echoMaxWeight));
  return { base, score: base * (1 + w * echo) };
}

/** Quality gate. Weights are the ones that reproduce 0.7625 / 0.560 / 0.409. */
export function qualityScore(parts: {
  gap: number;
  liq: number;
  speed: number;
  whales: number;
  echo: number;
}): number {
  return (
    parts.gap * 0.3 +
    parts.liq * 0.2 +
    parts.speed * 0.2 +
    parts.whales * 0.15 +
    parts.echo * 0.15
  );
}

export function qualityWithoutEchoAndWhales(parts: {
  gap: number;
  liq: number;
  speed: number;
}): number {
  return parts.gap * 0.3 + parts.liq * 0.2 + parts.speed * 0.2;
}

export function hawkesLambda(
  timesMs: number[],
  nowMs: number,
  mu: number,
  alpha: number,
  beta: number,
): number {
  let s = mu;
  for (const t of timesMs) {
    const dt = (nowMs - t) / 1000;
    if (dt < 0 || dt > 180) continue;
    s += alpha * Math.exp(-beta * dt);
  }
  return s;
}

/** Fit mu as the calm rate, beta on a small grid, alpha as leftover intensity. */
export function fitHawkes(timesMs: number[], nowMs: number): {
  mu: number;
  alpha: number;
  beta: number;
  lambda: number;
} {
  const windowS = 180;
  const recent = timesMs.filter((t) => nowMs - t <= windowS * 1000 && t <= nowMs);
  const mu = recent.length / windowS;
  const betas = [0.2, 0.5, 1];
  let best = { beta: 0.5, err: Number.POSITIVE_INFINITY, alpha: 0.4 };
  for (const beta of betas) {
    const alpha = mu > 0 ? Math.min(2, mu * 0.8) : 0.2;
    const lambda = hawkesLambda(recent, nowMs, mu, alpha, beta);
    const err = Math.abs(lambda - Math.max(mu, recent.length / 30));
    if (err < best.err) best = { beta, err, alpha };
  }
  const lambda = hawkesLambda(recent, nowMs, mu, best.alpha, best.beta);
  return { mu, alpha: best.alpha, beta: best.beta, lambda };
}

export function marketModeOf(
  btc1h: number | null,
  sol1h: number | null,
  carefulBtc: number,
  noBuysBtc: number,
  noBuysSol: number,
): MarketMode {
  if (btc1h === null || sol1h === null) return "UNKNOWN";
  if (btc1h <= noBuysBtc || sol1h <= noBuysSol) return "NO_BUYS";
  if (btc1h <= carefulBtc) return "CAREFUL";
  return "CALM";
}

export function sizeMargin(
  equity: number,
  requestedPct: number,
  maxPct: number,
  careful: boolean,
  carefulCap: number,
): { margin: number; note: string } {
  const cap = careful ? Math.min(maxPct, carefulCap) : maxPct;
  const asked = equity * requestedPct;
  const capped = equity * cap;
  const margin = Math.max(0, Math.min(asked, capped));
  if (requestedPct > cap + 1e-9) {
    return { margin, note: `size ${(requestedPct * 100).toFixed(0)}% > ${(cap * 100).toFixed(0)}%` };
  }
  return { margin, note: `size ${(cap * 100).toFixed(0)}%` };
}

export function walkBook(
  side: "buy" | "sell",
  qty: number,
  levels: Level[],
  maxSlip: number,
  touch: number,
): WalkResult {
  if (!Number.isFinite(qty) || qty <= 0) {
    return { ok: false, reason: "qty unknown", vwap: 0, filled: 0, worst: 0, slip: 0 };
  }
  if (!levels.length || !Number.isFinite(touch) || touch <= 0) {
    return { ok: false, reason: "book unknown", vwap: 0, filled: 0, worst: 0, slip: 0 };
  }
  const limit = side === "buy" ? touch * (1 + maxSlip) : touch * (1 - maxSlip);
  let left = qty;
  let notional = 0;
  let filled = 0;
  let worst = levels[0]?.price ?? 0;
  for (const lvl of levels) {
    if (left <= 1e-12) break;
    if (side === "buy" && lvl.price > limit + 1e-9) break;
    if (side === "sell" && lvl.price < limit - 1e-9) break;
    const take = Math.min(left, Math.max(0, lvl.qty));
    if (take <= 0) continue;
    notional += take * lvl.price;
    filled += take;
    left -= take;
    worst = lvl.price;
  }
  if (filled <= 0) {
    return { ok: false, reason: `slip over ${(maxSlip * 100).toFixed(0)}%`, vwap: 0, filled: 0, worst: 0, slip: 1 };
  }
  const vwap = notional / filled;
  const slip = side === "buy" ? (vwap - touch) / touch : (touch - vwap) / touch;
  return { ok: true, reason: "filled", vwap, filled, worst, slip };
}

export interface DecisionInput {
  now: number;
  killed: boolean;
  pauseUntil: number;
  marketMode: MarketMode;
  openCount: number;
  maxOpen: number;
  dayPnlPct: number;
  dailyLossLimit: number;
  equity: number;
  requestedPct: number;
  maxPerTrade: number;
  carefulCap: number;
  leverage: number;
  stopLoss: number;
  tp1: number;
  feeRate: number;
  holdMin: number;
  echo: number;
  echoMaxWeight: number;
  spreadBps: number | null;
  maxSpreadBps: number;
  bookAgeMs: number | null;
  funding: number | null;
  depthOk: boolean | null;
  indexDev: number | null;
  hound: Lean;
  houndP: number | null;
  shadow: Lean;
  shadowP: number | null;
  alarmVeto: boolean;
  alarmReason: string;
  quality: number | null;
  gate: number;
  clockSkewMs: number | null;
  lessons: { field: string; op: ">"; value: number; id: number }[];
  features: Record<string, number>;
}

export interface Decision {
  action: "FIRE" | "SKIP" | "REJECTED" | "LESSON";
  reason: string;
  side?: Side;
  margin?: number;
  p?: number;
  score?: number;
  lessonId?: number;
}

export function decide(i: DecisionInput): Decision {
  if (i.killed) return { action: "REJECTED", reason: "kill switch on" };
  if (i.clockSkewMs === null || Math.abs(i.clockSkewMs) > 2000) {
    return { action: "REJECTED", reason: "clock drift unknown or over 2s" };
  }
  if (i.pauseUntil > i.now) return { action: "SKIP", reason: "loss streak pause" };
  if (i.marketMode === "UNKNOWN") return { action: "REJECTED", reason: "market mode unknown" };
  if (i.marketMode === "NO_BUYS") return { action: "SKIP", reason: "NO BUYS" };
  if (i.dayPnlPct <= -i.dailyLossLimit) return { action: "REJECTED", reason: "daily loss limit" };
  if (i.openCount >= i.maxOpen) return { action: "SKIP", reason: `${i.openCount} positions open` };
  if (i.bookAgeMs === null) return { action: "REJECTED", reason: "book unknown" };
  if (i.bookAgeMs > 2000) return { action: "REJECTED", reason: `stale book ${i.bookAgeMs}ms` };
  if (i.spreadBps === null) return { action: "REJECTED", reason: "spread unknown" };
  if (i.spreadBps > i.maxSpreadBps) {
    return { action: "REJECTED", reason: `spread ${i.spreadBps.toFixed(2)} bps > ${i.maxSpreadBps}` };
  }
  if (i.funding === null) return { action: "REJECTED", reason: "funding unknown" };
  if (Math.abs(i.funding) > 0.001) {
    return { action: "REJECTED", reason: `funding ${(i.funding * 100).toFixed(3)}%` };
  }
  if (i.indexDev === null) return { action: "REJECTED", reason: "index unknown" };
  if (Math.abs(i.indexDev) > 0.005) {
    return { action: "REJECTED", reason: `index dev ${(i.indexDev * 100).toFixed(2)}%` };
  }
  if (i.depthOk === null) return { action: "REJECTED", reason: "depth unknown" };
  if (!i.depthOk) return { action: "REJECTED", reason: "thin book" };
  if (i.alarmVeto) return { action: "REJECTED", reason: i.alarmReason || "ALARM veto" };

  const votes: { lean: Lean; p: number | null }[] = [
    { lean: i.hound, p: i.houndP },
    { lean: i.shadow, p: i.shadowP },
  ];
  const sided = votes.filter((v) => v.lean !== "neutral");
  const longs = sided.filter((v) => v.lean === "long");
  const shorts = sided.filter((v) => v.lean === "short");
  if (sided.length === 0 || longs.length === shorts.length) {
    return { action: "SKIP", reason: "no majority" };
  }
  const side: Side = longs.length > shorts.length ? "long" : "short";
  const winners = side === "long" ? longs : shorts;
  const ps = winners.map((v) => v.p).filter((p): p is number => p !== null && p > 0 && p < 1);
  if (!ps.length) return { action: "SKIP", reason: "lean unknown" };
  const p = ps.reduce((a, b) => a + b, 0) / ps.length;

  const careful = i.marketMode === "CAREFUL";
  const sized = sizeMargin(i.equity, i.requestedPct, i.maxPerTrade, careful, i.carefulCap);
  if (sized.margin <= 0) return { action: "SKIP", reason: "size 0" };

  const { score } = edgeFromRisk({
    p,
    margin: sized.margin,
    leverage: i.leverage,
    stopLoss: i.stopLoss,
    tp1: i.tp1,
    feeRate: i.feeRate,
    holdMin: i.holdMin,
    echo: i.echo,
    echoMaxWeight: i.echoMaxWeight,
  });
  if (score <= 0) return { action: "SKIP", reason: `edge ${score.toFixed(4)} < 0` };
  if (i.quality !== null && i.quality < i.gate) {
    return { action: "SKIP", reason: `gate ${i.quality.toFixed(3)} < ${i.gate}` };
  }

  for (const lesson of i.lessons) {
    const value = i.features[lesson.field];
    if (value === undefined) continue;
    if (lesson.op === ">" && value > lesson.value) {
      return {
        action: "LESSON",
        reason: `${lesson.field} ${value.toFixed(2)} > ${lesson.value}`,
        lessonId: lesson.id,
      };
    }
  }

  const gateNote = i.quality === null ? "gap unknown" : `gate ${i.quality.toFixed(3)}`;
  return {
    action: "FIRE",
    reason: `${sized.note} · p ${p.toFixed(2)} · score ${score.toFixed(4)} · ${gateNote}`,
    side,
    margin: sized.margin,
    p,
    score,
  };
}

export function proposeLesson(
  features: Record<string, number>,
  active: { field: string; value: number }[],
): { ok: true; field: string; value: number; text: string } | { ok: false; reason: string } {
  const spread = features.spread_bps;
  if (spread === undefined || !Number.isFinite(spread)) {
    return { ok: false, reason: "loss had no spread, lesson thrown away" };
  }
  const value = Math.max(0.5, Math.round(spread * 0.85 * 100) / 100);
  if (!(spread > value)) return { ok: false, reason: "check would not have caught the loss" };
  const prev = active.find((a) => a.field === "spread_bps");
  if (prev && value >= prev.value) {
    return { ok: false, reason: "lesson would loosen a limit" };
  }
  return {
    ok: true,
    field: "spread_bps",
    value,
    text: `Spread was almost the limit and the trade lost. Block spread_bps > ${value}.`,
  };
}

export function refuseLooser(existingValue: number, nextValue: number): boolean {
  return nextValue >= existingValue;
}

export function parseGoLive(phrase: string): { ok: true; amount: number } | { ok: false; say: string } {
  const m = phrase.trim().match(/^go live, max \$(\d+(?:\.\d+)?)$/i);
  if (!m) {
    return { ok: false, say: "That is not the go-live phrase. We stay in PAPER." };
  }
  const amount = Number(m[1]);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, say: "That is not the go-live phrase. We stay in PAPER." };
  }
  return { ok: true, amount };
}

export function shouldDailyKill(dayPnlPct: number, limit: number): boolean {
  return dayPnlPct <= -Math.abs(limit);
}

export function nextStreak(streak: number, lost: boolean, limit: number): { streak: number; pause: boolean } {
  if (!lost) return { streak: 0, pause: false };
  const n = streak + 1;
  return { streak: n, pause: n >= limit };
}

export function stopPrice(side: Side, entry: number, stopLoss: number): number {
  if (side === "long") return entry * (1 - stopLoss);
  return entry * (1 + stopLoss);
}

export function upnl(side: Side, entry: number, mark: number, qty: number): number {
  if (side === "long") return (mark - entry) * qty;
  return (entry - mark) * qty;
}

export function paperNet(rawPnl: number, fee: number): number {
  return rawPnl - fee;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function roundQty(price: number, qty: number): number {
  const step = price >= 10_000 ? 0.001 : price >= 100 ? 0.01 : price >= 1 ? 0.1 : price >= 0.1 ? 1 : 10;
  const n = Math.floor(qty / step) * step;
  return Number(n.toFixed(8));
}

export function spreadBps(bid: number, ask: number): number | null {
  if (!(bid > 0) || !(ask > 0) || ask < bid) return null;
  const mid = (bid + ask) / 2;
  return ((ask - bid) / mid) * 10_000;
}

export function hhmmss(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
