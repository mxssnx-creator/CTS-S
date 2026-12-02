import { createHmac } from "node:crypto";
import type { Base, VenueId } from "./types";
import type { Level } from "./math";

const BINGX = "https://open-api.bingx.com";
const BYBIT_HOSTS = ["https://api.bybit.com", "https://api.bytick.com"];

export interface TopQuote {
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  last: number;
  ts: number;
}

export interface Book {
  bids: Level[];
  asks: Level[];
  ts: number;
}

export interface TradePrint {
  ts: number;
  price: number;
  qty: number;
  quote: number;
  buy: boolean;
}

export interface FundingSnap {
  rate: number;
  mark: number;
  index: number;
  ts: number;
}

async function getJson(url: string, timeoutMs = 2500): Promise<{ ok: true; json: unknown; ms: number } | { ok: false; error: string; ms: number }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json", "user-agent": "CTS-S/1.0" },
    });
    const text = await res.text();
    const ms = Date.now() - t0;
    if (!res.ok) {
      const snippet = text.replace(/\s+/g, " ").slice(0, 160);
      return { ok: false, error: `HTTP ${res.status} ${snippet}`, ms };
    }
    try {
      return { ok: true, json: JSON.parse(text) as unknown, ms };
    } catch {
      return { ok: false, error: "response was not JSON", ms };
    }
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : "fetch failed";
    return { ok: false, error: msg, ms };
  }
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export async function bingxTime(): Promise<{ server: number; ms: number } | { error: string; ms: number }> {
  const r = await getJson(`${BINGX}/openApi/swap/v2/server/time`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { data?: { serverTime?: number } }).data;
  const server = num(data?.serverTime);
  if (server === null) return { error: "server time unknown", ms: r.ms };
  return { server, ms: r.ms };
}

export async function bingxTickers(bases: readonly Base[]): Promise<
  { quotes: Partial<Record<Base, TopQuote>>; ms: number } | { error: string; ms: number }
> {
  const r = await getJson(`${BINGX}/openApi/swap/v2/quote/ticker`, 4000);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { code?: number; data?: unknown }).data;
  if (!Array.isArray(data)) return { error: "ticker payload unknown", ms: r.ms };
  const want = new Set(bases.map((b) => `${b}-USDT`));
  const quotes: Partial<Record<Base, TopQuote>> = {};
  const now = Date.now();
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const symbol = String(rec.symbol ?? "");
    if (!want.has(symbol)) continue;
    const base = symbol.replace("-USDT", "") as Base;
    const bid = num(rec.bidPrice);
    const ask = num(rec.askPrice);
    const last = num(rec.lastPrice);
    if (bid === null || ask === null || last === null) continue;
    quotes[base] = {
      bid,
      ask,
      bidQty: num(rec.bidQty) ?? 0,
      askQty: num(rec.askQty) ?? 0,
      last,
      ts: now,
    };
  }
  return { quotes, ms: r.ms };
}

export async function bingxBook(base: Base): Promise<{ book: Book; ms: number } | { error: string; ms: number }> {
  const r = await getJson(`${BINGX}/openApi/swap/v2/quote/depth?symbol=${base}-USDT&limit=20`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { data?: { bids?: unknown; asks?: unknown } }).data;
  const bids = parseLevels(data?.bids);
  const asks = parseLevels(data?.asks);
  if (!bids || !asks) return { error: "depth unknown", ms: r.ms };
  return { book: { bids, asks, ts: Date.now() }, ms: r.ms };
}

export async function bingxTrades(base: Base): Promise<{ trades: TradePrint[]; ms: number } | { error: string; ms: number }> {
  const r = await getJson(`${BINGX}/openApi/swap/v2/quote/trades?symbol=${base}-USDT&limit=50`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { data?: unknown }).data;
  if (!Array.isArray(data)) return { error: "trades unknown", ms: r.ms };
  const trades: TradePrint[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const price = num(rec.price);
    const qty = num(rec.qty);
    const ts = num(rec.time) ?? num(rec.ts);
    if (price === null || qty === null || ts === null) continue;
    const quote = num(rec.quoteQty) ?? price * qty;
    trades.push({ ts, price, qty, quote, buy: rec.isBuyerMaker === false });
  }
  return { trades, ms: r.ms };
}

