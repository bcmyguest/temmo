import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { pollCached, publish } from "../lib/messaging.ts";

// A bus that answers every request after delayMs.
async function slowBus(t, delayMs) {
  const server = createServer((req, res) => {
    req.resume();
    setTimeout(() => res.end(req.method === "POST" ? JSON.stringify({ id: "e1", event: "message", message: "m", time: 1 }) : ""), delayMs);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

function withScale(t, value) {
  const old = process.env.TEMMO_TEST_TIMEOUT_SCALE;
  if (value === undefined) delete process.env.TEMMO_TEST_TIMEOUT_SCALE;
  else process.env.TEMMO_TEST_TIMEOUT_SCALE = value;
  t.after(() => { if (old === undefined) delete process.env.TEMMO_TEST_TIMEOUT_SCALE; else process.env.TEMMO_TEST_TIMEOUT_SCALE = old; });
}

test("bus requests time out at cfg.timeoutMs when no test scale is set", async (t) => {
  withScale(t, undefined);
  const cfg = { url: await slowBus(t, 600), token: "", timeoutMs: 300 };
  await assert.rejects(pollCached(cfg, "topic", "all"), { name: "TimeoutError" });
  await assert.rejects(publish(cfg, "topic", "m"), { name: "TimeoutError" });
});

test("TEMMO_TEST_TIMEOUT_SCALE stretches the bus request timeout, as it does the runner start timeout", async (t) => {
  withScale(t, "4");
  const cfg = { url: await slowBus(t, 600), token: "", timeoutMs: 300 };
  assert.deepEqual(await pollCached(cfg, "topic", "all"), []);
  assert.equal(await publish(cfg, "topic", "m"), "e1");
});
