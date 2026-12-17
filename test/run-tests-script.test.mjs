import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";
import { testEnv } from "../scripts/run-tests.mjs";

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
// the caller's TEMMO_PG_*, or the bus, DBOS and model tests skip there without a word. These call testEnv in-process:
// a nested npm test would reach whatever Postgres listens on this host with the made-up password.
const PG_KEYS = ["CI", "TEMMO_PG_PORT", "TEMMO_PG_HOST", "TEMMO_PG_PASSWORD_FILE"];
const pgSeen = (env) => Object.fromEntries(PG_KEYS.map((k) => [k, env[k] ?? null]));
const callerEnv = (dir, extra = {}) => ({ PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), ...extra });

test("without a Postgres password in the caller's config, npm test skips the Postgres tests", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  assert.deepEqual(pgSeen(testEnv(join(dir, "scratch"), callerEnv(dir))), { CI: null, TEMMO_PG_PORT: "1", TEMMO_PG_HOST: null, TEMMO_PG_PASSWORD_FILE: null });
});

test("with the caller's pg-password, as CI writes it, npm test passes it on and does not force the Postgres tests off", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  const password = join(dir, ".config", "temmo", "pg-password");
  mkdirSync(join(dir, ".config", "temmo"), { recursive: true });
  writeFileSync(password, "ci-only");
  chmodSync(password, 0o600);
  const env = testEnv(join(dir, "scratch"), callerEnv(dir, { CI: "true" }));
  assert.deepEqual(pgSeen(env), { CI: "true", TEMMO_PG_PORT: null, TEMMO_PG_HOST: null, TEMMO_PG_PASSWORD_FILE: password });
  assert.equal(env.HOME, join(dir, "scratch"));
});

test("CI and the caller's TEMMO_PG_* settings reach the tests", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  const extra = { CI: "1", TEMMO_PG_PORT: "6543", TEMMO_PG_HOST: "127.0.0.2", TEMMO_PG_PASSWORD_FILE: join(dir, "pw") };
  assert.deepEqual(pgSeen(testEnv(join(dir, "scratch"), callerEnv(dir, extra))), extra);
});

test("the recorded verify's env (TEMMO_PG_PORT=1) keeps the Postgres tests off even with a pg-password", (t) => {
  const dir = tempDir(t, "temmo-run-tests-pg-");
  mkdirSync(join(dir, ".config", "temmo"), { recursive: true });
  writeFileSync(join(dir, ".config", "temmo", "pg-password"), "x");
  assert.equal(testEnv(join(dir, "scratch"), callerEnv(dir, { TEMMO_PG_PORT: "1" })).TEMMO_PG_PORT, "1");
});
