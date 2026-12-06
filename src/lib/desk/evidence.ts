import { clearsNeutral, effectiveMinPf, pfBetween, prefixOf } from "./coords.ts";

export interface EvidenceRule {
  history: number;
  last: number;
  minPf: number;
  lastPf: number;
  autoPf?: boolean;
  autoMargin?: number;
}

export const EXEC_SHORT_WINDOWS: readonly number[] = [0, 10, 15, 20, 25];
export const DEFAULT_PREHISTORY_DAYS = 28;
export const EVIDENCE_WINDOWS = { history: 16, last: 12 } as const;
export const MAX_EVIDENCE_WINDOW = 60;
export const REPLAY_EVIDENCE: EvidenceRule = { ...EVIDENCE_WINDOWS, minPf: 1.25, lastPf: 1.15 };
export const LIVE_EVIDENCE: EvidenceRule = { ...EVIDENCE_WINDOWS, minPf: 1.35, lastPf: 1.25 };

export interface EvidencePrefix {
  win: number[];
  loss: number[];
  wins: number[];
  losses: number[];
}

export function evidencePrefix(nets: number[]): EvidencePrefix {
  const sums = prefixOf(nets);
  const wins = [0];
  const losses = [0];
  for (const net of nets) {
    wins.push(wins.at(-1)! + Number(net > 0));
    losses.push(losses.at(-1)! + Number(net < 0));
  }
  return { ...sums, wins, losses };
}

export function evidenceAt(prefix: EvidencePrefix, count: number, rule: EvidenceRule) {
  const recent = count - rule.last;
  const start = recent - rule.history;
  const historyPf = pfBetween(prefix.win, prefix.loss, start, recent);
  const recentPf = pfBetween(prefix.win, prefix.loss, recent, count);
  const mixed = start >= 0 && count < prefix.wins.length &&
    prefix.wins[recent]! - prefix.wins[start]! >= 2 &&
    prefix.losses[recent]! - prefix.losses[start]! >= 2 &&
    prefix.wins[count]! - prefix.wins[recent]! >= 2 &&
    prefix.losses[count]! - prefix.losses[recent]! >= 1;
  const olderFloor = effectiveMinPf(rule.minPf, rule.history, rule.autoPf ?? false, rule.autoMargin);
  const recentFloor = effectiveMinPf(rule.lastPf, rule.last, rule.autoPf ?? false, rule.autoMargin);
  return { ok: mixed && clearsNeutral(historyPf, olderFloor) && clearsNeutral(recentPf, recentFloor),
    historyPf, recentPf, olderFloor, recentFloor };
}

export function positiveExecAt(prefix: EvidencePrefix, count: number, shortN: number, floor: number,
  autoPf: boolean, autoMargin?: number) {
  if (shortN === 0) return { ok: true, reason: "bypass", pf: null };
  const start = count - shortN;
  if (start < 0 || count >= prefix.win.length) return { ok: false, reason: "insufficient", pf: null };
  const pf = pfBetween(prefix.win, prefix.loss, start, count);
  const passed = prefix.wins[count]! - prefix.wins[start]! >= 2 &&
    clearsNeutral(pf, effectiveMinPf(floor, shortN, autoPf, autoMargin));
  return { ok: passed, reason: passed ? "passed" : "min-pf", pf };
}

export function liveEvidence(nets: number[], minPf: number, windows: Pick<EvidenceRule, "history" | "last" | "autoPf"> = LIVE_EVIDENCE, execShortN = 0) {
  if (!nets.every(Number.isFinite)) return false;
  const prefix = evidencePrefix(nets);
  const ok = evidenceAt(prefix, nets.length, {
    ...windows,
    minPf: Math.max(LIVE_EVIDENCE.minPf, minPf),
    lastPf: Math.max(LIVE_EVIDENCE.lastPf, minPf),
  }).ok;
  return ok && positiveExecAt(prefix, nets.length, execShortN, Math.max(minPf, LIVE_EVIDENCE.lastPf), windows.autoPf ?? false).ok;
}
