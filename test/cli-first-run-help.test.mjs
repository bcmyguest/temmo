// First run in a scratch HOME: setup answers --help with its usage, and postgres names a missing docker.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const CLI = new URL("../scripts/temmo.mjs", import.meta.url).pathname;

function temmo(args) {
  const home = mkdtempSync(join(tmpdir(), "temmo-first-run-"));
  try {
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), TEMMO_STATE_DIR: join(home, "state"), PATH: dirname(process.execPath) };
    const result = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: 60_000 });
    return { code: result.status, out: result.stdout + result.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("temmo setup --help prints its usage and changes nothing", () => {
  const { code, out } = temmo(["setup", "--help"]);
  assert.equal(code, 0, out);
  assert.match(out, /usage: temmo setup \[--agent/);
  assert.doesNotMatch(out, /Unknown option/);
});

test("temmo postgres status names a missing docker instead of spawnSync ENOENT", () => {
  const { code, out } = temmo(["postgres", "status"]);
  assert.notEqual(code, 0);
  assert.doesNotMatch(out, /spawnSync docker ENOENT/);
  assert.match(out, /docker is not installed or not on PATH/);
});
