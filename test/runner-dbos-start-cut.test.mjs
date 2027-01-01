// The DBOS engine, which the live runner uses: a pattern start cut by a kill runs again once under the same run id.
// Scratch state folder; the database is the tests' own (helpers/dbos-env.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { setFactoryOn } from "../lib/factory-switch.ts";
import { listRuns, runStatus } from "../lib/pattern-runs.ts";
import { ensurePgPassword, pgUrl } from "../lib/postgres.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { openWorkflows } from "../lib/workflows.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const CHILD = fileURLToPath(new URL("./helpers/dbos-start-cut-child.mjs", import.meta.url));
const pgUp = await dbosTestDb();

test("dbos: a start cut by a kill is started again once, with one session", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 120_000 }, async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  assert.ok(ctx.home.startsWith(tmpdir()) && ctx.cfg.stateDir.startsWith(ctx.home + "/"), "the state folder is scratch");
  gitRepo(ctx.root);
  setFactoryOn(ctx.cfg, true);
  await saveTeamText(ctx.cfg, "factory", 'digraph factory { pm [agent=claude, prompt="Plan"]; pm -> done [on="shipped"]; }', ctx.env, {});
  const applicationVersion = `temmo-start-cut-${Date.now()}`;
  let runner = null;
  try {
    const child = spawn(process.execPath, [CHILD, ctx.root, applicationVersion], { env: { ...process.env, ...ctx.env, TEMMO_PG_PASSWORD_FILE: ensurePgPassword().file }, stdio: ["ignore", "ignore", "inherit"] });
    const [, signal] = await once(child, "exit");
    assert.equal(signal, "SIGKILL", "the child dies while the session opens");
    const { id } = listRuns(ctx.cfg)[0];
    const [half] = listOwned(ctx.cfg);
    assert.equal(half.status, "starting");

    const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion, closeWaitMs: 100, resultPollMs: 20 });
    runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable, env: ctx.env, startGapMs: 0, watch: false, pumpMs: 0 });
    await runner.boot();
    await until(() => adapter.calls.some((call) => call.op === "send"), "the brief", 30_000);
    const run = runStatus(ctx.cfg, id);
    assert.equal(run.status, "running", run.error);
    assert.ok(run.restartedAt);
    assert.equal(adapter.calls.filter((call) => call.op === "open").length, 1);
    const records = listOwned(ctx.cfg);
    assert.equal(records.find((record) => record.address === half.address).status, "ended");
    assert.deepEqual(records.filter((record) => record.status !== "ended").map((record) => record.address), [run.sessions.pm]);
  } finally {
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
});
