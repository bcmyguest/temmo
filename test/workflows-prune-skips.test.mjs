// prune deleted every skipped tick in the shared database, so one engine's cleanup erased another's run list.
import assert from "node:assert/strict";
import test from "node:test";
import { pgUrl } from "../lib/postgres.ts";
import { openWorkflows } from "../lib/workflows.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";

const pgUp = await dbosTestDb();

test("prune drops this engine's skipped ticks and keeps another workflow's", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 60_000 }, async () => {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: pgUrl() });
  const own = `own-${process.pid}-${Date.now()}`, other = `other-${process.pid}-${Date.now()}`;
  const wf = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion: own, closeWaitMs: 100 });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  wf.scheduled(own, { everyMs: 60_000 }, async () => { await gate; });
  try {
    const first = await wf.runScheduled(own);
    assert.equal((await wf.runScheduled(own)).status, "skipped");
    await pool.query("INSERT INTO ai_collab.skipped(id, name, input, reason, created_at, app_version) VALUES ($1, $1, '{}', 'test', 1, 'other')", [other]);
    await wf.prune([own], Date.now() + 1_000);
    const { rows } = await pool.query("SELECT name FROM ai_collab.skipped WHERE name = ANY($1)", [[`scheduled:${own}`, other]]);
    assert.deepEqual(rows.map((row) => row.name), [other]);
    release();
    await wf.result(first.id);
  } finally {
    release();
    await pool.query("DELETE FROM ai_collab.skipped WHERE name = $1", [other]);
    await pool.end();
    await wf.close();
  }
});
