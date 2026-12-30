// `temmo thread archive-idle [--dry-run | --undo]` through runCli: the off-by-default message, a dry run that
// writes nothing, a real sweep that archives, posts one summary and is undone by --undo, and the usage errors.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../lib/cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const DAY = 86_400_000;
// A thread idle for 8 days: past the default 7-day period, so a sweep archives it.
const idleThread = () => ({ id: `th_${"a".repeat(16)}`, title: "stale work", status: "active", updatedAt: Date.now() - 8 * DAY, sessions: [] });

// An in-process bus: the /threads routes over one row map, every other post (the summary send) accepted with 200.
async function startBus(rows) {
  const posts = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://bus.test");
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    posts.push({ method: req.method, path: url.pathname, body });
    const id = /^\/threads\/(.+)$/.exec(url.pathname)?.[1];
    if (url.pathname === "/threads" && req.method === "GET") return reply(200, { threads: [...rows.values()].filter((row) => row.status !== "archived") });
    if (id && req.method === "GET") return rows.has(id) ? reply(200, rows.get(id)) : reply(404, { error: "unknown thread" });
    if (id && req.method === "PATCH") {
      const row = { ...rows.get(id), ...JSON.parse(body), updatedAt: Date.now() };
      rows.set(id, row);
      return reply(200, row);
    }
    if (req.method === "POST") return reply(200, { ok: true });
    return reply(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, posts, url: `http://127.0.0.1:${server.address().port}` };
}

// A scratch env with no defaults.json until the test writes one; reads stay direct, the state dir starts empty.
function scratch(t, { url, defaults }) {
  const root = tempDir(t, "archive-idle-cli-");
  const env = {
    PATH: process.env.PATH, HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"),
    TEMMO_STATE_DIR: join(root, "state"), TEMMO_URL: url, TEMMO_PROJECT: "demo",
    TEMMO_PEER: "alice", TEMMO_PEERS: "alice,bob", TEMMO_DIRECT_READS: "1",
  };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  if (defaults) writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify(defaults));
  return env;
}

// Fresh out/err capture per runCli call, so each invocation's report stands alone.
function cli(env) {
  const out = [];
  const err = [];
  return { out, err, io: { env, agent: false, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } } };
}

test("a plain run says the sweep is off until defaults.json enables it", async (t) => {
  const rows = new Map([[idleThread().id, idleThread()]]);
  const bus = await startBus(rows);
  t.after(() => bus.server.close());
  const { out, io } = cli(scratch(t, { url: bus.url }));
  assert.equal(await runCli(["thread", "archive-idle"], io), 0);
  assert.match(out.join(""), /the sweep is off; set "archiveIdleSweep": true/);
  // Nothing touched the bus: not the threads, not the channel.
  assert.deepEqual(bus.posts, []);
});

test("--dry-run reports the idle threads and writes nothing, even while the sweep is off", async (t) => {
  const row = idleThread();
  const rows = new Map([[row.id, row]]);
  const bus = await startBus(rows);
  t.after(() => bus.server.close());
  const env = scratch(t, { url: bus.url });
  const { out, io } = cli(env);
  assert.equal(await runCli(["thread", "archive-idle", "--dry-run"], io), 0);
  assert.match(out.join(""), /archive-idle \(dry run\): 1 thread\(s\) in demo idle for 7\+ day\(s\)/);
  assert.match(out.join(""), /stale work \(th_a{16}\)/);
  assert.equal(rows.get(row.id).status, "active");
  // No record was written, so the undo that follows has nothing to restore.
  const undo = cli(env);
  assert.equal(await runCli(["thread", "archive-idle", "--undo"], undo.io), 0);
  assert.match(undo.out.join(""), /no sweep recorded for demo/);
  assert.equal(rows.get(row.id).status, "active");
});

test("a real run archives, posts one summary, refuses a same-day second run, and --undo restores", async (t) => {
  const row = idleThread();
  const rows = new Map([[row.id, row]]);
  const bus = await startBus(rows);
  t.after(() => bus.server.close());
  const env = scratch(t, { url: bus.url, defaults: { archiveIdleSweep: true } });
  const first = cli(env);
  assert.equal(await runCli(["thread", "archive-idle"], first.io), 0);
  assert.match(first.out.join(""), /archived 1 thread\(s\) in demo; undo with temmo thread archive-idle --undo/);
  assert.equal(rows.get(row.id).status, "archived");
  // One summary line to the project channel, naming the count and the undo.
  const posts = bus.posts.filter((p) => p.method === "POST");
  assert.equal(posts.length, 1);
  assert.match(posts[0].body, /archive-idle: archived 1 thread idle for 7\+ days/);
  // The sweep ran today: a second plain run reports the day's gate instead of sweeping again.
  const second = cli(env);
  assert.equal(await runCli(["thread", "archive-idle"], second.io), 0);
  assert.match(second.out.join(""), /demo was swept today/);
  // Undo restores exactly that sweep's thread, naming the sweep's time.
  const undo = cli(env);
  assert.equal(await runCli(["thread", "archive-idle", "--undo"], undo.io), 0);
  assert.match(undo.out.join(""), /restored 1 thread\(s\) in demo from the sweep of \d{4}-\d{2}-\d{2}T/);
  assert.match(undo.out.join(""), /restored stale work \(th_a{16}\)/);
  assert.equal(rows.get(row.id).status, "active");
  // Undo kept the time and emptied the list: a second undo says there is nothing to undo.
  const again = cli(env);
  assert.equal(await runCli(["thread", "archive-idle", "--undo"], again.io), 0);
  assert.match(again.out.join(""), /nothing to undo for demo/);
});

test("archiveIdleDays 0 turns the run off", async (t) => {
  const bus = await startBus(new Map());
  t.after(() => bus.server.close());
  const env = scratch(t, { url: bus.url, defaults: { archiveIdleSweep: true, archiveIdleDays: 0 } });
  const { out, io } = cli(env);
  assert.equal(await runCli(["thread", "archive-idle"], io), 0);
  assert.match(out.join(""), /archiveIdleDays is 0; the sweep is off/);
  assert.deepEqual(bus.posts, []);
});

test("a bad flag pair or an unknown flag is a usage error", async (t) => {
  const bus = await startBus(new Map());
  t.after(() => bus.server.close());
  const both = cli(scratch(t, { url: bus.url }));
  assert.equal(await runCli(["thread", "archive-idle", "--dry-run", "--undo"], both.io), 1);
  assert.match(both.err.join(""), /takes --dry-run or --undo, not both/);
  const unknown = cli(scratch(t, { url: bus.url }));
  assert.equal(await runCli(["thread", "archive-idle", "--nope"], unknown.io), 1);
  assert.match(unknown.err.join(""), /usage: thread archive-idle \[--dry-run \| --undo\]/);
});
