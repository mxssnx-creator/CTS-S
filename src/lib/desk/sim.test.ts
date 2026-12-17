import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateReplay,
  barExit,
  buildMarket,
  precomputePosCounts,
  profitFactor,
  runMtfPack,
  runSim,
  type Candle,
} from "./sim.ts";
import { resampleCandles } from "./indications.ts";

test("profit factor", () => {
  assert.equal(profitFactor([1, -1]), 1);
  assert.equal(profitFactor([3, -1, 2]), 5);
  assert.equal(profitFactor([]), null);
  assert.equal(profitFactor([-1, -2]), 0);
  assert.equal(profitFactor([1, 2]), Number.POSITIVE_INFINITY);
});

test("physical allocation coalesces exact aliases and counts each rejected proposal once", () => {
  const proposal = (
    base: number,
    entryBar: number,
    lane: string,
    config: string,
    notional: number,
  ) => ({
    base,
    entryBar,
    lane,
    config,
    notional,
    exitBar: entryBar + 2,
    side: "long" as const,
    net: 5,
    hour: 0,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.015,
  });
  const trades = [
    proposal(0, 0, "base", "same", 100),
    proposal(0, 0, "axis", "same", 100),
    proposal(0, 0, "different", "different", 100),
    proposal(1, 0, "larger", "sized", 150),
    proposal(1, 1, "fits", "fits", 90),
    proposal(2, 1, "third", "third", 5),
    proposal(0, 2, "same bar exit", "same", 20),
    proposal(0, 3, "after exit", "same", 20),
  ];
  const result = allocateReplay(trades, 3, 200, 2);
  assert.deepEqual(result, {
    overlap: 5,
    allocation: { duplicate: 1, occupied: 2, concurrent: 1, notional: 1 },
  });
  assert.deepEqual(
    trades.map((trade) => trade.lane),
    ["axis", "fits", "after exit"],
  );
});

test("stop is filled when a bar hits both sides", () => {
  const long = barExit("long", 100, 110, 90, 95, 105);
  assert.equal(long?.reason, "stop");
  assert.equal(long?.price, 95);
  const gap = barExit("long", 94, 110, 90, 95, 105);
  assert.equal(gap?.price, 94);
  const tp = barExit("long", 100, 106, 99, 95, 105);
  assert.equal(tp?.reason, "tp");
  const short = barExit("short", 100, 110, 90, 105, 95);
  assert.equal(short?.reason, "stop");
  assert.equal(short?.price, 105);
});

test("ranked execution allocation prefers pooled validation PF before live-window PF", () => {
  const proposal = (
    lane: string,
    priority: number,
    pooledValidationPf: number,
  ) => ({
    base: 0,
    entryBar: 10,
    lane,
    config: lane,
    notional: 100,
    exitBar: 12,
    side: "long" as const,
    net: lane === "strong" ? 5 : -5,
    hour: 0,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.02,
    axisPriority: priority,
    pooledValidationPf,
    pooledValidationSamples: 24,
  });
  const trades = [proposal("weak", 3, 1.05), proposal("strong", 1, 1.8)];
  allocateReplay(trades, 1, 100, 1, true);
  assert.deepEqual(
    trades.map((trade) => trade.lane),
    ["strong"],
  );
});

test("forward allocation blocks a losing continuation lane and still selects its peer", () => {
  const proposal = (lane: string, pooledValidationPf: number) => ({
    base: 0,
    entryBar: 30,
    lane,
    config: lane,
    notional: 100,
    exitBar: 32,
    side: "long" as const,
    net: 5,
    hour: 0,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.02,
    pooledValidationPf,
    pooledValidationSamples: 24,
  });
  const seeds = new Map<string, { exitBar: number; net: number }[]>([
    [
      "weak\u0000long",
      Array.from({ length: 12 }, (_, i) => ({
        exitBar: i + 1,
        net: i === 11 ? -10 : 1,
      })),
    ],
    [
      "strong\u0000long",
      Array.from({ length: 12 }, (_, i) => ({ exitBar: i + 1, net: 2 })),
    ],
  ]);
  const trades = [proposal("weak", 3), proposal("strong", 1.4)];
  const result = allocateReplay(trades, 1, 100, 1, true, {
    minPf: 1.35,
    recentMinPf: 1.25,
    seeds,
  });
  assert.deepEqual(
    trades.map((trade) => trade.lane),
    ["strong"],
  );
  assert.equal(result.continuation?.candidates, 2);
  assert.equal(result.continuation?.blocked, 1);
});

