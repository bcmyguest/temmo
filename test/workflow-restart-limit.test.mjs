// A parked session or pattern workflow counts one recovery per runner restart, so DBOS's default limit of 100 killed healthy
// idle threads after a few weeks of deploys. The limit is far higher now, and a thread whose workflow did die is ended at
// boot, so a direct message reopens it instead of vanishing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { sessionLabel } from "../lib/config.ts";
import { pgUrl } from "../lib/postgres.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const CHILD = fileURLToPath(new URL("./helpers/dbos-recover-child.mjs", import.meta.url));
const DEAD = "MAX_RECOVERY_ATTEMPTS_EXCEEDED";
const pgUp = await dbosTestDb();

test("a workflow recovered at 500 earlier runner starts still runs", { skip: pgUp ? false : "no Postgres", timeout: 120_000 }, async (t) => {
  const id = `restart-limit-${Date.now()}`;
  const env = { ...process.env, AIC_DBOS_APP_VERSION: `aic-${id}` };
  const marks = path.join(tempDir(t, "temmo-restart-limit-"), "marks.txt");
  assert.equal(spawnSync(process.execPath, [CHILD, "start", id, marks], { encoding: "utf8", timeout: 30_000, env }).signal, "SIGKILL");
  const db = new pg.Client({ connectionString: pgUrl() });
  await db.connect();
  t.after(() => db.end());
  const set = await db.query("UPDATE dbos.workflow_status SET recovery_attempts = 500 WHERE workflow_uuid = $1 AND status = 'PENDING'", [id]);
  assert.equal(set.rowCount, 1);
  const again = spawnSync(process.execPath, [CHILD, "relaunch", id, marks], { encoding: "utf8", timeout: 60_000, env });
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(readFileSync(marks, "utf8").trim().split("\n"), ["s1", "s2", "end"]);
});

test("boot ends an idle thread whose workflow passed the restart limit, and a direct message reopens it", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const first = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]).runner;
  await first.boot();
  const dead = await first.start({ project: "demo", harness: "codex", prompt: "first" });
  const live = await first.start({ project: "demo", harness: "codex", prompt: "second" });
  for (const s of [dead, live]) await until(() => first.get(s.session).status === "idle", "idle");
  await first.stop();
  const db = new DatabaseSync(ctx.db);
  db.prepare("UPDATE workflows SET status = ? WHERE id = ?").run(DEAD, readOwned(ctx.cfg, sessionLabel(dead.nativeId)).workflowId);
  db.close();

  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(() => runner.stop());
  await runner.boot();
  assert.equal(readOwned(ctx.cfg, sessionLabel(dead.nativeId)).status, "ended");
  assert.equal(readOwned(ctx.cfg, sessionLabel(live.nativeId)).status, "idle", "a thread whose workflow still runs is untouched");

  const label = sessionLabel(dead.nativeId);
  fake.inject("temmo-demo--to--codex", JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body: "still there?" }));
  await runner.pump();
  await until(() => adapter.calls.some((c) => c.op === "send" && /still there\?/.test(c.text || "")), "the message reaching the reopened thread", 10_000);
});
