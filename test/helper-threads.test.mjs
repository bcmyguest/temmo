// A helper stays with its work across projects (docs/threads.md "Helpers"): the store links its thread to the parent's thread.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test, after } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HOME = "/repo/main-app";
const OTHER = "/repo/library";
const TREE = `${OTHER}/.claude/worktrees/review-1`;
const skip = !(await dbosTestDb()) && "Postgres not reachable";
const address = (peer, n) => `${peer}#${String(n).padStart(16, "0")}`;
const lead = address("claude", 1);

async function withStore(fn) {
  const { default: pg } = await import("pg");
  const schema = `bus_hp_${randomBytes(4).toString("hex")}`;
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: path.join(tempDir({ after }, "temmo-helpers-"), "files"), schema });
  const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try {
    return await fn(store.threads);
  } finally {
    await store.close();
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
}

const threadOf = async (threads, project, session) => (await threads.list({ project, archived: true })).find(thread => thread.sessions.includes(session));
const syncHome = (threads) => threads.sync({ project: "main-app", root: HOME, sessions: [{ address: lead, cwd: HOME }] });
const syncOther = (threads, ...sessions) => threads.sync({ project: "library", root: OTHER, sessions });

test("a session whose parent works in another project gets a child thread there, linked to the parent's thread", { skip }, () => withStore(async (threads) => {
  await syncHome(threads);
  const helper = address("codex", 2);
  await syncOther(threads, { address: helper, cwd: TREE, worktree: TREE, branch: "feat/x", parent: lead });
  const home = await threadOf(threads, "main-app", lead);
  const thread = await threadOf(threads, "library", helper);
  assert.equal(thread.parentThreadId, home.id);
  assert.deepEqual([thread.project, thread.worktree, thread.branch], ["library", TREE, "feat/x"], "it keeps its own project and folder");
  assert.deepEqual(home.sessions, [lead], "the parent's thread holds no session of another project");
}));

test("helpers in one worktree share its thread, and a helper of a helper stays in the helper's thread or under it", { skip }, () => withStore(async (threads) => {
  await syncHome(threads);
  const [first, second, below] = [2, 3, 4].map(n => address("codex", n));
  await syncOther(threads, { address: first, cwd: TREE, worktree: TREE, parent: lead });
  await syncOther(threads, { address: second, cwd: TREE, worktree: TREE, parent: lead }, { address: below, cwd: OTHER, parent: first });
  const thread = await threadOf(threads, "library", first);
  assert.deepEqual(thread.sessions, [first, second]);
  assert.equal((await threadOf(threads, "library", below)).parentThreadId, thread.id);
}));

test("two helpers in the project's main folder are two pieces of work under one parent", { skip }, () => withStore(async (threads) => {
  await syncHome(threads);
  const [a, b] = [2, 3].map(n => address("cursor", n));
  await syncOther(threads, { address: a, cwd: OTHER, parent: lead }, { address: b, cwd: OTHER, parent: lead });
  const [one, two] = [await threadOf(threads, "library", a), await threadOf(threads, "library", b)];
  assert.notEqual(one.id, two.id);
  assert.equal(one.parentThreadId, two.parentThreadId);
}));

test("a team started from another project shares its run's thread, linked to the starter's", { skip }, () => withStore(async (threads) => {
  await syncHome(threads);
  const members = [2, 3].map(n => ({ address: address("claude", n), cwd: OTHER, patternRun: "run1", parent: lead }));
  await syncOther(threads, ...members);
  const thread = await threadOf(threads, "library", members[0].address);
  assert.deepEqual(thread.sessions, members.map(member => member.address));
  assert.equal(thread.patternRun, "run1");
  assert.equal(thread.parentThreadId, (await threadOf(threads, "main-app", lead)).id);
}));

test("a parent without a thread, a session without a parent, and a thread the operator started stay top-level", { skip }, () => withStore(async (threads) => {
  const [orphan, own, claimed] = [2, 3, 4].map(n => address("codex", n));
  const started = await threads.create({ project: "library", title: "Typed by the operator" });
  await threads.moveSession(started.id, { session: claimed });
  await syncHome(threads);
  await syncOther(threads, { address: orphan, cwd: OTHER, parent: address("claude", 99) }, { address: own, cwd: OTHER }, { address: claimed, cwd: OTHER, parent: lead });
  for (const session of [orphan, own, claimed]) assert.equal((await threadOf(threads, "library", session)).parentThreadId, null);
}));

test("a parent in several projects counts where it last joined, and its thread here wins", { skip }, () => withStore(async (threads) => {
  await syncHome(threads);
  await threads.sync({ project: "third", root: "/repo/third", sessions: [{ address: lead, cwd: "/repo/third" }] });
  const helper = address("codex", 2);
  await syncOther(threads, { address: helper, cwd: OTHER, parent: lead });
  assert.equal((await threadOf(threads, "library", helper)).parentThreadId, (await threadOf(threads, "third", lead)).id);
  const inside = address("codex", 3);
  await threads.sync({ project: "main-app", root: HOME, sessions: [{ address: inside, cwd: HOME, parent: lead }] });
  assert.deepEqual((await threadOf(threads, "main-app", lead)).sessions, [lead, inside], "one project: the same rule as before");
}));
