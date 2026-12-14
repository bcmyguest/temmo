import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { execRun } from "../lib/land.ts";

// Home and the PR panels show this message as is, so it names the tool and how to get it instead of "spawn gh ENOENT".
test("execRun names a missing gh and how to install it, keeping the ENOENT code", async () => {
  const empty = mkdtempSync(join(tmpdir(), "temmo-nopath-"));
  try {
    const error = await execRun("gh", ["pr", "list"], { env: { PATH: empty } }).then(() => null, err => err);
    assert.ok(error, "execRun rejects when gh is missing");
    assert.equal(error.code, "ENOENT");
    assert.doesNotMatch(error.message, /spawn gh ENOENT/);
    assert.match(error.message, /GitHub CLI \(gh\) is not installed or not on PATH/);
    assert.match(error.message, /https:\/\/cli\.github\.com/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("execRun names any other missing executable", async () => {
  const error = await execRun("temmo-no-such-tool", []).then(() => null, err => err);
  assert.equal(error.code, "ENOENT");
  assert.equal(error.message, "temmo-no-such-tool is not installed or not on PATH");
});
