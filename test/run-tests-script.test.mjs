import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

// scripts/run-tests.mjs is what `npm test` runs: it runs node --test under a scratch HOME and removes it afterwards.
const RUNNER = fileURLToPath(new URL("../scripts/run-tests.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PROBE = `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("probe", () => {
  writeFileSync(new URL("./env.json", import.meta.url), JSON.stringify({ HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }));
});
`;

const FAILING = `import { test } from "node:test";
import assert from "node:assert/strict";
test("fails on purpose", () => assert.equal(1, 2));
`;

function runner(dir, file, { HOME = dir } = {}) {
  const r = spawnSync(process.execPath, [RUNNER, file], {
    cwd: ROOT, encoding: "utf8", timeout: 600_000,
    env: { ...process.env, HOME, XDG_CONFIG_HOME: join(HOME, ".config") },
  });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}

test("npm test runs node --test under a scratch HOME, not the caller's", (t) => {
  const dir = tempDir(t, "temmo-run-tests-");
  writeFileSync(join(dir, "probe.test.mjs"), PROBE);
  const r = runner(dir, join(dir, "probe.test.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
  assert.notEqual(seen.HOME, dir);
  assert.equal(seen.XDG_CONFIG_HOME, join(seen.HOME, ".config"));
});

test("the scratch HOME is removed after the run", (t) => {
  const dir = tempDir(t, "temmo-run-tests-");
  writeFileSync(join(dir, "probe.test.mjs"), PROBE);
  runner(dir, join(dir, "probe.test.mjs"));
  const seen = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
  assert.equal(existsSync(seen.HOME), false);
});

test("a failing run passes its nonzero exit code through and still removes the scratch HOME", (t) => {
  const dir = tempDir(t, "temmo-run-tests-");
  writeFileSync(join(dir, "fail.test.mjs"), FAILING);
  writeFileSync(join(dir, "probe.test.mjs"), PROBE);
  const r = runner(dir, join(dir, "fail.test.mjs"));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const ok = runner(dir, join(dir, "probe.test.mjs"));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

// CI's tests.yml starts Postgres and writes <XDG_CONFIG_HOME>/temmo/pg-password; npm test must pass it on, and keep CI and
// the caller's TEMMO_PG_*, or the bus, DBOS and model tests skip there without a word.
const PG_PROBE = `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("probe", () => {
  const keys = ["CI", "TEMMO_PG_PORT", "TEMMO_PG_HOST", "TEMMO_PG_PASSWORD_FILE"];
  writeFileSync(new URL("./pg.json", import.meta.url), JSON.stringify(Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null]))));
});
`;

function pgRun(dir, extra) {
  writeFileSync(join(dir, "pg.test.mjs"), PG_PROBE);
  const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), ...extra };
  for (const key of Object.keys(env)) if ((key === "CI" || key.startsWith("TEMMO_PG_")) && !(key in extra)) delete env[key];
  const r = spawnSync(process.execPath, [RUNNER, join(dir, "pg.test.mjs")], { cwd: ROOT, encoding: "utf8", timeout: 600_000, env });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(readFileSync(join(dir, "pg.json"), "utf8"));
}

test("without a Postgres password in the caller's config, npm test skips the Postgres tests", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  assert.deepEqual(pgRun(dir, {}), { CI: null, TEMMO_PG_PORT: "1", TEMMO_PG_HOST: null, TEMMO_PG_PASSWORD_FILE: null });
});

test("with the caller's pg-password, as CI writes it, npm test passes it on and does not force the Postgres tests off", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  const password = join(dir, ".config", "temmo", "pg-password");
  mkdirSync(join(dir, ".config", "temmo"), { recursive: true });
  writeFileSync(password, "ci-only");
  chmodSync(password, 0o600);
  assert.deepEqual(pgRun(dir, { CI: "true" }), { CI: "true", TEMMO_PG_PORT: null, TEMMO_PG_HOST: null, TEMMO_PG_PASSWORD_FILE: password });
});

test("CI and the caller's TEMMO_PG_* settings reach the tests", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  const seen = pgRun(dir, { CI: "1", TEMMO_PG_PORT: "6543", TEMMO_PG_HOST: "127.0.0.2", TEMMO_PG_PASSWORD_FILE: join(dir, "pw") });
  assert.deepEqual(seen, { CI: "1", TEMMO_PG_PORT: "6543", TEMMO_PG_HOST: "127.0.0.2", TEMMO_PG_PASSWORD_FILE: join(dir, "pw") });
});
