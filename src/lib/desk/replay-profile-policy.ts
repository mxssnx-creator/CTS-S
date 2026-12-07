// Replay exclusions calibrated on 2026-11-21–30 UTC, with matched regular and higher costs.
// A profile needs at least 20 raw closes, negative P&L, and PF below 0.85 in every calibration run.
// A profile with positive allocated P&L in calibration is retained.
const EXCLUDED_PROFILES: ReadonlySet<string> = new Set([
  "arb-L8-short-s1.8-t3.2-h12-dyn0.4",
  "brk-L32-long-s1.2-t2.2-h6-dyn0.4",
  "brk-L8-short-s1.2-t2.2-h6",
  "brk-L8-short-s1.2-t2.2-h6-dyn0.4",
  "cts-c-donchian-L32-long-s1.2-t2.2-h6-dyn0.4",
  "cts-c-donchian-L32-long-s1.2-t2.2-h6-fix",
  "cts-c-donchian-L8-short-s1.2-t2.2-h6",
  "cts-c-donchian-L8-short-s1.2-t2.2-h6-dyn0.4",
  "cts-kn-momentum-L16-long-s0-t0-h8-pct1.7999999999999998",
  "cts-kn-momentum-L8-long-s0-t0-h12-pct1.7999999999999998",
  "cts-kn-momentum-L8-short-s0-t0-h12-pct1.7999999999999998",
  "cts-kn-momentum-L8-short-s0-t0-h8-pct1.7999999999999998",
  "pull-L16-long-s1.2-t2.2-h6",
  "pull-L16-long-s1.2-t2.2-h6-fix",
  "pull-L8-long-s1.2-t2.2-h6",
  "pull-L8-long-s1.2-t2.2-h6-dyn0.4",
  "pull-L8-long-s1.2-t2.2-h6-fix",
  "pull-L8-short-s1.8-t3.2-h12-dyn0.4",
  "rel-L16-short-s1.2-t2.2-h6-dyn0.4",
  "rel-L16-short-s1.2-t2.2-h6-fix",
  "rel-L32-long-s1.2-t2.2-h6-dyn0.4",
  "rel-L32-long-s1.2-t2.2-h6-fix",
  "rel-L8-long-s1.2-t2.2-h6",
  "rel-L8-short-s1.2-t2.2-h6",
  "rev-L16-long-s1.2-t2.2-h6",
  "rev-L16-long-s1.2-t2.2-h6-fix",
  "rev-L16-long-s1.8-t3.2-h12",
  "rev-L16-long-s1.8-t3.2-h12-dyn0.4",
  "rev-L16-long-s1.8-t3.2-h12-fix",
  "rev-L32-long-s1.8-t3.2-h12",
  "rev-L32-long-s1.8-t3.2-h12-dyn0.4",
  "rev-L32-long-s1.8-t3.2-h12-fix",
  "rev-L32-short-s1.8-t3.2-h12",
  "rev-L32-short-s1.8-t3.2-h12-dyn0.4",
  "rev-L32-short-s1.8-t3.2-h12-fix",
  "rsi-L8-short-s1.4-t2.2-h4-b35",
  "sar-L8-short-s1.6-t2-h6-af2",
  "sar-L8-short-s1.6-t2-h6-af4",
]);

export function isReplayProfileDisabled(type: string, id: string, intervalMin: number): boolean {
  return type === "cts-kn-momentum" || (intervalMin === 30 && EXCLUDED_PROFILES.has(id));
}
