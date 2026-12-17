import { clearsNeutral, effectiveMinPf } from "./coords.ts";
import { BASE_SHORT_NS, EXEC_SHORT_N, evidencePrefix, evidenceWindowPf, type EvidenceRule, type StageLast } from "./evidence.ts";

export const STAGES = ["base", "main", "real", "exec"] as const;
export type Stage = typeof STAGES[number];
export const NEGATIVE_LAST_NS = [0, 1, 2, 3, 4, 5] as const;
export const EXEC_SHORT_NS = [EXEC_SHORT_N] as const;
export const BASE_LONG_NS = [10, 20, 30, 40, 50, 60] as const;

export interface StageWindows { long: readonly number[]; short: readonly number[]; last: readonly number[] }
export type StageGrid = Record<Stage, StageWindows>;
export interface StageWindow { long: number; short: number; last: number }
export interface StageLane<T> {
  key: string;
  parentKey: string;
  stage: Stage;
  window: StageWindow;
  rows: readonly T[];
  input: readonly T[];
  /** Rows that passed this stage's core PF windows, before Exec end confirmation. */
  coreRows: readonly T[];
  pending: readonly T[];
  rejected: readonly T[];
  /** Entry-time score from the exact positive PF windows; never uses this row's outcome. */
  priorities: ReadonlyMap<T, number>;
}

export function stageGrid(baseShort: readonly number[] = BASE_SHORT_NS, baseLong: readonly number[] = BASE_LONG_NS,
  last?: StageLast): StageGrid {
  const values = (stage: Stage) => last ? [last[stage]] : NEGATIVE_LAST_NS;
  return {
    base: { long: baseLong, short: baseShort, last: values("base") },
    main: { long: [0], short: [0], last: values("main") },
    real: { long: [0], short: [0], last: values("real") },
    exec: { long: [0], short: EXEC_SHORT_NS, last: values("exec") },
  };
}

export function checkStageGrid(grid: StageGrid) {
  for (const stage of STAGES) {
    for (const dimension of ["long", "short", "last"] as const) {
      const values = grid[stage][dimension];
      const max = dimension === "last" ? 5 : 60;
      if (!values.length || values.length !== new Set(values).size ||
        values.some(n => !Number.isInteger(n) || n < 0 || n > max)) {
        throw new Error(`Invalid ${stage} ${dimension} sample range.`);
      }
    }
  }
}

function pfPriority(pf: number | null, floor: number): number {
  if (pf === null || Number.isNaN(pf)) return 0;
  if (pf === Number.POSITIVE_INFINITY) return 4;
  return Math.min(4, Math.max(0, pf / Math.max(1, floor)));
}

