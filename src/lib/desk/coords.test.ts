import assert from "node:assert/strict";
import test from "node:test";
import {
  arbPlan,
  axisFraction,
  betaOf,
  btcIndication,
  clearsNeutral,
  lastFloor,
  NEUTRAL_PF,
  pfOrderScore,
  positionCostRate,
  reverseIndication,
  sequentialOnNets,
  sizedFraction,
  sleeveScales,
  snapStep,
  tightenStop,
  trailStop,
} from "./coords.ts";

test("stages run long, then short, then last — disjoint, not nested", () => {
  const nets = [...Array(10).fill(-1), 1, 1, 1, 1, 2, 2];
  const blocked = sequentialOnNets(nets, 10, 4, 2, 1.1, false);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, "long");
  const fresh = sequentialOnNets([1, 1, 1, 1, 1, 1], 10, 4, 2, 1.1, true);
  assert.equal(fresh.ok, true);
  assert.equal(fresh.passed, 2);
  const green = sequentialOnNets([2, 2, 2, 2, 2, 2, 2, 2, 2, -1], 4, 4, 2, 1.1, false);
  assert.equal(green.ok, true);
  assert.equal(green.passed, 3);
});

test("position cost is taker plus maker plus 20% slippage", () => {
  const rate = positionCostRate(0.0005, 0.0002, 0.2);
  assert.ok(Math.abs(rate - 0.00084) < 1e-12);
});

test("fixed trail keeps the base distance and dynamic extends it", () => {
  const fixed = trailStop("long", 100, 110, 5, "fixed", 0.4);
  assert.equal(fixed, 105);
  const dyn = trailStop("long", 100, 110, 5, "dyn", 0.4);
  assert.equal(dyn, 101);
  assert.equal(tightenStop("long", 100, 95), 100);
  assert.equal(tightenStop("short", 100, 104), 100);
});

test("PF ratio 4 prefers a real factor, and a busy good book beats a sparse hotter one", () => {
  const quality = pfOrderScore(2, 12, 4);
  const churn = pfOrderScore(1.05, 80, 4);
  assert.ok(quality > churn);
  assert.ok(pfOrderScore(2, 40, 4) > pfOrderScore(2, 8, 4));
  assert.ok(pfOrderScore(1.55, 30, 4) > pfOrderScore(2.4, 8, 4));
  assert.equal(pfOrderScore(1, 40, 4), Number.NEGATIVE_INFINITY);
});

test("axis volume fills more of the cap than a signal family and stays the majority sleeve", () => {
  const cold = axisFraction(0.35, 0, 0.42);
  const family = sizedFraction(0.35, 0, 0.12);
  assert.ok(cold > family);
  assert.ok(cold <= 0.35);
  assert.equal(axisFraction(0.35, 2, 0.42), 0.35);
  const scales = sleeveScales(0.42, [0.12, 0.1]);
  assert.ok(scales[0]! > scales[1]! * 2);
});

test("size grows with passed stages and never clears the cap", () => {
  const cold = sizedFraction(0.35, 0, 0.12);
  const hot = sizedFraction(0.35, 3, 0.12);
  assert.ok(hot > cold);
  assert.ok(Math.abs(hot - 0.35) < 1e-9);
});

test("arb needs both venues and the cost", () => {
  assert.equal(arbPlan(100, 100.01, 0.00084, 12), null);
  const hit = arbPlan(100, 101, 0.00084, 12);
  assert.equal(hit?.cheap, "bingx");
  assert.equal(hit?.rich, "bybit");
  assert.ok((hit?.bps ?? 0) > (hit?.need ?? 0));
});

test("reverse fades only when BTC does not confirm", () => {
  assert.equal(reverseIndication(-0.02, 0.001, 0.004).side, "long");
  assert.equal(reverseIndication(-0.02, -0.02, 0.004).side, null);
  const rel = btcIndication(-0.002, 0.01, 1);
  assert.equal(rel.side, "long");
  const beta = betaOf([0.01, 0.02, -0.01, 0.01, 0.0, 0.02, -0.01, 0.01], [0.01, 0.02, -0.01, 0.01, 0.0, 0.02, -0.01, 0.01]);
  assert.ok(Math.abs(beta - 1) < 1e-9);
});

test("a profit factor of 1 is neutral and is not a pass", () => {
  assert.equal(NEUTRAL_PF, 1);
  assert.equal(clearsNeutral(1, 1.15), false);
  assert.equal(clearsNeutral(1.2, 1.15), true);
  assert.equal(clearsNeutral(Number.POSITIVE_INFINITY, 1.15), true);
  assert.equal(clearsNeutral(1.1, 1.2), false);
  const floor = lastFloor(1.15);
  assert.ok(floor > NEUTRAL_PF);
  assert.ok(floor < 1.15);
});

test("dynamic ratio 0.4 stays on the 0.1 grid", () => {
  assert.equal(snapStep(0.4, 0.2, 0.6, 0.1), 0.4);
  assert.equal(snapStep(23, 10, 40, 10), 20);
  assert.equal(snapStep(28, 4, 28, 4), 28);
});
