// A thread's posts must come from an index. Without one, each read scanned all 231,000 events, enough reads together
// held all ten pool connections, and a send then failed with "bus request timed out" (measured 2026-12-24).
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomBytes } from "node:crypto";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const schema = "bus_thread_index_" + randomBytes(4).toString("hex");

async function withPool(run) {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
  try { return await run(pool); } finally { await pool.end(); }
}

after(async () => {
  if (pgUp) await withPool((pool) => pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`));
});

for (const [name, clause] of [["the newest posts", "ORDER BY id DESC"], ["the posts after a cursor", "AND id > 5 ORDER BY id"]]) {
  test(`${name} of a thread are read through the thread index`, async (t) => {
    if (!pgUp) return t.skip("no Postgres");
    const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: tempDir(t, "temmo-bus-thread-"), schema, applicationName: "temmo-bus-thread-test" });
    t.after(() => store.close());
    const plan = await withPool(async (pool) => {
      await pool.query(`INSERT INTO ${schema}.events (topic, time, message, thread_id)
        SELECT 'other', 1, repeat('m', 300), CASE WHEN g % 5000 = 0 THEN 'th_a' END FROM generate_series(1, 20000) g`);
      await pool.query(`ANALYZE ${schema}.events`);
      const { rows } = await pool.query(`EXPLAIN SELECT id, message FROM ${schema}.events WHERE thread_id = 'th_a' ${clause} LIMIT 100`);
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    assert.match(plan, /events_thread_id/);
    assert.doesNotMatch(plan, /Seq Scan/);
  });
}
