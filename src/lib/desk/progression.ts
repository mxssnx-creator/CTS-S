import { clearsNeutral, effectiveMinPf, pfBetween } from "./coords.ts";
import { BASE_SHORT_NS, LIVE_EVIDENCE, evidenceAt, evidencePrefix, negativeLastAt, positiveExecAt, type EvidenceRule, type StageLast } from "./evidence.ts";

export const AXIS_PREVIOUS = [0, 4, 6, 8, 10, 12] as const;
export const BLOCK_COUNTS = [1, 2, 3, 4, 5, 6] as const;
export const BLOCK_MIN_SAMPLES = 5;
export const BLOCK_WINDOW = 25;

export interface StageOutcome {
  net: number;
}

export interface AxisProjection<T> {
  prev: number;
  key: string;
  mainKey: string;
  realKey: string;
  main: T[];
  real: T[];
  exec: T[];
  pending: Set<T>;
  rejected: Set<T>;
  mainThin: number;
  realThin: number;
  execThin: number;
  confirmThin: number;
}

export function projectAxis<T extends StageOutcome>(
  base: T[], laneKey: string, rule: EvidenceRule, last: StageLast,
  options: { previous?: readonly number[]; confirm?: number; include?: (row: T) => boolean } = {},
): AxisProjection<T>[] {
  const parent = evidencePrefix(base.map(row => row.net));
  return (options.previous ?? AXIS_PREVIOUS).map(prev => {
    const mainKey = `${laneKey}/main:previous-${prev}:last-${last.main}`;
    const realKey = `${mainKey}/real:last-${last.real}`;
    const key = `${realKey}/exec:last-${last.exec}:confirm-${options.confirm ?? 0}`;
    const main: T[] = [];
    let mainThin = 0;
    const ownWin = [0];
    const ownLoss = [0];
    for (const [index, row] of base.entries()) {
      if (index < Math.max(prev, last.main)) {
        if (options.include?.(row) ?? true) mainThin++;
        continue;
      }
      if (!negativeLastAt(parent, index, last.main, rule.lastPf, rule.autoPf, rule.autoMargin)) continue;
      const samples = main.length;
      const pf = samples >= prev
        ? pfBetween(ownWin, ownLoss, samples - prev, samples)
        : pfBetween(parent.win, parent.loss, index - prev, index);
      if (prev && !clearsNeutral(pf, effectiveMinPf(rule.lastPf, prev, rule.autoPf ?? false, rule.autoMargin))) continue;
      main.push(row);
      ownWin.push(ownWin.at(-1)! + Math.max(0, row.net));
      ownLoss.push(ownLoss.at(-1)! + Math.max(0, -row.net));
    }
    const mainPrefix = evidencePrefix(main.map(row => row.net));
    let realThin = 0;
    const real = main.filter((row, count) => {
      if (count < last.real && (options.include?.(row) ?? true)) realThin++;
      return negativeLastAt(mainPrefix, count, last.real, rule.lastPf, rule.autoPf, rule.autoMargin);
    });
    const realPrefix = evidencePrefix(real.map(row => row.net));
    const exec: T[] = [];
    const pending = new Set<T>();
    const rejected = new Set<T>();
    let execThin = 0;
    let confirmThin = 0;
    const confirm = options.confirm ?? 0;
    const confirmed: number[] = [];
    let gain = 0;
    let loss = 0;
    for (const [closed, row] of real.entries()) {
      const positive = positiveExecAt(realPrefix, closed, rule.lastPf, rule.autoPf ?? false, rule.autoMargin);
      const negative = negativeLastAt(realPrefix, closed, last.exec, rule.lastPf, rule.autoPf, rule.autoMargin);
      const completeCount = options.include?.(row) ?? true;
      if (positive.reason === "insufficient") {
        if (completeCount) { pending.add(row); execThin++; }
      } else if (positive.ok && negative && confirmed.length < confirm) {
        if (completeCount) { pending.add(row); confirmThin++; }
      } else if (!positive.ok || !negative || (confirm > 0 && !(gain > 0 &&
        gain >= loss * effectiveMinPf(rule.lastPf, confirm, rule.autoPf ?? false, rule.autoMargin)))) {
        if (completeCount) rejected.add(row);
      } else {
        exec.push(row);
      }
      if (confirm && positive.ok && negative) {
        const old = confirmed.length >= confirm ? confirmed[confirmed.length - confirm]! : 0;
        gain += Math.max(0, row.net) - Math.max(0, old);
        loss += Math.max(0, -row.net) - Math.max(0, -old);
        confirmed.push(row.net);
      }
    }
    return { prev, key, mainKey, realKey, main, real, exec, pending, rejected, mainThin, realThin, execThin, confirmThin };
  });
}

