import type { Candle } from "./sim.ts";
import { BASES } from "./types.ts";
import { rankLabel, selectBases, type RankMode, type UniverseRow } from "./universe.ts";

const BINGX = "https://open-api.bingx.com";
const LIQUID = 60;
const MIN_QUOTE = 1_000_000;

export interface HistoryRequest {
  symbolCount?: number;
  rankMode?: RankMode;
}

interface Book {
  base: string;
  rows: Candle[];
  forced: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapPool<T, R>(items: T[], width: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(width, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return out;
}

async function getText(url: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  let last = "unknown";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { accept: "application/json", "user-agent": "CTS-S/1.0" },
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        last = `HTTP ${res.status}`;
        await sleep(350 * (attempt + 1));
        continue;
      }
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true, text };
    } catch (err) {
      last = err instanceof Error ? err.message : "fetch failed";
      await sleep(250 * (attempt + 1));
    }
  }
  return { ok: false, error: last };
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function parseBars(payload: unknown): Candle[] {
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const out: Candle[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const t = Number(rec.time);
    const o = Number(rec.open);
    const h = Number(rec.high);
    const l = Number(rec.low);
    const c = Number(rec.close);
    if (![t, o, h, l, c].every(Number.isFinite) || !(c > 0) || !(h >= l) || !(o > 0)) continue;
    out.push({ t, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c });
  }
  return out;
}

function hourStats(bars: Candle[]): { chg1h: number; vol1h: number } | null {
  if (bars.length < 2) return null;
  const prev = bars[bars.length - 2]!;
  const last = bars[bars.length - 1]!;
  if (!(prev.c > 0) || !(last.c > 0)) return null;
  const mid = (last.h + last.l) / 2;
  return {
    chg1h: Math.abs(last.c / prev.c - 1),
    vol1h: mid > 0 ? (last.h - last.l) / mid : 0,
  };
}

async function page(base: string, interval: string, limit: number, endTime: number | null): Promise<Candle[] | { error: string }> {
  const end = endTime === null ? "" : `&endTime=${endTime}`;
  const res = await getText(`${BINGX}/openApi/swap/v3/quote/klines?symbol=${base}-USDT&interval=${interval}&limit=${limit}${end}`);
  if (!res.ok) return { error: `${base} ${res.error}` };
  let json: { code?: number; msg?: string };
  try {
    json = JSON.parse(res.text) as { code?: number; msg?: string };
  } catch {
    return { error: `${base} kline rejected` };
  }
  if (json.code !== 0) return { error: `${base} ${json.msg || "kline rejected"}` };
  const bars = parseBars(json);
  if (!bars.length) return { error: `${base} history short` };
  return bars;
}

async function klines(base: string, interval: string, pages: number, minBars: number): Promise<Candle[] | { error: string }> {
  const gotPages: Candle[] = [];
  let end: number | null = null;
  for (let n = 0; n < pages; n++) {
    const got = await page(base, interval, 1000, end);
    if ("error" in got) {
      if (n === 0) return got;
      break;
    }
    gotPages.push(...got);
    const oldest = Math.min(...got.map((b) => b.t));
    if (!Number.isFinite(oldest)) break;
    end = oldest - 1;
  }
  gotPages.sort((a, b) => a.t - b.t);
  const dedup: Candle[] = [];
  for (const bar of gotPages) {
    if (dedup.length && dedup[dedup.length - 1]!.t === bar.t) dedup[dedup.length - 1] = bar;
    else dedup.push(bar);
  }
  return dedup.length >= minBars ? dedup : { error: `${base} history short` };
}

/** A few days of closed 1-minute bars for the live 1/5/15/30 pack. Failures stay empty. */
export async function loadBaseMinutes(bases: string[]): Promise<{ base: string; rows: Candle[] }[]> {
  const loaded = await mapPool(bases, 4, async (base) => ({ base, rows: await klines(base, "1m", 4, 800) }));
  const out: { base: string; rows: Candle[] }[] = [];
  for (const row of loaded) {
    if (!("error" in row.rows)) out.push({ base: row.base, rows: row.rows });
  }
  return out;
}

