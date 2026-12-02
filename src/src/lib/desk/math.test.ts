import assert from "node:assert/strict";
import test from "node:test";
import { runSelfTests } from "./selftest.ts";

test("desk self-tests all pass", () => {
  const rows = runSelfTests();
  const failed = rows.filter((r) => !r.pass);
  assert.deepEqual(
    failed.map((r) => `${r.n} ${r.name}: ${r.line}`),
    [],
  );
  assert.equal(rows.length, 20);
});
