import assert from "node:assert/strict";
import test from "node:test";
import { execRun } from "../lib/land.ts";

test("a missing working directory is reported as a missing directory, not as a missing command", async () => {
  await assert.rejects(execRun("definitely-not-a-binary-xyz", [], { cwd: "/no/such/dir/for-temmo" }), (error) => {
    assert.match(error.message, /working directory \/no\/such\/dir\/for-temmo does not exist/);
    assert.doesNotMatch(error.message, /spawn/);
    return true;
  });
});

test("a missing command in an existing directory still rejects as ENOENT", async () => {
  await assert.rejects(execRun("definitely-not-a-binary-xyz", [], { cwd: process.cwd() }), (error) => error.code === "ENOENT");
});
