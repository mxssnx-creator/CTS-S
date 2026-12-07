import assert from "node:assert/strict";
import test from "node:test";
import { BASE_SHORT_NS, DISABLED_STAGE_LAST, EXEC_SHORT_N, negativeLastAt, evidenceAt, evidencePrefix, liveEvidence, positiveExecAt, LIVE_EVIDENCE } from "./evidence.ts";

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


test("Exec Short uses exactly twenty prior closes", () => {
  assert.equal(EXEC_SHORT_N, 20);
  const wins = Array.from({ length: 10 }, () => [2, -1]).flat();
  const nets = [...Array(10).fill(-3), ...wins];
  const prefix = evidencePrefix([...nets, -100, -100]);
  assert.equal(positiveExecAt(prefix, 30, 1.15, false).ok, true);
  assert.equal(positiveExecAt(prefix, 20, 1.15, false).reason, "min-pf");
  assert.equal(positiveExecAt(prefix, 19, 1.15, false).reason, "insufficient");
  assert.equal(positiveExecAt(prefix, 30, 1.15, false).pf, 2);
});

test("signed eligibility still requires the separate twenty-close Exec window after older and recent evidence passes", () => {
  const olderEight = Array.from({ length: 4 }, () => [20, -1]).flat();
  const nets = [...olderEight, ...Array(8).fill(-4), ...recent];
  assert.equal(evidenceAt(evidencePrefix(nets), nets.length, LIVE_EVIDENCE).ok, true);
  assert.equal(liveEvidence(nets, 1.15), false);
});

test("Base Short uses three disjoint windows and Exec requires twenty admitted closes", () => {
  for (const short of BASE_SHORT_NS) {
    const shortNets = Array.from({ length: short }, (_, i) => i % 2 ? -1 : 2);
    const raw = [...old, ...shortNets, ...recent];
    const rule = { ...LIVE_EVIDENCE, short };
    assert.equal(evidenceAt(evidencePrefix(raw), raw.length - 1, rule).ok, false);
    assert.equal(evidenceAt(evidencePrefix(raw), raw.length, rule).ok, true);
    assert.equal(evidenceAt(evidencePrefix([...old, ...shortNets.map(n => -n), ...recent]), raw.length, rule).ok, false);

    const tape = Array.from({ length: raw.length + 20 }, (_, i) => i % 2 ? -1 : 2);
    assert.equal(liveEvidence(tape.slice(1), 1.15, rule), false);
    assert.equal(liveEvidence(tape, 1.15, rule), true);
    assert.equal(liveEvidence(tape, 1.15, rule, { ...DISABLED_STAGE_LAST, main: 5, real: 5 }), false);
  }
});

test("negative Last checks exactly each 0–5 window and handles zero as bypass", () => {
  for (let n = 1; n <= 5; n++) {
    const losses = evidencePrefix(Array(n).fill(-1));
    const wins = evidencePrefix(Array(n).fill(1));
    assert.equal(negativeLastAt(losses, n - 1, n, 1.15), false);
    assert.equal(negativeLastAt(losses, n, n, 1.15), true);
    assert.equal(negativeLastAt(wins, n, n, 1.15), false);
  }
  assert.equal(negativeLastAt(evidencePrefix([]), 0, 0, 1.15), true);
});


test("unknown closes block only Last-N windows that contain them", () => {
  const wins = Array.from({ length: 10 }, () => [3, -1]).flat();
  for (const unknown of [NaN, Infinity, -Infinity]) {
    const prefix = evidencePrefix([unknown, ...wins]);
    assert.deepEqual(positiveExecAt(prefix, 20, 1.15, false), { ok: false, reason: "unknown", pf: null });
    assert.deepEqual(positiveExecAt(prefix, 21, 1.15, false), { ok: true, reason: "passed", pf: 3 });
    const losses = evidencePrefix([-2, NaN, -2, -2]);
    assert.equal(negativeLastAt(losses, 3, 2, 1.15), false);
    assert.equal(negativeLastAt(losses, 4, 2, 1.15), true);
    const arranged = evidencePrefix([3, -1, 3, -1, unknown, ...wins]);
    assert.equal(evidenceAt(arranged, 15, { history: 5, short: 5, last: 5, minPf: 1.15, lastPf: 1.15 }).ok, false);
  }
});

test("replay history reserves a separate indicator warm-up before the full default prehistory", async () => {
  const { replayHistoryBars, DEFAULT_PREHISTORY_DAYS, REPLAY_WARMUP_BARS, MAX_PREHISTORY_DAYS } = await import("./evidence.ts");
  assert.equal(DEFAULT_PREHISTORY_DAYS, 56);
  assert.equal(replayHistoryBars(DEFAULT_PREHISTORY_DAYS, 5, 30), (56 + 5) * 48 + REPLAY_WARMUP_BARS);
  assert.equal(replayHistoryBars(MAX_PREHISTORY_DAYS, 5, 30), (90 + 5) * 48 + REPLAY_WARMUP_BARS);
});
