// The stored purpose of a thread (docs/threads.md "Purpose") on a scratch Postgres schema.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { after, test } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { projectThreads } from "../web/server/threads.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = "/repo/demo";
const skip = !await dbosTestDb() && "Postgres not reachable";
const address = n => `claude#${String(n).padStart(16, "0")}`;

async function withStore(fn) {
  const { default: pg } = await import("pg");
  const schema = `bus_tp_${randomBytes(4).toString("hex")}`;
  const filesDir = path.join(tempDir({ after }, "temmo-purpose-"), "files");
  const open = () => openPostgresBusStore({ url: pgUrl(process.env), filesDir, schema });
  const store = await open();
  const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try {
    return await fn({ store, open, query: async (sql, params) => (await pool.query(sql.replaceAll("BUS", schema), params)).rows });
  } finally {
    await store.close();
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
}
const sync = (store, sessions) => store.threads.sync({ project: "demo", root: ROOT, sessions: sessions.map(s => ({ cwd: ROOT, ...s })) });
const only = async store => (await store.threads.list({ project: "demo" }))[0];

test("a session's purpose names its thread and stays while the activity line changes", { skip }, () => withStore(async ({ store }) => {
  await sync(store, [{ address: address(1), purpose: "Check the login fix", activity: "Starting" }]);
  assert.deepEqual([(await only(store)).title, (await only(store)).purpose], ["Check the login fix", "Check the login fix"]);
  await sync(store, [{ address: address(1), activity: "Reading files" }]);
  assert.equal((await only(store)).title, "Check the login fix");
  await store.threads.update((await only(store)).id, { title: "Mine" });
  await sync(store, [{ address: address(1), purpose: "Check the login fix" }]);
  assert.equal((await only(store)).title, "Mine");
}));

test("a purpose that arrives after its thread is stored and names it", { skip }, () => withStore(async ({ store }) => {
  await sync(store, [{ address: address(1), activity: "Starting" }]);
  assert.equal((await only(store)).purpose, "");
  await sync(store, [{ address: address(1), purpose: "Check the login fix" }]);
  assert.deepEqual([(await only(store)).title, (await only(store)).purpose], ["Check the login fix", "Check the login fix"]);
}));

test("a start's thread keeps what the operator typed", { skip }, () => withStore(async ({ store }) => {
  const client = { ...store.threads, get: store.threads.get, list: (project, options) => store.threads.list({ project, ...options }), moveSession: (id, session) => store.threads.moveSession(id, { session }) };
  const stateDir = tempDir({ after }, "temmo-purpose-ui-");
  const threads = projectThreads({ project: "demo", stateDir, peers: [] }, { env: { HOME: stateDir }, client });
  await threads.claim(address(1), { prompt: "Fix the flaky bus test\nmore" });
  await sync(store, [{ address: address(1), activity: "Reading files" }]);
  assert.equal((await only(store)).title, "Fix the flaky bus test");
}));

test("the column is added to a store from before it, and an old server's rows still work", { skip }, () => withStore(async ({ store, open, query }) => {
  await query("ALTER TABLE BUS.threads DROP COLUMN purpose");
  await query("INSERT INTO BUS.threads (id, project, title, created_at, updated_at) VALUES ('th_00000000000000aa', 'demo', 'Old', 1, 1)");
  const again = await open();
  try {
    assert.equal((await only(again)).purpose, "");
    await query("INSERT INTO BUS.threads (id, project, title, created_at, updated_at) VALUES ('th_00000000000000ab', 'demo', 'From the old server', 2, 2)");
    assert.equal((await again.threads.list({ project: "demo" })).length, 2);
  } finally { await again.close(); }
  assert.ok(store);
}));
