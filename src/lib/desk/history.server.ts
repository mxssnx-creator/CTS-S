import type { Candle } from "./sim.ts";
import { BASES, type Base } from "./types.ts";
import { rankLabel, selectBases, type RankMode, type UniverseRow } from "./universe.ts";

const BINGX = "https://open-api.bingx.com";
const LIQUID = 60;
const MIN_QUOTE = 1_000_000;
const KLINE_PAGE_SIZE = 1440;
let nextKlineAt = 0;

export interface HistoryRequest {
  symbolCount?: number;
  rankMode?: RankMode;
  forwardDays?: number;
  includePack?: boolean;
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

async function getText(url: string, paceKlines = false): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  let last = "unknown";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (paceKlines) {
      // The public candle endpoint shares a one-request-per-second IP limit.
      const now = Date.now();
      const scheduled = Math.max(now, nextKlineAt);
      nextKlineAt = scheduled + 1050;
      if (scheduled > now) await sleep(scheduled - now);
    }
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { accept: "application/json", "user-agent": "CTS-S/1.0" },
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500 ||
          (paceKlines && /稍后重试|too many requests|rate limit/i.test(text))) {
        last = res.ok ? "BingX asked to retry" : `HTTP ${res.status}`;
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
  const res = await getText(`${BINGX}/openApi/swap/v3/quote/klines?symbol=${base}-USDT&interval=${interval}&limit=${limit}${end}`, true);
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

async function klines(base: string, interval: string, pages: number, minBars: number, cutoff = Date.now(), stopWhenReady = false): Promise<Candle[] | { error: string }> {
  const gotPages: Candle[] = [];
  const span = Number.parseInt(interval, 10) * 60_000;
  let end = Math.floor(cutoff / span) * span - span;
  for (let n = 0; n < pages; n++) {
    const got = await page(base, interval, KLINE_PAGE_SIZE, end);
    if ("error" in got) {
      if (n === 0) return got;
      break;
    }
    let oldest = Infinity;
    for (const bar of got) {
      if (bar.t > end || bar.t + span > cutoff) continue;
      oldest = Math.min(oldest, bar.t);
      gotPages.push(bar);
    }
    if (!Number.isFinite(oldest) || (stopWhenReady && gotPages.length >= minBars)) break;
    end = oldest - span;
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
  const loaded = await mapPool(bases, 4, async (base) => ({ base, rows: await klines(base, "1m", 3, 800) }));
  const out: { base: string; rows: Candle[] }[] = [];
  for (const row of loaded) {
    if (!("error" in row.rows)) out.push({ base: row.base, rows: row.rows });
  }
  return out;
}

async function liquidUniverse(mode: RankMode, count: number): Promise<{ rows: UniverseRow[]; note: string } | { error: string }> {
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
    const minimumQuote = count >= 60 ? Number.MIN_VALUE : MIN_QUOTE;
    if (quoteVol24h < minimumQuote && !BASES.includes(base as (typeof BASES)[number])) return;
    draft.push({ base, quoteVol24h, chg1h: 0, vol1h: 0, exchangeRank: index });
  });
  draft.sort((a, b) => b.quoteVol24h - a.quoteVol24h);
  const forced = new Set<string>(BASES);
  const probe: UniverseRow[] = [];
  const seen = new Set<string>();
  for (const row of draft) {
    if ((mode === "chg1h" || mode === "vol1h") && probe.length >= Math.max(LIQUID, count + BASES.length) && !forced.has(row.base)) continue;
    if (seen.has(row.base)) continue;
    seen.add(row.base);
    probe.push(row);
  }
  for (const base of BASES) {
    if (seen.has(base)) continue;
    probe.push({ base, quoteVol24h: 0, chg1h: 0, vol1h: 0, exchangeRank: 10_000 });
  }
  if (mode === "chg1h" || mode === "vol1h") {
    const hour = 3_600_000;
    const cutoff = Math.floor(Date.now() / hour) * hour;
    await mapPool(probe, 8, async (row) => {
      const got = await page(row.base, "1h", 3, cutoff - hour);
      if ("error" in got) return;
      const closed = got.filter((bar) => bar.t < cutoff).sort((a, b) => a.t - b.t);
      const stats = hourStats(closed);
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
  book: import("./venues.server.ts").BingxBook = "x02",
): Promise<{ names: string[]; note: string } | { error: string }> {
  const universe = await liquidUniverse(mode, count);
  if ("error" in universe) return universe;
  let rows = universe.rows;
  let forced: readonly Base[] = BASES;
  const { bingxOpenBases } = await import("./venues.server.ts");
  const open = await bingxOpenBases(book);
  if ("error" in open) {
    if (book === "prod") return open;
  } else {
    forced = BASES.filter((base) => open.bases.has(base));
    rows = rows.filter((row) => open.bases.has(row.base));
  }
  const names = selectBases(rows, mode, count, forced);
  return { names, note: `${universe.note} · ${names.length} selected` };
}

function align(books: Book[], cutoff: number): { bases: string[]; series: Candle[][]; dropped: string[] } | { error: string } {
  const active = books.filter((b) => b.rows.length >= 400);
  const dropped: string[] = [];
  while (active.length >= 6) {
    const maps = active.map((b) => new Map(b.rows.map((bar) => [bar.t, bar])));
    let times = [...maps[0]!.keys()];
    for (const map of maps.slice(1)) times = times.filter((t) => map.has(t));
    times.sort((a, b) => a - b);
    const span = 30 * 60_000;
    let start = times.length - 1;
    while (start > 0 && times[start]! - times[start - 1]! === span) start--;
    times = times.slice(Math.max(start, 0));
    if (times.length >= 800 && times.at(-1) === cutoff - span) {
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
  value: {
    bases: string[];
    series: Candle[][];
    intervalMin: number;
    rank: string;
    fine?: { bases: string[]; series: Candle[][]; intervalMin: number };
    mid?: { bases: string[]; series: Candle[][]; intervalMin: number };
  };
}

type HistoryResult = Cache["value"] | { error: string };
const requests = new Map<string, Promise<HistoryResult>>();
let cached: Cache | undefined;

export async function loadSwapHistory(req: HistoryRequest = {}): Promise<HistoryResult> {
  const mode = req.rankMode ?? "chg1h";
  const count = req.symbolCount ?? 20;
  const forwardDays = req.forwardDays ?? 5;
  const includePack = req.includePack ?? true;
  const cutoff = Math.floor(Date.now() / 1_800_000) * 1_800_000;
  const key = `${mode}:${Math.round(count)}:${forwardDays}:${cutoff}:${includePack}`;
  if (cached?.key === key) return cached.value;
  const pending = requests.get(key);
  if (pending) return pending;

  const task = fetchSwapHistory(mode, count, forwardDays, cutoff, includePack);
  requests.set(key, task);
  try {
    const value = await task;
    if (!("error" in value)) cached = { key, value };
    return value;
  } finally {
    requests.delete(key);
  }
}

async function fetchSwapHistory(mode: RankMode, count: number, forwardDays: number, cutoff: number, includePack: boolean): Promise<HistoryResult> {
  const universe = await liquidUniverse(mode, count);
  if ("error" in universe) return universe;
  const wide = count >= 60;
  const ranked = selectBases(universe.rows, mode, wide ? universe.rows.length + BASES.length : count);
  const forced = new Set<string>(BASES);
  const ok: Book[] = [];
  const failed: string[] = [];
  const span = 30 * 60_000;
  const minBars = Math.max(800, (forwardDays + 4) * 48);
  for (let cursor = 0; cursor < ranked.length && ok.length < count;) {
    const next = ranked.slice(cursor, cursor + count - ok.length);
    cursor += next.length;
    const loaded = await mapPool(next, 5, async (base) => ({ base, rows: await klines(base, "30m", 2, 400, cutoff), forced: forced.has(base) }));
    for (const row of loaded) {
      if ("error" in row.rows) failed.push(row.rows.error);
      else {
        const bars = row.rows;
        const last = bars.at(-1)?.t;
        let start = bars.length - 1;
        while (start > 0 && bars[start]!.t - bars[start - 1]!.t === span) start--;
        if (wide && (last !== cutoff - span || bars.length - start < minBars)) failed.push(`${row.base} incomplete window`);
        else ok.push({ ...row, rows: wide ? bars.slice(start) : bars });
      }
    }
  }
  if (wide && ok.length !== count) return { error: `Only ${ok.length} of ${count} symbols had continuous replay history. ${failed.slice(0, 8).join(" · ")}` };
  if (!ok.some((r) => r.base === "BTC") || !ok.some((r) => r.base === "ETH")) {
    return { error: failed.join(" · ") || "Candle history unavailable." };
  }
  const aligned = align(ok, cutoff);
  if ("error" in aligned) return { error: failed.length ? `${aligned.error} ${failed.join(" · ")}` : aligned.error };
  const rank = `${rankLabel(mode)} · ${aligned.bases.length} of ${count} symbols · forced ${BASES.join(" ")} stay · extras follow ${rankLabel(mode)}`;
  if (!includePack) return { ...aligned, intervalMin: 30, rank };
  const fineDays = forwardDays + 3;
  const fineBars = fineDays * 1440;
  const midBars = (forwardDays + 10) * 96;
  const tapes = await mapPool(
    aligned.bases.flatMap((base) => [
      { base, intervalMin: 1, bars: fineBars },
      { base, intervalMin: 15, bars: midBars },
    ]),
    6,
    async ({ base, intervalMin, bars }) => {
      const rows = await klines(base, `${intervalMin}m`, Math.ceil(bars / 995), bars, cutoff, true);
      return { base, intervalMin, rows: "error" in rows ? [] : rows.slice(-bars) };
    },
  );
  const tapeOf = (intervalMin: number) => {
    const span = intervalMin * 60_000;
    const bars = intervalMin === 1 ? fineBars : midBars;
    const start = cutoff - bars * span;
    const books = tapes.filter((row) =>
      row.intervalMin === intervalMin &&
      row.rows.length === bars &&
      row.rows.every((bar, i) => bar.t === start + i * span),
    );
    if (books.length < 4 || !books.some((row) => row.base === "BTC")) return undefined;
    return { bases: books.map((row) => row.base), series: books.map((row) => row.rows), intervalMin };
  };
  return { ...aligned, intervalMin: 30, rank, fine: tapeOf(1), mid: tapeOf(15) };
}
