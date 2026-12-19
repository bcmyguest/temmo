import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecord, formatRecord, runVerify, VERIFY_ARGV, verifyCommand } from "../harness-core/verify.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A repo with a committed base, the way a PR branch sits on main, and a prek stand-in in node_modules/.bin.
function repo(t, { status = 0, line = "lint....Passed" } = {}) {
  const dir = tempDir(t, "harness-verify-prek-");
  git(dir, "init", "-q");
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(path.join(dir, "README.md"), "base\n");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  const bin = path.join(dir, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const prek = path.join(bin, "prek");
  writeFileSync(prek, `#!${process.execPath}\nconsole.log(${JSON.stringify(line)});\nconsole.log("args: " + process.argv.slice(2).join(" "));\nprocess.exit(${status});\n`);
  chmodSync(prek, 0o755);
  return dir;
}

function commit(dir, file, text, message) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, "add", file);
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

// The runner's env without an operator override of the check command.
function checksEnv() {
  const env = { ...process.env };
  delete env.HARNESS_VERIFY_CMD;
  return env;
}

test("verifyCommand runs the tree's own prek when node_modules/.bin has one, else prek on PATH", (t) => {
  const dir = tempDir(t, "harness-verify-cmd-");
  const plain = tempDir(t, "harness-verify-cmd-plain-");
  mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", ".bin", "prek"), "");
  const local = verifyCommand({}, dir);
  assert.equal(local.cmd, path.join(dir, "node_modules", ".bin", "prek"));
  assert.deepEqual(local.args, VERIFY_ARGV.slice(1));
  assert.equal(local.label, VERIFY_ARGV.join(" "));
  assert.equal(verifyCommand({}, plain).cmd, "prek");
  assert.deepEqual(verifyCommand({ HARNESS_VERIFY_CMD: "npm test" }, dir), { cmd: "sh", args: ["-c", "npm test"], label: "npm test" });
});

test("a code change: the record is written at HEAD and the check accepts it", (t) => {
  const dir = repo(t);
  const sha = commit(dir, "lib/x.mjs", "export const x = 1;\n", "feat: x");
  const r = runVerify({ cwd: dir, env: checksEnv() });
  assert.equal(r.error, undefined);
  assert.equal(r.sha, sha);
  assert.equal(r.exitCode, 0);
  assert.match(r.output, /args: run --hook-stage manual --all-files/);
  assert.deepEqual(checkRecord(formatRecord(r), sha), { ok: true, reason: `recorded verify passed at ${sha}` });
});

test("a docs-only change is not blocked: its verify runs and the record passes at its head", (t) => {
  const dir = repo(t);
  const sha = commit(dir, "docs/notes.md", "# Notes\n", "docs: notes");
  const r = runVerify({ cwd: dir, env: checksEnv() });
  assert.equal(r.error, undefined);
  assert.equal(r.sha, sha);
  assert.equal(r.exitCode, 0);
  assert.equal(checkRecord(formatRecord(r), sha).ok, true);
});

test("a failing check is recorded with its exit code and the check refuses the head", (t) => {
  const dir = repo(t, { status: 1, line: "typecheck....Failed" });
  const sha = commit(dir, "lib/x.mjs", "export const x = 2;\n", "fix: x");
  const r = runVerify({ cwd: dir, env: checksEnv() });
  assert.equal(r.exitCode, 1);
  assert.equal(r.sha, sha);
  const block = formatRecord(r);
  assert.match(checkRecord(block, sha).reason, /failed with exit 1/);
  const body = path.join(dir, "..", `${path.basename(dir)}-body.md`);
  writeFileSync(body, block);
  t.after(() => spawnSync("rm", ["-f", body]));
  const check = spawnSync(process.execPath, [BIN, "verify", "--check", "--body-file", body, "--sha", sha], { encoding: "utf8" });
  assert.equal(check.status, 1, check.stdout + check.stderr);
  assert.match(check.stderr, /failed with exit 1/);
  assert.match(readFileSync(body, "utf8"), /typecheck\.\.\.\.Failed/);
});