async function liquidUniverse(mode: RankMode): Promise<{ rows: UniverseRow[]; note: string } | { error: string }> {
  const res = await getText(`${BINGX}/openApi/swap/v2/quote/ticker`);
  if (!res.ok) return { error: `Ticker ${res.error}` };
  let payload: { code?: number; data?: unknown; msg?: string };
  try {
    payload = JSON.parse(res.text) as { code?: number; data?: unknown; msg?: string };
  } catch {
    return { error: "Ticker payload unknown" };
  }
  if (payload.code !== 0 || !Array.isArray(payload.data)) return { error: payload.msg || "Ticker payload unknown" };
  const draft: UniverseRow[] = [];
  payload.data.forEach((row, index) => {
    if (!row || typeof row !== "object") return;
    const rec = row as Record<string, unknown>;
    const symbol = String(rec.symbol ?? "");
    if (!symbol.endsWith("-USDT")) return;
    const base = symbol.slice(0, -5);
    if (!/^[A-Z0-9]{2,15}$/.test(base)) return;
    const quoteVol24h = num(rec.quoteVolume) ?? 0;
    if (quoteVol24h < MIN_QUOTE && !BASES.includes(base as (typeof BASES)[number])) return;
    draft.push({ base, quoteVol24h, chg1h: 0, vol1h: 0, exchangeRank: index });
  });
  draft.sort((a, b) => b.quoteVol24h - a.quoteVol24h);
  const forced = new Set<string>(BASES);
  const probe: UniverseRow[] = [];
  const seen = new Set<string>();
  for (const row of draft) {
    if (probe.length >= LIQUID && !forced.has(row.base)) continue;
    if (seen.has(row.base)) continue;
    seen.add(row.base);
    probe.push(row);
  }
  for (const base of BASES) {
    if (seen.has(base)) continue;
    probe.push({ base, quoteVol24h: 0, chg1h: 0, vol1h: 0, exchangeRank: 10_000 });
  }
  if (mode === "chg1h" || mode === "vol1h") {
    await mapPool(probe, 8, async (row) => {
      const got = await page(row.base, "1h", 4, null);
      if ("error" in got) return;
      const stats = hourStats(got);
      if (!stats) return;
      row.chg1h = stats.chg1h;
      row.vol1h = stats.vol1h;
    });
  }
  return { rows: probe, note: `${probe.length} liquid USDT swaps` };
}

/** Ranked names for the live scan. Open x02 contracts fill the list; majors always stay. */
export async function loadTradeNames(
  count: number,
  mode: RankMode,
): Promise<{ names: string[]; note: string } | { error: string }> {
  const universe = await liquidUniverse(mode);
  if ("error" in universe) return universe;
  let rows = universe.rows;
  try {
    const { bingxOpenBases } = await import("./venues.server.ts");
    const open = await bingxOpenBases("x02");
    if (!("error" in open) && open.bases.size > 0) {
      const forced = new Set<string>(BASES);
      rows = rows.filter((row) => forced.has(row.base) || open.bases.has(row.base));
    }
  } catch {
    /* A contract-list miss still leaves the liquid ticker names. */
  }
  const names = selectBases(rows, mode, count);
  return { names, note: `${universe.note} · ${names.length} selected` };
}

function align(books: Book[]): { bases: string[]; series: Candle[][]; dropped: string[] } | { error: string } {
  const active = books.filter((b) => b.rows.length >= 400);
  const dropped: string[] = [];
  while (active.length >= 6) {
    const maps = active.map((b) => new Map(b.rows.map((bar) => [bar.t, bar])));
    let times = [...maps[0]!.keys()];
    for (const map of maps.slice(1)) times = times.filter((t) => map.has(t));
    times.sort((a, b) => a - b);
    if (times.length >= 800) {
      return {
        bases: active.map((b) => b.base),
        series: maps.map((m) => times.map((t) => m.get(t)!)),
        dropped,
      };
    }
    const btc = active.find((b) => b.base === "BTC");
    if (!btc) return { error: "BTC history missing" };
    const btcTimes = btc.rows.map((r) => r.t);
    let worst = -1;
    let worstMiss = -1;
    for (let i = 0; i < active.length; i++) {
      const book = active[i]!;
      if (book.forced || book.base === "BTC" || book.base === "ETH") continue;
      const have = new Set(book.rows.map((r) => r.t));
      let miss = 0;
      for (const t of btcTimes) if (!have.has(t)) miss += 1;
      if (miss > worstMiss) {
        worstMiss = miss;
        worst = i;
      }
    }
    if (worst < 0) break;
    dropped.push(active[worst]!.base);
    active.splice(worst, 1);
  }
  return { error: "Aligned history is shorter than 800 bars." };
}

