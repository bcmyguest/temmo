// A stalled git push or gh call used to hang forever: execRun had no deadline, and runner/runner.ts holds s.openingPr
// across the whole push, so every later request_pr for that session was refused with "a PR request is already
// running". That is what happened to this session on 2026-12-20: the lock was still held eleven hours later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAND_RUN_TIMEOUT_MS, landRun } from "../lib/land.ts";
import { scaled } from "./helpers/time.mjs";
import { tempDir } from "./helpers/tmp.mjs";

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

// The tools a stopped command started are the ones that actually hold the lock's work: a git push's ssh and
// index-pack, prek's npm test. Signalling only the direct child left them running.
test("a stopped command takes the tools it started with it", async (t) => {
  const pidFile = join(tempDir(t, "land-run-group"), "grandchild.pid");
  // A shell that starts a background child and waits on it, the shape prek -> npm test has.
  await assert.rejects(landRun("sh", ["-c", `sleep 30 & echo $! > ${pidFile}; wait`], { cwd: "/tmp" }, scaled(400)), /was stopped/);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  // Poll: SIGTERM reaches the group, and the child dies from it or the grace SIGKILL, but not instantly.
  const deadline = Date.now() + scaled(10_000);
  let alive = true;
  while (alive && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try { process.kill(pid, 0); } catch { alive = false; }
  }
  assert.equal(alive, false, `the stopped command's own child (${pid}) is still running`);
});

// A child that traps SIGTERM is not stopped by the first signal, so the deadline escalates instead of returning while
// the work still runs.
test("a child that ignores SIGTERM is still stopped by the deadline", async () => {
  const started = Date.now();
  await assert.rejects(landRun("sh", ["-c", "trap '' TERM; sleep 30"], { cwd: "/tmp" }, scaled(300), 300), /was stopped/);
  const took = Date.now() - started;
  assert.ok(took < scaled(20_000), `returned after ${took}ms, past the deadline and its grace`);
});

// The reason names the deadline in the unit it was given, so a scaled-down test does not read "0 minutes".
test("the reason names the deadline in a unit that fits it", async () => {
  await assert.rejects(landRun("sleep", ["30"], { cwd: "/tmp" }, scaled(300)), /within \d+ seconds and was stopped/);
});

// Callers branch on status === 0 (lib/sandbox-pr.ts reads a push by its status), so the spawn version must keep
// execRun's contract exactly: a non-zero close resolves with that code and its output, and only a file that cannot
// start rejects. A deadline is the one thing that rejects besides that.
test("a non-zero exit resolves with its status and output, as execRun does", async () => {
  const three = await landRun("sh", ["-c", "exit 3"], { cwd: "/tmp" }, scaled(30_000));
  assert.equal(three.status, 3);
  const noisy = await landRun("sh", ["-c", "echo out; echo err >&2; exit 7"], { cwd: "/tmp" }, scaled(30_000));
  assert.equal(noisy.status, 7);
  assert.equal(noisy.stdout, "out\n");
  assert.equal(noisy.stderr, "err\n");
});

test("a file that cannot start rejects, as execRun does", async () => {
  await assert.rejects(landRun("/nonexistent-binary-for-this-test", [], { cwd: "/tmp" }, scaled(30_000)), /ENOENT/);
});

// The deadline must never reach the caller's own process group: killing the runner mid-turn is the failure this whole
// deadline exists to avoid. A detached child has its own pgid, so signalling it cannot be ours; this asserts the
// consequence, which is that the test process is still alive and running code after a deadline fired. That is the
// difference between a safe group kill and one that signals too much.
test("a deadline does not signal the caller's own process group", async () => {
  await assert.rejects(landRun("sh", ["-c", "sleep 30"], { cwd: "/tmp" }, scaled(400)), /was stopped/);
  // Reaching this line at all means this process survived its own deadline.
  assert.equal(typeof process.pid, "number");
});

// A deadline must never resolve a status, and never resolve 0 in particular. requestLand reads the push by its status:
// a 0 skips the `if (pushed.status !== 0)` guard at lib/land.ts:211, falls through to `gh pr list`, finds no PR, and
// calls `gh pr create` for a branch that was never pushed. The operator then sees a PR URL and believes their commits
// are in it, against a stale branch of the same name or a failure far from the cause. So this asserts the consequence
// the reviewer traced, not just that the call stopped: a child that traps SIGTERM and then exits 0 after the deadline
// still rejects, and no command after the push ever runs.
test("a deadline never resolves a status, so a killed push cannot look like it worked", async (t) => {
  // The trapped child finishes successfully 300ms after a 100ms deadline: exactly the shape that would close with 0.
  const push = "trap '' TERM; sleep 0.3; exit 0";
  await assert.rejects(landRun("sh", ["-c", push], { cwd: "/tmp" }, scaled(100)), /was stopped/);
  // And end to end: requestLand must not reach `gh pr create` when its push is stopped.
  const dir = tempDir(t, "land-run-no-create");
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv].join(" "));
    // The push is the one command that stalls past its deadline; every other command would succeed if reached.
    if (file === "git" && argv[0] === "push") return landRun(file, argv, options, scaled(100));
    return { status: 0, stdout: "", stderr: "" };
  };
  // A push that times out must reject out of requestLand, before any gh call.
  const { requestLand } = await import("../lib/land.ts");
  await assert.rejects(requestLand("probe-branch", { run, cwd: dir }), /was stopped|failed/);
  assert.equal(calls.some(call => call.startsWith("gh pr create")), false, `no PR is created for an unpushed branch; calls: ${calls.join(" | ")}`);
});

// close waits for stdio, and a process that left the group keeps the inherited pipes open. The promise must still
// settle, or the caller's lock is held forever, which is the hang this deadline exists to stop.
test("a process that left the group and holds the pipes does not keep the call unsettled", async () => {
  const started = Date.now();
  // setsid puts the child in a new session, so no group signal reaches it, and it inherits our stdout.
  await assert.rejects(landRun("sh", ["-c", "setsid sleep 30 & echo STARTED; wait"], { cwd: "/tmp" }, scaled(300), 300), /was stopped/);
  const took = Date.now() - started;
  assert.ok(took < scaled(30_000), `settled after ${took}ms, past the deadline and its two grace periods`);
});
