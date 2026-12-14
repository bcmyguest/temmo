// A failing recorded verify tells its author what failed (docs/harness2-v2.md step 2). The record in the PR body holds the
// output, but a sandboxed author has no gh to read it, so "exit 1" alone left PR #328's author unable to find the failure.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execRun } from "../lib/land.ts";
import { verifyNote } from "../lib/sandbox-pr.ts";
import { writeVerifyRecord } from "../lib/verify-record.ts";

const PR_URL = "https://github.com/acme/demo/pull/7";
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo(t) {
  const work = mkdtempSync(join(tmpdir(), "temmo-verify-excerpt-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  sh(work, "init", "--quiet", "-b", "feat/x");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "a.txt");
  sh(work, "commit", "--quiet", "-m", "base");
  return work;
}

// gh holds the PR body in memory; everything else runs for real.
function fakeGh() {
  const state = { body: "" };
  const run = async (file, argv, options = {}) => {
    if (file !== "gh") return execRun(file, argv, options);
    if (argv[1] === "view") return { status: 0, stdout: JSON.stringify({ body: state.body }), stderr: "" };
    if (argv[1] === "edit") state.body = readFileSync(argv[argv.indexOf("--body-file") + 1], "utf8");
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, state };
}

async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

const PREK_FAILURE = [
  "printf 'lint.....Passed\\ntypecheck.....Passed\\nnpm test.....Failed\\n- hook id: verify-test\\n- exit code: 1\\n'",
  "i=0; while [ $i -lt 300 ]; do echo \"ok $i passing line\"; i=$((i+1)); done",
  "echo '✖ failing tests:'",
  "echo '✖ config reads the default url (3ms)'",
  "echo '  AssertionError: expected http://127.0.0.1:8794'",
  "exit 1",
].join("; ");

test("a failing recorded verify returns the failed hooks and the tail of the output", async (t) => {
  const work = repo(t);
  const { run } = fakeGh();
  const result = await withChecks(PREK_FAILURE, () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.match(result.excerpt, /npm test\.+Failed/);
  assert.match(result.excerpt, /✖ config reads the default url/);
  assert.match(result.excerpt, /AssertionError: expected http:\/\/127\.0\.0\.1:8794/);
  assert.doesNotMatch(result.excerpt, /lint\.+Passed/, "passing hooks are left out");
  assert.doesNotMatch(result.excerpt, /ok 10 passing line/, "the head of a long output is cut");
  assert.ok(result.excerpt.length <= 2500, `excerpt stays short: ${result.excerpt.length}`);
});

test("a passing recorded verify carries no excerpt", async (t) => {
  const work = repo(t);
  const { run } = fakeGh();
  const result = await withChecks("echo fine", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.deepEqual(result, { ok: true, sha: sh(work, "rev-parse", "HEAD"), exitCode: 0 });
});

test("the request_pr note for a failing verify shows the excerpt to the author", () => {
  const note = verifyNote({ ok: false, sha: "abc1234", exitCode: 1, error: "recorded verify failed with exit 1", excerpt: "npm test.....Failed\n✖ config reads the default url" });
  assert.match(note, /recorded verify did not pass \(recorded verify failed with exit 1\)/);
  assert.match(note, /✖ config reads the default url/);
  assert.equal(verifyNote({ ok: true, sha: "abc1234", exitCode: 0 }), null);
  assert.doesNotMatch(verifyNote({ ok: false, error: "gh pr view failed: no answer" }), /undefined/);
});