interface Cache {
  key: string;
  at: number;
  value: {
    bases: string[];
    series: Candle[][];
    intervalMin: number;
    rank: string;
    fine?: { bases: string[]; series: Candle[][]; intervalMin: number };
    mid?: { bases: string[]; series: Candle[][]; intervalMin: number };
  };
}

function cacheBag(): { hist?: Cache } {
  const g = globalThis as unknown as { __ctsHist?: Cache };
  return { get hist() { return g.__ctsHist; }, set hist(v) { g.__ctsHist = v; } };
}

export async function loadSwapHistory(
  req: HistoryRequest = {},
): Promise<
  | {
      bases: string[];
      series: Candle[][];
      intervalMin: number;
      rank: string;
      fine?: { bases: string[]; series: Candle[][]; intervalMin: number };
      mid?: { bases: string[]; series: Candle[][]; intervalMin: number };
    }
  | { error: string }
> {
  const mode = req.rankMode ?? "chg1h";
  const count = req.symbolCount ?? 20;
  const key = `${mode}:${Math.round(count)}`;
  const bag = cacheBag();
  if (bag.hist && bag.hist.key === key && Date.now() - bag.hist.at < 5 * 60_000) return bag.hist.value;

  const universe = await liquidUniverse(mode);
  if ("error" in universe) return universe;
  const wanted = selectBases(universe.rows, mode, count);
  const forced = new Set<string>(BASES);
  const loaded = await mapPool(wanted, 5, async (base) => ({ base, rows: await klines(base, "30m", 2, 400), forced: forced.has(base) }));
  const ok: Book[] = [];
  const failed: string[] = [];
  for (const row of loaded) {
    if ("error" in row.rows) failed.push(row.rows.error);
    else ok.push({ base: row.base, rows: row.rows, forced: row.forced });
  }
  if (!ok.some((r) => r.base === "BTC") || !ok.some((r) => r.base === "ETH")) {
    return { error: failed.join(" · ") || "Candle history unavailable." };
  }
  const aligned = align(ok);
  if ("error" in aligned) return { error: failed.length ? `${aligned.error} ${failed.join(" · ")}` : aligned.error };
  const rank = `${rankLabel(mode)} · ${aligned.bases.length} of ${wanted.length} symbols · forced ${BASES.join(" ")} stay · extras follow ${rankLabel(mode)}`;
  const fineBases = aligned.bases.slice(0, 8);
  const fineLoaded = await mapPool(fineBases, 4, async (base) => ({ base, rows: await klines(base, "1m", 8, 2500) }));
  const fineBooks: Book[] = [];
  for (const row of fineLoaded) {
    if (!("error" in row.rows)) fineBooks.push({ base: row.base, rows: row.rows, forced: true });
  }
  let fine: { bases: string[]; series: Candle[][]; intervalMin: number } | undefined;
  if (fineBooks.some((b) => b.base === "BTC") && fineBooks.length >= 4) {
    const maps = fineBooks.map((b) => new Map(b.rows.map((bar) => [bar.t, bar])));
    let times = [...maps[0]!.keys()];
    for (const map of maps.slice(1)) times = times.filter((t) => map.has(t));
    times.sort((a, b) => a - b);
    if (times.length >= 2000) {
      fine = {
        bases: fineBooks.map((b) => b.base),
        series: maps.map((map) => times.map((t) => map.get(t)!)),
        intervalMin: 1,
      };
    }
  }
  let mid: { bases: string[]; series: Candle[][]; intervalMin: number } | undefined;
  const midBases = fine?.bases ?? fineBases;
  const midLoaded = await mapPool(midBases, 4, async (base) => ({ base, rows: await klines(base, "15m", 3, 1100) }));
  const midBooks: Book[] = [];
  for (const row of midLoaded) {
    if (!("error" in row.rows)) midBooks.push({ base: row.base, rows: row.rows, forced: true });
  }
  if (midBooks.some((b) => b.base === "BTC") && midBooks.length >= 4) {
    const maps = midBooks.map((b) => new Map(b.rows.map((bar) => [bar.t, bar])));
    let times = [...maps[0]!.keys()];
    for (const map of maps.slice(1)) times = times.filter((t) => map.has(t));
    times.sort((a, b) => a - b);
    if (times.length >= 1100) {
      mid = {
        bases: midBooks.map((b) => b.base),
        series: maps.map((map) => times.map((t) => map.get(t)!)),
        intervalMin: 15,
      };
    }
  }
  const value = { bases: aligned.bases, series: aligned.series, intervalMin: 30, rank, fine, mid };
  bag.hist = { key, at: Date.now(), value };
  return value;
}
