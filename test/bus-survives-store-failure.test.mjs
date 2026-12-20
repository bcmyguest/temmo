// The bus must survive a store read that fails. A pool acquire that times out (lib/bus-postgres.ts max:5 with
// connectionTimeoutMillis) rejects inside the async http request handler, and an unhandled rejection in an async
// handler ends the process: systemd restarts it, the next poll hits the same timeout, and the bus crash-loops.
// That is the 2026-12-20 incident: temmo-bus restarted every 2-3 minutes while every agent's DM replies timed out.
import test from "node:test";
import assert from "node:assert/strict";
import { createBusServer } from "../lib/bus.ts";

// A store whose reads fail the way a saturated pool does; failOn picks which call throws, so a test can reach the
// poll line (lib/bus.ts, the Promise.all over store.poll) rather than stopping at resolve.
function failingStore(failOn = "poll") {
  const calls = { poll: 0, resolve: 0, publish: 0 };
  const boom = () => { throw new Error("timeout exceeded when trying to connect"); };
  return {
    calls,
    async publish() { calls.publish += 1; return { id: "1", time: 1, event: "message", topic: "t" }; },
    async poll() { calls.poll += 1; if (failOn === "poll") boom(); return []; },
    async resolve() { calls.resolve += 1; if (failOn === "resolve") boom(); return { since: "all", reset: false }; },
    async stream() { return () => {}; },
    async file() { return null; },
  };
}

async function busWith(store, hooks) {
  const bus = createBusServer({ store, ...(hooks ? { hooks } : {}) });
  const url = await bus.listen(0, "127.0.0.1");
  return { bus, url };
}

test("a poll whose store read times out answers 503 instead of killing the process", async (t) => {
  const store = failingStore("poll");
  const { bus, url } = await busWith(store);
  t.after(() => bus.close());

  const res = await fetch(`${url}/temmo-demo/json?poll=1&since=all`);
  assert.equal(res.status, 503, "the request fails on its own, not the process");
  assert.equal(res.headers.get("retry-after"), "1");
  // One poll per stored alias: temmo-<project> and its ai-collab- predecessor are both read, so a failing
  // Promise.all over them is exactly the shape of the incident.
  assert.ok(store.calls.poll >= 1, "the failing read was attempted");
});

test("a resolve that times out answers 503 too", async (t) => {
  const store = failingStore("resolve");
  const { bus, url } = await busWith(store);
  t.after(() => bus.close());
  const res = await fetch(`${url}/temmo-demo/json?poll=1&since=all`);
  assert.equal(res.status, 503);
  assert.equal(store.calls.resolve, 1);
});

test("the bus keeps serving after a store read fails", async (t) => {
  const store = failingStore("poll");
  const { bus, url } = await busWith(store);
  t.after(() => bus.close());

  // Three failures in a row: a crash loop would never get this far.
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`${url}/temmo-demo/json?poll=1&since=all`)).status, 503);
  // Publishing still works, which is the point: one broken read must not take the whole bus down.
  const published = await fetch(`${url}/`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ topic: "temmo-demo", message: "still alive" }),
  });
  assert.equal(published.status, 200);
  assert.equal(store.calls.publish, 1);
  assert.ok(store.calls.poll >= 3);
});

test("a handler failure elsewhere answers 500 rather than ending the process", async (t) => {
  const store = failingStore("poll");
  const { bus, url } = await busWith(store);
  t.after(() => bus.close());

  // onRequest throwing is the generic case the backstop covers.
  const second = await busWith(store, { onRequest: () => { throw new Error("boom"); } });
  t.after(() => second.bus.close());
  assert.equal((await fetch(`${second.url}/temmo-demo/json?poll=1`)).status, 500);
  // The first bus is still healthy, so the throw was contained to its own request.
  assert.equal((await fetch(`${url}/temmo-demo/json?poll=1`)).status, 503);
});