test("continuation allocation ranks pooled PF before shadow and realized PF", () => {
  const proposal = (
    lane: string,
    base: number,
    pooledValidationPf: number,
    entryBar = 30,
    exitBar = 32,
  ) => ({
    base,
    entryBar,
    lane,
    config: lane,
    notional: 100,
    exitBar,
    side: "long" as const,
    net: 5,
    hour: 0,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.02,
    pooledValidationPf,
    pooledValidationSamples: 24,
  });
  const seeds = new Map<string, { exitBar: number; net: number }[]>([
    [
      "higher-pool\u0000long",
      Array.from({ length: 12 }, (_, i) => ({
        exitBar: i - 12,
        net: i === 11 ? -7.5 : 1,
      })),
    ],
    [
      "higher-shadow\u0000long",
      Array.from({ length: 12 }, (_, i) => ({ exitBar: i - 12, net: 3 })),
    ],
  ]);
  const realizedWinner = Array.from({ length: 12 }, (_, i) =>
    proposal("higher-shadow", 0, 1.4, 10 + i * 3, 11 + i * 3),
  );
  const trades = [
    ...realizedWinner,
    proposal("higher-shadow", 1, 1.4, 100, 102),
    proposal("higher-pool", 0, 1.8, 100, 102),
  ];
  allocateReplay(trades, 2, 100, 1, true, {
    minPf: 1.35,
    recentMinPf: 1.25,
    seeds,
  });
  assert.equal(trades.at(-1)?.lane, "higher-pool");
  assert.equal(trades.length, realizedWinner.length + 1);
});

test("continuation stays flat until twelve exact Exec shadow closes qualify", () => {
  const proposal = (index: number) => ({
    base: 0,
    entryBar: 10 + index * 3,
    lane: "exact-exec",
    config: "exact-exec",
    notional: 100,
    exitBar: 11 + index * 3,
    side: "long" as const,
    net: 2,
    hour: 0,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.02,
    pooledValidationPf: 1.8,
    pooledValidationSamples: 24,
  });
  const trades = Array.from({ length: 13 }, (_, index) => proposal(index));
  const result = allocateReplay(trades, 1, 100, 1, true, {
    minPf: 1.35,
    recentMinPf: 1.25,
  });
  assert.deepEqual(trades.map((trade) => trade.entryBar), [46]);
  assert.equal(result.continuation?.unseasoned, 12);
  assert.equal(result.continuation?.blocked, 12);
  assert.equal(result.continuation?.mature, 1);
});

test("continuation seeds use closed core outcomes from that exact Exec child", async () => {
  const { closedExecContinuationSeed } = await import("./sim.ts");
  const rows = Array.from({ length: 15 }, (_, i) => ({
    entryBar: i * 2,
    exitBar: i * 2 + 1,
    base: 0,
    side: "short" as const,
    net: i === 9 ? -2 : 1,
    hour: i,
    reason: "tp",
    stopRate: 0.01,
    targetRate: 0.02,
  }));
  rows.push({ ...rows[0]!, entryBar: 40, exitBar: 41, net: Number.NaN });
  const seed = closedExecContinuationSeed(rows, 30, 12);
  assert.equal(seed.length, 12);
  assert.equal(seed[0]!.exitBar, 7);
  assert.ok(seed.every((row) => row.exitBar < 30 && Number.isFinite(row.net)));
});

test("closed PF evidence retains losses and gates mature live continuation", async () => {
  const {
    appendClosedOutcome,
    evaluateRealizedContinuation,
    pooledContinuationGate,
    rankPooledExecutionCandidates,
  } = await import("./progression.ts");
  const first = { ts: 1, net: 8, source: "paper" as const };
  const withLoss = appendClosedOutcome([first], {
    ts: 2,
    net: -3,
    source: "paper" as const,
  });
  assert.deepEqual(
    withLoss?.map((row) => row.net),
    [8, -3],
  );

  const liveOutcomes = (nets: number[]) =>
    nets.map((net, i) => ({ ts: i + 1, net, source: "live" as const }));
  const elevenCloses = evaluateRealizedContinuation(
    liveOutcomes(Array(11).fill(2)),
    1.1,
  );
  assert.equal(elevenCloses.state, "unseasoned");
  assert.equal(elevenCloses.passed, true);
  assert.equal(pooledContinuationGate(2, 11, 1.1).passed, false);
  assert.equal(pooledContinuationGate(1.2, 12, 1.1).passed, false);
  assert.equal(pooledContinuationGate(1.8, 24, 1.1).passed, true);

  const losingHistory = evaluateRealizedContinuation(
    liveOutcomes([...Array(11).fill(1), -10]),
    1.1,
  );
  assert.equal(losingHistory.state, "blocked");
  assert.equal(losingHistory.passed, false);
  assert.ok((losingHistory.pf ?? Infinity) < losingHistory.minPf);

  const winningHistory = evaluateRealizedContinuation(
    liveOutcomes([...Array(11).fill(2), -1]),
    1.1,
  );
  assert.equal(winningHistory.state, "qualified");
  assert.equal(winningHistory.passed, true);

  const blockedLive = liveOutcomes([...Array(11).fill(1), -10]);
  const stalePaper = Array.from({ length: 12 }, (_, i) => ({
    ts: i + 1,
    net: 3,
    source: "paper" as const,
  }));
  assert.equal(
    evaluateRealizedContinuation([...stalePaper, ...blockedLive], 1.1).state,
    "blocked",
  );
  const freshPaper = Array.from({ length: 12 }, (_, i) => ({
    ts: 20 + i,
    net: 3,
    source: "paper" as const,
  }));
  assert.equal(
    evaluateRealizedContinuation([...blockedLive, ...freshPaper], 1.1).state,
    "paper-requalified",
  );

  const ranked = rankPooledExecutionCandidates([
    { key: "paper-only", pooledPf: 4, pooledSamples: 100 },
    {
      key: "live-confirmed",
      pooledPf: 1.4,
      pooledSamples: 20,
      realizedPf: 1.8,
      realizedSamples: 12,
    },
  ]);
  assert.equal(ranked[0]!.key, "paper-only");
});