export function stageProgress<T extends { net: number }>(source: readonly T[], root: string, rule: EvidenceRule, grid: StageGrid, options: {
  allowAfterBase?: (index: number) => boolean;
  include: (row: T) => boolean;
  visit: (lane: StageLane<T>) => void;
  confirm?: number;
  inspectEnd?: (key: string, row: T, outcome: "passed" | "insufficient" | "below-pf") => void;
  candidate?: T;
  inspect?: (stage: Stage, window: StageWindow, rows: readonly T[], visits: number, thin: number, inRange: number) => void;
}) {
  const evaluated = { base: 0, main: 0, real: 0, exec: 0 };
  const reached = { base: 0, main: 0, real: 0, exec: 0 };
  const insufficient = { base: 0, main: 0, real: 0, exec: 0 };
  // Each parent is walked once per configured policy. Its branches retain row
  // references, and a branch with no admissions never creates descendants.
  function visit(parent: readonly T[], parentKey: string, depth: number, sharedPrefix?: ReturnType<typeof evidencePrefix>) {
    const stage = STAGES[depth]!;
    if (parent.length === 0) return;
    const prefix = sharedPrefix ?? evidencePrefix(parent.map(row => row.net));
    const { long, short, last } = grid[stage];
    const confirm = stage === "exec" ? options.confirm ?? 0 : 0;
    const allow = stage === "base" ? options.allowAfterBase : undefined;
    for (const l of long) for (const s of short) for (const n of last) {
      const required = l + s + n;
      evaluated[stage]++;
      const key = `${parentKey}/${stage}:${l}:${s}:${n}`;
      const window = { long: l, short: s, last: n };
      if (!required && !allow && !confirm) {
        reached[stage]++;
        if (options.inspect) options.inspect(stage, window, parent, 1, 0, parent.filter(options.include).length);
        options.visit({ key, parentKey, stage, window, rows: parent, input: parent, coreRows: stage === "exec" ? parent : [], pending: [], rejected: [], priorities: new Map() });
        if (stage !== "exec" && (!options.candidate || parent.at(-1) === options.candidate)) visit(parent, key, depth + 1, prefix);
        continue;
      }
      let thin = 0;
      let inRange = 0;
      const rows: T[] = [];
      const coreRows: T[] = [];
      const afterBase = allow ? [] as T[] : rows;
      const pending: T[] = [];
      const rejected: T[] = [];
      const priorities = new Map<T, number>();
      const confirmations: number[] = [];
      let confirmationCount = 0;
      let gains = 0;
      let losses = 0;
      let unknown = 0;
      const longFloor = effectiveMinPf(rule.minPf, l, rule.autoPf ?? false, rule.autoMargin);
      const shortFloor = effectiveMinPf(rule.lastPf, s, rule.autoPf ?? false, rule.autoMargin);
      const lastFloor = effectiveMinPf(rule.lastPf, n, rule.autoPf ?? false, rule.autoMargin);
      const confirmFloor = effectiveMinPf(rule.lastPf, confirm, rule.autoPf ?? false, rule.autoMargin);
      for (let i = 0; i < parent.length; i++) {
        const row = parent[i]!;
        const reported = options.include(row);
        if (reported) inRange++;
        if (i < required) {
          if (reported) {
            insufficient[stage]++;
            thin++;
            if (stage === "exec") pending.push(row);
          }
          continue;
        }
        const shortEnd = i - n;
        const shortStart = shortEnd - s;
        const longStart = shortStart - l;
        const longPf = l ? evidenceWindowPf(prefix, longStart, shortStart) : null;
        const shortPf = s ? evidenceWindowPf(prefix, shortStart, shortEnd) : null;
        const inverseLastPf = n ? evidenceWindowPf(prefix, shortEnd, i, true) : null;
        const longOk = l === 0 || (clearsNeutral(longPf, longFloor) &&
          (stage !== "base" || (prefix.wins[shortStart]! - prefix.wins[longStart]! >= 2 &&
            prefix.losses[shortStart]! - prefix.losses[longStart]! >= 2)));
        const shortOk = s === 0 || (clearsNeutral(shortPf, shortFloor) &&
          (stage !== "exec" || prefix.wins[shortEnd]! - prefix.wins[shortStart]! >= 2) &&
          (stage !== "base" || (prefix.wins[shortEnd]! - prefix.wins[shortStart]! >= 2 &&
            prefix.losses[shortEnd]! - prefix.losses[shortStart]! >= 1)));
        const core = longOk && shortOk && (!n || clearsNeutral(inverseLastPf, lastFloor));
        if (core) {
          if (stage === "exec") coreRows.push(row);
          const endReady = !confirm || (confirmationCount >= confirm && unknown === 0 && gains > losses && gains >= confirmFloor * losses);
          if (confirm && reported) options.inspectEnd?.(key, row, endReady ? "passed" : confirmationCount < confirm ? "insufficient" : "below-pf");
          if (endReady) {
            rows.push(row);
            if (stage === "exec") {
              const confirmationPf = losses > 0 ? gains / losses : gains > 0 ? Number.POSITIVE_INFINITY : 0;
              const scoreParts = [
                ...(l ? [pfPriority(longPf, longFloor)] : []),
                ...(s ? [pfPriority(shortPf, shortFloor)] : []),
                ...(confirm ? [pfPriority(confirmationPf, confirmFloor)] : []),
              ];
              // Negative-only Last is an independent qualification lane, not a positive-PF ranking input.
              priorities.set(row, scoreParts.length ? Math.min(...scoreParts) : 0);
            }
            if (allow?.(i)) afterBase.push(row);
          }
          else if (reported && confirmationCount < confirm) { insufficient[stage]++; thin++; pending.push(row); }
          else if (reported) rejected.push(row);
          if (confirm) {
            const slot = confirmationCount % confirm;
            const older = confirmations[slot] ?? 0;
            unknown += Number(!Number.isFinite(row.net)) - Number(!Number.isFinite(older));
            const add = Number.isFinite(row.net) ? row.net : 0;
            const remove = Number.isFinite(older) ? older : 0;
            gains += Math.max(0, add) - Math.max(0, remove);
            losses += Math.max(0, -add) - Math.max(0, -remove);
            confirmations[slot] = row.net;
            confirmationCount++;
          }
        } else if (stage === "exec" && reported) rejected.push(row);
      }
      if (rows.length) reached[stage]++;
      options.inspect?.(stage, window, rows, Number(rows.length > 0), thin, inRange);
      if (rows.length || stage === "exec") options.visit({ key, parentKey, stage, window,
        rows, input: parent, coreRows, pending, rejected, priorities });
      if (afterBase.length && stage !== "exec" && (!options.candidate || afterBase.at(-1) === options.candidate)) {
        visit(afterBase, key, depth + 1);
      }
    }
  }
  visit(source, root, 0);
  return { evaluated, reached, insufficient };
}
