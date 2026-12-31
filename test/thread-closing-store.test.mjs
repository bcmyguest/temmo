// Closing in the store (docs/threads.md "Closing"): the reason, what brings a thread back, and recorded pull requests.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { after, test } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { cameBack } from "../lib/thread-closing.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = "/repo/demo";
const TREE = `${ROOT}/.claude/worktrees/login`;
const skip = !await dbosTestDb() && "Postgres not reachable";
const address = n => `claude#${String(n).padStart(16, "0")}`;

async function withStore(fn) {
  const { default: pg } = await import("pg");
  const schema = `bus_tc_${randomBytes(4).toString("hex")}`;
  const filesDir = path.join(tempDir({ after }, "temmo-closing-"), "files");
  const open = () => openPostgresBusStore({ url: pgUrl(process.env), filesDir, schema });
  const store = await open();
  const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try {
    return await fn({ store, threads: store.threads, open, query: async sql => (await pool.query(sql.replaceAll("BUS", schema))).rows });
  } finally {
    await store.close();
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
}
const sync = (threads, project, sessions) => threads.sync({ project, root: ROOT, sessions: sessions.map(s => ({ cwd: s.worktree || ROOT, ...s })) });
const state = async (threads, id) => { const { status, closedReason } = await threads.get(id); return [status, closedReason]; };
const close = (threads, id, closedReason = "merged") => threads.update(id, { status: "archived", closedReason });

test("a close keeps its reason, a reopen remembers it, and the operator's archive has none", { skip }, () => withStore(async ({ threads }) => {
  const { id } = await threads.create({ project: "demo", title: "Login" });
  assert.deepEqual(await state(threads, id), ["active", null]);
  await close(threads, id, "quiet");
  assert.deepEqual(await state(threads, id), ["archived", "quiet"]);
  await threads.update(id, { status: "active" });
  assert.deepEqual(await state(threads, id), ["active", "reopened"]);
  await threads.update(id, { status: "archived" });
  assert.deepEqual(await state(threads, id), ["archived", null]);
  await threads.update(id, { status: "active" });
  assert.deepEqual(await state(threads, id), ["active", null]);
}));

test("a new session in the same worktree or run brings a closed thread back, and leaves the operator's archive alone", { skip }, () => withStore(async ({ threads }) => {
  await sync(threads, "demo", [{ address: address(1), worktree: TREE }, { address: address(2), patternRun: "run-1" }]);
  const [tree, run] = await Promise.all([1, 2].map(async n => (await threads.list({ project: "demo" })).find(t => t.sessions.includes(address(n))).id));
  await close(threads, tree);
  await close(threads, run, "quiet");
  await sync(threads, "demo", [{ address: address(3), worktree: TREE }, { address: address(4), patternRun: "run-1" }]);
  assert.deepEqual((await threads.get(tree)).sessions, [address(1), address(3)]);
  assert.deepEqual((await threads.get(run)).sessions, [address(2), address(4)]);
  assert.deepEqual(await state(threads, tree), ["active", "reopened"]);
  assert.deepEqual(await state(threads, run), ["active", "reopened"]);
  await threads.update(tree, { status: "archived" });
  await sync(threads, "demo", [{ address: address(5), worktree: TREE }]);
  assert.deepEqual((await threads.get(tree)).status, "archived");
  assert.equal((await threads.list({ project: "demo" })).filter(t => t.sessions.includes(address(5))).length, 1);
}));

test("a helper that starts in another project brings back the closed thread it works for", { skip }, () => withStore(async ({ threads }) => {
  await sync(threads, "demo", [{ address: address(1) }]);
  const [{ id }] = await threads.list({ project: "demo" });
  await close(threads, id);
  await sync(threads, "other", [{ address: address(2), parent: address(1) }]);
  assert.deepEqual(await state(threads, id), ["active", "reopened"]);
}));

test("a post in a closed thread brings it back; a post elsewhere does not", { skip }, () => withStore(async ({ store, threads }) => {
  const [a, b] = [await threads.create({ project: "demo", title: "A" }), await threads.create({ project: "demo", title: "B" })];
  await close(threads, a.id);
  await close(threads, b.id);
  await store.publish({ topic: "demo-thread", message: "Try again", threadId: a.id });
  assert.deepEqual(await state(threads, a.id), ["active", "reopened"]);
  assert.deepEqual(await state(threads, b.id), ["archived", "merged"]);
}));

test("a found pull request has one row, follows its state, and does not count as work", { skip }, () => withStore(async ({ threads }) => {
  const made = await threads.create({ project: "demo", title: "Login" });
  const pr = { number: 7, url: "https://example.invalid/pull/7", head: "fix/login", base: "main", found: true };
  await threads.attachPr(made.id, { ...pr, state: "open" });
  await threads.attachPr(made.id, { ...pr, state: "merged" });
  const after_ = await threads.get(made.id);
  assert.deepEqual(after_.prs.map(p => [p.number, p.state, p.position]), [[7, "merged", 0]]);
  assert.equal(after_.updatedAt, made.updatedAt);
}));

test("a new pull request lets a reopened thread close again", { skip }, () => withStore(async ({ threads }) => {
  const { id } = await threads.create({ project: "demo", title: "Login" });
  const pr = { url: "https://example.invalid/pull/7", head: "fix/login", base: "main", found: true, state: "merged" };
  await threads.attachPr(id, { ...pr, number: 7 });
  await close(threads, id);
  await threads.update(id, { status: "active" });
  await threads.attachPr(id, { ...pr, number: 7 });
  assert.deepEqual(await state(threads, id), ["active", "reopened"]);
  await threads.attachPr(id, { ...pr, number: 8, state: "open" });
  assert.deepEqual(await state(threads, id), ["active", null]);
}));

test("the column is added to a store from before it, and rows an old server writes still work", { skip }, () => withStore(async ({ threads, open, query }) => {
  await query("ALTER TABLE BUS.threads DROP COLUMN closed_reason");
  await query("INSERT INTO BUS.threads (id, project, status, created_at, updated_at) VALUES ('th_00000000000000aa', 'demo', 'archived', 1, 1)");
  const again = await open();
  try {
    assert.deepEqual(await state(again.threads, "th_00000000000000aa"), ["archived", null]);
    assert.deepEqual(await state(threads, "th_00000000000000aa"), ["archived", null]);
  } finally { await again.close(); }
}));

test("only work after the close counts as coming back", () => {
  const thread = { id: "t", status: "archived", closedReason: "merged", updatedAt: 100, sessions: ["a", "b"] };
  const back = sessions => cameBack([thread], sessions).length;
  assert.equal(back([{ id: "a", event: "UserPromptSubmit", seenAt: 101 }]), 1);
  assert.equal(back([{ id: "a", event: "UserPromptSubmit", seenAt: 100 }]), 0);
  for (const event of ["ended", "SessionEnd", "owned", "Notification"]) assert.equal(back([{ id: "b", event, seenAt: 200 }]), 0, event);
  assert.equal(back([{ id: "c", event: "UserPromptSubmit", seenAt: 200 }]), 0);
  assert.equal(cameBack([{ ...thread, closedReason: null }], [{ id: "a", event: "Stop", seenAt: 200 }]).length, 0);
});