test("last 1 to 4 windows are independent", () => {
  const wins = precomputePosCounts([1, 1, 1, 1, 1]);
  assert.equal(wins[5], 4);
  assert.equal(wins[3], 0);
  const losses = precomputePosCounts([-1, -1, -1, -1, -1]);
  assert.equal(losses[5], 0);
});

test("pre-history features do not read the future", () => {
  const n = 220;
  const series = [walk(n, 0.002, 100), walk(n, 0.0018, 50)];
  const a = buildMarket(["BTC", "ETH"], series);
  const future = series.map((row) => row.map((bar) => ({ ...bar })));
  future[0]![200] = { ...future[0]![200]!, o: 1, h: 1, l: 1, c: 1 };
  const b = buildMarket(["BTC", "ETH"], future);
  assert.equal(a.ret[8]![0]![120], b.ret[8]![0]![120]);
  assert.equal(a.atr[0]![119], b.atr[0]![119]);
  const past = series.map((row) => row.map((bar) => ({ ...bar })));
  const bumped = past[0]![90]!.c * 1.5;
  past[0]![90] = {
    ...past[0]![90]!,
    c: bumped,
    h: Math.max(past[0]![90]!.h, bumped),
  };
  const c = buildMarket(["BTC", "ETH"], past);
  assert.notEqual(a.atr[0]![119], c.atr[0]![119]);
});

test("an uptrend forward book is green after costs", () => {
  const n = 700;
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const series = bases.map((_, i) =>
    walk(n, 0.002 * (1 + i * 0.04), 100 + i * 20),
  );
  const report = runSim({ bases, series, intervalMin: 30, forwardDays: 4 });
  assert.ok(report.baseline.trades > 0, "baseline traded");
  assert.ok(report.baseline.net > 0, `baseline ${report.baseline.net}`);
  assert.ok(report.book.trades > 0, report.headline);
  assert.ok(report.book.net > 0, report.headline);
  assert.equal(report.bars, n);
  assert.ok(report.stages.every((s) => s.ts >= report.fwdFromTs));
  assert.equal(report.lanes.length > 0, true);
  assert.ok(
    report.processed >= 8 * 3 * 3 * 3 * 3,
    `processed ${report.processed}`,
  );
  assert.ok(
    report.lanes.some(
      (l) => l.type === "sqz" || l.type === "rel" || report.processed > 600,
    ),
  );
});

test("a longer drift stays green and a chop tape is not forced", () => {
  const n = 1100;
  const bases = ["BTC", "ETH", "SOL", "DOGE", "XRP", "SUI"];
  const drift = bases.map((_, i) =>
    noisy(n, 0.0011 * (1 + i * 0.03), 80 + i * 10, 0.003, i + 3),
  );
  const up = runSim({ bases, series: drift, intervalMin: 30, forwardDays: 5 });
  assert.ok(up.book.trades >= 8, up.headline);
  assert.ok(up.book.net > 0, up.headline);
  assert.ok(up.book.pf >= 1.2, up.headline);
  const chop = bases.map((_, i) => noisy(n, 0, 50 + i, 0.01, 20 + i));
  const flat = runSim({ bases, series: chop, intervalMin: 30, forwardDays: 5 });
  assert.ok(flat.book.net >= 0, flat.headline);
});

test("1, 5, 15 and 30 minute packs keep a profit factor above neutral on a drift", () => {
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const nLong = 10_000;
  const n = 3200;
  const full = bases.map((_, i) =>
    noisy(nLong, 0.00045 * (1 + i * 0.02), 100 + i, 0.00015, i + 9, 60_000),
  );
  const inputOf = (rows: Candle[][]) => ({
    bases,
    series: rows.map((bar) => bar.slice(bar.length - n)),
    intervalMin: 1,
    forwardDays: 1,
    minDistMult: 1.5,
    longFrames: [
      {
        intervalMin: 15,
        bases,
        series: rows.map((bar) => resampleCandles(bar, 1, 15)),
      },
      {
        intervalMin: 30,
        bases,
        series: rows.map((bar) => resampleCandles(bar, 1, 30)),
      },
    ],
  });
  const pack = runMtfPack(inputOf(full));
  const pre = (frame: number) =>
    pack.preMs.find((row) => row.frame === frame)?.ms ?? 0;
  assert.ok(pack.frames.includes(1) && pack.frames.includes(30), pack.note);
  assert.ok(
    pre(1) > 0 && pre(15) >= pre(1) * 2.7 && pre(30) >= pre(1) * 2.7,
    pack.note,
  );
  assert.ok(pack.n >= 6, pack.note);
  assert.ok(pack.net > 0, pack.note);
  assert.ok(pack.pf >= 1.2, pack.note);
  const crashed = full.map((rows) => rows.map((bar) => ({ ...bar })));
  const cut = nLong - n + Math.floor(n * 0.72);
  for (const rows of crashed) {
    for (let i = cut; i < rows.length; i++) {
      const bar = rows[i]!;
      const c = bar.c * 0.2;
      rows[i] = { ...bar, o: c, h: c, l: c * 0.9, c };
    }
  }
  const again = runMtfPack(inputOf(crashed));
  assert.equal(
    again.label,
    pack.label,
    "forward prices must not change which lane was selected",
  );
  const chop = bases.map((_, i) =>
    noisy(nLong, 0, 40 + i, 0.004, 40 + i, 60_000),
  );
  const flat = runMtfPack(inputOf(chop));
  assert.ok(flat.net >= 0, flat.note);
});
function walk(n: number, step: number, start: number): Candle[] {
  return noisy(n, step, start, 0, 1);
}

