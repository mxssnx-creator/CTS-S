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
  const current = { net: 0 };
  const source = nets.map(net => ({ net })).concat(current);
  const ready: { key: string; stage: Stage; available: number; required: number; eligible: boolean }[] = [];
  stageProgress(source, laneKey, rule, grid, { confirm, candidate: current, include: row => row === current, visit: lane => {
    const eligible = lane.rows.at(-1) === current;
    if (lane.input.at(-1) !== current) return;
    ready.push({ key: lane.key, stage: lane.stage, available: lane.input.length - 1,
      required: lane.window.long + lane.window.short + lane.window.last, eligible });
  } });
  return ready;
}
