import { FEE_RATE, DEFAULT_SETTINGS, clampSettings } from "./settings";
import { runSelfTests } from "./selftest";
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
  bingxHourly,
  bingxTickers,
  bingxTime,
  bingxTrades,
  bybitBook,
  bybitProbe,
  bybitSigned,
  bybitTrades,
  readBingxBalance,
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
  openedTs: number;
  fundingAtEntry: number;
  fees: number;
  peak: number;
  blindSince: number;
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
  funding: Record<string, { rate: number; mark: number; index: number; ts: number }>;
  btc1h: number | null;
  sol1h: number | null;
  clockSkewMs: number | null;
  keys: Partial<Record<VenueId, KeyPair>>;
  notes: string[];
  startedTs: number;
  lastTickTs: number;
  cursor: number;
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
  seen: Set<string>;
  firstFillDay: string;
  lock: boolean;
}

const AGENTS: AgentId[] = ["HOUND", "VAULT", "FLASH", "SHADOW", "ALARM", "CASHOUT", "ECHO", "CHIEF"];

function blankVenue(): VenueRt {
  return { ok: false, lastTs: 0, latencyMs: null, error: "unknown", last4: "", quotes: {} };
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
    cursor: 0,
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
    seen: new Set(),
    firstFillDay: "",
    lock: false,
  };
}