function noisy(
  n: number,
  step: number,
  start: number,
  wobble: number,
  seed: number,
  barMs = 30 * 60 * 1000,
): Candle[] {
  const out: Candle[] = [];
  let px = start;
  let s = seed + 1;
  const t0 = Date.UTC(2026, 0, 1);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const noise = (s / 4294967296 - 0.5) * wobble;
    const o = px;
    px *= 1 + step + noise;
    const c = px;
    const w = Math.abs(c - o) * 0.2;
    out.push({
      t: t0 + i * barMs,
      o,
      h: Math.max(o, c) + w,
      l: Math.min(o, c) - w,
      c,
    });
  }
  return out;
}

test("selection and sizing use pre-history, while hourly output uses dated exits", async () => {
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const series = bases.map((_, i) => walk(720, 0.002, 100 + i));
  const options = {
    bases,
    series,
    intervalMin: 30,
    forwardDays: 5,
    maxStopRate: 0.02,
    keepAll: true,
  };
  const clean = runSim(options);
  const fwd = series[0]!.findIndex((bar) => bar.t === clean.fwdFromTs);
  assert.equal(720 - fwd, 240);
  const perturbed = series.map((row) =>
    row.map((bar, i) => {
      return i < fwd
        ? bar
        : {
            ...bar,
            o: bar.o * 0.5,
            h: bar.h * 0.5,
            l: bar.l * 0.5,
            c: bar.c * 0.5,
          };
    }),
  );
  const stressed = runSim({ ...options, series: perturbed });
  assert.equal(stressed.book.label, clean.book.label);
  assert.deepEqual(stressed.gate, clean.gate);
  assert.ok(clean.fills.length > 0);
  assert.ok(clean.fills.every((fill) => fill.stopRate! <= 0.02));
  assert.deepEqual(
    clean.hours.map(({ hour }) => hour),
    [
      ...new Set(
        clean.fills.map((fill) => Math.floor(fill.exitTs / 3_600_000)),
      ),
    ],
  );
  const { runSimAsync } = await import("./sim.ts");
  const [asyncClean, asyncStressed] = await Promise.all([
    runSimAsync(options),
    runSimAsync({ ...options, series: perturbed }),
  ]);
  assert.deepEqual(asyncClean, clean);
  assert.deepEqual(asyncStressed, stressed);
});

test("incomplete or misaligned candle tapes fail explicitly", () => {
  const bases = ["BTC", "ETH"];
  const series = bases.map(() => walk(700, 0.002, 100));
  assert.throws(
    () =>
      runSim({
        bases,
        series: [series[0]!, series[1]!.slice(1)],
        intervalMin: 30,
      }),
    /aligned candles/,
  );
  assert.throws(
    () => runSim({ bases, series, intervalMin: 30, forwardDays: 20 }),
    /Not enough/,
  );
});

test("evidence mode stays flat when no position qualifies, even if the reference trades", () => {
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const series = bases.map((_, i) => walk(720, 0.002, 100 + i));
  const report = runSim({
    bases,
    series,
    intervalMin: 30,
    entryPolicy: "evidence",
    evidence: { history: 16, last: 8, minPf: 100, lastPf: 100 },
  });
  assert.ok(report.baseline.trades > 0);
  assert.equal(report.book.trades, 0);
  assert.equal(report.book.label, "FLAT");
  assert.equal(report.passed, 0);
  assert.equal(report.exec!.executed!.trades, 0);
  assert.ok(Number.isNaN(report.exec!.executed!.pf));
  assert.ok(Number.isNaN(report.exec!.passed.pf));
  assert.ok(
    report.lanes
      .filter((lane) => lane.block?.validationTrades === 0)
      .every((lane) => Number.isNaN(lane.block!.validationPf)),
  );
});

test("evidence mode accounts for every lane and excludes 60-minute execution", () => {
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const series = bases.map((_, i) => walk(720, 0.002, 100 + i));
  assert.throws(
    () => runSim({ bases, series, intervalMin: 60 }),
    /60-minute execution is disabled/,
  );
  const report = runSim({
    bases,
    series,
    intervalMin: 30,
    entryPolicy: "evidence",
    keepAll: true,
  });
  assert.equal(report.lanes.length, report.processed);
  assert.ok(report.lanes.every((lane) => lane.block));
  assert.deepEqual(
    [...new Set(report.lanes.map((lane) => lane.block?.baseShortN))].sort(),
    [12, 6, 9],
  );
  const laneCounts = [6, 9, 12].map(
    (n) => report.lanes.filter((lane) => lane.id.endsWith(`B-S${n}`)).length,
  );
  assert.deepEqual(laneCounts, Array(3).fill(report.processed / 3));
  assert.ok(report.lanes.every((lane) => !lane.id.includes("-both-")));
  assert.equal(
    report.lanes.filter((lane) => lane.block?.qualified).length,
    report.passed,
  );
});

