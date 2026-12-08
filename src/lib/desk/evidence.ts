import { clearsNeutral, effectiveMinPf, pfBetween } from "./coords.ts";

export interface StageLast {
  base: number;
  main: number;
  real: number;
  exec: number;
}

export const DISABLED_STAGE_LAST: StageLast = { base: 0, main: 0, real: 0, exec: 0 };

export function negativeLastAt(prefix: EvidencePrefix, count: number, last: number, floor: number,
  autoPf = false, autoMargin?: number) {
  if (last === 0) return true;
  const inversePf = evidenceWindowPf(prefix, count - last, count, true);
  return clearsNeutral(inversePf, effectiveMinPf(floor, last, autoPf, autoMargin));
}

export function negativeLastFilter<T>(rows: T[], net: (row: T) => number, last: number, rule: EvidenceRule) {
  if (!last) return rows;
  const prefix = evidencePrefix(rows.map(net));
  return rows.filter((_, count) => negativeLastAt(prefix, count, last, rule.lastPf, rule.autoPf, rule.autoMargin));
}

export interface EvidenceRule {
  history: number;
  short?: number;
  last: number;
  minPf: number;
  lastPf: number;
  autoPf?: boolean;
  autoMargin?: number;
}

export const BASE_SHORT_NS = [6, 9, 12] as const;
export const EXEC_SHORT_N = 20;
export const EXEC_END_SHORT_N = 20;
export const DEFAULT_MIN_PF = 1.10;
export const STAGE_AUTO_PF_MARGIN = 0.025;
export const REPLAY_MAX_STOP_RATE = 0.03;
export const DEFAULT_PREHISTORY_DAYS = 56;
export const MAX_PREHISTORY_DAYS = 90;
export const REPLAY_WARMUP_BARS = 48;

export function replayHistoryBars(preHistoryDays: number, forwardDays: number, intervalMin: number): number {
  return Math.max(800, Math.ceil((preHistoryDays + forwardDays) * 1440 / intervalMin) + REPLAY_WARMUP_BARS);
}
export const EVIDENCE_WINDOWS = { history: 16, last: 12 } as const;
export const MAX_EVIDENCE_WINDOW = 60;
export const REPLAY_EVIDENCE: EvidenceRule = { ...EVIDENCE_WINDOWS, minPf: 1.15, lastPf: DEFAULT_MIN_PF,
  autoPf: true, autoMargin: STAGE_AUTO_PF_MARGIN };
export const LIVE_EVIDENCE: EvidenceRule = { ...EVIDENCE_WINDOWS, minPf: 1.35, lastPf: 1.25 };

export interface EvidencePrefix {
  win: number[];
  loss: number[];
  wins: number[];
  losses: number[];
  unknown: number[];
}

export function evidencePrefix(nets: number[]): EvidencePrefix {
  const win = [0];
  const loss = [0];
  const wins = [0];
  const losses = [0];
  const unknown = [0];
  for (let i = 0; i < nets.length; i++) {
    const net = nets[i]!;
    const known = Number.isFinite(net);
    win.push(win[i]! + (known && net > 0 ? net : 0));
    loss.push(loss[i]! + (known && net < 0 ? -net : 0));
    wins.push(wins[i]! + Number(known && net > 0));
    losses.push(losses[i]! + Number(known && net < 0));
    unknown.push(unknown[i]! + Number(!known));
  }
  return { win, loss, wins, losses, unknown };
}

export function evidenceWindowPf(prefix: EvidencePrefix, start: number, end: number, inverse = false) {
  if (prefix.unknown[end] !== prefix.unknown[start]) return null;
  return inverse ? pfBetween(prefix.loss, prefix.win, start, end) : pfBetween(prefix.win, prefix.loss, start, end);
}

