import {
  DEFAULT_MIN_PF,
  EXEC_END_SHORT_N,
  DEFAULT_PREHISTORY_DAYS,
  EVIDENCE_WINDOWS,
  EXEC_SHORT_N,
  MAX_EVIDENCE_WINDOW,
  MAX_PREHISTORY_DAYS,
  REPLAY_MAX_STOP_RATE,
} from "./evidence.ts";
import type { Settings, VenueId } from "./types.ts";
import { positionCostRate, snapStep } from "./coords.ts";
import { RANK_LABELS } from "./universe.ts";
import { stepPfRulesFromSettings } from "./step-pf.ts";

/** Hard constants. Agents never write this object. Lessons can only tighten checks. */
export const DEFAULT_SETTINGS: Settings = {
  maxPerTrade: 0.35,
  maxOpen: 4,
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
  maxHoldMin: 240,
  autoMaxHold: 1,
  indicationWinPauseMin: 2,
  indicationLossPauseMin: 15,
  autoIndicationPause: 1,
  bingxTaker: 0.0005,
  bingxMaker: 0.0002,
  bybitTaker: 0.00055,
  bybitMaker: 0.0002,
  slipOfFees: 0.2,
  minPf: DEFAULT_MIN_PF,
  stepPfEnabled: 1,
  stepPfMode: 0,
  stepPfRatio: 0.2,
  stepPfMax: 2,
  stepPfMaxStepPct: 3.5,
  stepPfAutoRatio: 4,
  stepPfByStep: "{}",
  stepPfBySlRatio: "{}",
  pfOrderRatio: 4,
  volumeRatio: 0.12,
  axisVolume: 0.42,
  minDistMult: 2.5,
  longN: 20,
  shortN: 9,
  lastN: 3,
  evidenceHistory: EVIDENCE_WINDOWS.history,
  evidenceLast: EVIDENCE_WINDOWS.last,
  stageMainLong: 0,
  stageMainShort: 0,
  stageRealLong: 0,
  stageRealShort: 0,
  stageExecLong: 0,
  execShortN: EXEC_SHORT_N,
  blockPauseBars: 0,
  researchSignals: 0,
  crossProjectSignals: 0,
  replayMicro: 1,
  replayMinimal: 1,
  replayShort: 1,
  replayLowRange: 0,
  researchPositions: 0,
  replayStopCap: REPLAY_MAX_STOP_RATE,
  replayAutoHold: 0,
  replayHoldCapBars: 0,
  replayTightTpHoldBars: 0,
  replayTightTpAtr: 2.2,
  replayCostBuffer: 0,
  replayExecAligned: 0,
  replayDirectionalBlock: 0,
  replayExecConfirmN: EXEC_END_SHORT_N,
  replayTightTpEqualVolume: 1,
  replayTightTpCostFloor: 0,
  replayQualificationSlip: 0,
  autoPf: 1,
  axisCont: 5,
  axisPause: 3,
  trailMode: 3,
  trailDyn: 0.4,
  batchSize: 2,
  tp1Frac: 0.34,
  tp2Frac: 0.33,
  arbMinBps: 12,
  symbolCount: 120,
  rankMode: 1,
  forwardDays: 5,
  preHistoryDays: DEFAULT_PREHISTORY_DAYS,
  posNeed: 2,
  bingxEnv: 1,
};

const replayPresetBase = {
  replayHoldCapBars: 0,
  replayTightTpHoldBars: 0,
  replayTightTpAtr: 2.2,
  replayCostBuffer: 0,
  replayDirectionalBlock: 0,
  replayExecConfirmN: EXEC_END_SHORT_N,
  replayTightTpEqualVolume: 1,
  replayTightTpCostFloor: 0,
} as const;

export const REPLAY_COORDINATION_PRESETS = {
  native: {
    ...replayPresetBase,
    replayAutoHold: 0,
    replayExecAligned: 0,
    replayQualificationSlip: 0,
  },
  costCalibratedAuto: {
    ...replayPresetBase,
    replayAutoHold: 1,
    replayExecAligned: 1,
    replayQualificationSlip: 0.5,
  },
} as const;

export const FEE_RATE: Record<"bybit" | "bingx", number> = {
  bybit: 0.00055,
  bingx: 0.0005,
};

export const PASS_HASH =
  "e703f69855bb6b6e47158d174ed7e752f169c50222b16ff015f63d7f7f8d853c";

export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

