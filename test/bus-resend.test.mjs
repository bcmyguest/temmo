// A publish whose connection is lost goes through once: the bus stores one event per key, however often it is sent.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pollCached, publish } from "../lib/messaging.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const TOPIC = "temmo-demo--to--all";
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

// A bus whose next publish loses its connection: "before" it is read, or "after" it is stored and before the reply.
async function droppingBus(t, store) {
  const state = { drop: "", publishes: 0 };
  let socket;
  const bus = createBusServer({ store, hooks: {
    onRequest(req) {
      if (req.method === "GET") return;
      state.publishes += 1;
      socket = req.socket;
      if (state.drop === "before") { state.drop = ""; socket.destroy(); }
    },
    onPublish() { if (state.drop === "after") { state.drop = ""; socket.destroy(); } },
  } });
  const url = await bus.listen();
  t.after(() => bus.close());
  return { bus, state, cfg: { url, token: "", timeoutMs: 2000, resendMs: 5000, stateDir: tempDir(t, "temmo-resend-") } };
}

async function stores(t) {
  const memory = openMemoryStore();
  if (!pgUp) return [memory];
  const schema = "bus_resend_" + randomBytes(4).toString("hex");
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: tempDir(t, "temmo-resend-files-"), schema });
  t.after(async () => {
    await store.close();
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
    try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await pool.end(); }
  });
  return [memory, store];
}

test("a publish whose connection drops, before or after it is stored, is delivered once", async (t) => {
  for (const store of await stores(t)) {
    const { state, cfg } = await droppingBus(t, store);
    await pollCached(cfg, TOPIC, "all");
    await publish(cfg, TOPIC, "warm");
    for (const [drop, attach] of [["before"], ["after"], ["after", { filename: "a.png", data: PNG }]]) {
      const message = `${store.kind} ${drop} ${attach ? "file" : "text"}`;
      const seen = [];
      const tries = state.publishes;
      state.drop = drop;
      const id = await publish(cfg, TOPIC, message, { attach, onPublished: (event) => seen.push(event) });
      assert.equal(state.publishes - tries, 2, message);
      const stored = (await pollCached(cfg, TOPIC, "all")).filter((event) => event.message === message);
      assert.deepEqual(stored.map((event) => event.id), [id], `${message}: stored once, and the answer names it`);
      assert.deepEqual(seen.map((event) => event.id), [id]);
      assert.equal(Boolean(stored[0].attachment), Boolean(attach));
    }
  }
});

test("the same key sent many times at once stores one event and wakes streams once", async (t) => {
  for (const store of await stores(t)) {
    const got = [];
    const stop = await store.stream([TOPIC], "all", (event) => got.push(event.id));
    const key = randomUUID();
    const events = await Promise.all(Array.from({ length: 8 }, () => store.publish({ topic: TOPIC, message: "once", key })));
    assert.equal(new Set(events.map((event) => event.id)).size, 1, store.kind);
    const last = await store.publish({ topic: TOPIC, message: "last" });
    const until = Date.now() + 5000;
    while (!got.includes(last.id) && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(got, [events[0].id, last.id]);
    stop();
  }
});

test("a bus that keeps no keys gets a lost publish once, and the caller hears of it", async (t) => {
  let publishes = 0;
  const server = createServer((req) => { publishes += 1; req.socket.destroy(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const cfg = { url: `http://127.0.0.1:${server.address().port}`, timeoutMs: 2000, resendMs: 5000 };
  await assert.rejects(publish(cfg, TOPIC, "hello"), /fetch failed/);
  assert.equal(publishes, 1);
});

test("without resendMs, as in a hook, a refused connection fails at once", async (t) => {
  const { bus, cfg } = await droppingBus(t, openMemoryStore());
  await bus.close();
  const started = Date.now();
  await assert.rejects(publish({ ...cfg, resendMs: undefined }, TOPIC, "hello"), /fetch failed/);
  assert.ok(Date.now() - started < 1000);
});
