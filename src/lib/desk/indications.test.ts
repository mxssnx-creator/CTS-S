import assert from "node:assert/strict";
import test from "node:test";
import { directionalMovement, efficiencyRatio, indicationFromMids, macdLines, packSideFromBars, packSidesFromBars, parabolicSar, resampleCandles, wilderRsi } from "./indications.ts";

test("RSI rises on a one-way tape and does not read the future", () => {
  const up = Array.from({ length: 40 }, (_, i) => 100 + i);
  const rsi = wilderRsi(up, 8);
  assert.ok(rsi[20]! > 70);
  const bumped = up.slice();
  bumped[30] = 1;
  const next = wilderRsi(bumped, 8);
  assert.equal(rsi[20], next[20]);
  assert.notEqual(rsi[35], next[35]);
});

test("SAR stays long on a rising tape and efficiency is near 1", () => {
  const high = Array.from({ length: 30 }, (_, i) => 100 + i + 0.4);
  const low = Array.from({ length: 30 }, (_, i) => 100 + i - 0.2);
  const sar = parabolicSar(high, low, 0.02, 0.1);
  assert.equal(sar.dir[sar.dir.length - 1], 1);
  const close = low.map((v, i) => (v + high[i]!) / 2);
  const er = efficiencyRatio(close, 10);
  assert.ok(er[20]! > 0.9);
});

test("a finished 5-minute bucket is kept and an open one is dropped", () => {
  const bars = Array.from({ length: 7 }, (_, i) => ({
    t: Date.UTC(2026, 0, 1, 0, i),
    o: 10 + i,
    h: 11 + i,
    l: 9 + i,
    c: 10.5 + i,
  }));
  const out = resampleCandles(bars, 1, 5);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.t, bars[0]!.t);
  assert.equal(out[0]!.h, 15);
  assert.equal(out[0]!.c, bars[4]!.c);
  const future = bars.map((bar) => ({ ...bar }));
  future[6] = { ...future[6]!, h: 999, c: 999 };
  const again = resampleCandles(future, 1, 5);
  assert.equal(again[0]!.h, out[0]!.h);
  assert.equal(again[0]!.c, out[0]!.c);
});

test("MACD and the live mid indication stay causal", () => {
  const close = Array.from({ length: 80 }, (_, i) => 100 + i * 0.4);
  const lines = macdLines(close);
  assert.ok(lines.macd[40]! > lines.sig[40]!);
  const mids = close.slice(0, 20);
  const hit = indicationFromMids(mids);
  assert.equal(hit?.side, "long");
});

test("the minute pack agrees across closed frames and ignores a future bar", () => {
  const bars = Array.from({ length: 240 }, (_, i) => {
    const c = 100 + i * 0.15;
    return { t: Date.UTC(2026, 0, 1) + i * 60_000, o: c - 0.05, h: c + 0.08, l: c - 0.08, c };
  });
  const hit = packSideFromBars(bars);
  assert.equal(hit?.side, "long");
  const crashed = bars.map((bar) => ({ ...bar }));
  crashed[crashed.length - 1] = { ...crashed[crashed.length - 1]!, c: 1, l: 1, h: crashed[crashed.length - 1]!.h };
  assert.equal(packSideFromBars(bars.slice(0, -1))?.side, packSideFromBars(crashed.slice(0, -1))?.side);
});

test("each fully confirmed timeframe pack has its own live candidate", () => {
  const bars = Array.from({ length: 420 }, (_, i) => {
    const c = 100 + i * 0.15;
    return { t: Date.UTC(2026, 0, 1) + i * 60_000, o: c - 0.05, h: c + 0.08, l: c - 0.08, c };
  });
  assert.deepEqual(packSidesFromBars(bars).map(({ kind, side }) => [kind, side]), [
    ["mtf 1+5+15+30", "long"], ["mtf 1+5+15", "long"], ["mtf 15+30", "long"],
  ]);
});


test("Wilder ADX warms through two windows and keeps direction separate from strength", () => {
  const close = Array.from({ length: 60 }, (_, i) => 100 + i);
  const highs = close.map(n => n + 1);
  const lows = close.map(n => n - 1);
  const up = directionalMovement(highs, lows, close);
  const down = directionalMovement(highs.map(n => 300 - n + 2), lows.map(n => 300 - n - 2), close.map(n => 300 - n));
  assert(Number.isNaN(up.adx[26]));
  assert.equal(up.adx[27], 100);
  assert.equal(up.direction[27], 1);
  assert.equal(down.adx[27], 100);
  assert.equal(down.direction[27], -1);
  const flat = directionalMovement(close.map(() => 101), close.map(() => 99), close.map(() => 100));
  assert.equal(flat.adx[27], 0);
  assert.equal(flat.direction[27], 0);
  assert.deepEqual(directionalMovement(highs.slice(0, 40), lows.slice(0, 40), close.slice(0, 40)).adx, up.adx.slice(0, 40));
});
