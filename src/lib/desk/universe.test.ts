import assert from "node:assert/strict";
import test from "node:test";
import { orderUniverse, rankModeOf, selectBases, type UniverseRow } from "./universe.ts";

const rows: UniverseRow[] = [
  { base: "BTC", quoteVol24h: 100, chg1h: 0.01, vol1h: 0.01, exchangeRank: 1 },
  { base: "ETH", quoteVol24h: 80, chg1h: 0.02, vol1h: 0.03, exchangeRank: 2 },
  { base: "PEPE", quoteVol24h: 10, chg1h: 0.2, vol1h: 0.04, exchangeRank: 9 },
  { base: "WIF", quoteVol24h: 40, chg1h: 0.05, vol1h: 0.3, exchangeRank: 4 },
  { base: "TON", quoteVol24h: 30, chg1h: 0.04, vol1h: 0.02, exchangeRank: 3 },
];

test("default order is absolute 1h price distance, forced names stay first", () => {
  const picked = selectBases(rows, "chg1h", 4, ["BTC", "ETH"]);
  assert.deepEqual(picked, ["BTC", "ETH", "PEPE", "WIF"]);
  assert.equal(rankModeOf(0), "chg1h");
});

test("24h volume, 1h volatility, and exchange order each rank the extras", () => {
  assert.equal(selectBases(rows, "vol24h", 3, ["BTC", "ETH"])[2], "WIF");
  assert.equal(selectBases(rows, "vol1h", 3, ["BTC", "ETH"])[2], "WIF");
  assert.deepEqual(selectBases(rows, "exchange", 4, ["SOL"]), ["SOL", "BTC", "ETH", "TON"]);
  const ordered = orderUniverse(rows, "vol24h").map((r) => r.base);
  assert.equal(ordered[0], "BTC");
});

test("count never drops a forced symbol", () => {
  const picked = selectBases(rows, "chg1h", 1, ["BTC", "ETH", "SOL"]);
  assert.deepEqual(picked, ["BTC", "ETH", "SOL"]);
});
