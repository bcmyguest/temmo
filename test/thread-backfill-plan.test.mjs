// The closing backfill over a real store and checkout (docs/threads.md "Backfill"): its plan, one run, and the way back.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS } from "../lib/archive-idle.ts";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { activityTopic, broadcastTopic } from "../lib/config.ts";
import { pgUrl } from "../lib/postgres.ts";
import { setWatch, watchFile } from "../web/server/thread-watch.ts";
import { closeBacklog, closingBacklog, closingCounts, reopenRun } from "../tools/backfill-closing.mjs";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const skip = !(await dbosTestDb()) && "Postgres not reachable";
const NAMES = ["merged", "unread", "asked", "watched", "quiet", "fresh"];
const label = name => String(NAMES.indexOf(name) + 1).padStart(16, "0");

test("the plan reads branches from the worktrees, holds what waits for the operator, and one run is undone whole", { skip }, async (t) => {
  const { default: pg } = await import("pg");
  const schema = `bus_bc_${randomBytes(4).toString("hex")}`, project = "closing-plan";
  const dir = realpathSync(tempDir(t, "temmo-plan-")), root = join(dir, "repo"), state = join(dir, "state"), file = join(state, "thread-backfill.json");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  execFileSync("git", ["init", "-q", root]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  for (const name of NAMES) git("worktree", "add", "-q", "-b", `fix/${name}`, join(root, ".claude", "worktrees", name));

  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: join(dir, "files"), schema });
  const db = new pg.Client({ connectionString: pgUrl(process.env) });
  await db.connect();
  t.after(async () => { await store.close(); await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await db.end(); });
  await store.threads.sync({ project, root, sessions: NAMES.map(name => ({ address: `claude#${label(name)}`, cwd: join(root, ".claude", "worktrees", name), worktree: join(root, ".claude", "worktrees", name) })) });
  const rows = await store.threads.list({ project });
  const idOf = Object.fromEntries(NAMES.map(name => [name, rows.find(row => row.worktree.endsWith(`/${name}`)).id]));
  const event = (topic, name, fields) => db.query(`INSERT INTO ${schema}.events (topic, time, message) VALUES ($1, $2, $3)`,
    [topic, Math.floor(Date.now() / 1000) - 1800, JSON.stringify({ v: 1, from: "claude", session: label(name), ...fields })]);
  // A person opened every thread but one after its last run.
  await db.query(`UPDATE ${schema}.threads SET created_at = created_at - $1, updated_at = updated_at - $1`, [DAY_MS]);
  await db.query(`UPDATE ${schema}.threads SET updated_at = updated_at - $1 WHERE id = $2`, [8 * DAY_MS, idOf.quiet]);
  await event(activityTopic(project), "unread", { kind: "activity", type: "stop", harness: "claude" });
  await event(broadcastTopic(project), "asked", { kind: "approval", id: "abcdefabcdef", tool: "Bash", summary: "ls", harness: "claude", expiresAt: Date.now() + DAY_MS });

  const env = { HOME: dir, TEMMO_STATE_DIR: state, XDG_CONFIG_HOME: join(dir, "config") };
  setWatch(watchFile(state), project, idOf.watched, true, Date.now());
  const pr = (name, number, more) => ({ number, url: `https://example.invalid/pull/${number}`, state: "MERGED", headRefName: `fix/${name}`, baseRefName: "main", mergedAt: new Date().toISOString(), ...more });
  const prs = async () => [pr("merged", 1), pr("unread", 2), pr("asked", 3), pr("watched", 4), pr("fresh", 5, { state: "OPEN", mergedAt: null })];
  const list = (name, options) => store.threads.list({ project: name, ...options });
  const plan = () => closingBacklog([{ project, root, stateDir: state, peers: [] }], { db, env, schema, prs, clientOf: () => ({ list }) });
  const before = JSON.stringify(await list(project));

  const found = await plan();
  assert.deepEqual(closingCounts(found).total, { merged: 1, quiet: 1, held: { pinned: 0, watched: 1, waiting: 1, unread: 1 } });
  assert.deepEqual(found.close.map(item => [item.id, item.reason]), [[idOf.merged, "merged"], [idOf.quiet, "quiet"]]);
  assert.equal(JSON.stringify(await list(project)), before);
  assert.equal(existsSync(file), false);

  const clientOf = () => store.threads;
  assert.deepEqual(await closeBacklog(found.close, { file, clientOf }), { closed: 2, "changed meanwhile": 0 });
  assert.deepEqual((await list(project)).map(row => row.id).sort(), ["unread", "asked", "watched", "fresh"].map(name => idOf[name]).sort());
  assert.deepEqual(closingCounts(await plan()).total.merged, 0);
  assert.deepEqual(await reopenRun({ file, clientOf }), { reopened: 2, "changed since": 0 });
  assert.equal((await list(project)).length, NAMES.length);
});