export function clampSettings(next: Settings): Settings {
  const s = { ...DEFAULT_SETTINGS, ...next };
  s.maxPerTrade = clamp(s.maxPerTrade, 0.01, 0.5);
  s.maxOpen = Math.round(clamp(s.maxOpen, 1, 8));
  s.stopLoss = clamp(s.stopLoss, 0.005, 0.12);
  s.tp1 = clamp(s.tp1, 0.05, 0.4);
  s.tp2 = clamp(s.tp2, s.tp1, 1);
  s.tp3 = clamp(s.tp3, s.tp2, 2);
  s.maxSlippage = clamp(s.maxSlippage, 0.002, 0.04);
  s.cancelUnfilledS = Math.round(clamp(s.cancelUnfilledS, 1, 12));
  s.dailyLossLimit = clamp(s.dailyLossLimit, 0.02, 0.25);
  s.lossStreakPause = Math.round(clamp(s.lossStreakPause, 2, 6));
  s.pauseMin = Math.round(clamp(s.pauseMin, 10, 240));
  s.echoMaxWeight = clamp(s.echoMaxWeight, 0, 0.3);
  s.leverage = Math.round(clamp(s.leverage, 1, 10));
  s.paperEquity = clamp(s.paperEquity, 100, 1_000_000);
  s.carefulCap = clamp(s.carefulCap, 0.05, 0.35);
  s.blindExitS = Math.round(clamp(s.blindExitS, 2, 15));
  s.maxSpreadBps = clamp(s.maxSpreadBps, 2, 20);
  s.gate = clamp(s.gate, 0.5, 0.95);
  s.holdMin = clamp(s.holdMin, 1, 48);
  s.maxHoldMin = Math.round(clamp(s.maxHoldMin, s.holdMin, 1440));
  s.autoMaxHold = Math.round(clamp(s.autoMaxHold, 0, 1));
  s.indicationWinPauseMin = Math.round(clamp(s.indicationWinPauseMin, 0, 240));
  s.indicationLossPauseMin = Math.round(
    clamp(s.indicationLossPauseMin, 0, 1440),
  );
  s.autoIndicationPause = Math.round(clamp(s.autoIndicationPause, 0, 1));
  s.bingxTaker = clamp(s.bingxTaker, 0.0001, 0.001);
  s.bingxMaker = clamp(s.bingxMaker, 0, 0.0006);
  s.bybitTaker = clamp(s.bybitTaker, 0.0001, 0.001);
  s.bybitMaker = clamp(s.bybitMaker, 0, 0.0006);
  s.slipOfFees = clamp(s.slipOfFees, 0, 0.5);
  s.minPf = clamp(s.minPf, 1.01, 2.5);
  s.stepPfEnabled = Math.round(clamp(s.stepPfEnabled, 0, 1));
  s.stepPfMode = Math.round(clamp(s.stepPfMode, 0, 1));
  s.stepPfRatio = snapStep(clamp(s.stepPfRatio, 0.1, 1.5), 0.1, 1.5, 0.05);
  s.stepPfMax = snapStep(clamp(s.stepPfMax, 1, 2), 1, 2, 0.01);
  s.stepPfMaxStepPct = snapStep(
    clamp(s.stepPfMaxStepPct, 0.1, 100),
    0.1,
    100,
    0.1,
  );
  s.stepPfAutoRatio = snapStep(clamp(s.stepPfAutoRatio, 1, 10), 1, 10, 1);
  const stepPfRules = stepPfRulesFromSettings(s);
  s.stepPfByStep = JSON.stringify(stepPfRules.byStep ?? {});
  s.stepPfBySlRatio = JSON.stringify(stepPfRules.bySlRatio ?? {});
  s.pfOrderRatio = snapStep(clamp(s.pfOrderRatio, 1, 10), 1, 10, 1);
  s.volumeRatio = clamp(s.volumeRatio, 0, 0.6);
  s.axisVolume = clamp(s.axisVolume, 0.2, 0.6);
  s.minDistMult = clamp(s.minDistMult, 1.2, 8);
  s.longN = snapStep(s.longN, 8, 48, 4);
  s.shortN = snapStep(s.shortN, 6, 12, 3);
  s.lastN = snapStep(s.lastN, 1, 6, 1);
  s.evidenceHistory = Math.round(
    clamp(s.evidenceHistory, 12, MAX_EVIDENCE_WINDOW),
  );
  s.evidenceLast = Math.round(clamp(s.evidenceLast, 12, MAX_EVIDENCE_WINDOW));
  for (const key of [
    "stageMainLong",
    "stageMainShort",
    "stageRealLong",
    "stageRealShort",
    "stageExecLong",
  ] as const) {
    s[key] = snapStep(s[key], 0, 60, 5);
  }
  s.execShortN = EXEC_SHORT_N;
  s.autoPf = Math.round(clamp(s.autoPf, 0, 1));
  for (const key of [
    "replayMicro",
    "replayMinimal",
    "replayShort",
    "replayLowRange",
  ] as const) {
    s[key] = Math.round(clamp(s[key], 0, 1));
  }
  s.crossProjectSignals = Math.round(clamp(s.crossProjectSignals, 0, 1));
  s.researchSignals = Math.round(clamp(s.researchSignals, 0, 1));
  s.researchPositions = Math.round(clamp(s.researchPositions, 0, 1));
  s.replayStopCap = clamp(s.replayStopCap, 0.01, 0.12);
  s.replayAutoHold = Math.round(clamp(s.replayAutoHold, 0, 2));
  s.replayHoldCapBars = Math.round(clamp(s.replayHoldCapBars, 0, 36));
  s.replayTightTpHoldBars = Math.round(clamp(s.replayTightTpHoldBars, 0, 36));
  s.replayTightTpAtr = clamp(s.replayTightTpAtr, 1, 5);
  s.replayCostBuffer = clamp(s.replayCostBuffer, 0, 0.5);
  s.replayExecAligned = Math.round(clamp(s.replayExecAligned, 0, 2));
  s.replayDirectionalBlock = Math.round(clamp(s.replayDirectionalBlock, 0, 1));
  s.replayExecConfirmN = EXEC_END_SHORT_N;
  s.replayTightTpEqualVolume = Math.round(
    clamp(s.replayTightTpEqualVolume, 0, 1),
  );
  s.replayTightTpCostFloor = Math.round(clamp(s.replayTightTpCostFloor, 0, 1));
  s.replayQualificationSlip = clamp(s.replayQualificationSlip, 0, 1);
  s.blockPauseBars = Math.round(clamp(s.blockPauseBars, 0, 60));
  s.axisCont = Math.round(clamp(s.axisCont, 1, 12));
  s.axisPause = Math.round(clamp(s.axisPause, 1, 12));
  s.trailMode = Math.round(clamp(s.trailMode, 0, 3));
  s.trailDyn = snapStep(clamp(s.trailDyn, 0.1, 0.8), 0.1, 0.8, 0.1);
  s.batchSize = Math.round(clamp(s.batchSize, 1, 8));
  s.tp1Frac = clamp(s.tp1Frac, 0.2, 0.5);
  s.tp2Frac = clamp(s.tp2Frac, 0.2, 0.5);
  s.arbMinBps = clamp(s.arbMinBps, 4, 80);
  s.symbolCount = Math.round(clamp(s.symbolCount, 8, 120));
  s.rankMode = Math.round(clamp(s.rankMode, 0, 3));
  s.forwardDays = Math.round(clamp(s.forwardDays, 3, 14));
  s.preHistoryDays = Math.round(
    clamp(s.preHistoryDays, 14, MAX_PREHISTORY_DAYS),
  );
  s.posNeed = Math.round(clamp(s.posNeed, 2, 4));
  s.bingxEnv = Math.round(clamp(s.bingxEnv, 0, 1));
  return s;
}