export async function bingxFunding(base: Base): Promise<{ funding: FundingSnap; ms: number } | { error: string; ms: number }> {
  const r = await getJson(`${BINGX}/openApi/swap/v2/quote/premiumIndex?symbol=${base}-USDT`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { data?: Record<string, unknown> }).data;
  const rate = num(data?.lastFundingRate);
  const mark = num(data?.markPrice);
  const index = num(data?.indexPrice);
  if (rate === null || mark === null || index === null) return { error: "funding unknown", ms: r.ms };
  return { funding: { rate, mark, index, ts: Date.now() }, ms: r.ms };
}

export async function bingxHourly(base: Base): Promise<{ prev: number; last: number; ms: number } | { error: string; ms: number }> {
  const r = await getJson(`${BINGX}/openApi/swap/v3/quote/klines?symbol=${base}-USDT&interval=1h&limit=3`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const data = (r.json as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length < 2) return { error: "klines unknown", ms: r.ms };
  const closes = data
    .map((row) => (row && typeof row === "object" ? num((row as Record<string, unknown>).close) : null))
    .filter((n): n is number => n !== null);
  if (closes.length < 2) return { error: "klines unknown", ms: r.ms };
  const prev = closes[closes.length - 2]!;
  const last = closes[closes.length - 1]!;
  if (!(prev > 0)) return { error: "klines unknown", ms: r.ms };
  return { prev, last, ms: r.ms };
}

let bybitHost: string | null = null;

export async function bybitProbe(base: Base = "BTC"): Promise<
  { quote: TopQuote; host: string; ms: number } | { error: string; ms: number }
> {
  const hosts = bybitHost ? [bybitHost, ...BYBIT_HOSTS.filter((h) => h !== bybitHost)] : BYBIT_HOSTS;
  let lastErr = "unknown";
  let lastMs = 0;
  for (const host of hosts) {
    const r = await getJson(`${host}/v5/market/tickers?category=linear&symbol=${base}USDT`, 2500);
    lastMs = r.ms;
    if (!r.ok) {
      lastErr = r.error;
      continue;
    }
    const list = (r.json as { result?: { list?: unknown } }).result?.list;
    if (!Array.isArray(list) || !list[0] || typeof list[0] !== "object") {
      lastErr = "ticker unknown";
      continue;
    }
    const row = list[0] as Record<string, unknown>;
    const bid = num(row.bid1Price);
    const ask = num(row.ask1Price);
    const last = num(row.lastPrice);
    if (bid === null || ask === null || last === null) {
      lastErr = "ticker unknown";
      continue;
    }
    bybitHost = host;
    return {
      host,
      ms: r.ms,
      quote: { bid, ask, bidQty: num(row.bid1Size) ?? 0, askQty: num(row.ask1Size) ?? 0, last, ts: Date.now() },
    };
  }
  return { error: lastErr, ms: lastMs };
}

export async function bybitBook(base: Base): Promise<{ book: Book; ms: number } | { error: string; ms: number }> {
  const host = bybitHost ?? BYBIT_HOSTS[0];
  const r = await getJson(`${host}/v5/market/orderbook?category=linear&symbol=${base}USDT&limit=25`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const result = (r.json as { result?: { b?: unknown; a?: unknown } }).result;
  const bids = parseLevels(result?.b);
  const asks = parseLevels(result?.a);
  if (!bids || !asks) return { error: "depth unknown", ms: r.ms };
  return { book: { bids, asks, ts: Date.now() }, ms: r.ms };
}

export async function bybitTrades(base: Base): Promise<{ trades: TradePrint[]; ms: number } | { error: string; ms: number }> {
  const host = bybitHost ?? BYBIT_HOSTS[0];
  const r = await getJson(`${host}/v5/market/recent-trade?category=linear&symbol=${base}USDT&limit=40`);
  if (!r.ok) return { error: r.error, ms: r.ms };
  const list = (r.json as { result?: { list?: unknown } }).result?.list;
  if (!Array.isArray(list)) return { error: "trades unknown", ms: r.ms };
  const trades: TradePrint[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const price = num(rec.price);
    const qty = num(rec.size);
    const ts = num(rec.time);
    if (price === null || qty === null || ts === null) continue;
    trades.push({ ts, price, qty, quote: price * qty, buy: rec.side === "Buy" });
  }
  return { trades, ms: r.ms };
}

function parseLevels(raw: unknown): Level[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Level[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const price = num(row[0]);
    const qty = num(row[1]);
    if (price === null || qty === null) continue;
    out.push({ price, qty });
  }
  return out;
}

function signHex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export interface KeyPair {
  key: string;
  secret: string;
}

export async function readBingxBalance(keys: KeyPair): Promise<{ equity: number } | { error: string }> {
  const timestamp = Date.now();
  const qs = `recvWindow=5000&timestamp=${timestamp}`;
  const signature = signHex(keys.secret, qs);
  try {
    const res = await fetch(`${BINGX}/openApi/swap/v2/user/balance?${qs}&signature=${signature}`, {
      headers: { "X-BX-APIKEY": keys.key, accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: { balance?: { balance?: string; equity?: string } };
    };
    if (!res.ok || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
    const equity = num(json.data?.balance?.equity) ?? num(json.data?.balance?.balance);
    if (equity === null) return { error: "balance unknown" };
    return { equity };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "balance request failed" };
  }
}

export async function bingxMarketOrder(opts: {
  keys: KeyPair;
  base: Base;
  side: "BUY" | "SELL";
  qty: number;
  reduceOnly: boolean;
}): Promise<{ orderId: string; avgPrice: number | null } | { error: string }> {
  const timestamp = Date.now();
  const params = new URLSearchParams();
  params.set("positionSide", "BOTH");
  params.set("quantity", String(opts.qty));
  params.set("recvWindow", "5000");
  if (opts.reduceOnly) params.set("reduceOnly", "true");
  params.set("side", opts.side);
  params.set("symbol", `${opts.base}-USDT`);
  params.set("timestamp", String(timestamp));
  params.set("type", "MARKET");
  const qs = params.toString();
  const signature = signHex(opts.keys.secret, qs);
  try {
    const res = await fetch(`${BINGX}/openApi/swap/v2/trade/order?${qs}&signature=${signature}`, {
      method: "POST",
      headers: { "X-BX-APIKEY": opts.keys.key },
      signal: AbortSignal.timeout(4000),
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: { order?: { orderId?: string | number; avgPrice?: string; price?: string } };
    };
    if (!res.ok || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
    const orderId = json.data?.order?.orderId;
    if (!orderId) return { error: "order id unknown" };
    const avg = num(json.data?.order?.avgPrice) ?? num(json.data?.order?.price);
    return { orderId: String(orderId), avgPrice: avg };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "order failed" };
  }
}

export async function bybitSigned<T>(opts: {
  keys: KeyPair;
  method: "GET" | "POST";
  path: string;
  query?: string;
  body?: string;
}): Promise<{ json: T } | { error: string }> {
  const host = bybitHost ?? BYBIT_HOSTS[0];
  const timestamp = Date.now().toString();
  const recv = "5000";
  const query = opts.query ?? "";
  const body = opts.body ?? "";
  const payload = timestamp + opts.keys.key + recv + (opts.method === "GET" ? query : body);
  const sign = signHex(opts.keys.secret, payload);
  const url = `${host}${opts.path}${query ? `?${query}` : ""}`;
  try {
    const res = await fetch(url, {
      method: opts.method,
      headers: {
        "X-BAPI-API-KEY": opts.keys.key,
        "X-BAPI-SIGN": sign,
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-RECV-WINDOW": recv,
        "content-type": "application/json",
      },
      body: opts.method === "POST" ? body : undefined,
      signal: AbortSignal.timeout(4000),
    });
    const json = (await res.json()) as T & { retCode?: number; retMsg?: string };
    if (!res.ok || (typeof json.retCode === "number" && json.retCode !== 0)) {
      return { error: json.retMsg || `HTTP ${res.status}` };
    }
    return { json };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "bybit request failed" };
  }
}

export function venueOfBase(_base: Base, prefer: VenueId): VenueId {
  return prefer;
}
