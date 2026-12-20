// A UI snapshot already past the hub's `closed` check still reads history during shutdown, and a prepared statement
// finalized by close() threw out of that read. Measured 2026-12-20, twice: "statement has been finalized" arrived 3 s
// after "Stopping temmo-ui", and the UI logged it as `events failed (502)`. The store now answers every read with its
// empty value once closed, so a shutdown can never surface a finalized statement.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { openHistory } from "../web/server/history.ts";
import { tempDir } from "./helpers/tmp.mjs";

function store(t) {
  const stateDir = tempDir({ after }, "temmo-history-closed-");
  return openHistory({ stateDir, url: "http://127.0.0.1:8794", token: "t" });
}

test("every read answers its empty value after close, instead of a finalized statement", (t) => {
  const h = store(t);
  // Populate it first, so the reads would return real rows if they ran.
  h.add("temmo-demo--activity", [{ id: "1", time: 1, event: "message", topic: "temmo-demo--activity", message: "m", title: "x" }]);
  h.mark("demo", "reader", 1);
  h.clear("demo", 5);
  h.close();
  assert.deepEqual(h.events("temmo-demo--activity"), [], "events reads empty");
  assert.equal(h.position("demo", "reader"), 0, "position reads 0");
  assert.equal(h.cleared("demo"), 0, "cleared reads 0");
  assert.deepEqual(h.add("temmo-demo--activity", [{ id: "2", time: 2, event: "message", topic: "t", message: "m", title: "x" }]), [], "add is a no-op");
  h.mark("demo", "reader", 2);
  h.clear("demo", 9);
});

test("cleared still answers the stored time before close", (t) => {
  const h = store(t);
  h.clear("demo", 5);
  assert.equal(h.cleared("demo"), 5);
  h.close();
});
