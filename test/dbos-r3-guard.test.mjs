// r3 A, D, E: the dbos engine refuses by default to boot over foreign-version PENDING runs and lists every one;
// the test helper turns the guard off for the suite and refuses to point the tests at the ai_collab database.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dbosTestDb } from "./helpers/dbos-env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "helpers", "dbos-r3-guard-child.mjs");
const pgUp = await dbosTestDb();
const stamp = Date.now();
const opts = { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 240_000 };

function childEnv(version, env = {}) {
  const all = { ...process.env, SRC: path.join(HERE, ".."), AIC_DBOS_APP_VERSION: version, ...env };
  for (const [k, v] of Object.entries(all)) if (v === undefined) delete all[k];
  return all;
}

const run = (phase, id, version, env) => spawnSync(process.execPath, [CHILD, phase, id], { encoding: "utf8", timeout: 60_000, env: childEnv(version, env) });

/** Starts an orphan child and resolves to the signal that ended it. */
async function orphan(id, version) {
  const [, signal] = await once(spawn(process.execPath, [CHILD, "orphan", id], { stdio: "ignore", timeout: 60_000, killSignal: "SIGTERM", env: childEnv(version) }), "exit");
  return signal;
}

test("dbosTestDb turns the version guard off and keeps the test database", { skip: opts.skip }, () => {
  assert.equal(process.env.TEMMO_DBOS_VERSION_GUARD, "off");
  assert.equal(process.env.TEMMO_PG_DATABASE, "ai_collab_test");
});

test("dbosTestDb refuses to run the tests against the ai_collab database", () => {
  const helper = path.join(HERE, "helpers", "dbos-env.mjs");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { dbosTestDb } = await import(${JSON.stringify(helper)}); await dbosTestDb(); console.log("ran");`],
    { encoding: "utf8", timeout: 30_000, env: { ...process.env, TEMMO_PG_DATABASE: "ai_collab" } });
  assert.notEqual(r.status, 0, "the helper must refuse the production database");
  assert.doesNotMatch(r.stdout, /ran/);
  assert.match(r.stderr, /ai_collab/);
});

test("the dbos engine refuses by default to boot over foreign-version PENDING runs, listing every id", opts, async () => {
  const old = `aic-r3g-old-${stamp}`;
  const ids = Array.from({ length: 6 }, (_, i) => `r3g-${stamp}-${i}`);
  // Six separate processes, two at a time: each opens its own Postgres pools.
  for (let i = 0; i < ids.length; i += 2) {
    for (const signal of await Promise.all(ids.slice(i, i + 2).map((id) => orphan(id, old)))) assert.equal(signal, "SIGKILL", "the orphan child must die with its run PENDING");
  }
  const r = run("check", ids[0], `aic-r3g-new-${stamp}`, { TEMMO_DBOS_VERSION_GUARD: undefined });
  assert.equal(r.status, 0, r.stderr);
  const { error } = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.ok(error, "with no TEMMO_DBOS_VERSION_GUARD the dbos engine must refuse");
  for (const id of ids) assert.match(error, new RegExp(id), `the refusal must list ${id}: ${error}`);
  // Leave nothing PENDING for other test files: drain the orphans.
  assert.equal(run("check", ids[0], `aic-r3g-new-${stamp}`, { TEMMO_DBOS_VERSION_GUARD: "drain" }).status, 0);
});
