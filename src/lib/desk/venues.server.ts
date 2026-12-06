import { createHmac, randomUUID } from "node:crypto";
import type { Base, VenueId } from "./types";
import type { Level } from "./math";

const BINGX = "https://open-api.bingx.com";
const BINGX_VST = "https://open-api-vst.bingx.com";
const BINGX_VST_FALLBACK = "https://open-api-vst.bingx.pro";
const BYBIT_HOSTS = ["https://api.bybit.com", "https://api.bytick.com"];

/** prod is the real BingX book. x02 is the simulated VST book. Public klines stay on prod. */
export type BingxBook = "prod" | "x02";

export function bingxBookOf(env: number): BingxBook {
  return env >= 1 ? "x02" : "prod";
}

export function bingxHost(book: BingxBook): string {
  return book === "x02" ? BINGX_VST : BINGX;
}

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
      cache: "no-store",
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
  const r = await getJson(`${BINGX}/openApi/swap/v2/server/time`, 4200);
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

let nextTapeAt = 0;
export async function bingxTrades(base: Base): Promise<{ trades: TradePrint[]; ms: number } | { error: string; ms: number }> {
  const now = performance.now();
  const slot = Math.max(now, nextTapeAt);
  nextTapeAt = slot + 1050;
  if (slot > now) await new Promise<void>((resolve) => setTimeout(resolve, slot - now));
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

export interface ContractSpec {
  symbol: string;
  step: number;
  minQty: number;
  minUsdt: number;
  quantityPrecision: number;
  open: boolean;
}

/** Hedge: open long BUY+LONG, close long SELL+LONG, open short SELL+SHORT, close short BUY+SHORT. */
export function hedgeLeg(side: "BUY" | "SELL", reduceOnly: boolean, hedge: boolean): "LONG" | "SHORT" | "BOTH" {
  if (!hedge) return "BOTH";
  const isLong = reduceOnly ? side === "SELL" : side === "BUY";
  return isLong ? "LONG" : "SHORT";
}

/** Prefer the string orderID. The numeric orderId is past 2^53 and is not exact. */
export function orderIdFromText(text: string): string | null {
  const exact = text.match(/"orderID"\s*:\s*"(\d+)"/);
  if (exact) return exact[1]!;
  const quoted = text.match(/"orderId"\s*:\s*"(\d+)"/);
  if (quoted) return quoted[1]!;
  return null;
}

export function floorToContract(qty: number, spec: Pick<ContractSpec, "step" | "quantityPrecision">): number {
  if (!(qty > 0)) return 0;
  const precision = Math.max(0, Math.min(8, Math.round(spec.quantityPrecision)));
  const factor = 10 ** precision;
  let q = Math.floor(qty * factor + 1e-8) / factor;
  if (spec.step > 0) {
    const steps = Math.floor(q / spec.step + 1e-8);
    q = steps * spec.step;
    q = Math.floor(q * factor + 1e-8) / factor;
  }
  return q > 0 ? q : 0;
}

function qtyText(qty: number, precision: number): string {
  return qty.toFixed(Math.max(0, Math.min(8, Math.round(precision))));
}

function signedQuery(fields: Record<string, string>, timestamp: number): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.set(k, v);
  params.set("recvWindow", "5000");
  params.set("timestamp", String(timestamp));
  params.sort();
  return params.toString();
}

let productionClock: { server: number; measured: number } | undefined;
let productionSync: Promise<number | null> | undefined;
async function signedTime(book: BingxBook, refresh = false): Promise<number | null> {
  if (book === "x02") return Date.now();
  const clock = productionClock;
  if (!refresh && clock && performance.now() - clock.measured < 30_000) {
    return Math.round(clock.server + performance.now() - clock.measured);
  }
  productionSync ??= (async () => {
    const start = performance.now();
    const result = await bingxTime();
    const received = performance.now();
    if ("error" in result || result.server < 1e12 || received - start > 4000) return null;
    productionClock = { server: result.server, measured: (start + received) / 2 };
    return Math.round(result.server + received - productionClock.measured);
  })().finally(() => { productionSync = undefined; });
  return productionSync;
}