function measuredPf(nets: readonly number[]) {
  const sample = nets.slice(-BLOCK_WINDOW);
  if (sample.length < BLOCK_MIN_SAMPLES) return null;
  const prefix = evidencePrefix(sample);
  return pfBetween(prefix.win, prefix.loss, 0, sample.length);
}

export function evaluateBlockCounts(
  relation: string, parentNets: readonly number[], countNets: ReadonlyMap<number, readonly number[]>,
  active: ReadonlySet<number>, paused: ReadonlySet<number>, floor: number, volumeRatio = 1, pfRatio = 1.1,
) {
  const parentPf = measuredPf(parentNets);
  return BLOCK_COUNTS.map(count => {
    const own = countNets.get(count) ?? [];
    const ownPf = measuredPf(own);
    const ownMature = own.length >= BLOCK_MIN_SAMPLES;
    const configuredFloor = 1 + (floor - 1) * pfRatio * count * volumeRatio;
    const useFloor = ownMature ? Math.max(floor, configuredFloor, parentPf ?? floor) : floor;
    const pf = ownMature ? ownPf : parentPf;
    const state = active.has(count) ? "active" : paused.has(count) ? "paused" :
      !ownMature && parentNets.length < BLOCK_MIN_SAMPLES ? "insufficient" :
      clearsNeutral(pf, useFloor) ? "qualified" : "min-pf";
    return { key: JSON.stringify([relation, "block", count]), count, state,
      source: ownMature ? "own" : "parent", samples: Math.min(BLOCK_WINDOW, ownMature ? own.length : parentNets.length),
      ownSamples: Math.min(BLOCK_WINDOW, own.length), pf, minPf: useFloor, configuredFloor };
  });
}

export function liveAxisEvidence(nets: number[], laneKey: string,
  windows: Pick<EvidenceRule, "history" | "last" | "autoPf">, minPf: number, last: StageLast) {
  if (!nets.every(Number.isFinite)) return [];
  const prefix = evidencePrefix(nets);
  const current = { net: 0 };
  return BASE_SHORT_NS.flatMap(short => {
    const rule = { ...windows, short, minPf: Math.max(LIVE_EVIDENCE.minPf, minPf),
      lastPf: Math.max(LIVE_EVIDENCE.lastPf, minPf) };
    const passes = (index: number) => evidenceAt(prefix, index, rule).ok &&
      negativeLastAt(prefix, index, last.base, rule.lastPf, rule.autoPf);
    if (!passes(nets.length)) return [];
    const key = JSON.stringify([laneKey, "base", rule.history, short, rule.last, last.base, rule.minPf, rule.lastPf, rule.autoPf]);
    const parent = nets.flatMap((net, index) => passes(index) ? [{ net }] : []);
    parent.push(current);
    return projectAxis(parent, key, rule, last).map(stage => ({
      key: stage.key, prev: stage.prev, short,
      base: parent.length - 1,
      main: stage.main.length - Number(stage.main.at(-1) === current),
      real: stage.real.length - Number(stage.real.at(-1) === current),
      mainPassed: stage.main.at(-1) === current,
      realPassed: stage.real.at(-1) === current,
      eligible: stage.exec.at(-1) === current,
    }));
  });
}
