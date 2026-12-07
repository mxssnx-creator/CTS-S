import assert from "node:assert/strict";
import test from "node:test";
import { floorToContract, hedgeLeg, orderIdFromText, bingxBookOf, readBingxBalance, bingxMarketOrder, settledBingxFill } from "./venues.server.ts";
import { loadSwapHistory, loadTradeNames } from "./history.server.ts";
import { BASES } from "./types.ts";
import { replayHistoryBars } from "./evidence.ts";

test("x02 is the default signed book and hedge legs match the open side", () => {
  assert.equal(bingxBookOf(1), "x02");
  assert.equal(bingxBookOf(0), "prod");
  assert.equal(hedgeLeg("BUY", false, true), "LONG");
  assert.equal(hedgeLeg("SELL", false, true), "SHORT");
  assert.equal(hedgeLeg("SELL", true, true), "LONG");
  assert.equal(hedgeLeg("BUY", true, true), "SHORT");
  assert.equal(hedgeLeg("BUY", false, false), "BOTH");
});

test("order id is the exact string, not the rounded JSON number", () => {
  const text = '{"code":0,"data":{"order":{"orderId":1987654321098765432,"orderID":"1987654321098765432"}}}';
  assert.equal(orderIdFromText(text), "1987654321098765432");
  const parsed = JSON.parse(text) as { data: { order: { orderId: number } } };
  assert.notEqual(String(parsed.data.order.orderId), "1987654321098765432");
});

test("quantity floors to the contract step and precision", () => {
  const spec = { step: 0.0001, quantityPrecision: 4 };
  assert.equal(floorToContract(0.00019, spec), 0.0001);
  assert.equal(floorToContract(0.0001, spec), 0.0001);
  assert.equal(floorToContract(0.00009, spec), 0);
  assert.equal(floorToContract(1.239, { step: 0.01, quantityPrecision: 2 }), 1.23);
});

test("the live roster starts all 120 open contracts before awaiting hourly ranks", async (t) => {
  const enabled = Array.from({ length: 120 }, (_, i) => `TEST${i}`);
  const unavailable = Array.from({ length: 120 }, (_, i) => `CLOSED${i}`);
  let now = (Math.floor(Date.now() / 3_600_000) - 48) * 3_600_000;
  t.mock.method(Date, "now", () => (now += 2_000));
  let hourlyRequests = 0;
  const fetched = [
    ...unavailable.map(base => ({ symbol: `${base}-USDT`, quoteVolume: 10_000_000 })),
    ...enabled.map(base => ({ symbol: `${base}-USDT`, quoteVolume: 5_000_000 })),
  ];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/contracts")) {
      return Response.json({ code: 0, data: enabled.map(base => ({ symbol: `${base}-USDT`, status: 1 })) });
    }
    if (url.pathname.endsWith("/ticker")) return Response.json({ code: 0, data: fetched });
    assert.ok(url.pathname.endsWith("/klines"));
    assert.ok(enabled.includes(url.searchParams.get("symbol")!.slice(0, -5)));
    hourlyRequests++;
    const end = Number(url.searchParams.get("endTime"));
    return Response.json({ code: 0, data: [end - 3_600_000, end].map(time => ({ time, open: 100, close: 101, high: 102, low: 99 })) });
  });
  let provisional: string[] = [];
  const result = await loadTradeNames(120, "chg1h", "x02", names => {
    assert.equal(hourlyRequests, 0);
    provisional = names;
  });
  assert.ok("names" in result);
  assert.deepEqual(provisional, enabled);
  assert.deepEqual(result.names, enabled);
  assert.equal(hourlyRequests, 120);
  assert.deepEqual(await loadTradeNames(120, "chg1h", "x02"), result);
  assert.equal(hourlyRequests, 120);
});

test("replay backfills beyond the hourly ranking pool when ranked names lack history", async (t) => {
  const recent = Array.from({ length: 60 }, (_, i) => `RECENT${i}`);
  const eligible = [...BASES, "RESERVE"];
  const historyBars = replayHistoryBars(2, 1, 30);
  let now = (Math.floor(Date.now() / 3_600_000) - 24) * 3_600_000;
  t.mock.method(Date, "now", () => (now += 2_000));
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/ticker")) {
      const ticker = (base: string, quoteVolume: number) => ({ symbol: `${base}-USDT`, quoteVolume });
      return Response.json({ code: 0, data: [
        ...recent.map(base => ticker(base, 5_000_000)),
        ...eligible.map(base => ticker(base, 2_000_000)),
      ] });
    }
    assert.ok(url.pathname.endsWith("/klines"));
    const hourly = url.searchParams.get("interval") === "1h";
    const base = url.searchParams.get("symbol")!.slice(0, -5);
    const end = Number(url.searchParams.get("endTime"));
    if (hourly) assert.notEqual(base, "RESERVE");
    const count = hourly ? 2 : eligible.includes(base) ? historyBars : 0;
    const data = Array.from({ length: count }, (_, i) => ({
      time: end - (count - i - 1) * (hourly ? 3_600_000 : 1_800_000), open: 100, close: 101, high: 102, low: 99,
    }));
    return Response.json({ code: 0, data });
  });
  const result = await loadSwapHistory({ symbolCount: 9, rankMode: "chg1h", preHistoryDays: 2, forwardDays: 1, includePack: false });
  assert.ok("bases" in result, "error" in result ? result.error : undefined);
  assert.deepEqual(result.bases, eligible);
  assert.ok(result.series.every(rows => rows.length === historyBars));
});

