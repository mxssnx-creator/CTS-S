import type { Bar } from "./indications.ts";

export const MINUTE_MS = 60_000;
// Twelve full 30-minute buckets plus enough bars for the alignment of the first bucket.
export const PACK_MIN_BARS = 390;
const MAX_MINUTE_AGE = 4 * MINUTE_MS;

export function nextScanBatch(queue: string[], roster: readonly string[], size: number): string[] {
  if (!queue.length) queue.push(...new Set(roster));
  return queue.splice(0, size);
}

export function syncScanQueue(queue: readonly string[], previous: readonly string[], roster: readonly string[]): string[] {
  const active = new Set(roster);
  const known = new Set(previous);
  return [...new Set([...queue.filter((base) => active.has(base)), ...roster.filter((base) => !known.has(base))])];
}

export function closedMinuteHistory(bars: Bar[], now: number): Bar[] | null {
  const cutoff = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const last = bars.at(-1)?.t;
  if (last === undefined || last >= cutoff || now - last >= MAX_MINUTE_AGE) return null;
  let start = bars.length - 1;
  while (start > 0 && bars[start]!.t - bars[start - 1]!.t === MINUTE_MS) start--;
  return bars.length - start >= PACK_MIN_BARS ? (start ? bars.slice(start) : bars) : null;
}