test("automatic hold creates distinct lane variants and a one-bar cap closes on the entry bar", () => {
  const bases = ["BTC", "ETH", "SOL", "DOGE"];
  const series = bases.map((_, i) => walk(720, 0.002, 100 + i));
  const options = {
    bases,
    series,
    intervalMin: 30,
    forwardDays: 5,
    maxStopRate: 0.02,
    keepAll: true,
  };
  const report = runSim({ ...options, autoHold: true, maxHoldBars: 1 });
  assert.equal(
    new Set(report.lanes.map((lane) => lane.id)).size,
    report.processed,
  );
  assert.ok(report.lanes.some((lane) => lane.id.includes("-h2")));
  assert.ok(report.fills.some((fill) => fill.reason === "time"));
  assert.ok(report.fills.every((fill) => fill.entryTs === fill.exitTs));
  const bounded = runSim({
    ...options,
    autoMaxHold: true,
    holdMin: 6,
    maxHoldMin: 30,
  });
  assert.ok(bounded.fills.length > 0);
  assert.ok(
    bounded.fills.every((fill) => fill.exitTs - fill.entryTs <= 30 * 60_000),
  );
});

test("chronological Exec validation keeps Block evidence independent and ignores later fills", async () => {
  const { replayExecStage } = await import("./sim.ts");
  const rule = { history: 4, last: 4, minPf: 1.15, lastPf: 1.15 };
  const trades = Array.from({ length: 200 }, (_, i) => ({
    entryBar: 2 * i,
    exitBar: 2 * i + 1,
    base: 0,
    side: i % 2 === 0 ? ("long" as const) : ("short" as const),
    net: i % 2 === 0 ? (i % 4 === 0 ? 3 : -1) : i % 4 === 1 ? -3 : 1,
    hour: i,
    reason: "time",
    stopRate: 0.01,
    targetRate: 0.02,
  }));
  const prefix = replayExecStage(
    { trades: trades.slice(0, 120), posCounts: [] },
    rule,
    0,
    0,
    true,
    4,
  );
  const full = replayExecStage({ trades, posCounts: [] }, rule, 0, 0, true, 4);
  assert.ok(prefix.passed.length > 10);
  assert.ok(full.passed.every((trade) => trade.side === "long"));
  assert.deepEqual(
    full.passed.filter((trade) => trade.exitBar < 240),
    prefix.passed,
  );
  assert.equal(
    full.incoming.length,
    full.passed.length + full.insufficient + full.belowPf,
  );
  const execChild = full.projections.find((stage) => stage.allExec.length > 0);
  assert.ok(execChild);
  assert.ok(execChild.allExec.every((trade) => trade.side === execChild.side));
  const seedTrades = trades.map((trade, index) => ({
    ...trade,
    side: "long" as const,
    net: index % 4 < 2 ? -1 : 3,
  }));
  const seeded = replayExecStage(
    { trades: seedTrades, posCounts: [] },
    rule,
    0,
    100,
    true,
    4,
  );
  const coreChild = seeded.projections.find((stage) => stage.allCore.length > 12);
  assert.ok(coreChild);
  assert.ok(coreChild.allCore.every((trade) => trade.exitBar < 100));
  assert.ok(coreChild.allCore.every((trade) => trade.side === coreChild.side));
  for (const stage of ["base", "main", "real", "exec"] as const) {
    for (let last = 0; last <= 5; last++) {
      const result = replayExecStage(
        { trades, posCounts: [] },
        rule,
        0,
        0,
        true,
        0,
        {
          base: 0,
          main: 0,
          real: 0,
          exec: 0,
          [stage]: last,
        },
      );
      const { base, main, real } = result.stageCounts;
      assert.ok(base >= main && main >= real && real >= result.passed.length);
      assert.ok(result.passed.every((trade) => trade.side === "long"));
      assert.equal(
        result.incoming.length,
        result.passed.length + result.insufficient + result.belowPf,
      );
    }
  }
});

