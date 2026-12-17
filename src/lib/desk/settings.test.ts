import assert from "node:assert/strict";
import { test } from "node:test";
import { clampSettings, DEFAULT_SETTINGS, RISK_SLIDERS } from "./settings.ts";
import { stepPfRulesFromSettings } from "./step-pf.ts";

test("pause, TP-step PF and maximum-hold policies have usable defaults and Settings sliders", () => {
  assert.equal(DEFAULT_SETTINGS.indicationWinPauseMin, 2);
  assert.equal(DEFAULT_SETTINGS.indicationLossPauseMin, 15);
  assert.equal(DEFAULT_SETTINGS.autoIndicationPause, 1);
  assert.equal(DEFAULT_SETTINGS.maxHoldMin, 240);
  assert.equal(DEFAULT_SETTINGS.autoMaxHold, 1);
  assert.equal(DEFAULT_SETTINGS.stepPfEnabled, 1);
  assert.equal(DEFAULT_SETTINGS.stepPfMode, 0);
  assert.equal(DEFAULT_SETTINGS.stepPfByStep, "{}");
  assert.equal(DEFAULT_SETTINGS.stepPfBySlRatio, "{}");
  for (const key of [
    "indicationWinPauseMin",
    "indicationLossPauseMin",
    "autoIndicationPause",
    "maxHoldMin",
    "autoMaxHold",
    "stepPfEnabled",
    "stepPfMode",
    "stepPfRatio",
    "stepPfMax",
    "stepPfMaxStepPct",
    "stepPfAutoRatio",
  ]) {
    assert.ok(
      RISK_SLIDERS.some((slider) => slider.key === key),
      `${key} is editable`,
    );
  }
});

test("pause, hold and TP-step PF settings clamp invalid values safely", () => {
  const clamped = clampSettings({
    ...DEFAULT_SETTINGS,
    holdMin: 10,
    maxHoldMin: 3,
    indicationWinPauseMin: -2,
    indicationLossPauseMin: 2000,
    autoIndicationPause: 4,
    stepPfRatio: 0,
    stepPfMax: 3,
    stepPfMaxStepPct: 3.56,
    stepPfAutoRatio: 20,
  });
  assert.equal(clamped.holdMin, 10);
  assert.equal(clamped.maxHoldMin, 10);
  assert.equal(clamped.indicationWinPauseMin, 0);
  assert.equal(clamped.indicationLossPauseMin, 1440);
  assert.equal(clamped.autoIndicationPause, 1);
  assert.equal(clamped.stepPfRatio, 0.1);
  assert.equal(clamped.stepPfMax, 2);
  assert.equal(clamped.stepPfMaxStepPct, 3.6);
  assert.equal(clamped.stepPfAutoRatio, 10);
});

test("exact TP-step and SL-ratio PF overrides persist as validated JSON settings", () => {
  const clamped = clampSettings({
    ...DEFAULT_SETTINGS,
    stepPfByStep: '{"2":1.4}',
    stepPfBySlRatio: '{"0.5":1.6}',
  });
  assert.deepEqual(JSON.parse(clamped.stepPfByStep), { "2": 1.4 });
  assert.deepEqual(JSON.parse(clamped.stepPfBySlRatio), { "0.5": 1.6 });
  assert.equal(stepPfRulesFromSettings(clamped).mode, "auto");
  assert.throws(
    () => clampSettings({ ...DEFAULT_SETTINGS, stepPfByStep: '{"2":1,"02":1.4}' }),
    /Invalid TP-step PF overrides/,
  );
  assert.throws(
    () => clampSettings({ ...DEFAULT_SETTINGS, stepPfBySlRatio: "not-json" }),
    /valid JSON objects/,
  );
  const manual = clampSettings({ ...DEFAULT_SETTINGS, stepPfMode: 1, stepPfByStep: '{"2":1.4}' });
  assert.equal(stepPfRulesFromSettings(manual).mode, "manual");
});
