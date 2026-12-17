export interface StepPfRules {
  enabled: boolean;
  ratio: number;
  max: number;
  autoPfRatio?: number;
  mode?: "auto" | "manual";
  maxStepPct?: number;
  byStep?: Record<string, number>;
  bySlRatio?: Record<string, number>;
}

export const DEFAULT_STEP_PF: StepPfRules = {
  enabled: true,
  ratio: 0.2,
  max: 2,
  autoPfRatio: 4,
  mode: "auto",
  maxStepPct: 3.5,
};

export function stepPfRulesFromSettings(settings: {
  stepPfEnabled: number;
  stepPfMode: number;
  stepPfRatio: number;
  stepPfMax: number;
  stepPfMaxStepPct: number;
  stepPfAutoRatio: number;
  stepPfByStep: string;
  stepPfBySlRatio: string;
}): StepPfRules {
  const parseOverrides = (value: string): Record<string, number> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error("TP-step PF overrides must be valid JSON objects.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("TP-step PF overrides must be valid JSON objects.");
    return parsed as Record<string, number>;
  };
  const rules: StepPfRules = {
    ...DEFAULT_STEP_PF,
    enabled: settings.stepPfEnabled === 1,
    mode: settings.stepPfMode === 1 ? "manual" : "auto",
    ratio: settings.stepPfRatio,
    max: settings.stepPfMax,
    maxStepPct: settings.stepPfMaxStepPct,
    autoPfRatio: settings.stepPfAutoRatio,
    byStep: parseOverrides(settings.stepPfByStep),
    bySlRatio: parseOverrides(settings.stepPfBySlRatio),
  };
  validateStepPfRules(rules);
  return rules;
}

export function validateStepPfRules(rules: StepPfRules): void {
  if (
    typeof rules.enabled !== "boolean" ||
    !Number.isFinite(rules.ratio) ||
    rules.ratio < 0.1 ||
    rules.ratio > 1.5 ||
    !Number.isFinite(rules.max) ||
    rules.max < 1 ||
    rules.max > 2 ||
    (rules.mode !== "auto" && rules.mode !== "manual") ||
    !Number.isFinite(rules.maxStepPct) ||
    rules.maxStepPct! < 0.1 ||
    rules.maxStepPct! > 100 ||
    Math.abs(rules.maxStepPct! * 10 - Math.round(rules.maxStepPct! * 10)) >
      1e-8 ||
    !Number.isInteger(rules.autoPfRatio) ||
    rules.autoPfRatio! < 1 ||
    rules.autoPfRatio! > 10
  ) {
    throw new Error("Invalid TP-step PF settings.");
  }
  for (const [name, overrides] of [
    ["step", rules.byStep],
    ["SL ratio", rules.bySlRatio],
  ] as const) {
    if (overrides === undefined) continue;
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
      throw new Error("Invalid TP-step PF overrides.");
    const seen = new Set<number>();
    for (const [key, value] of Object.entries(overrides)) {
      const number = Number(key);
      if (
        !key.trim() ||
        !Number.isFinite(number) ||
        (name === "step"
          ? !Number.isSafeInteger(number) || number < 0
          : number <= 0) ||
        seen.has(number) ||
        !Number.isFinite(value) ||
        value <= 1 ||
        value > 100
      ) {
        throw new Error("Invalid TP-step PF overrides.");
      }
      seen.add(number);
    }
  }
}

export function stepPfFloor(
  legacy: number,
  tpPercent: number | undefined,
  rules: StepPfRules,
  slRatio?: number,
): number {
  validateStepPfRules(rules);
  if (
    !rules.enabled ||
    tpPercent === undefined ||
    !Number.isFinite(tpPercent) ||
    tpPercent <= 0
  )
    return legacy;
  const step = Math.floor(tpPercent * 10 + 1e-9);
  const overrides: number[] = [];
  const slKey = slRatio == null ? "" : String(Math.round(slRatio * 1e8) / 1e8);
  for (const [map, key] of [
    [rules.byStep, String(step)],
    [rules.bySlRatio, slKey],
  ] as const) {
    if (!map || !key) continue;
    const match = Object.entries(map).find(
      ([candidate]) => Number(candidate) === Number(key),
    );
    if (match) overrides.push(match[1]);
  }
  if (overrides.length) return Math.max(legacy, ...overrides);
  if (rules.mode === "manual") return legacy;
  const cappedStep = Math.max(0.1, Math.min(rules.maxStepPct!, step / 10));
  const floor = 1 + cappedStep * rules.ratio * (rules.autoPfRatio! / 4);
  return Math.max(legacy, Math.min(rules.max, Math.round(floor * 1e6) / 1e6));
}

export function tpStepFloor(
  legacy: number,
  steps: readonly { tpPercent: number; slRatio?: number }[],
  rules: StepPfRules,
): number {
  return steps.reduce(
    (floor, step) =>
      Math.max(floor, stepPfFloor(legacy, step.tpPercent, rules, step.slRatio)),
    legacy,
  );
}