test("Stage windows spawn exact children and Axis cannot change their admissions", async () => {
  const { coordinateAxis, AXIS_PREVIOUS, liveStageEvidence } =
    await import("./progression.ts");
  const { stageGrid, stageProgress, NEGATIVE_LAST_NS } =
    await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.25, lastPf: 1.15 };
  const last = { base: 0, main: 0, real: 0, exec: 0 };
  const parent = Array.from({ length: 80 }, (_, i) => ({
    index: i,
    net: i % 2 ? -1 : 2,
  }));
  const grid = stageGrid([6], [16], last);
  grid.main.short = [0, 4];
  grid.main.last = NEGATIVE_LAST_NS;
  const lanes = new Map<
    string,
    { parentKey: string; rows: Readonly<typeof parent> }
  >();
  const report = stageProgress(parent, "BTC:long:cfg-A", rule, grid, {
    include: () => true,
    visit: (lane) => {
      if (lane.rows.length) lanes.set(lane.key, lane);
    },
  });
  assert.equal(report.evaluated.main, 12);
  for (const [key, lane] of lanes) {
    if (lane.parentKey === "BTC:long:cfg-A") continue;
    assert.ok(
      lane.rows.every((row) => lanes.get(lane.parentKey)?.rows.includes(row)),
      key,
    );
  }
  const eligible = [...lanes.entries()].find(([key]) =>
    key.endsWith("/exec:0:20:0"),
  )!;
  const before = eligible[1].rows.slice();
  assert.ok(
    coordinateAxis(eligible[1].rows, eligible[0], rule, AXIS_PREVIOUS).some(
      (row) => row.prev === 4,
    ),
  );
  assert.deepEqual(eligible[1].rows, before);
  const fixed = stageGrid([6], [16], last);
  const liveEvidence = (n: number) =>
    liveStageEvidence(
      parent.slice(0, n).map((row) => row.net),
      "BTC:long:cfg-A",
      rule,
      1.15,
      fixed,
    );
  const qualifies = (n: number) =>
    liveEvidence(n).some((stage) => stage.stage === "exec" && stage.eligible);
  assert.equal(qualifies(61), false);
  assert.equal(qualifies(62), true);
  const execEvidence = liveEvidence(parent.length).find(
    (stage) => stage.stage === "exec" && stage.eligible,
  )!;
  assert.ok(execEvidence.pooledSamples > 0);
  assert.ok((execEvidence.pooledPf ?? 0) > 1.15);
  const { rankPooledExecutionCandidates } = await import("./progression.ts");
  const choices = [
    { key: "lower-pf", pooledPf: 1.35, pooledSamples: 60, probability: 0.7 },
    { key: "higher-pf", pooledPf: 1.8, pooledSamples: 20, probability: 0.6 },
  ];
  assert.equal(rankPooledExecutionCandidates(choices, 0)[0]!.key, "higher-pf");
  assert.equal(
    rankPooledExecutionCandidates([
      {
        key: "weak-recent",
        pooledPf: null,
        pooledSamples: 0,
        recentPriority: 1.1,
      },
      {
        key: "strong-recent",
        pooledPf: null,
        pooledSamples: 0,
        recentPriority: 1.8,
      },
    ])[0]!.key,
    "strong-recent",
  );
  assert.deepEqual(
    rankPooledExecutionCandidates(
      [
        { key: "first", pooledPf: 1.5, pooledSamples: 20 },
        { key: "second", pooledPf: 1.5, pooledSamples: 20 },
      ],
      1,
    ).map((row) => row.key),
    ["second", "first"],
  );
});

test("Block Counts have scoped keys and only their own mature history can replace the matching parent", async () => {
  const { evaluateBlockCounts } = await import("./progression.ts");
  const normal = [3, -1, 3, -1, 3, -1];
  const own = new Map<number, number[]>([
    [2, [-4, -4, 1, -4, 1]],
    [3, [8, 8, 8, -1, 8]],
  ]);
  const active = new Set([4]);
  const paused = new Set([5]);
  const states = evaluateBlockCounts(
    "BTC:long:normal-config",
    normal,
    own,
    active,
    paused,
    1.15,
  );
  assert.deepEqual(
    states.map((row) => row.state),
    ["qualified", "min-pf", "qualified", "active", "paused", "qualified"],
  );
  assert.deepEqual(
    states.map((row) => row.source),
    ["parent", "own", "own", "parent", "parent", "parent"],
  );
  assert.equal(states[1]!.minPf, 3);
  assert.equal(new Set(states.map((row) => row.key)).size, 6);
  assert.equal(
    evaluateBlockCounts(
      "BTC:short:normal-config",
      [],
      new Map(),
      new Set(),
      new Set(),
      1.15,
    ).every(
      (row) =>
        row.state === "insufficient" &&
        states.every((other) => other.key !== row.key),
    ),
    true,
  );
});

test("Exec Short uses twenty closes before its separate negative Last window", async () => {
  const { stageGrid, stageProgress } = await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.25, lastPf: 1.15 };
  const last = { base: 0, main: 0, real: 0, exec: 1 };
  const grid = stageGrid([0], [0], last);
  const rows = [
    ...Array.from({ length: 20 }, (_, i) => (i % 2 ? -1 : 2)),
    -40,
    999,
  ].map((net) => ({ net }));
  const exec: number[] = [];
  stageProgress(rows, "exact", rule, grid, {
    include: () => true,
    visit: (lane) => {
      if (lane.stage === "exec") exec.push(...lane.rows.map((row) => row.net));
    },
  });
  assert.deepEqual(exec, [999]);
});

test("Exec ranking uses only prior closed positive-PF windows", async () => {
  const { stageGrid, stageProgress } = await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.1, lastPf: 1.1 };
  const grid = stageGrid([0], [0], { base: 0, main: 0, real: 0, exec: 0 });
  grid.exec.short = [2];
  const priorityAt = (currentNet: number) => {
    const rows = Array.from({ length: 6 }, (_, index) => ({
      index,
      net: index === 4 ? currentNet : 1,
    }));
    const priorities: number[] = [];
    stageProgress(rows, "BTC:long:cfg", rule, grid, {
      confirm: 2,
      include: () => true,
      visit: (lane) => {
        if (lane.stage === "exec" && lane.priorities.has(rows[4]!))
          priorities.push(lane.priorities.get(rows[4]!)!);
      },
    });
    return priorities[0];
  };
  const favorable = priorityAt(1);
  const adverse = priorityAt(-100);
  assert.equal(favorable, 4);
  assert.equal(
    adverse,
    favorable,
    "the candidate's own close cannot rank its entry",
  );
});

