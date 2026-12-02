import { BASES } from "./types.ts";

/** Names the desk always keeps, in this order, ahead of the ranked extras. */
export const FORCED_BASES: readonly string[] = BASES;

export const RANK_MODES = ["chg1h", "vol24h", "vol1h", "exchange"] as const;
export type RankMode = (typeof RANK_MODES)[number];

export const RANK_LABELS = ["1h change", "24h volume", "1h volatility", "Exchange order"] as const;

export function rankModeOf(n: number): RankMode {
  const i = Math.round(Number.isFinite(n) ? n : 0);
  return RANK_MODES[Math.max(0, Math.min(RANK_MODES.length - 1, i))] ?? "chg1h";
}

export function rankLabel(mode: RankMode): string {
  const i = RANK_MODES.indexOf(mode);
  return RANK_LABELS[i] ?? RANK_LABELS[0];
}

export interface UniverseRow {
  base: string;
  quoteVol24h: number;
  /** Absolute price distance over the last hour. */
  chg1h: number;
  /** High-low range of the last hour, as a fraction of price. */
  vol1h: number;
  /** Position in the exchange ticker payload. Lower prints first. */
  exchangeRank: number;
}

export function orderUniverse(rows: UniverseRow[], mode: RankMode): UniverseRow[] {
  const copy = [...rows];
  if (mode === "exchange") copy.sort((a, b) => a.exchangeRank - b.exchangeRank || a.base.localeCompare(b.base));
  else if (mode === "vol24h") copy.sort((a, b) => b.quoteVol24h - a.quoteVol24h || a.exchangeRank - b.exchangeRank);
  else if (mode === "vol1h") copy.sort((a, b) => b.vol1h - a.vol1h || b.quoteVol24h - a.quoteVol24h);
  else copy.sort((a, b) => b.chg1h - a.chg1h || b.quoteVol24h - a.quoteVol24h);
  return copy;
}

/**
 * Forced names always stay, in their given order. The rest fill up to `count`
 * using the chosen relation. Count never drops a forced name.
 */
export function selectBases(rows: UniverseRow[], mode: RankMode, count: number, forced: readonly string[] = FORCED_BASES): string[] {
  const want = Math.max(forced.length, Math.round(Number.isFinite(count) ? count : forced.length));
  const forcedSet = new Set(forced);
  const out: string[] = [];
  for (const base of forced) if (!out.includes(base)) out.push(base);
  for (const row of orderUniverse(rows, mode)) {
    if (out.length >= want) break;
    if (forcedSet.has(row.base) || out.includes(row.base)) continue;
    out.push(row.base);
  }
  return out;
}
