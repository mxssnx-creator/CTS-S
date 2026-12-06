import assert from "node:assert/strict";
import test from "node:test";
import { closedMinuteHistory, nextScanBatch, PACK_MIN_BARS, syncScanQueue } from "./scan.ts";

test("the entire active roster is scanned once despite a reorder midway through a cycle", () => {
  const roster = Array.from({ length: 120 }, (_, i) => `BASE${i}`);
  let queue: string[] = [];
  const seen = new Set(nextScanBatch(queue, roster, 2));
  const reordered = [...roster].reverse();
  queue = syncScanQueue(queue, roster, reordered);
  while (queue.length) {
    for (const base of nextScanBatch(queue, reordered, 2)) {
      assert(!seen.has(base));
      seen.add(base);
    }
  }
  assert.equal(seen.size, 120);
});

test("only fresh contiguous completed minute bars feed the indication pack", () => {
  const now = 500 * 60_000;
  const bars = Array.from({ length: PACK_MIN_BARS }, (_, i) => ({
    t: now - (PACK_MIN_BARS - i) * 60_000,
    o: 10, h: 11, l: 9, c: 10,
  }));
  assert.equal(closedMinuteHistory(bars, now), bars);
  assert.equal(closedMinuteHistory(bars, now + 3 * 60_000), null);
  assert.equal(closedMinuteHistory(bars.filter((_, i) => i !== 10), now), null);
  assert.equal(closedMinuteHistory([...bars, { ...bars[0]!, t: now }], now), null);
});
