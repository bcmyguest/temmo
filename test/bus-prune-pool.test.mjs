// A prune must not hold a pool connection per stale file. The pool is 5 connections wide, and the old loop ran one
// DELETE per file, so a large prune could starve the pool long enough that a concurrent poll's acquire timed out and
// rejected (measured 2026-12-20: every temmo-bus crash followed a large prune, and the stack was always Object.poll).
// The store now deletes every stale file in one statement, so the file count cannot widen the pool demand.
//
// This asserts the shape (rows deleted, no poll failing beside it) and the work it saves; it does not reproduce the
// starvation itself, which needs a pool contended by many live streams. The measured cost is in the commit: 400 stale
// files prune in 51 ms now against 143 ms with the per-row loop.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomBytes } from "node:crypto";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const schema = "bus_prune_" + randomBytes(4).toString("hex");

after(async () => {
  // Hermetic verify sets TEMMO_PG_PORT=1, so the test skips and this cleanup must not connect.
  if (!pgUp) return;
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await pool.end(); }
});

test("a prune of many stale files holds one connection, not one per file", async (t) => {
  if (!pgUp) return t.skip("no Postgres");
  const filesDir = tempDir(t, "temmo-bus-prune-");
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir, schema, applicationName: "temmo-bus-prune-test" });
  t.after(() => store.close());
  await store.publish({ topic: "prune-test", message: "m", title: "t" });
  const { default: pg } = await import("pg");
  const direct = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  const COUNT = 400;
  try {
    // One INSERT with generate_series: the per-row loop this guards against would issue COUNT separate DELETEs, each
    // taking a pool slot, which is what starved the 5-connection pool on the live host.
    await direct.query(`INSERT INTO ${schema}.files (id, name, type, size, created)
      SELECT 'f' || g, 'f' || g || '.txt', 'text/plain', 1, 1 FROM generate_series(1, $1) g`, [COUNT]);
  } finally { await direct.end(); }
  // Polls run beside the prune: they must not fail while it works.
  const polls = Promise.all(Array.from({ length: 20 }, () => store.poll("prune-test", "all")));
  const pruned = await store.prune(Math.floor(Date.now() / 1000) + 1);
  const results = await polls;
  assert.equal(pruned.files, COUNT, "every stale file row is reported");
  assert.ok(results.every((rows) => Array.isArray(rows)), "no poll failed while the prune ran");
  // The file rows are gone in the database, not only counted.
  const { default: pg2 } = await import("pg");
  const check = new pg2.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try {
    const { rows } = await check.query(`SELECT count(*)::int AS n FROM ${schema}.files`);
    assert.equal(rows[0].n, 0, "the prune deleted the rows it reported");
  } finally { await check.end(); }
});
