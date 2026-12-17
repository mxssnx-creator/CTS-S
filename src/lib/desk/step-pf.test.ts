import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STEP_PF,
  stepPfFloor,
  tpStepFloor,
  validateStepPfRules,
} from "./step-pf.ts";

test("TP step PF uses 0.1-percent units, preserves stronger floors, and caps automatically", () => {
  assert.equal(stepPfFloor(1.01, 0.2, DEFAULT_STEP_PF), 1.04);
  assert.equal(stepPfFloor(1.3, 0.2, DEFAULT_STEP_PF), 1.3);
  assert.equal(stepPfFloor(1.1, 5, DEFAULT_STEP_PF), 1.7);
  assert.equal(stepPfFloor(1.1, 20, DEFAULT_STEP_PF), 1.7);
});

test("manual overrides work by target step and stop ratio without lowering range floors", () => {
  const rules = {
    ...DEFAULT_STEP_PF,
    mode: "manual" as const,
    byStep: { "2": 1.4 },
    bySlRatio: { "0.5": 1.6 },
  };
  assert.equal(stepPfFloor(1.1, 0.2, rules), 1.4);
  assert.equal(stepPfFloor(1.1, 0.4, rules, 0.5), 1.6);
  assert.equal(
    tpStepFloor(
      1.1,
      [{ tpPercent: 0.2 }, { tpPercent: 0.4, slRatio: 0.5 }],
      rules,
    ),
    1.6,
  );
  assert.equal(stepPfFloor(1.2, 0.3, { ...rules, enabled: false }), 1.2);
});

test("bad TP step settings fail closed", () => {
  assert.throws(() =>
    validateStepPfRules({
      ...DEFAULT_STEP_PF,
      byStep: { "2": 1.2, "02": 1.4 },
    }),
  );
  assert.throws(() =>
    validateStepPfRules({ ...DEFAULT_STEP_PF, bySlRatio: { "0": 1.2 } }),
  );
  assert.throws(() => validateStepPfRules({ ...DEFAULT_STEP_PF, ratio: 0 }));
});
