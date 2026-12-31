// "Tell me when this finishes" in process: the server's own timer, stream reader and Web Push sender deliver to a local endpoint, across restarts.
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createPush } from "../web/server/push.ts";
import { startThreadWatchBoot } from "../web/server/thread-watch-boot.ts";
import { readWatches, setWatch, watchFile } from "../web/server/thread-watch.ts";
import { tempDir } from "./helpers/tmp.mjs";

const PROJECT = "alpha";
const THREAD = "th_0123456789abcdef";
const BASE = 1_800_000_000_000;
const DEADLINE_MS = 10_000;

// A browser subscription's keys: a P-256 point and a 16-byte auth secret.
function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

const busy = { id: "s1", online: true, runningJobs: 1, pending: [], lastActivityAt: BASE };
const idle = at => ({ id: "s1", online: true, runningJobs: 0, pending: [], lastActivityAt: at });

// A state directory and push endpoint that outlive the server; boot() is one server process over them.
async function machine(t) {
  const deliveries = [];
  const endpoint = createServer((req, res) => {
    deliveries.push(req.url);
    req.resume();
    req.on("end", () => { res.writeHead(201).end(); });
  });
  endpoint.listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  t.after(() => endpoint.close());
  const env = { TEMMO_STATE_DIR: tempDir(t, "temmo-watch-push-") };
  const file = watchFile(env.TEMMO_STATE_DIR);
  const world = { now: BASE, session: busy, reads: 0 };
  const openPush = () => createPush({ dir: join(env.TEMMO_STATE_DIR, "push"), subject: "mailto:temmo@localhost.invalid", allowHttp: true, log: () => {}, now: () => world.now });
  openPush().subscribe({ endpoint: `http://127.0.0.1:${endpoint.address().port}/push/one`, keys: browserKeys() });

  function boot() {
    const events = async () => {
      world.reads += 1;
      const snapshot = { threads: [{ id: THREAD, title: "Speed up search", sessions: ["s1"] }], agents: [world.session] };
      return new Response(`data: ${JSON.stringify({ type: "STATE_SNAPSHOT", snapshot })}\n\n`);
    };
    const stop = startThreadWatchBoot({ env, events, notifier: openPush() }, { interval: 5, now: () => world.now });
    t.after(stop);
    return stop;
  }
  return { deliveries, file, world, boot };
}

async function until(ready, what) {
  const end = Date.now() + DEADLINE_MS;
  while (!ready()) {
    assert.ok(Date.now() < end, "timed out: " + what);
    await new Promise(resolve => setImmediate(resolve));
  }
}

// The third read begins after a check that started now has ended.
async function checked(world) {
  const from = world.reads;
  await until(() => world.reads >= from + 3, "two full checks");
}

test("one push when the thread stops, none during a pause between turns", async (t) => {
  const { deliveries, file, world, boot } = await machine(t);
  setWatch(file, PROJECT, THREAD, true, BASE);
  boot();
  await checked(world);
  world.session = idle(world.now - 5_000);
  await checked(world);
  world.session = busy;
  await checked(world);
  assert.equal(deliveries.length, 0, "no push while the thread works or pauses");

  world.session = idle(world.now);
  world.now += 120_000;
  await until(() => !readWatches(file)[PROJECT], "the request to clear");
  assert.equal(deliveries.length, 1);
});

test("a restart keeps a request not yet fired, and a fired one stays quiet after the next restart", async (t) => {
  const { deliveries, file, world, boot } = await machine(t);
  setWatch(file, PROJECT, THREAD, true, BASE);
  const stopFirst = boot();
  await checked(world);
  stopFirst();
  assert.equal(readWatches(file)[PROJECT][THREAD].requestedAt, BASE);

  // The thread stops while no server runs.
  world.session = idle(world.now);
  world.now += 120_000;
  const stopSecond = boot();
  await until(() => !readWatches(file)[PROJECT], "the restarted server to fire");
  assert.equal(deliveries.length, 1, "the restarted server sent the push");
  stopSecond();

  // A crash after the send and before the clear leaves the request on disk; the next server clears it without a second push.
  setWatch(file, PROJECT, THREAD, true, BASE);
  boot();
  await until(() => !readWatches(file)[PROJECT], "the third server to clear the leftover");
  assert.equal(deliveries.length, 1, "still one push");
});
