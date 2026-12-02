import type { Settings } from "./types";

/** Hard constants. Agents never write this object. Lessons can only tighten checks. */
export const DEFAULT_SETTINGS: Settings = {
  maxPerTrade: 0.35,
  maxOpen: 3,
  stopLoss: 0.05,
  tp1: 0.25,
  tp2: 0.6,
  tp3: 1.2,
  maxSlippage: 0.02,
  cancelUnfilledS: 3,
  dailyLossLimit: 0.15,
  lossStreakPause: 3,
  pauseMin: 30,
  echoMaxWeight: 0.15,
  leverage: 3,
  paperEquity: 10_000,
  marketCarefulBtc: -0.02,
  marketNoBuysBtc: -0.03,
  marketNoBuysSol: -0.05,
  carefulCap: 0.15,
  blindExitS: 5,
  maxSpreadBps: 8,
  gate: 0.72,
  holdMin: 6,
};

export const FEE_RATE: Record<"bybit" | "bingx", number> = {
  bybit: 0.00055,
  bingx: 0.0005,
};

export const PASS_HASH = "e703f69855bb6b6e47158d174ed7e752f169c50222b16ff015f63d7f7f8d853c";

export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

export function clampSettings(next: Settings): Settings {
  const s = { ...next };
  s.maxPerTrade = clamp(s.maxPerTrade, 0.01, 0.35);
  s.maxOpen = Math.round(clamp(s.maxOpen, 1, 3));
  s.stopLoss = clamp(s.stopLoss, 0.005, 0.05);
  s.tp1 = clamp(s.tp1, 0.05, 0.25);
  s.tp2 = clamp(s.tp2, s.tp1, 0.6);
  s.tp3 = clamp(s.tp3, s.tp2, 1.2);
  s.maxSlippage = clamp(s.maxSlippage, 0.002, 0.02);
  s.cancelUnfilledS = Math.round(clamp(s.cancelUnfilledS, 1, 3));
  s.dailyLossLimit = clamp(s.dailyLossLimit, 0.02, 0.15);
  s.lossStreakPause = Math.round(clamp(s.lossStreakPause, 2, 3));
  s.pauseMin = Math.round(clamp(s.pauseMin, 30, 180));
  s.echoMaxWeight = clamp(s.echoMaxWeight, 0, 0.15);
  s.leverage = Math.round(clamp(s.leverage, 1, 5));
  s.paperEquity = clamp(s.paperEquity, 100, 1_000_000);
  s.carefulCap = clamp(s.carefulCap, 0.05, 0.15);
  s.blindExitS = Math.round(clamp(s.blindExitS, 2, 5));
  s.maxSpreadBps = clamp(s.maxSpreadBps, 2, 8);
  s.gate = clamp(s.gate, 0.72, 0.9);
  s.holdMin = clamp(s.holdMin, 1, 30);
  return s;
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}
