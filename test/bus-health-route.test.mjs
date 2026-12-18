// The bus answers GET /health without a token, so the deploy's restart check can tell it is up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openBus, openMemoryStore } from "../lib/bus.ts";

test("the bus answers GET /health without a token", async () => {
  const bus = openBus({ store: openMemoryStore(), token: "secret" });
  const url = await bus.listen(0);
  try {
    const health = await fetch(`${url}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const other = await fetch(`${url}/some-topic/json?poll=1`);
    assert.equal(other.status, 401, "other routes still need the token");
  } finally {
    await bus.close();
  }
});
