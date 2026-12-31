// A kept attempt gives its thread a worktree and a branch, so the thread has a diff and a pull request as any other.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { attemptViews, readComparison, writeComparison } from "../lib/comparison.ts";
import { pgUrl } from "../lib/postgres.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { followKept, keepAttempt, uncommittedOf } from "../web/server/compare-keep.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const address = (n) => "claude#" + String(n).repeat(16);

// Two finished attempts in worktrees on their own branches, and a thread store in memory.
function world(t, thread, { down = () => false } = {}) {
  const dir = tempDir(t, "temmo-keep-branch-");
  const root = join(dir, "repo");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "commit", "-q", "--allow-empty", "-m", "start");
  const cfg = { stateDir: join(dir, "state"), project: "p" };
  const own = (n, fields) => writeOwned(cfg, { v: 1, address: address(n), peer: "claude", harness: "claude", label: String(n).repeat(16), session: String(n).repeat(16), project: "p", cwd: join(dir, "wt-" + n), attempt: { of: thread, n }, place: "openshell", status: "idle", approvals: [], lastReport: { outcome: "success", text: "" }, ...fields });
  const attempts = [1, 2].map((n) => {
    git(root, "worktree", "add", "-q", "-b", `compare/x-${n}`, join(dir, "wt-" + n), "main");
    own(n);
    return { n, harness: "claude", name: "Claude " + n, branch: `compare/x-${n}`, state: "started" };
  });
  writeComparison(cfg, { v: 1, thread, project: "p", prompt: "x", base: git(root, "rev-parse", "HEAD"), from: "main", createdAt: 1, attempts });
  // The sync gave the thread the first attempt's folder and no branch.
  const row = { id: thread, worktree: join(dir, "wt-1"), branch: "", leadSession: address(1) };
  let listed = [{ ...row }];
  const updates = [];
  const threads = {
    list: () => listed,
    refresh: async () => { listed = [{ ...row }]; },
    client: { update: async (_id, fields) => { if (down()) throw new Error("no bus"); updates.push(fields); Object.assign(row, fields); } },
  };
  const project = { cfg, threads };
  const runner = () => ({ close: async (session) => { own(Number(session.at(-1)), { status: "ended" }); return { status: 200, body: {} }; } });
  const stored = () => readComparison(cfg, thread);
  const keep = (n) => keepAttempt(project, { ...stored(), attempts: attemptViews(cfg, stored(), false, 5), stopped: true }, n, { env: process.env, now: () => 5, runner });
  return { dir, project, own, stored, keep, updates, listed: () => listed[0] };
}

test("the thread takes over the kept attempt's worktree and branch, and the list shows it at once", async (t) => {
  const { dir, keep, listed } = world(t, "th_00000000000000a1");
  await keep(2);
  assert.deepEqual(listed(), { id: "th_00000000000000a1", worktree: join(dir, "wt-2"), branch: "compare/x-2", leadSession: address(2) });
});

test("a choice whose thread got no branch is repaired when the comparison is read, once", async (t) => {
  let down = true;
  const { project, stored, keep, updates, listed } = world(t, "th_00000000000000a2", { down: () => down });
  await followKept(project, stored());
  await keep(2);
  assert.equal(stored().kept.n, 2, "the choice stands without the store");
  await followKept(project, stored());
  assert.equal(listed().branch, "");
  down = false;
  await followKept(project, stored());
  await followKept(project, stored());
  assert.deepEqual([listed().branch, updates.length], ["compare/x-2", 1]);
});

test("files no commit holds are counted: from the save of a sandbox, from git without one", async (t) => {
  const { dir, project, own, stored, keep } = world(t, "th_00000000000000a3");
  assert.equal(await uncommittedOf(project, stored(), process.env), 0, "nothing is kept yet");
  await keep(2);
  assert.equal(await uncommittedOf(project, stored(), process.env), 0);
  own(2, { saved: { files: 3, names: ["a"] } });
  assert.equal(await uncommittedOf(project, stored(), process.env), 3);
  own(2, { place: "host" });
  writeFileSync(join(dir, "wt-2", "loose.txt"), "x");
  assert.equal(await uncommittedOf(project, stored(), process.env), 1);
});

test("the store sets a thread's worktree and branch, and checks both", { skip: !pgUp && "Postgres not reachable" }, async (t) => {
  const schema = `bus_kb_${randomBytes(4).toString("hex")}`;
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: join(tempDir(t, "temmo-keep-store-"), "files"), schema });
  const { default: pg } = await import("pg");
  t.after(async () => {
    await store.close();
    const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).finally(() => pool.end());
  });
  const { id } = await store.threads.create({ project: "demo", title: "Comparison", worktree: "/repo/wt-1" });
  const changed = await store.threads.update(id, { worktree: "/repo/wt-2", branch: "compare/x-2", pinned: true });
  assert.deepEqual([changed.worktree, changed.branch, changed.pinned, changed.title], ["/repo/wt-2", "compare/x-2", true, "Comparison"]);
  await assert.rejects(store.threads.update(id, { branch: "two words" }), { status: 400 });
  await assert.rejects(store.threads.update(id, { worktree: "relative" }), { status: 400 });
  assert.equal((await store.threads.update(id, { title: "Other" })).branch, "compare/x-2", "a rename leaves the branch");
});