export function venueCost(
  s: Settings,
  venue: VenueId,
): { taker: number; maker: number; slip: number; roundTrip: number } {
  const taker = venue === "bingx" ? s.bingxTaker : s.bybitTaker;
  const maker = venue === "bingx" ? s.bingxMaker : s.bybitMaker;
  const roundTrip = positionCostRate(taker, maker, s.slipOfFees);
  return { taker, maker, slip: roundTrip - taker - maker, roundTrip };
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

export interface SliderSpec {
  key: keyof Settings;
  label: string;
  min: number;
  max: number;
  step: number;
  digits: number;
  group: "Risk" | "Windows" | "Universe" | "Costs";
}

function slider(
  key: keyof Settings,
  label: string,
  min: number,
  max: number,
  step: number,
  digits: number,
  group: SliderSpec["group"],
): SliderSpec {
  return { key, label, min, max, step, digits, group };
}

export const RISK_SLIDERS: SliderSpec[] = [
  slider("maxPerTrade", "Max per trade", 0.01, 0.5, 0.01, 2, "Risk"),
  slider("maxOpen", "Max open", 1, 8, 1, 0, "Risk"),
  slider("stopLoss", "Stop loss", 0.005, 0.12, 0.005, 3, "Risk"),
  slider("leverage", "Leverage", 1, 10, 1, 0, "Risk"),
  slider("dailyLossLimit", "Daily loss limit", 0.02, 0.25, 0.01, 2, "Risk"),
  slider("paperEquity", "Paper equity", 1000, 100000, 1000, 0, "Risk"),
  slider("lossStreakPause", "Loss streak pause", 2, 6, 1, 0, "Risk"),
  slider("pauseMin", "Pause minutes", 10, 240, 10, 0, "Risk"),
  slider("echoMaxWeight", "Echo max weight", 0, 0.3, 0.01, 2, "Risk"),
  slider("carefulCap", "Careful size cap", 0.05, 0.35, 0.01, 2, "Risk"),
  slider("gate", "Quality gate", 0.5, 0.95, 0.01, 2, "Risk"),
  slider("maxSpreadBps", "Max spread bps", 2, 20, 1, 0, "Risk"),
  slider("axisCont", "Axis count cap", 1, 12, 1, 0, "Risk"),
  slider("axisVolume", "Axis volume", 0.2, 0.6, 0.02, 2, "Risk"),
  slider("axisPause", "Axis pause", 1, 12, 1, 0, "Risk"),
  slider("batchSize", "Batch size", 1, 8, 1, 0, "Risk"),
  slider("tp1", "Take profit 1", 0.05, 0.4, 0.01, 2, "Risk"),
  slider("tp2", "Take profit 2", 0.1, 1, 0.01, 2, "Risk"),
  slider("tp3", "Take profit 3", 0.2, 2, 0.05, 2, "Risk"),
  slider("tp1Frac", "TP1 fraction", 0.2, 0.5, 0.01, 2, "Risk"),
  slider("tp2Frac", "TP2 fraction", 0.2, 0.5, 0.01, 2, "Risk"),
  slider("holdMin", "Hold minutes", 1, 48, 1, 0, "Risk"),
  slider("maxHoldMin", "Maximum hold minutes", 6, 1440, 1, 0, "Risk"),
  slider("autoMaxHold", "Auto-calculate maximum hold", 0, 1, 1, 0, "Risk"),
  slider(
    "indicationWinPauseMin",
    "Indication pause after win (minutes)",
    0,
    240,
    1,
    0,
    "Windows",
  ),
  slider(
    "indicationLossPauseMin",
    "Indication pause after loss (minutes)",
    0,
    1440,
    1,
    0,
    "Windows",
  ),
  slider(
    "autoIndicationPause",
    "Auto-adjust pauses after 12 lane closes",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider("blindExitS", "Blind exit seconds", 2, 15, 1, 0, "Risk"),
  slider("cancelUnfilledS", "Cancel unfilled seconds", 1, 12, 1, 0, "Risk"),
  slider("maxSlippage", "Max slippage", 0.002, 0.04, 0.002, 3, "Risk"),
  slider("longN", "Long window", 8, 48, 4, 0, "Windows"),
  slider("shortN", "Axis short window", 6, 12, 3, 0, "Windows"),
  slider("lastN", "Last window", 1, 6, 1, 0, "Windows"),
  slider(
    "evidenceHistory",
    "Evidence older closes",
    12,
    MAX_EVIDENCE_WINDOW,
    1,
    0,
    "Windows",
  ),
  slider(
    "evidenceLast",
    "Evidence recent closes",
    12,
    MAX_EVIDENCE_WINDOW,
    1,
    0,
    "Windows",
  ),
  slider(
    "stageMainLong",
    "Main extra Long branch (0 off)",
    0,
    60,
    5,
    0,
    "Windows",
  ),
  slider(
    "stageMainShort",
    "Main extra Short branch (0 off)",
    0,
    60,
    5,
    0,
    "Windows",
  ),
  slider(
    "stageRealLong",
    "Real extra Long branch (0 off)",
    0,
    60,
    5,
    0,
    "Windows",
  ),
  slider(
    "stageRealShort",
    "Real extra Short branch (0 off)",
    0,
    60,
    5,
    0,
    "Windows",
  ),
  slider(
    "stageExecLong",
    "Exec extra Long branch (0 off)",
    0,
    60,
    5,
    0,
    "Windows",
  ),
  slider("autoPf", "Auto PF sample adjustment", 0, 1, 1, 0, "Windows"),
  slider("replayMicro", "Replay Micro positions", 0, 1, 1, 0, "Windows"),
  slider("replayMinimal", "Replay Minimal positions", 0, 1, 1, 0, "Windows"),
  slider(
    "replayLowRange",
    "Replay Low-Range candidates",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider("replayShort", "Replay Short positions", 0, 1, 1, 0, "Windows"),
  slider(
    "crossProjectSignals",
    "Cross-project candidate signals in replay",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "researchSignals",
    "Experimental signals in replay",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "researchPositions",
    "Experimental stop, target and trail grid",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayStopCap",
    "Replay initial stop cap",
    0.01,
    0.12,
    0.005,
    3,
    "Windows",
  ),
  slider(
    "replayAutoHold",
    "Auto hold 0 native, 1 wide, 2 near native",
    0,
    2,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayHoldCapBars",
    "Replay hold cap bars (0 native)",
    0,
    36,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayTightTpHoldBars",
    "Tight target hold cap bars (0 native)",
    0,
    36,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayTightTpAtr",
    "Tight target threshold in ATR",
    1,
    5,
    0.1,
    1,
    "Windows",
  ),
  slider(
    "replayCostBuffer",
    "Extra validation slippage of fees",
    0,
    0.5,
    0.05,
    2,
    "Costs",
  ),
  slider(
    "replayExecAligned",
    "Exec ranking 0 native, 1 prefer, 2 require",
    0,
    2,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayDirectionalBlock",
    "Independent Block history by direction",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayTightTpEqualVolume",
    "Raise tight-target weight to common ratio",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayTightTpCostFloor",
    "Raise tight-target distances to fee floor",
    0,
    1,
    1,
    0,
    "Windows",
  ),
  slider(
    "replayQualificationSlip",
    "Minimum qualification slippage of fees",
    0,
    1,
    0.05,
    2,
    "Costs",
  ),
  slider("blockPauseBars", "Replay loss pause bars", 0, 60, 1, 0, "Windows"),
  slider("posNeed", "Last 1–4 windows that must pass", 2, 4, 1, 0, "Windows"),
  slider("minPf", "Min profit factor", 1.01, 2.5, 0.01, 2, "Windows"),
  slider("stepPfEnabled", "TP-step PF floor enabled", 0, 1, 1, 0, "Windows"),
  slider("stepPfMode", "TP-step PF mode (0 auto, 1 manual)", 0, 1, 1, 0, "Windows"),
  slider(
    "stepPfRatio",
    "TP-step PF slope per 1% target",
    0.1,
    1.5,
    0.05,
    2,
    "Windows",
  ),
  slider("stepPfMax", "TP-step PF cap", 1, 2, 0.01, 2, "Windows"),
  slider(
    "stepPfMaxStepPct",
    "TP-step distance cap (%)",
    0.1,
    100,
    0.1,
    1,
    "Windows",
  ),
  slider("stepPfAutoRatio", "TP-step PF strength", 1, 10, 1, 0, "Windows"),
  slider("pfOrderRatio", "PF / orders ratio", 1, 10, 1, 0, "Windows"),
  slider("trailMode", "Trail mode 0–3", 0, 3, 1, 0, "Windows"),
  slider("trailDyn", "Dynamic trail", 0.1, 0.8, 0.1, 1, "Windows"),
  slider("minDistMult", "Min distance × cost", 1.2, 8, 0.1, 1, "Windows"),
  slider("symbolCount", "Symbols", 8, 120, 1, 0, "Universe"),
  slider("rankMode", "Order symbols by", 0, 3, 1, 0, "Universe"),
  slider("bingxEnv", "BingX book", 0, 1, 1, 0, "Universe"),
  slider("forwardDays", "Forward days", 3, 14, 1, 0, "Universe"),
  slider(
    "preHistoryDays",
    "Replay prehistory days",
    14,
    MAX_PREHISTORY_DAYS,
    1,
    0,
    "Universe",
  ),
  slider("volumeRatio", "Volume ratio", 0, 0.6, 0.01, 2, "Universe"),
  slider("slipOfFees", "Slippage of fees", 0, 0.5, 0.01, 2, "Costs"),
  slider("bingxTaker", "BingX taker", 0.0001, 0.001, 0.0001, 4, "Costs"),
  slider("bingxMaker", "BingX maker", 0, 0.0006, 0.0001, 4, "Costs"),
  slider("bybitTaker", "Bybit taker", 0.0001, 0.001, 0.0001, 4, "Costs"),
  slider("bybitMaker", "Bybit maker", 0, 0.0006, 0.0001, 4, "Costs"),
  slider("arbMinBps", "Arb min bps", 4, 80, 1, 0, "Costs"),
];

export function formatSlider(spec: SliderSpec, value: number): string {
  if (spec.key === "rankMode")
    return RANK_LABELS[Math.round(value)] ?? RANK_LABELS[0];
  if (spec.key === "bingxEnv")
    return Math.round(value) >= 1 ? "x02 simulated" : "real BingX";
  if (spec.digits === 0) return String(Math.round(value));
  return value.toFixed(spec.digits);
}