test("stage lineage retains unknown positions and resumes once the exact decision window clears", async () => {
  const { stageGrid, stageProgress } = await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.25, lastPf: 1.15 };
  const last = { base: 0, main: 0, real: 0, exec: 0 };
  const grid = stageGrid([0], [0], last);
  const rows = [
    NaN,
    ...Array.from({ length: 21 }, (_, i) => (i % 2 ? -1 : 3)),
  ].map((net, index) => ({ net, index }));
  const exec: number[] = [];
  stageProgress(rows, "exact", rule, grid, {
    include: () => true,
    visit: (lane) => {
      if (lane.stage === "exec")
        exec.push(...lane.rows.map((row) => row.index));
    },
  });
  assert.deepEqual(exec, [21]);
});

test("Exec defaults to Short 20 and research Short lengths remain independent of Last", async () => {
  const { NEGATIVE_LAST_NS, stageGrid, stageProgress } =
    await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.25, lastPf: 1.15 };
  const last = { base: 0, main: 0, real: 0, exec: 0 };
  const grid = stageGrid([0], [0], last);
  assert.deepEqual(stageGrid().exec, {
    long: [0],
    short: [20],
    last: NEGATIVE_LAST_NS,
  });
  const shortWindows = [20, 25, 30, 35, 40];
  grid.exec.short = shortWindows;
  grid.exec.last = NEGATIVE_LAST_NS;
  const rows = Array.from({ length: 60 }, (_, i) => ({
    index: i,
    net: i % 2 ? -1 : 3,
  }));
  const exec = new Map<string, number[]>();
  const result = stageProgress(rows, "exact", rule, grid, {
    include: () => true,
    visit: (lane) => {
      if (lane.stage === "exec")
        exec.set(
          `${lane.window.short}/${lane.window.last}`,
          lane.rows.map((row) => row.index),
        );
    },
  });
  assert.equal(result.evaluated.exec, 30);
  for (const short of shortWindows)
    for (const last of NEGATIVE_LAST_NS) {
      const actual = exec.get(`${short}/${last}`)!;
      assert.ok(actual.every((index) => index >= short + last));
      if (last === 0) assert.equal(actual[0], short);
      const isolated = new Map<string, number[]>();
      const individual = {
        ...grid,
        exec: { ...grid.exec, short: [short], last: [last] },
      };
      stageProgress(rows, "exact", rule, individual, {
        include: () => true,
        visit: (lane) => {
          if (lane.stage === "exec")
            isolated.set(
              `${short}/${last}`,
              lane.rows.map((row) => row.index),
            );
        },
      });
      assert.deepEqual(actual, isolated.get(`${short}/${last}`));
    }
});

test("replay range identities carry independent position geometry and retain the research override", () => {
  const bases = ["BTC", "ETH", "SOL", "BNB"];
  const series = bases.map((_, i) =>
    walk(520, i === 0 ? 0.0004 : -0.0004, 100 + i),
  );
  const options = {
    bases,
    series,
    intervalMin: 30,
    forwardDays: 2,
    entryPolicy: "evidence" as const,
    baseShortNs: [6],
    keepAll: true,
    crossProjectSignals: true,
    positionRanges: ["Micro", "Minimal", "Short", "LowRange"] as const,
  };
  const filtered = runSim({ ...options, includeWeakConfigs: false });
  const expanded = runSim({ ...options, researchSignals: true });
  assert.ok(
    filtered.excludedProfiles?.some((id) => id.startsWith("cts-kn-momentum")),
  );
  assert.ok(expanded.lanes.some((lane) => lane.type === "cts-kn-momentum"));
  assert.ok(!filtered.lanes.some((lane) => lane.type === "cts-kn-momentum"));
  for (const range of options.positionRanges) {
    const lanes = filtered.lanes.filter((lane) => lane.range === range);
    assert.ok(lanes.length > 10);
    for (const type of ["mom", "brk", "rev"])
      assert.ok(
        expanded.lanes.some(
          (lane) => lane.range === range && lane.type === type,
        ),
      );
    assert.ok(
      expanded.lanes.some(
        (lane) => lane.range === range && lane.type === "cts-kn-momentum",
      ),
    );
    assert.ok(
      lanes.every(
        (lane) =>
          lane.block?.forwardEvaluated && lane.id.includes(range.toLowerCase()),
      ),
    );
  }
});

