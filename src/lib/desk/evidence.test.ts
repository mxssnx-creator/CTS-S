import assert from "node:assert/strict";
import test from "node:test";
import { evidenceAt, evidencePrefix, liveEvidence, LIVE_EVIDENCE } from "./evidence.ts";

const old = Array.from({ length: 8 }, () => [2, -1]).flat();
const recent = [2, -1, 2, -1, 2, -1, 2, -1];

test("signed qualification requires two independent fully populated profitable windows", () => {
  const passing = [...old, ...recent];
  assert.equal(liveEvidence(passing, 1.15), true);
  assert.equal(liveEvidence(passing.slice(1), 1.15), false);
  assert.equal(liveEvidence([...old, ...recent.map((n) => n > 0 ? 1 : -2)], 1.15), false);
  assert.equal(liveEvidence(passing, 2.01), false);
  assert.equal(liveEvidence([...old, ...recent.slice(1), NaN], 1.15), false);
  assert.equal(liveEvidence(new Array(24).fill(2), 1.15), false);
});

test("future trade outcomes never vote at an earlier entry", () => {
  const nets = [...old, ...recent];
  const a = evidenceAt(evidencePrefix(nets), 24, LIVE_EVIDENCE);
  const b = evidenceAt(evidencePrefix([...nets, -9, -9, -9, -9]), 24, LIVE_EVIDENCE);
  assert.deepEqual(a, b);
  assert.equal(a.ok, true);
  assert.equal(evidenceAt(evidencePrefix([...nets, -9, -9, -9, -9]), 28, LIVE_EVIDENCE).ok, false);
});