function clockRejected(text: string): boolean {
  try {
    const { code, msg } = JSON.parse(text) as { code?: number; msg?: string };
    return code === 100421 || (code === 109400 && /timestamp/i.test(msg ?? ""));
  } catch {
    return false;
  }
}

async function bingxSignedGet(
  book: BingxBook,
  path: string,
  keys: KeyPair,
  fields: Record<string, string> = {},
): Promise<{ status: number; text: string } | { error: string }> {
  const hosts = book === "x02" ? [BINGX_VST, BINGX_VST_FALLBACK] : [BINGX];
  let last = "unknown";
  for (const host of hosts) {
    for (let attempt = 0; attempt < (book === "prod" ? 2 : 1); attempt++) {
      const now = await signedTime(book, attempt > 0);
      if (now === null) return { error: "BingX server clock unavailable" };
      const qs = signedQuery(fields, now);
      const signature = signHex(keys.secret, qs);
      try {
        const res = await fetch(`${host}${path}?${qs}&signature=${signature}`, {
          cache: "no-store",
          headers: { "X-BX-APIKEY": keys.key, accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        if (attempt === 0 && book === "prod" && clockRejected(text)) continue;
        return { status: res.status, text };
      } catch (err) {
        last = err instanceof Error ? err.message : "fetch failed";
        break;
      }
    }
  }
  return { error: last };
}

async function bingxSignedPost(
  book: BingxBook,
  path: string,
  keys: KeyPair,
  fields: Record<string, string>,
): Promise<{ status: number; text: string } | { error: string }> {
  const now = await signedTime(book);
  if (now === null) return { error: "BingX server clock unavailable" };
  const qs = signedQuery(fields, now);
  const signature = signHex(keys.secret, qs);
  try {
    const res = await fetch(`${bingxHost(book)}${path}?${qs}&signature=${signature}`, {
      method: "POST",
      headers: { "X-BX-APIKEY": keys.key, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    return { status: res.status, text: await res.text() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "order failed" };
  }
}

function perpBalance(data: unknown): { equity: number; availableMargin: number | null } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const balance = Array.isArray(data) ? data : rec.balance;
  const rows = Array.isArray(balance) ? balance : balance && typeof balance === "object" ? [balance] : [rec];
  for (const candidate of rows) {
    if (!candidate || typeof candidate !== "object") continue;
    const row = candidate as Record<string, unknown>;
    const asset = String(row.asset ?? row.currency ?? "").toUpperCase();
    if (asset && asset !== "USDT" && asset !== "VST") continue;
    const equity = num(row.equity) ?? num(row.balance);
    if (equity !== null) return { equity, availableMargin: num(row.availableMargin) };
  }
  return null;
}

export async function readBingxBalance(keys: KeyPair, book: BingxBook = "x02"): Promise<{ equity: number; availableMargin: number | null } | { error: string }> {
  const res = await bingxSignedGet(book, book === "prod" ? "/openApi/swap/v3/user/balance" : "/openApi/swap/v2/user/balance", keys);
  if ("error" in res) return res;
  let json: { code?: number; msg?: string; data?: unknown };
  try {
    json = JSON.parse(res.text) as { code?: number; msg?: string; data?: unknown };
  } catch {
    return { error: "balance was not JSON" };
  }
  if (res.status >= 400 || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
  return perpBalance(json.data) ?? { error: "balance unknown" };
}

export interface BingxPosition {
  symbol: string;
  side: string;
  qty: number;
}

export async function bingxPositions(keys: KeyPair, book: BingxBook = "x02", base?: Base): Promise<{ rows: BingxPosition[] } | { error: string }> {
  const res = await bingxSignedGet(book, "/openApi/swap/v2/user/positions", keys, base ? { symbol: `${base}-USDT` } : {});
  if ("error" in res) return res;
  let json: { code?: number; msg?: string; data?: unknown };
  try {
    json = JSON.parse(res.text) as { code?: number; msg?: string; data?: unknown };
  } catch {
    return { error: "positions were not JSON" };
  }
  if (res.status >= 400 || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
  const data = json.data;
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { positions?: unknown }).positions)
      ? (data as { positions: unknown[] }).positions
      : null;
  if (!list) return { error: "positions payload unknown" };
  const rows: BingxPosition[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const amount = num(rec.positionAmt) ?? num(rec.positionQty) ?? num(rec.availableAmt) ?? num(rec.volume);
    if (amount === null || typeof rec.symbol !== "string") return { error: "position quantity or symbol unknown" };
    const qty = Math.abs(amount);
    const rawSide = String(rec.positionSide ?? rec.side ?? "").toUpperCase();
    const side = rawSide === "BOTH" ? (amount < 0 ? "SHORT" : "LONG") : rawSide;
    rows.push({ symbol: rec.symbol, side, qty });
  }
  return { rows };
}

export async function bingxOpenOrders(keys: KeyPair, book: BingxBook, base?: Base): Promise<{ count: number } | { error: string }> {
  const res = await bingxSignedGet(book, "/openApi/swap/v2/trade/openOrders", keys, base ? { symbol: `${base}-USDT` } : {});
  if ("error" in res) return res;
  try {
    const json = JSON.parse(res.text) as { code?: number; msg?: string; data?: { orders?: unknown[] } };
    if (res.status >= 400 || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
    if (!Array.isArray(json.data?.orders)) return { error: "open-orders payload unknown" };
    return { count: json.data.orders.length };
  } catch {
    return { error: "open-orders response was not JSON" };
  }
}

const specCache = new Map<BingxBook, { at: number; bySymbol: Map<string, ContractSpec> }>();

function parseContract(rec: Record<string, unknown>): ContractSpec | null {
  const symbol = String(rec.symbol ?? "");
  if (!symbol.endsWith("-USDT")) return null;
  const quantityPrecision = Math.round(num(rec.quantityPrecision) ?? 4);
  const size = num(rec.size);
  const step = size && size > 0 ? size : 10 ** -Math.max(0, quantityPrecision);
  const minQty = num(rec.tradeMinQuantity) ?? step;
  const minUsdt = num(rec.tradeMinUSDT) ?? 0;
  const open = String(rec.apiStateOpen ?? "true") !== "false" && rec.status !== 0;
  return { symbol, step, minQty, minUsdt, quantityPrecision, open };
}

async function contractsOf(book: BingxBook): Promise<Map<string, ContractSpec> | { error: string }> {
  const hit = specCache.get(book);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.bySymbol;
  const hosts = book === "x02" ? [BINGX_VST, BINGX_VST_FALLBACK] : [BINGX];
  let last = "contracts unknown";
  for (const host of hosts) {
    const r = await getJson(`${host}/openApi/swap/v2/quote/contracts`, 8000);
    if (!r.ok) {
      last = r.error;
      continue;
    }
    const data = (r.json as { code?: number; msg?: string; data?: unknown }).data;
    const code = (r.json as { code?: number }).code;
    if (code !== 0 || !Array.isArray(data)) {
      last = (r.json as { msg?: string }).msg || "contracts unknown";
      continue;
    }
    const bySymbol = new Map<string, ContractSpec>();
    for (const row of data) {
      if (!row || typeof row !== "object") continue;
      const spec = parseContract(row as Record<string, unknown>);
      if (spec) bySymbol.set(spec.symbol, spec);
    }
    if (!bySymbol.size) {
      last = "contracts empty";
      continue;
    }
    specCache.set(book, { at: Date.now(), bySymbol });
    return bySymbol;
  }
  return { error: last };
}

export async function bingxOpenBases(book: BingxBook = "x02"): Promise<{ bases: Set<string> } | { error: string }> {
  const specs = await contractsOf(book);
  if ("error" in specs) return specs;
  const bases = new Set<string>();
  for (const spec of specs.values()) {
    if (!spec.open) continue;
    bases.add(spec.symbol.slice(0, -5));
  }
  return { bases };
}

export async function bingxContract(base: string, book: BingxBook = "x02"): Promise<ContractSpec | { error: string }> {
  const specs = await contractsOf(book);
  if ("error" in specs) return specs;
  const spec = specs.get(`${base}-USDT`);
  if (!spec) return { error: `${base}-USDT contract unknown` };
  if (!spec.open) return { error: `${base}-USDT is not open for orders` };
  return spec;
}

interface BingxOrderView {
  status?: string;
  avgPrice?: string;
  executedQty?: string;
}

export function settledBingxFill(order: BingxOrderView | undefined, requested: number) {
  const status = String(order?.status ?? "").toUpperCase();
  if (!["FILLED", "CANCELED", "CANCELLED", "EXPIRED", "FAILED"].includes(status)) return null;
  const qty = num(order?.executedQty);
  const avgPrice = num(order?.avgPrice);
  if (qty === null || qty < 0 || qty > requested + 1e-10) return null;
  if (qty === 0) return status === "FILLED" ? null : { qty: 0, avgPrice: null };
  return avgPrice !== null && avgPrice > 0 ? { qty, avgPrice } : null;
}

export async function bingxMarketOrder(opts: {
  keys: KeyPair;
  base: Base;
  side: "BUY" | "SELL";
  qty: number;
  reduceOnly: boolean;
  /** Defaults to the x02 simulated book so a stored key cannot hit production by accident. */
  book?: BingxBook;
  /** Used only to reject a size below the contract's minimum USDT. */
  mark?: number;
  /** Defaults to hedge on x02 and one-way (BOTH) on production. */
  hedge?: boolean;
}): Promise<{ orderId: string; avgPrice: number | null; qty: number } | { error: string; uncertain?: boolean }> {
  const book = opts.book ?? "x02";
  const hedge = opts.hedge ?? book === "x02";
  const spec = await bingxContract(opts.base, book);
  if ("error" in spec) return spec;
  const qty = floorToContract(opts.qty, spec);
  if (!(qty > 0) || qty + 1e-12 < spec.minQty) return { error: `${opts.base} qty below min ${spec.minQty}` };
  if (!opts.reduceOnly && opts.mark && opts.mark > 0 && qty * opts.mark + 1e-8 < spec.minUsdt) {
    return { error: `${opts.base} notional ${(qty * opts.mark).toFixed(2)} below min ${spec.minUsdt} USDT` };
  }
  const positionSide = hedgeLeg(opts.side, opts.reduceOnly, hedge);
  const clientOrderId = `cts-s-${randomUUID().replace(/-/g, "")}`;
  const fields: Record<string, string> = {
    clientOrderId,
    positionSide,
    quantity: qtyText(qty, spec.quantityPrecision),
    side: opts.side,
    symbol: `${opts.base}-USDT`,
    type: "MARKET",
  };
  if (opts.reduceOnly && !hedge) fields.reduceOnly = "true";
  const res = await bingxSignedPost(book, "/openApi/swap/v2/trade/order", opts.keys, fields);
  if ("error" in res) return { error: `${clientOrderId}: ${res.error}`, uncertain: true };
  const orderId = orderIdFromText(res.text);
  let json: { code?: number; msg?: string; data?: { order?: BingxOrderView } };
  try {
    json = JSON.parse(res.text) as typeof json;
  } catch {
    return { error: "order response was not JSON", uncertain: true };
  }
  if (res.status >= 400 || json.code !== 0) {
    return { error: json.msg || `HTTP ${res.status}`, uncertain: res.status >= 500 };
  }
  if (!orderId) return { error: "order id was not an exact string", uncertain: true };
  const acknowledged = settledBingxFill(json.data?.order, qty);
  if (acknowledged) return { orderId, ...acknowledged };
  for (const delay of [0, 250, 750]) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    const current = await bingxOrder(opts.keys, book, opts.base, orderId);
    if (!("error" in current)) {
      const confirmed = settledBingxFill(current, qty);
      if (confirmed) return { orderId, ...confirmed };
    }
  }
  return { error: `order ${orderId} (${clientOrderId}) requires exchange reconciliation`, uncertain: true };
}

export async function bingxOrder(
  keys: KeyPair,
  book: BingxBook,
  base: string,
  orderId: string,
): Promise<BingxOrderView | { error: string }> {
  const res = await bingxSignedGet(book, "/openApi/swap/v2/trade/order", keys, {
    orderId,
    symbol: `${base}-USDT`,
  });
  if ("error" in res) return res;
  let json: { code?: number; msg?: string; data?: { order?: BingxOrderView } };
  try {
    json = JSON.parse(res.text) as typeof json;
  } catch {
    return { error: "order query was not JSON" };
  }
  if (res.status >= 400 || json.code !== 0) return { error: json.msg || `HTTP ${res.status}` };
  return json.data?.order ?? { error: "order details unknown" };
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
