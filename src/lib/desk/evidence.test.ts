import assert from "node:assert/strict";
import test from "node:test";
import { evidenceAt, evidencePrefix, liveEvidence, positiveExecAt, LIVE_EVIDENCE } from "./evidence.ts";

const old = Array.from({ length: 8 }, () => [2, -1]).flat();
const recent = Array.from({ length: 6 }, () => [2, -1]).flat();
const count = old.length + recent.length;

test("signed qualification requires two independent fully populated profitable windows", () => {
  assert.equal(LIVE_EVIDENCE.history, 16);
  assert.equal(LIVE_EVIDENCE.last, 12);
  const passing = [...old, ...recent];
  assert.equal(liveEvidence(passing, 1.15), true);
  assert.equal(liveEvidence(passing.slice(1), 1.15), false);
  assert.equal(liveEvidence([...old, ...recent.map((n) => n > 0 ? 1 : -2)], 1.15), false);
  assert.equal(liveEvidence(passing, 2.01), false);
  assert.equal(liveEvidence([...old, ...recent.slice(1), NaN], 1.15), false);
  assert.equal(liveEvidence(new Array(count).fill(2), 1.15), false);
});

test("future trade outcomes never vote at an earlier entry", () => {
  const nets = [...old, ...recent];
  const a = evidenceAt(evidencePrefix(nets), count, LIVE_EVIDENCE);
  const b = evidenceAt(evidencePrefix([...nets, -9, -9, -9, -9]), count, LIVE_EVIDENCE);
  assert.deepEqual(a, b);
  assert.equal(a.ok, true);
  assert.equal(evidenceAt(evidencePrefix([...nets, -9, -9, -9, -9]), count + 4, LIVE_EVIDENCE).ok, false);
});


test("Auto PF raises a sparse window floor and never relaxes the configured minimum", () => {
  const corner = evidencePrefix([...old, ...recent]);
  const ordinary = evidenceAt(corner, count, LIVE_EVIDENCE);
  const adjusted = evidenceAt(corner, count, { ...LIVE_EVIDENCE, autoPf: true });
  assert.equal(ordinary.recentFloor, LIVE_EVIDENCE.lastPf);
  assert.ok(adjusted.recentFloor > ordinary.recentFloor);
  assert.ok(adjusted.olderFloor > ordinary.olderFloor);
});


test("Exec Short uses exactly ten prior closes", () => {
  const wins = Array.from({ length: 5 }, () => [2, -1]).flat();
  const nets = [...Array(10).fill(-3), ...wins];
  const prefix = evidencePrefix([...nets, -100, -100]);
  assert.equal(positiveExecAt(prefix, 20, 1.15, false).ok, true);
  assert.equal(positiveExecAt(prefix, 10, 1.15, false).reason, "min-pf");
  assert.equal(positiveExecAt(prefix, 9, 1.15, false).reason, "insufficient");
  assert.equal(positiveExecAt(evidencePrefix(nets), 20, 1.15, false).pf, 2);
});

test("signed eligibility still requires the separate ten-close Exec window after older and recent evidence passes", () => {
  const newestTen = Array.from({ length: 5 }, () => [1, -1]).flat();
  const nets = [...old, 3, 3, ...newestTen];
  assert.equal(evidenceAt(evidencePrefix(nets), nets.length, LIVE_EVIDENCE).ok, true);
  assert.equal(liveEvidence(nets, 1.15), false);
});