test("signed orders use settled executions instead of requested quantity or resting prices", () => {
  assert.equal(settledBingxFill({ status: "NEW", avgPrice: "100", executedQty: "1" }, 1), null);
  assert.equal(settledBingxFill({ status: "PARTIALLY_FILLED", avgPrice: "100", executedQty: "0.5" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "100" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "0", executedQty: "1" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "100", executedQty: "2" }, 1), null);
  assert.deepEqual(settledBingxFill({ status: "CANCELED", avgPrice: "101", executedQty: "0.5" }, 1), { qty: 0.5, avgPrice: 101 });
  assert.deepEqual(settledBingxFill({ status: "EXPIRED", executedQty: "0" }, 1), { qty: 0, avgPrice: null });
});

test("signed adapter polls settlement after one submission and never assumes requested size", async (t) => {
  const calls: string[] = [];
  const orderId = "1987654321098765432";
  let failSubmit = false;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.host, "open-api-vst.bingx.com");
    if (url.pathname.endsWith("/quote/contracts")) {
      calls.push("contracts");
      return Response.json({ code: 0, data: [{ symbol: "MOCK-USDT", status: 1, size: "0.1", quantityPrecision: 1 }] });
    }
    assert.ok(url.pathname.endsWith("/trade/order"));
    if (init?.method === "POST") {
      calls.push("submit");
      assert.equal(url.searchParams.get("quantity"), "1.0");
      assert.match(url.searchParams.get("clientOrderId") ?? "", /^cts-s-[a-f0-9]{32}$/);
      if (failSubmit) throw new Error("mock transport timeout");
      return Response.json({ code: 0, data: { order: { orderID: orderId, status: "NEW", price: "99" } } });
    }
    calls.push("query");
    if (failSubmit) assert.match(url.searchParams.get("clientOrderId") ?? "", /^cts-s-[a-f0-9]{32}$/);
    else assert.equal(url.searchParams.get("orderId"), orderId);
    return Response.json({ code: 0, data: { order: { status: "CANCELED", executedQty: "0.5", avgPrice: "101" } } });
  });
  const params = {
    keys: { key: "dummy", secret: "dummy" },
    base: "MOCK", side: "BUY" as const, qty: 1, reduceOnly: false,
  };
  assert.deepEqual(await bingxMarketOrder(params), { orderId, qty: 0.5, avgPrice: 101 });
  assert.deepEqual(calls, ["contracts", "submit", "query"]);
  failSubmit = true;
  const recovered = await bingxMarketOrder(params);
  assert.ok("qty" in recovered);
  assert.equal(recovered.qty, 0.5);
  assert.equal(recovered.avgPrice, 101);
  assert.deepEqual(calls, ["contracts", "submit", "query", "submit", "query"]);
});

test("production balance retries signed reads against a refreshed exchange clock", async (t) => {
  const calls: string[] = [];
  const server = 1_798_000_000_000;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    assert.equal(url.host, "open-api.bingx.com");
    if (url.pathname.endsWith("/server/time")) {
      calls.push("clock");
      return Response.json({ code: 0, data: { serverTime: server } });
    }
    assert.equal(url.pathname, "/openApi/swap/v3/user/balance");
    assert.ok(Math.abs(Number(url.searchParams.get("timestamp")) - server) < 4000);
    calls.push("balance");
    if (calls.length === 2) return Response.json({ code: 109400, msg: "timestamp is invalid" });
    return Response.json({ code: 0, data: [{ asset: "USDT", equity: "4", availableMargin: "3.8" }] });
  });
  assert.deepEqual(await readBingxBalance({ key: "dummy", secret: "dummy" }, "prod"), { equity: 4, availableMargin: 3.8 });
  assert.deepEqual(calls, ["clock", "balance", "clock", "balance"]);
});


test("working order is canceled by its own client ID then reconciled from the terminal quantity", async (t) => {
  let clientId = "";
  let submitted = 0;
  let canceled = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/quote/contracts")) {
      return Response.json({ code: 0, data: [{ symbol: "MOCK-USDT", status: 1, size: "0.1", quantityPrecision: 1 }] });
    }
    assert.ok(url.pathname.endsWith("/trade/order"));
    if (init?.method === "POST") {
      submitted++;
      clientId = url.searchParams.get("clientOrderId") ?? "";
      throw new Error("ambiguous response");
    }
    assert.match(clientId, /^cts-s-[a-f0-9]{32}$/);
    assert.equal(url.searchParams.get("clientOrderId"), clientId);
    assert.equal(url.searchParams.get("symbol"), "MOCK-USDT");
    if (init?.method === "DELETE") {
      canceled++;
      return Response.json({ code: 0, data: {} });
    }
    return Response.json({ code: 0, data: {
      status: canceled ? "CANCELED" : "PARTIALLYFILLED", executedQty: "0.3", avgPrice: "105",
    } });
  });
  const result = await bingxMarketOrder({
    keys: { key: "dummy", secret: "dummy" },
    base: "MOCK", side: "SELL", qty: 1, reduceOnly: true,
  });
  assert.deepEqual(result, { orderId: clientId, qty: 0.3, avgPrice: 105 });
  assert.equal(submitted, 1);
  assert.equal(canceled, 1);
});
