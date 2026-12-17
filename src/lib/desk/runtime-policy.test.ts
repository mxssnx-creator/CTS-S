import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoIndicationCooldownMinutes,
  autoMaxHoldMinutes,
  indicationCooldownMs,
  rangePerMinute,
} from "./runtime-policy.ts";

test("automatic maximum hold responds to target distance and measured minute range within configured bounds", () => {
  assert.equal(autoMaxHoldMinutes(0.01, 0.002, 0.001, 6, 240), 8);
  assert.equal(autoMaxHoldMinutes(0.5, 0.0001, 0.001, 6, 240), 240);
  assert.equal(autoMaxHoldMinutes(0.001, 0.02, 0.001, 6, 240), 6);
  assert.throws(() => autoMaxHoldMinutes(0.01, -1, 0.001, 6, 240));
});

test("replay candle ranges convert to per-minute units before auto hold evaluation", () => {
  assert.equal(rangePerMinute(0.01, 30), 0.01 / 30);
  assert.throws(() => rangePerMinute(0.01, 0));
});

test("winning and losing indication pauses are independent durations", () => {
  assert.equal(indicationCooldownMs(true, 2, 15), 120_000);
  assert.equal(indicationCooldownMs(false, 2, 15), 900_000);
  assert.throws(() => indicationCooldownMs(false, 2, -1));
});

test("automatic indication pauses stay at defaults until 12 lane samples, then adapt by that lane PF", () => {
  assert.equal(
    autoIndicationCooldownMinutes(false, Array(11).fill(-1), 2, 15),
    15,
  );
  assert.equal(
    autoIndicationCooldownMinutes(false, Array(12).fill(-1), 2, 15),
    30,
  );
  assert.equal(
    autoIndicationCooldownMinutes(true, Array(12).fill(1), 2, 15),
    1,
  );
  assert.equal(
    autoIndicationCooldownMinutes(false, Array(12).fill(1), 2, 15),
    11,
  );
  assert.equal(
    autoIndicationCooldownMinutes(false, Array(12).fill(-1), 2, 15, false),
    15,
  );
});
