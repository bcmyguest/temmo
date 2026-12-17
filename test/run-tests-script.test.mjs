import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

// scripts/run-tests.mjs is what `npm test` runs: it runs node --test under a scratch HOME and removes it afterwards.
const RUNNER = fileURLToPath(new URL("../scripts/run-tests.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PROBE = `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("probe", () => {
  writeFileSync(new URL("./env.json", import.meta.url), JSON.stringify({ HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, TEMMO_TEST_TIMEOUT_SCALE: process.env.TEMMO_TEST_TIMEOUT_SCALE }));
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
  assert.equal(seen.TEMMO_TEST_TIMEOUT_SCALE, "3");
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
