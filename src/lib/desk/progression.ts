import { clearsNeutral, effectiveMinPf, profitFactorOf } from "./coords.ts";
import { EXEC_END_SHORT_N, STAGE_AUTO_PF_MARGIN, LIVE_EVIDENCE, evidencePrefix, evidenceWindowPf, type EvidenceRule } from "./evidence.ts";
import { stageGrid, stageProgress, type Stage } from "./stage-tree.ts";

export const AXIS_PREVIOUS = [0, 4, 6, 8, 10, 12] as const;
export const BLOCK_COUNTS = [1, 2, 3, 4, 5, 6] as const;
export const BLOCK_MIN_SAMPLES = 5;
export const BLOCK_WINDOW = 25;

/** Axis is a sibling strategy over a completed stage set, not a stage window. */
export function coordinateAxis<T extends { net: number }>(
  settledSet: readonly T[], setKey: string, rule: EvidenceRule, previous: readonly number[] = AXIS_PREVIOUS,
  active: (row: T) => number = () => 0, paused: (row: T) => number = () => 0,
) {
  const prefix = evidencePrefix(settledSet.map(row => row.net));
  const result = new Map<string, { key: string; prev: number; last: number; cont: number; pause: number;
    outcome: "positive" | "negative"; rows: T[] }>();
  for (const [i, row] of settledSet.entries()) for (const prev of previous) {
    if (i < prev) continue;
    const parentPf = prev ? evidenceWindowPf(prefix, i - prev, i) : null;
    const floor = effectiveMinPf(rule.lastPf, prev, rule.autoPf ?? false, rule.autoMargin);
    const pause = Math.min(8, Math.max(0, Math.floor(paused(row))));
    for (let last = 0; last <= Math.min(4, i); last++) {
      if (prefix.unknown[i] !== prefix.unknown[i - last]) continue;
      const net = prefix.win[i]! - prefix.win[i - last]! - (prefix.loss[i]! - prefix.loss[i - last]!);
      const outcome = net < 0 ? "negative" : "positive";
      for (let cont = 0; cont <= Math.min(8, Math.floor(active(row))); cont++) {
        const key = `${setKey}/axis:${prev}:${last}:${outcome}:${cont}:${pause}`;
        const lane = result.get(key);
        if (prev) {
          const pf = lane && lane.rows.length >= prev ?
            profitFactorOf(lane.rows.slice(-prev).map(item => item.net)) : parentPf;
          if (!clearsNeutral(pf, floor)) continue;
        }
        if (lane) lane.rows.push(row);
        else result.set(key, { key, prev, last, cont, pause, outcome, rows: [row] });
      }
    }
  }
  return [...result.values()];
}

function measuredPf(nets: readonly number[]) {
  const sample = nets.slice(-BLOCK_WINDOW);
  if (sample.length < BLOCK_MIN_SAMPLES) return null;
  return profitFactorOf(sample);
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

export function liveStageEvidence(nets: number[], laneKey: string,
  windows: Pick<EvidenceRule, "history" | "last" | "autoPf">, minPf: number, grid = stageGrid(), confirm = EXEC_END_SHORT_N) {
  const rule = { ...windows, autoMargin: STAGE_AUTO_PF_MARGIN, minPf: Math.max(LIVE_EVIDENCE.minPf, minPf),
    lastPf: Math.max(LIVE_EVIDENCE.lastPf, minPf) };
  const current = { net: 0, index: nets.length };
  const source = nets.map((net, index) => ({ net, index })).concat(current);
  const ready: { key: string; stage: Stage; available: number; required: number; eligible: boolean; priority: number }[] = [];
  const pooledExecIndexes = new Set<number>();
  stageProgress(source, laneKey, rule, grid, { confirm, candidate: current, include: row => row === current, visit: lane => {
    const eligible = lane.rows.at(-1) === current;
    if (lane.input.at(-1) !== current) return;
    if (lane.stage === "exec" && eligible) {
      for (const row of lane.rows) if (row !== current) pooledExecIndexes.add(row.index);
    }
    ready.push({ key: lane.key, stage: lane.stage, available: lane.input.length - 1,
      required: lane.window.long + lane.window.short + lane.window.last, eligible,
      priority: lane.priorities.get(current) ?? 0 });
  } });
  const pooledExecNets = [...pooledExecIndexes].sort((a, b) => a - b).map(index => nets[index]!).filter(Number.isFinite);
  const pooledPf = pooledExecNets.length ? profitFactorOf(pooledExecNets) : null;
  return ready.map(row => ({ ...row, pooledPf, pooledSamples: pooledExecNets.length,
    recentPriority: row.stage === "exec" && row.eligible ? row.priority : 0 }));
}

export interface PooledExecutionCandidate {
  pooledPf: number | null;
  pooledSamples: number;
  recentPriority?: number;
  probability?: number | null;
}

/** Rank eligible execution lanes by their deduplicated closed Exec pool; rotate exact ties. */
export function rankPooledExecutionCandidates<T extends PooledExecutionCandidate>(candidates: readonly T[], cursor = 0): T[] {
  if (!candidates.length) return [];
  const offset = ((Math.floor(cursor) % candidates.length) + candidates.length) % candidates.length;
  const rotated = [...candidates.slice(offset), ...candidates.slice(0, offset)];
  const hasPool = (candidate: T) => candidate.pooledSamples > 0 && candidate.pooledPf !== null && !Number.isNaN(candidate.pooledPf);
  const rank = (candidate: T) => hasPool(candidate) ? candidate.pooledPf! : candidate.recentPriority ?? Number.NEGATIVE_INFINITY;
  const compareDesc = (a: number, b: number) => a === b ? 0 : a > b ? -1 : 1;
  return rotated.sort((a, b) => {
    const aHasPool = hasPool(a);
    const bHasPool = hasPool(b);
    if (aHasPool !== bHasPool) return aHasPool ? -1 : 1;
    return compareDesc(rank(a), rank(b)) ||
      b.pooledSamples - a.pooledSamples ||
      compareDesc(a.recentPriority ?? 0, b.recentPriority ?? 0) ||
      (b.probability ?? 0) - (a.probability ?? 0);
  });
}
