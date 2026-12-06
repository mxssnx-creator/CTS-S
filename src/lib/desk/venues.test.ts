import assert from "node:assert/strict";
import test from "node:test";
import { floorToContract, hedgeLeg, orderIdFromText, bingxBookOf, settledBingxFill } from "./venues.server.ts";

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

test("signed orders use settled executions instead of requested quantity or resting prices", () => {
  assert.equal(settledBingxFill({ status: "NEW", avgPrice: "100", executedQty: "1" }, 1), null);
  assert.equal(settledBingxFill({ status: "PARTIALLY_FILLED", avgPrice: "100", executedQty: "0.5" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "100" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "0", executedQty: "1" }, 1), null);
  assert.equal(settledBingxFill({ status: "FILLED", avgPrice: "100", executedQty: "2" }, 1), null);
  assert.deepEqual(settledBingxFill({ status: "CANCELED", avgPrice: "101", executedQty: "0.5" }, 1), { qty: 0.5, avgPrice: 101 });
  assert.deepEqual(settledBingxFill({ status: "EXPIRED", executedQty: "0" }, 1), { qty: 0, avgPrice: null });
});