function bag(): { desk: Desk; timer?: ReturnType<typeof setInterval> } {
  const g = globalThis as unknown as { __cts?: { desk: Desk; timer?: ReturnType<typeof setInterval> } };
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

function keyOf(venue: VenueId, base: Base): string {
  return `${venue}:${base}`;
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

async function tick() {
  const d = desk();
  if (d.lock) return;
  d.lock = true;
  try {
    const now = Date.now();
    rollDay(d, now);
    if (now - d.lastClock > 10_000) await refreshClock(d);
    if (now - d.lastTicker > 2500) await refreshBingx(d);
    if (now - d.lastKline > 60_000) await refreshHours(d);
    if (now - d.lastBybit > 30_000) await refreshBybit(d);
    const base = BASES[d.cursor % BASES.length]!;
    d.cursor += 1;
    await pollTape(d, "bingx", base);
    if (d.bybit.ok) await pollTape(d, "bybit", base);
    await managePositions(d);
    await consider(d, base);
    archiveLessons(d);
    if (now - d.lastSample > 15_000) {
      d.equityCurve.push({ t: Date.now(), e: round2(equityOf(d)) });
      if (d.equityCurve.length > 240) d.equityCurve.splice(0, d.equityCurve.length - 240);
      d.lastSample = Date.now();
    }
    if (d.logs.length === 0 || Date.now() - d.logs[0]!.ts > 50_000) {
      log(d, "HEARTBEAT desk alive, waiting on the tape");
    }
    paintAgents(d);
    d.lastTickTs = Date.now();
  } catch (err) {
    d.dayErrors = true;
    log(d, `ERROR tick ${err instanceof Error ? err.message : "unknown"}`, "down");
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
    log(d, `ERROR clock drift ${d.clockSkewMs}ms · new entries stopped`, "down");
  }
}

async function refreshBingx(d: Desk) {
  const r = await bingxTickers(BASES);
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
  const btc = await bingxHourly("BTC");
  const sol = await bingxHourly("SOL");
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
  const r = venue === "bingx" ? await bingxTrades(base) : await bybitTrades(base);
  if ("error" in r) {
    log(d, `ERROR ${venue.toUpperCase()} ${base} trades ${r.error}`, "down");
    return;
  }
  const k = keyOf(venue, base);
  const buf = d.prints[k] ?? [];
  for (const t of r.trades) {
    const id = `${k}:${t.ts}:${t.price}:${t.qty}`;
    if (d.seen.has(id)) continue;
    d.seen.add(id);
    buf.push(t);
  }
  if (buf.length > 240) buf.splice(0, buf.length - 240);
  d.prints[k] = buf;
  if (d.seen.size > 5000) d.seen.clear();
}

function tapeLean(prints: TradePrint[]): { lean: "long" | "short" | "neutral"; p: number | null; echo: number; whales: number; lambda: number; mu: number } {
  const now = Date.now();
  const recent = prints.filter((t) => now - t.ts < 180_000);
  const buys = recent.filter((t) => t.buy);
  const sells = recent.filter((t) => !t.buy);
  const fitB = fitHawkes(buys.map((t) => t.ts), now);
  const fitS = fitHawkes(sells.map((t) => t.ts), now);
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
  const prev60 = prints.filter((t) => now - t.ts > 60_000 && now - t.ts <= 120_000).length;
  const echo = prev60 === 0 ? (last60 > 8 ? 0.4 : 0) : Math.max(0, Math.min(1, last60 / prev60 / 3));
  const quotes = recent.map((t) => t.quote).sort((a, b) => a - b);
  const med = quotes[Math.floor(quotes.length / 2)] ?? 0;
  const large = med > 0 ? recent.filter((t) => t.quote >= med * 8) : [];
  const largeBuy = large.filter((t) => t.buy).length;
  const largeSell = large.length - largeBuy;
  const whales = large.length >= 3 && (largeBuy >= 3 || largeSell >= 3) ? 1 : large.length ? 0.3 : 0;
  const lambda = Math.max(fitB.lambda, fitS.lambda);
  const mu = Math.max(fitB.mu, fitS.mu);
  return { lean, p, echo, whales, lambda, mu };
}

async function managePositions(d: Desk) {
  for (const p of [...d.positions]) {
    const mark = markPx(d, p.venue, p.base);
    if (mark === null) {
      if (!p.blindSince) p.blindSince = Date.now();
      if (Date.now() - p.blindSince >= d.settings.blindExitS * 1000) {
        log(d, `ERROR ${p.base} blind ${d.settings.blindExitS}s · book unknown, cannot mark a price`, "down");
        p.blindSince = Date.now();
      }
      continue;
    }
    p.blindSince = 0;
    if (p.side === "long") p.peak = Math.max(p.peak, mark);
    else p.peak = Math.min(p.peak, mark);
    const fund = d.funding[keyOf(p.venue, p.base)];
    if (fund && Date.now() - fund.ts < 60_000 && Math.sign(fund.rate) !== Math.sign(p.fundingAtEntry) && Math.abs(fund.rate) > 0.00005 && Math.abs(p.fundingAtEntry) > 0.00005) {
      await flatten(d, p, mark, "funding flip", "warn");
      continue;
    }
    const hitStop = p.side === "long" ? mark <= p.stop : mark >= p.stop;
    if (hitStop) {
      await flatten(d, p, mark, "stop", "down");
      continue;
    }
    const gain = p.side === "long" ? (mark - p.entry) / p.entry : (p.entry - mark) / p.entry;
    const tiers = [d.settings.tp1, d.settings.tp2, d.settings.tp3];
    if (p.tier < 3 && gain >= tiers[p.tier]!) {
      await takeTier(d, p, mark);
    } else if (p.tier >= 1) {
      const trailed = p.side === "long" ? p.peak * (1 - d.settings.stopLoss) : p.peak * (1 + d.settings.stopLoss);
      if (p.side === "long" && trailed > p.stop) p.stop = Math.max(trailed, p.entry);
      if (p.side === "short" && trailed < p.stop) p.stop = Math.min(trailed, p.entry);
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
    tape.whales > 0 ? `${base} large prints vs this tape · bonus ${tape.whales}` : `${base} no cluster · print tape, not wallets`,
    "run",
  );
  agent(d, "ECHO", `${base} echo ${tape.echo.toFixed(2)} · weight cap ${(d.settings.echoMaxWeight * 100).toFixed(0)}%`, "run");

  if (!q) {
    const reason = `${venue.toUpperCase()} ${base} quote unknown`;
    log(d, `REJECTED ${reason}`, "warn");
    countSkip(d, reason);
    agent(d, "VAULT", reason, "down");
    return;
  }
  const spr = spreadBps(q.bid, q.ask);
  if (tape.lean === "neutral") {
    const reason = `${base} no majority`;
    log(d, `SKIP ${venue.toUpperCase()} ${reason}`);
    countSkip(d, reason);
    agent(d, "VAULT", `${base} spread ${spr === null ? "unknown" : spr.toFixed(2) + " bps"} · waiting`, "idle");
    agent(d, "FLASH", "waiting", "wait");
    return;
  }

  const bookR = venue === "bingx" ? await bingxBook(base) : await bybitBook(base);
  const fundR = venue === "bingx" ? await bingxFunding(base) : { error: "bybit funding not read on this tick" as const };
  let book: Book | null = null;
  if (!("error" in bookR)) {
    book = bookR.book;
    d.books[keyOf(venue, base)] = book;
  }
  if (!("error" in fundR)) d.funding[keyOf(venue, base)] = fundR.funding;

  const touch = tape.lean === "long" ? q.ask : q.bid;
  const trialMargin = d.cash * (modeOf(d) === "CAREFUL" ? Math.min(d.settings.maxPerTrade, d.settings.carefulCap) : d.settings.maxPerTrade);
  const rawQty = touch > 0 ? roundQty(touch, (trialMargin * d.settings.leverage) / touch) : 0;
  const levels = book ? (tape.lean === "long" ? book.asks : book.bids) : [];
  const walk = walkBook(tape.lean === "long" ? "buy" : "sell", rawQty, levels, d.settings.maxSlippage, touch);
  const depthOk = book ? walk.ok && walk.filled >= rawQty * 0.999 : null;
  const fund = d.funding[keyOf(venue, base)];
  const indexDev = fund && fund.index > 0 ? (fund.mark - fund.index) / fund.index : null;
  const other = venue === "bingx" ? d.bybit.quotes[base] : d.bingx.quotes[base];
  let quality: number | null = null;
  if (other && other.last > 0 && q.last > 0) {
    const gap = Math.min(1, (Math.abs(other.last - q.last) / q.last) * 10_000 / 20);
    const liq = Math.min(1, ((q.bidQty * q.bid + q.askQty * q.ask) / 50_000));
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
  const input: DecisionInput = {
    now: Date.now(),
    killed: d.killed,
    pauseUntil: d.pauseUntil,
    marketMode: modeOf(d),
    openCount: d.positions.length,
    maxOpen: d.settings.maxOpen,
    dayPnlPct: d.dayStart > 0 ? (equityOf(d) - d.dayStart) / d.dayStart : 0,
    dailyLossLimit: d.settings.dailyLossLimit,
    equity: Math.max(0, d.cash),
    requestedPct: d.settings.maxPerTrade,
    maxPerTrade: d.settings.maxPerTrade,
    carefulCap: d.settings.carefulCap,
    leverage: d.settings.leverage,
    stopLoss: d.settings.stopLoss,
    tp1: d.settings.tp1,
    feeRate: FEE_RATE[venue],
    holdMin: d.settings.holdMin,
    echo: tape.echo,
    echoMaxWeight: d.settings.echoMaxWeight,
    spreadBps: spr,
    maxSpreadBps: d.settings.maxSpreadBps,
    bookAgeMs: book ? Date.now() - book.ts : null,
    funding: fund ? fund.rate : null,
    depthOk,
    indexDev,
    hound: tape.lean,
    houndP: tape.p,
    shadow: tape.whales >= 1 ? tape.lean : "neutral",
    shadowP: tape.whales >= 1 ? tape.p : null,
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
    countSkip(d, "already open");
    return;
  }
  const decision = decide(input);
  if (decision.action !== "FIRE" || !decision.side || !decision.margin) {
    const tone = decision.action === "REJECTED" ? "warn" : "info";
    log(d, `${decision.action} ${venue.toUpperCase()} ${base} ${decision.reason}`, tone);
    countSkip(d, decision.reason);
    agent(d, "VAULT", `${base} ${decision.reason}`, decision.action === "REJECTED" ? "down" : "idle");
    agent(d, "FLASH", "no order", "wait");
    if (decision.action === "LESSON" && decision.lessonId) {
      const lesson = d.lessons.find((l) => l.id === decision.lessonId);
      if (lesson) lesson.blocks += 1;
    }
    return;
  }
  if (!book || !walk.ok) {
    log(d, `REJECTED ${venue.toUpperCase()} ${base} book walk failed`, "warn");
    return;
  }
  const qty = roundQty(touch, walk.filled);
  if (!(qty > 0)) {
    log(d, `SKIP ${venue.toUpperCase()} ${base} size rounds to 0`);
    return;
  }
  const stop = stopPrice(decision.side, walk.vwap, d.settings.stopLoss);
  if (!(stop > 0)) {
    log(d, `ERROR ${base} stop missing · no trade`, "down");
    return;
  }
  const fee = walk.vwap * qty * FEE_RATE[venue];
  if (d.mode === "LIVE") {
    const live = await sendLive(d, venue, base, decision.side, qty);
    if ("error" in live) {
      log(d, `ERROR LIVE ${venue.toUpperCase()} ${base} ${live.error}`, "down");
      agent(d, "FLASH", live.error, "down");
      return;
    }
  }
  d.cash -= fee;
  d.fees += fee;
  const pos: Pos = {
    id: `p${d.seq++}`,
    venue,
    base,
    side: decision.side,
    qty,
    originalQty: qty,
    entry: walk.vwap,
    stop,
    margin: decision.margin,
    leverage: d.settings.leverage,
    tier: 0,
    openedTs: Date.now(),
    fundingAtEntry: fund?.rate ?? 0,
    fees: fee,
    peak: walk.vwap,
    blindSince: 0,
  };
  d.positions.push(pos);
  if (decision.side === "long") d.longs += 1;
  else d.shorts += 1;
  log(
    d,
    `FIRE ${venue.toUpperCase()} ${base} ${decision.side} qty ${qty} entry ${walk.vwap} stop ${stop.toFixed(4)} slip ${(walk.slip * 100).toFixed(3)}% ${decision.reason}`,
    "up",
  );
  agent(d, "VAULT", `${base} PASS spread ${spr?.toFixed(2)} bps`, "run");
  agent(d, "FLASH", `${d.mode} ${base} ${decision.side} stop set`, "run");
  agent(d, "ALARM", `watching ${d.positions.length}`, "run");
  if (d.firstFillDay !== d.dayKey) {
    d.firstFillDay = d.dayKey;
    const ping = `FIRST FILL ${d.mode} ${base} ${decision.side} entry ${walk.vwap}`;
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
): Promise<{ ok: true } | { error: string }> {
  if (d.liveMax === null) return { error: "live cap unknown" };
  if (equityOf(d) > d.liveMax * 1.02 && d.cash > d.liveMax) {
    return { error: "equity above the typed cap" };
  }
  if (venue === "bingx") {
    const keys = d.keys.bingx;
    if (!keys) return { error: "bingx key missing" };
    const { bingxMarketOrder } = await import("./venues.server");
    const r = await bingxMarketOrder({
      keys,
      base,
      side: side === "long" ? "BUY" : "SELL",
      qty,
      reduceOnly: false,
    });
    if ("error" in r) return r;
    if (r.avgPrice === null) return { error: `order ${r.orderId} fill price unknown` };
    return { ok: true };
  }
  const keys = d.keys.bybit;
  if (!keys) return { error: "bybit key missing" };
  const body = JSON.stringify({
    category: "linear",
    symbol: `${base}USDT`,
    side: side === "long" ? "Buy" : "Sell",
    orderType: "Market",
    qty: String(qty),
    reduceOnly: false,
  });
  const r = await bybitSigned({ keys, method: "POST", path: "/v5/order/create", body });
  if ("error" in r) return r;
  return { ok: true };
}

async function flatten(d: Desk, p: Pos, mark: number, why: string, tone: LogLine["tone"]) {
  const book = d.books[keyOf(p.venue, p.base)];
  const levels = book ? (p.side === "long" ? book.bids : book.asks) : [];
  const touch = p.side === "long" ? (mark) : mark;
  const walked = walkBook(p.side === "long" ? "sell" : "buy", p.qty, levels, d.settings.maxSlippage, touch);
  const px = walked.ok ? walked.vwap : mark;
  const slipNote = walked.ok ? `slip ${(walked.slip * 100).toFixed(2)}%` : "book walk unknown, last price";
  if (d.mode === "LIVE") {
    const err = await sendReduce(d, p);
    if (err) {
      log(d, `ERROR close ${p.base} ${err} · local book still shows the position`, "kill");
      return;
    }
  }
  const pnl = upnl(p.side, p.entry, px, p.qty);
  const fee = px * p.qty * FEE_RATE[p.venue];
  const net = pnl - fee;
  d.cash += net;
  d.fees += fee;
  d.realized += net;
  d.trades += 1;
  const lost = net < 0;
  if (lost) d.losses += 1;
  else d.wins += 1;
  const streak = nextStreak(d.lossStreak, lost, d.settings.lossStreakPause);
  d.lossStreak = streak.streak;
  if (streak.pause) {
    d.pauseUntil = Date.now() + d.settings.pauseMin * 60_000;
    log(d, `PAUSE ${d.settings.lossStreakPause} losses · ${d.settings.pauseMin} min`, "warn");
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
  log(d, `EXIT ${p.venue.toUpperCase()} ${p.base} ${p.side} ${net >= 0 ? "+" : ""}${net.toFixed(2)} ${why} · ${slipNote}`, tone);
  if (net <= -100) {
    const ping = `LOSS ${p.base} ${p.side} ${net.toFixed(2)} · ${why}`;
    d.notes.unshift(ping);
    agent(d, "CHIEF", ping, "down");
    log(d, `CHIEF ${ping}`, "down");
  }
  if (lost) {
    const features = { spread_bps: spreadBps(px, px * 1.0002) ?? 2 };
    const born = proposeLesson(
      features,
      d.lessons.filter((l) => l.status === "ACTIVE").map((l) => ({ field: l.field, value: l.value })),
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
  agent(d, "ALARM", `watching ${d.positions.length}`, d.positions.length ? "run" : "idle");
  agent(d, "CASHOUT", why === "stop" ? `${p.base} stopped` : `${p.base} ${why}`, tone === "down" ? "down" : "run");
}

async function takeTier(d: Desk, p: Pos, mark: number) {
  const frac = 1 / 3;
  const cut = roundQty(mark, Math.min(p.qty, p.originalQty * frac));
  if (!(cut > 0) || cut >= p.qty) {
    await flatten(d, p, mark, `tier ${p.tier + 1}`, "up");
    return;
  }
  const pnl = upnl(p.side, p.entry, mark, cut);
  const fee = mark * cut * FEE_RATE[p.venue];
  const net = pnl - fee;
  d.cash += net;
  d.fees += fee;
  d.realized += net;
  p.qty = roundQty(mark, p.qty - cut);
  p.tier += 1;
  if (p.tier === 1) p.stop = p.entry;
  log(d, `CASHOUT ${p.base} tier ${p.tier} sold ${cut} · ${net >= 0 ? "+" : ""}${net.toFixed(2)} · stop ${p.stop}`, "up");
  agent(d, "CASHOUT", `${p.base} tier ${p.tier} banked`, "run");
}

async function sendReduce(d: Desk, p: Pos): Promise<string | null> {
  if (p.venue === "bingx" && d.keys.bingx) {
    const { bingxMarketOrder } = await import("./venues.server");
    const r = await bingxMarketOrder({
      keys: d.keys.bingx,
      base: p.base,
      side: p.side === "long" ? "SELL" : "BUY",
      qty: p.qty,
      reduceOnly: true,
    });
    return "error" in r ? r.error : null;
  }
  if (p.venue === "bybit" && d.keys.bybit) {
    const body = JSON.stringify({
      category: "linear",
      symbol: `${p.base}USDT`,
      side: p.side === "long" ? "Sell" : "Buy",
      orderType: "Market",
      qty: String(p.qty),
      reduceOnly: true,
    });
    const r = await bybitSigned({ keys: d.keys.bybit, method: "POST", path: "/v5/order/create", body });
    return "error" in r ? r.error : null;
  }
  return "live key missing";
}

function tightenStops(d: Desk, pct: number) {
  for (const p of d.positions) {
    const mark = markPx(d, p.venue, p.base);
    if (mark === null) continue;
    if (p.side === "long") p.stop = Math.max(p.stop, mark * (1 - pct));
    else p.stop = Math.min(p.stop, mark * (1 + pct));
  }
  if (d.positions.length) log(d, `MODE stops tightened to ${(pct * 100).toFixed(0)}% on ${d.positions.length}`, "warn");
}

function archiveLessons(d: Desk) {
  const week = 7 * 24 * 3600 * 1000;
  for (const l of d.lessons) {
    if (l.status === "ACTIVE" && l.blocks === 0 && Date.now() - l.createdTs > week) {
      l.status = "ARCHIVED";
      log(d, `LESSON ${l.id} ARCHIVED · blocked nothing for 7 days`);
    }
  }
}

function paintAgents(d: Desk) {
  const mode = modeOf(d);
  if (d.agents.CHIEF.line === "warming up") {
    agent(d, "CHIEF", d.killed ? "kill switch is on" : `quiet · ${d.mode} · ${mode}`, d.killed ? "down" : "idle");
  }
  agent(d, "ALARM", d.positions.length ? `watching ${d.positions.length}` : "no open positions", d.positions.length ? "run" : "idle");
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
  log(d, `KILL SWITCH fired. Reason: ${reason}. Equity: ${equityOf(d).toFixed(2)}`, "kill");
  for (const p of [...d.positions]) {
    const mark = markPx(d, p.venue, p.base) ?? p.entry;
    await flatten(d, p, mark, "kill", "kill");
  }
  const ping = `KILL SWITCH fired. Reason: ${reason}. Positions closed: flat.`;
  d.notes.unshift(ping);
  agent(d, "CHIEF", ping, "down");
  agent(d, "FLASH", "stopped", "down");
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
    };
  });
  const skipTop = [...d.skipCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({ reason, count }));
  const notes = [
    "PAPER fills walk the live book and charge the venue taker fee.",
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
      { id: "bingx", ok: d.bingx.ok, lastTs: d.bingx.lastTs, latencyMs: d.bingx.latencyMs, error: d.bingx.error, last4: d.bingx.last4 },
      { id: "bybit", ok: d.bybit.ok, lastTs: d.bybit.lastTs, latencyMs: d.bybit.latencyMs, error: d.bybit.error, last4: d.bybit.last4 },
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
    quotes: BASES.map((base) => {
      const b = d.bingx.quotes[base];
      const y = d.bybit.quotes[base];
      return {
        base,
        bingx: b ? b.last : null,
        bybit: y ? y.last : null,
        bid: b ? b.bid : null,
        ask: b ? b.ask : null,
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

export async function handle(action: Record<string, unknown>): Promise<ActionResult> {
  ensureTimer();
  const d = desk();
  const kind = String(action.kind ?? "");
  try {
    if (kind === "kill") {
      await kill(d, "red KILL button");
      return { ok: true, say: "KILL SWITCH fired. Desk is quiet until you type restart.", snapshot: snapshot() };
    }
    if (kind === "restart") {
      const phrase = String(action.phrase ?? "");
      if (phrase !== "restart") {
        return { ok: false, say: 'That is not the restart phrase. Type restart exactly.', snapshot: snapshot() };
      }
      if (!d.killed) return { ok: false, say: "The desk is already running.", snapshot: snapshot() };
      d.killed = false;
      d.killReason = "";
      d.mode = "PAPER";
      d.liveMax = null;
      d.pendingLive = null;
      log(d, "MODE restart · PAPER", "up");
      agent(d, "FLASH", "PAPER waiting", "wait");
      agent(d, "CHIEF", "restarted in PAPER", "run");
      return { ok: true, say: "Desk is back, in PAPER. Nothing is live.", snapshot: snapshot() };
    }
    if (kind === "keys") {
      const venue = action.venue === "bybit" ? "bybit" : action.venue === "bingx" ? "bingx" : null;
      const key = String(action.key ?? "").trim();
      const secret = String(action.secret ?? "").trim();
      if (!venue || key.length < 8 || secret.length < 8) {
        return { ok: false, say: "Key not stored. Venue, key and secret are required.", snapshot: snapshot() };
      }
      d.keys[venue] = { key, secret };
      const rt = venue === "bingx" ? d.bingx : d.bybit;
      rt.last4 = key.slice(-4);
      log(d, `KEY ${venue.toUpperCase()} stored · last 4 ${rt.last4}`);
      return { ok: true, say: `${venue} key stored in memory only. Last 4: ${rt.last4}. It is never written to disk here.`, snapshot: snapshot() };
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
      return { ok: true, say: "Keys cleared. Desk is in PAPER.", snapshot: snapshot() };
    }
    if (kind === "go-live") {
      const parsed = parseGoLive(String(action.phrase ?? ""));
      if (!parsed.ok) {
        d.pendingLive = null;
        return { ok: false, say: parsed.say, snapshot: snapshot() };
      }
      if (d.pendingLive === null || Math.abs(d.pendingLive - parsed.amount) > 1e-9) {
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
      if (!d.keys.bingx && !d.keys.bybit) {
        d.pendingLive = null;
        return { ok: false, say: "No trade key is stored. We stay in PAPER.", snapshot: snapshot() };
      }
      if (d.keys.bingx) {
        const bal = await readBingxBalance(d.keys.bingx);
        if ("error" in bal) {
          d.pendingLive = null;
          return { ok: false, say: `BingX balance unknown (${bal.error}). We stay in PAPER.`, snapshot: snapshot() };
        }
      }
      if (d.keys.bybit) {
        const perm = await bybitSigned<{ result?: unknown }>({
          keys: d.keys.bybit,
          method: "GET",
          path: "/v5/user/query-api",
        });
        if ("error" in perm) {
          d.pendingLive = null;
          return { ok: false, say: `Bybit permission check unknown (${perm.error}). We stay in PAPER.`, snapshot: snapshot() };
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
      d.mode = "LIVE";
      d.liveMax = parsed.amount;
      d.pendingLive = null;
      d.cash = Math.min(d.cash, parsed.amount);
      d.dayStart = Math.min(d.dayStart, parsed.amount);
      log(d, `MODE LIVE cap $${parsed.amount}`, "up");
      agent(d, "CHIEF", `LIVE cap $${parsed.amount}`, "run");
      return { ok: true, say: `LIVE. The desk will not size above $${parsed.amount}. It still cannot withdraw.`, snapshot: snapshot() };
    }
    if (kind === "settings") {
      const next = { ...d.settings };
      const raw = action.values;
      if (!raw || typeof raw !== "object") return { ok: false, say: "Settings payload unknown.", snapshot: snapshot() };
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (k in next && typeof v === "number" && Number.isFinite(v)) {
          (next as unknown as Record<string, number>)[k] = v;
        }
      }
      const clamped = clampSettings(next);
      if (clamped.leverage > d.settings.leverage) {
        return { ok: false, say: "The desk will not raise leverage from this panel in one step above the current value. Edit was refused.", snapshot: snapshot() };
      }
      if (d.trades === 0 && d.positions.length === 0 && clamped.paperEquity !== d.settings.paperEquity) {
        d.cash = clamped.paperEquity;
        d.dayStart = clamped.paperEquity;
        d.equityCurve = [{ t: Date.now(), e: clamped.paperEquity }];
      } else if (clamped.paperEquity !== d.settings.paperEquity) {
        clamped.paperEquity = d.settings.paperEquity;
      }
      d.settings = clamped;
      log(d, "SETTINGS updated by you");
      return { ok: true, say: "Settings saved. Agents cannot change them.", snapshot: snapshot() };
    }
    if (kind === "tests") {
      const tests = runSelfTests();
      const failed = tests.filter((t) => !t.pass).length;
      log(d, failed ? `TEST ${failed} FAIL` : `TEST ${tests.length} PASS`, failed ? "down" : "up");
      return { ok: failed === 0, say: failed ? `${failed} failed. Fix before live.` : "All rule tests passed.", tests, snapshot: snapshot() };
    }
    if (kind === "report") {
      return { ok: true, say: "Report is from the in-memory book only.", report: report(snapshot()), snapshot: snapshot() };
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
  const wr = s.winRate === null ? "unknown" : `${(s.winRate * 100).toFixed(1)}%`;
  const skips = s.skipTop.map((x) => `${x.reason} (${x.count})`).join("; ") || "none yet";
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
