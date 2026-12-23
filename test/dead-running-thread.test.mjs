// A thread whose workflow passed the restart limit in the middle of a run: no event will ever settle that run, so boot ends the
// record, and a spawned child's parent hears that the run was interrupted.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { inboxTopic, sessionLabel } from "../lib/config.ts";
import { RECOVERY_LIMIT_STATUS } from "../lib/workflows.ts";
import { readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

// Boots a runner over one thread left mid-run by a dead workflow, with `extra` fields on its record.
async function bootDead(t, status, extra = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const first = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]).runner;
  await first.boot();
  const { session, nativeId } = await first.start({ project: "demo", harness: "codex", prompt: "hang" });
  await until(() => first.get(session).status === "running" && first.get(session).run, "a run in flight");
  const label = sessionLabel(nativeId);
  const record = readOwned(ctx.cfg, label);
  await first.stop();
  writeOwned({ ...ctx.cfg, peer: "codex", session: label }, { ...record, ...extra });
  const db = new DatabaseSync(ctx.db);
  db.prepare("UPDATE workflows SET status = ? WHERE id = ?").run(status, record.workflowId);
  db.close();
  const { runner } = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]);
  t.after(() => runner.stop());
  await runner.boot();
  const reports = () => fake.state.publishes.filter((m) => m.topic === inboxTopic("demo", "claude") && /finished \(interrupted\)/.test(m.message));
  return { record: () => readOwned(ctx.cfg, label), session, reports };
}

test("boot ends a thread left running by a dead workflow and tells the parent that spawned it", async (t) => {
  const { record, session, reports } = await bootDead(t, RECOVERY_LIMIT_STATUS, { parent: "claude#0123456789abcdef", spawn: { depth: 1 } });
  assert.equal(record().status, "ended");
  assert.equal(record().run, null);
  assert.equal(reports().length, 1);
  assert.match(reports()[0].message, new RegExp(session));
  assert.match(reports()[0].message, /too many runner restarts/);
});

test("a dead thread nobody spawned ends without a report", async (t) => {
  const { record, reports } = await bootDead(t, RECOVERY_LIMIT_STATUS);
  assert.equal(record().status, "ended");
  assert.equal(reports().length, 0);
});
