// The one-time backfill of helper threads (docs/threads.md "Backfill"): what moves, what stays, and the way back.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { backfill, backfillPlan, parentRecords, undo } from "../tools/backfill-thread-parents.mjs";
import { sessionLabel } from "../lib/config.ts";
import { writeJson } from "../lib/store.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const skip = !(await dbosTestDb()) && "Postgres not reachable";
const address = (peer, n) => `${peer}#${String(n).padStart(16, "0")}`;
const LEAD = address("claude", 1), HELPER = address("codex", 2), OWN = address("claude", 3);

const thread = (id, project, more = {}) => ({ id, project, parent: null, pinned: false, titleSource: "auto", ...more });
const row = (project, session, thread, joinedAt = 1) => ({ project, session, thread, joinedAt });
const records = entries => new Map(Object.entries(entries).map(([project, sessions]) => [project, new Map(sessions)]));

test("a thread whose sessions were all started by an agent goes under the first one's parent thread", () => {
  const plan = more => backfillPlan({ threads: [thread("home", "app"), thread("review", "lib", more)], members: [row("app", LEAD, "home"), row("lib", HELPER, "review")],
    records: records({ app: [[LEAD, null]], lib: [[HELPER, LEAD]] }) });
  assert.deepEqual(plan().set, [{ id: "review", from: null, to: "home" }]);
  assert.deepEqual(plan().kept, { "a session without a parent": 1 });
  assert.deepEqual(plan({ pinned: true }).set, []);
  assert.deepEqual(plan({ titleSource: "operator" }).set, []);
  assert.deepEqual(plan({ parent: "other" }).set, []);
});

test("a thread the operator works in, or whose record is gone, stays", () => {
  const plan = lib => backfillPlan({ threads: [thread("home", "app"), thread("review", "lib")], members: [row("app", LEAD, "home"), row("lib", HELPER, "review"), row("lib", OWN, "review", 2)],
    records: records({ app: [[LEAD, null]], lib }) });
  assert.equal(plan([[HELPER, LEAD], [OWN, null]]).kept["a session without a parent"], 2);
  assert.equal(plan([[HELPER, LEAD]]).kept["a session whose record is gone"], 1);
  assert.equal(plan([[HELPER, LEAD], [OWN, HELPER]]).set.length, 1);
});

test("the parent's thread in the same project wins, else its newest, and two threads never point at each other", () => {
  const threads = [thread("old", "app"), thread("new", "web"), thread("here", "lib"), thread("review", "lib")];
  const known = records({ app: [[LEAD, null]], web: [[LEAD, null]], lib: [[LEAD, null], [HELPER, LEAD]] });
  const members = [row("app", LEAD, "old", 1), row("web", LEAD, "new", 2), row("lib", HELPER, "review")];
  assert.equal(backfillPlan({ threads, members, records: known }).set[0].to, "new");
  assert.equal(backfillPlan({ threads, members: [...members, row("lib", LEAD, "here")], records: known }).set[0].to, "here");
  const loop = backfillPlan({ threads: [thread("a", "app"), thread("b", "lib")], members: [row("app", LEAD, "a"), row("lib", HELPER, "b")], records: records({ app: [[LEAD, HELPER]], lib: [[HELPER, LEAD]] }) });
  assert.equal(loop.set.length, 1);
  assert.equal(loop.kept["the parent is this thread or below it"], 1);
});

test("the parents come from the session records on disk", (t) => {
  const dir = tempDir(t, "temmo-backfill-records-");
  const [parent, child] = ["s-1", "s-2"].map(id => ({ id: `claude#${sessionLabel(id)}`, sessionId: id }));
  writeJson(join(dir, "demo", "registry", `${parent.id}.json`), { ...parent, cwd: "/repo/demo" });
  writeJson(join(dir, "demo", "registry", `${child.id}.json`), { ...child, cwd: "/repo/demo", parent: parent.id });
  const found = parentRecords([{ project: "demo", stateDir: dir, peers: [], root: "/repo/demo" }]).get("demo");
  assert.deepEqual([found.get(parent.id), found.get(child.id)], [null, parent.id]);
});

test("without a registered project the command stops instead of calling every record gone", (t) => {
  const home = tempDir(t, "temmo-backfill-home-");
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("../tools/backfill-thread-parents.mjs", import.meta.url))], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no project is registered/);
});

test("a dry run writes nothing, a second apply moves nothing, and undo restores each parent", { skip }, async (t) => {
  const { default: pg } = await import("pg");
  const schema = `bus_bf_${randomBytes(4).toString("hex")}`;
  const dir = tempDir(t, "temmo-backfill-");
  const file = join(dir, "backfill.json");
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: join(dir, "files"), schema });
  const db = new pg.Client({ connectionString: pgUrl(process.env) });
  await db.connect();
  t.after(async () => {
    await store.close();
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  });
  const home = await store.threads.create({ project: "app", title: "Fix the login", leadSession: LEAD });
  await store.threads.sync({ project: "lib", root: "/repo/lib", sessions: [{ address: HELPER, cwd: "/repo/lib" }] });
  const review = (await store.threads.list({ project: "lib" }))[0];
  await store.threads.moveSession(home.id, { session: LEAD });
  const known = records({ app: [[LEAD, null]], lib: [[HELPER, LEAD]] });
  const parent = async () => (await store.threads.get(review.id)).parentThreadId;

  assert.deepEqual((await backfill(db, { schema, file, records: known }))["would move"], { threads: 1, "across projects": 1, "same project": 0 });
  assert.deepEqual([await parent(), existsSync(file)], [null, false]);

  assert.equal((await backfill(db, { schema, file, records: known, apply: true })).moved.threads, 1);
  assert.equal(await parent(), home.id);
  assert.equal((await store.threads.get(review.id)).updatedAt, review.updatedAt, "a move is not work");
  assert.equal((await backfill(db, { schema, file, records: known, apply: true })).moved.threads, 0);

  assert.deepEqual(await undo(db, { schema, file }), { restored: 1, "changed since": 0 });
  assert.equal(await parent(), null);
  assert.deepEqual(await undo(db, { schema, file }), { restored: 0, "changed since": 0 });

  await backfill(db, { schema, file, records: known, apply: true });
  await db.query(`UPDATE ${schema}.threads SET parent_thread_id = NULL WHERE id = $1`, [review.id]);
  assert.deepEqual(await undo(db, { schema, file }), { restored: 0, "changed since": 1 });
});