export function evidenceAt(prefix: EvidencePrefix, count: number, rule: EvidenceRule) {
  const recent = count - rule.last;
  const shortN = rule.short ?? 0;
  const olderEnd = recent - shortN;
  const start = olderEnd - rule.history;
  const historyPf = evidenceWindowPf(prefix, start, olderEnd);
  const recentPf = evidenceWindowPf(prefix, recent, count);
  const shortPf = shortN ? evidenceWindowPf(prefix, olderEnd, recent) : null;
  const mixed = start >= 0 && count < prefix.wins.length &&
    prefix.wins[olderEnd]! - prefix.wins[start]! >= 2 &&
    prefix.losses[olderEnd]! - prefix.losses[start]! >= 2 &&
    prefix.wins[count]! - prefix.wins[recent]! >= 2 &&
    prefix.losses[count]! - prefix.losses[recent]! >= 1;
  const olderFloor = effectiveMinPf(rule.minPf, rule.history, rule.autoPf ?? false, rule.autoMargin);
  const recentFloor = effectiveMinPf(rule.lastPf, rule.last, rule.autoPf ?? false, rule.autoMargin);
  const shortFloor = effectiveMinPf(rule.lastPf, shortN, rule.autoPf ?? false, rule.autoMargin);
  const shortOk = !shortN || (start >= 0 && count < prefix.wins.length &&
    prefix.wins[recent]! - prefix.wins[olderEnd]! >= 2 &&
    prefix.losses[recent]! - prefix.losses[olderEnd]! >= 1 && clearsNeutral(shortPf, shortFloor));
  return { ok: mixed && shortOk && clearsNeutral(historyPf, olderFloor) && clearsNeutral(recentPf, recentFloor),
    historyPf, recentPf, shortPf, olderFloor, recentFloor, shortFloor };
}

export function positiveExecAt(prefix: EvidencePrefix, count: number, floor: number,
  autoPf: boolean, autoMargin?: number) {
  const start = count - EXEC_SHORT_N;
  if (start < 0 || count >= prefix.win.length) return { ok: false, reason: "insufficient", pf: null };
  if (prefix.unknown[count] !== prefix.unknown[start]) return { ok: false, reason: "unknown", pf: null };
  const pf = evidenceWindowPf(prefix, start, count);
  const passed = prefix.wins[count]! - prefix.wins[start]! >= 2 &&
    clearsNeutral(pf, effectiveMinPf(floor, EXEC_SHORT_N, autoPf, autoMargin));
  return { ok: passed, reason: passed ? "passed" : "min-pf", pf };
}

export function liveEvidence(nets: number[], minPf: number, windows: Pick<EvidenceRule, "history" | "short" | "last" | "autoPf"> = LIVE_EVIDENCE,
  stageLast = DISABLED_STAGE_LAST) {
  if (!nets.every(Number.isFinite)) return false;
  const prefix = evidencePrefix(nets);
  const rule = {
    ...windows,
    minPf: Math.max(LIVE_EVIDENCE.minPf, minPf),
    lastPf: Math.max(LIVE_EVIDENCE.lastPf, minPf),
  };
  const passesBase = (count: number) => evidenceAt(prefix, count, rule).ok &&
    negativeLastAt(prefix, count, stageLast.base, rule.lastPf, rule.autoPf);
  if (!passesBase(nets.length)) return false;
  const passesExec = (samples: EvidencePrefix, count: number) =>
    negativeLastAt(samples, count, stageLast.exec, rule.lastPf, rule.autoPf) &&
    positiveExecAt(samples, count - stageLast.exec, rule.lastPf, rule.autoPf ?? false).ok;
  if (!rule.short) return passesExec(prefix, nets.length);
  // Include a sentinel for the current candidate without adding it to any window.
  const current = nets.length;
  const admitted: number[] = [];
  for (let count = rule.history + rule.short + rule.last; count <= current; count++) {
    if (passesBase(count)) admitted.push(count);
  }
  const main = negativeLastFilter(admitted, count => nets[count] ?? 0, stageLast.main, rule);
  const real = negativeLastFilter(main, count => nets[count] ?? 0, stageLast.real, rule);
  if (real.at(-1) !== current) return false;
  const ready = evidencePrefix(real.slice(0, -1).map(count => nets[count]!));
  return passesExec(ready, real.length - 1);
}
