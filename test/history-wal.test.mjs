// The UI's event history in write-ahead mode (web/server/history.ts): storing an event does not wait for the disk.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { historyFile, openHistory } from "../web/server/history.ts";
import { createHub } from "../web/server/hub.ts";
import { createSearch } from "../web/server/search.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const TOPIC = broadcastTopic("demo");
const MB = 1024 * 1024;
// Holds a read lock in the old mode for a moment, from its own thread because the start under test blocks this one.
const READER = `
  const { DatabaseSync } = require("node:sqlite"), { parentPort, workerData } = require("node:worker_threads");
  const db = new DatabaseSync(workerData);
  db.exec("PRAGMA journal_mode = DELETE; BEGIN; SELECT count(*) FROM events");
  parentPort.postMessage("reading");
  setTimeout(() => db.close(), 300);
`;
const message = body => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "all", body });
const event = (id, time, body = id) => ({ id, time, topic: TOPIC, message: message(body) });
const store = t => ({ stateDir: tempDir(t, "temmo-wal-"), url: "http://bus", token: "t" });
const size = file => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
const modeOf = file => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("PRAGMA journal_mode").get().journal_mode; } finally { db.close(); }
};
const until = async (done, ms = 20_000) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await delay(20); return done(); };

test("storing events leaves the database file alone until the log is moved into it", t => {
  const cfg = store(t), history = openHistory(cfg), file = historyFile(cfg);
  t.after(() => history.close());
  const before = size(file);
  for (let n = 0; n < 2000; n++) history.add(TOPIC, [event("e" + n, n, "x".repeat(1000))]);
  assert.equal(modeOf(file), "wal");
  assert.equal(size(file), before, "no store wrote the database file, which needs a wait for the disk");
  assert.equal(statSync(file + "-wal").mode & 0o077, 0, "only the owner reads the log");
});

test("the search worker moves the log into the file while the server runs", async t => {
  const cfg = store(t), history = openHistory(cfg), file = historyFile(cfg), search = createSearch(cfg, []);
  t.after(async () => { await search.close(); history.close(); });
  for (let n = 0; n < 1500; n++) history.add(TOPIC, [event("e" + n, n, "x".repeat(1000))]);
  search.start();
  assert.ok(await until(() => size(file) > MB), "the file holds the events");
});

test("with no search worker the log stays under about 64 MB", t => {
  const cfg = store(t), history = openHistory(cfg), file = historyFile(cfg);
  t.after(() => history.close());
  for (let n = 0; n < 200; n++) history.add(TOPIC, [event("e" + n, n, "x".repeat(MB))]);
  assert.ok(size(file + "-wal") < 70 * MB, `${size(file + "-wal")} bytes`);
  assert.equal(history.events(TOPIC).length, 200);
});

test("a file system without the shared memory the log needs keeps the old mode", t => {
  const cfg = store(t), file = historyFile(cfg);
  const first = openHistory(cfg);
  first.add(TOPIC, [event("a", 1)]);
  first.close();
  mkdirSync(file + "-shm");
  for (const id of ["b", "c"]) {
    const history = openHistory(cfg);
    history.add(TOPIC, [event(id, 2)]);
    assert.equal(modeOf(file), "delete");
    history.close();
  }
  rmSync(file + "-shm", { recursive: true });
  const next = openHistory(cfg);
  t.after(() => next.close());
  assert.equal(modeOf(file), "wal");
  assert.deepEqual(next.events(TOPIC).map(({ id }) => id), ["a", "b", "c"]);
});

test("a start waits for a program that is reading the file, then switches it", async t => {
  const cfg = store(t), file = historyFile(cfg);
  openHistory(cfg).close();
  const reader = new Worker(READER, { eval: true, workerData: file });
  const ended = once(reader, "exit");
  await once(reader, "message");
  const history = openHistory(cfg);
  t.after(() => history.close());
  assert.equal(modeOf(file), "wal");
  await ended;
});

test("rows a power cut took from the history come back from the bus at the next start", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-wal-");
  const cfg = loadConfig(peerEnv(fake, { peer: "bob", stateDir }));
  assert.ok(historyFile(cfg).startsWith(stateDir), "this test deletes rows, so it must not open another state folder");
  const sent = Array.from({ length: 5 }, (_, n) => fake.inject(TOPIC, message("m" + n)).id);
  const first = createHub(cfg);
  await first.open(TOPIC);
  first.close();
  const db = new DatabaseSync(historyFile(cfg));
  db.exec("DELETE FROM events WHERE rowid > 2");
  db.close();
  const second = createHub(cfg);
  t.after(() => second.close());
  await second.open(TOPIC);
  assert.deepEqual(second.events(TOPIC).map(({ id }) => id), sent);
  assert.deepEqual(second.history.events(TOPIC).map(({ id }) => id), sent);
});

test("a message that takes a lost row's number is still found by search", async t => {
  const cfg = store(t), file = historyFile(cfg);
  let history = openHistory(cfg), search = createSearch(cfg, []);
  t.after(async () => { await search.close(); history.close(); });
  const find = async word => (await search.search(word, ["demo"])).hits.map(hit => hit.id);
  history.add(TOPIC, [event("a", 1, "kept"), event("b", 2, "lost")]);
  assert.deepEqual(await find("lost"), ["b"]);
  await search.close();
  history.close();
  const db = new DatabaseSync(file);
  db.exec("DELETE FROM events WHERE id = 'b'");
  db.close();
  history = openHistory(cfg);
  history.add(TOPIC, [event("c", 3, "newer")]);
  search = createSearch(cfg, []);
  assert.deepEqual(await find("newer"), ["c"]);
});
