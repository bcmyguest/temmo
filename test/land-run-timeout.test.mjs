// A stalled git push or gh call used to hang forever: execRun had no deadline, and runner/runner.ts holds s.openingPr
// across the whole push, so every later request_pr for that session was refused with "a PR request is already
// running". That is what happened to this session on 2026-12-20: the lock was still held eleven hours later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LAND_RUN_TIMEOUT_MS, landRun } from "../lib/land.ts";
import { scaled } from "./helpers/time.mjs";

test("the land path has a generous deadline, so a slow push still finishes", () => {
  assert.equal(LAND_RUN_TIMEOUT_MS, 10 * 60_000);
});

test("a command that outlives the deadline is stopped with a reason instead of hanging", async () => {
  const started = Date.now();
  await assert.rejects(landRun("sleep", ["30"], { cwd: "/tmp" }, scaled(300)), /did not finish within .* and was stopped/);
  // The deadline, not the command, ended it.
  assert.ok(Date.now() - started < scaled(10_000), "returned near the deadline");
});

test("a normal command still resolves with its output", async () => {
  const out = await landRun("git", ["--version"], { cwd: "/tmp" }, scaled(30_000));
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^git version/);
});