test("default evidence allocation keeps all Last-N qualified directional configurations", async () => {
  const { stageGrid } = await import("./stage-tree.ts");
  const bases = ["BTC", "ETH", "SOL", "BNB"];
  const series = bases.map((_, i) => walk(720, 0.002, 100 + i));
  const grid = stageGrid([0], [0], { base: 0, main: 0, real: 0, exec: 0 });
  const result = runSim({
    bases,
    series,
    intervalMin: 30,
    forwardDays: 4,
    entryPolicy: "evidence",
    stageWindows: grid,
    baseShortNs: [0],
    posNeed: 4,
    directionalBlock: true,
    keepAll: true,
  });
  assert.ok(result.exec!.passed.trades > 0);
  assert.equal(result.excludedProfiles?.length, 0);
  for (const lane of result.lanes) {
    assert.equal(
      lane.block?.qualified,
      Boolean(lane.block?.stageForwardStats?.exec.trades),
    );
    assert.equal(lane.block?.forwardEvaluated, true);
  }
  assert.equal(
    result.passed,
    result.lanes.filter((lane) => lane.block?.qualified).length,
  );
});

test("symbol replays finish every market and allocate exposure only after independent evidence", async () => {
  const { stageGrid } = await import("./stage-tree.ts");
  const bases = ["BTC", "ETH", "SOL", "BNB", "XRP"];
  const series = bases.map((_, i) =>
    walk(610, i === 4 ? 0 : 0.0015, 100 + i * 11),
  );
  const grid = stageGrid([0], [0], { base: 0, main: 0, real: 0, exec: 0 });
  const result = runSim({
    bases,
    series,
    intervalMin: 30,
    forwardDays: 2,
    entryPolicy: "evidence",
    stageWindows: grid,
    baseShortNs: [0],
    maxConcurrent: 2,
    keepAll: true,
  });
  const coverage = result.symbolCoverage!;
  assert.deepEqual(
    coverage.map((row) => row.base),
    bases,
  );
  assert.ok(coverage.every((row) => row.throughTs === result.toTs));
  assert.ok(
    coverage.every((row) => row.lanes === coverage[0]!.lanes && row.lanes > 0),
  );
  assert.equal(
    coverage.reduce((sum, row) => sum + row.lanes, 0),
    result.processed,
  );
  assert.equal(
    coverage.reduce((sum, row) => sum + row.execPassed, 0),
    result.exec!.passed.trades,
  );
  assert.equal(
    coverage.reduce((sum, row) => sum + row.allocated, 0),
    result.book.trades,
  );
  assert.equal(result.entryHours!.length, 48);
  assert.equal(
    result.entryHours!.reduce((sum, row) => sum + row.orders, 0),
    result.book.trades,
  );
  assert.ok(result.fills.length > 0);
  assert.ok(result.fills.every((row) => row.lane?.includes(row.base)));
  for (const trade of result.fills) {
    const alive = result.fills.filter(
      (row) => row.entryTs <= trade.entryTs && row.exitTs >= trade.entryTs,
    );
    assert.ok(alive.length <= 2);
    assert.equal(new Set(alive.map((row) => row.base)).size, alive.length);
  }
  assert.throws(
    () =>
      runSim({
        bases: ["BTC", "BTC"],
        series: series.slice(0, 2),
        intervalMin: 30,
        entryPolicy: "evidence",
      }),
    /unique symbols/,
  );
});

test("post-Base admission filters Main without changing Base evidence", async () => {
  const { stageGrid, stageProgress } = await import("./stage-tree.ts");
  const rows = [1, 2, 3].map((net) => ({ net }));
  const rule = { history: 16, last: 12, minPf: 1.25, lastPf: 1.15 };
  const grid = stageGrid([0], [0], { base: 0, main: 0, real: 0, exec: 0 });
  const result = new Map<string, number[]>();
  stageProgress(rows, "exact", rule, grid, {
    include: () => true,
    allowAfterBase: (index) => index === 1,
    visit: (lane) =>
      result.set(
        lane.stage,
        lane.rows.map((row) => row.net),
      ),
  });
  assert.deepEqual(result.get("base"), [1, 2, 3]);
  assert.deepEqual(result.get("main"), [2]);
  assert.deepEqual(result.get("real"), [2]);
});

test("each Last-N stage consumes only its parent lane and keeps its negative-only sample independent", async () => {
  const { stageGrid, stageProgress } = await import("./stage-tree.ts");
  const rule = { history: 16, last: 12, minPf: 1.1, lastPf: 1.1 };
  const grid = stageGrid([0], [0], { base: 0, main: 1, real: 2, exec: 3 });
  const source = Array.from({ length: 48 }, (_, index) => ({ index, net: -1 }));
  const stages = new Map<
    string,
    {
      parentKey: string;
      stage: "base" | "main" | "real" | "exec";
      window: { long: number; short: number; last: number };
      input: readonly (typeof source)[number][];
      rows: readonly (typeof source)[number][];
    }
  >();
  const result = stageProgress(source, "BTC:short:cfg-A", rule, grid, {
    include: () => true,
    visit: (lane) => stages.set(lane.key, lane),
  });
  assert.equal(result.evaluated.base, 1);
  assert.equal(result.evaluated.main, 1);
  assert.equal(result.evaluated.real, 1);
  assert.equal(result.evaluated.exec, 1);
  for (const [key, lane] of stages) {
    if (lane.stage === "base" || lane.stage === "exec") continue;
    const parent = stages.get(lane.parentKey);
    assert.ok(parent, key);
    assert.ok(
      lane.rows.every((row) => parent!.rows.includes(row)),
      key,
    );
    if (lane.window.last)
      assert.ok(
        lane.rows.every((row) => row.net < 0),
        key,
      );
  }
});
