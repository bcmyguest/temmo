// The recorded verify runs in a checkout that may have no node_modules of its own: a worktree under the host checkout
// resolves imports from the parent's node_modules, but node_modules/.bin/<tool> is not there. PR #328's host verify failed
// test/tla-tie.test.mjs this way ("danger" never started) while every import-only test passed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execRun } from "../lib/land.ts";
import { linkNodeModules, writeVerifyRecord } from "../lib/verify-record.ts";
import { linkRootNodeModules } from "./helpers/global-setup.mjs";

const PR_URL = "https://github.com/acme/demo/pull/7";
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// parent/node_modules/.bin/tool and a git checkout at parent/wt with no node_modules.
function nested(t, { own = false } = {}) {
  const parent = mkdtempSync(join(tmpdir(), "temmo-verify-nm-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(parent, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(parent, "node_modules", ".bin", "tool"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(parent, "node_modules", ".bin", "tool"), 0o755);
  const work = join(parent, "wt");
  mkdirSync(work);
  sh(work, "init", "--quiet", "-b", "feat/x");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, ".gitignore"), "node_modules\n");
  sh(work, "add", ".gitignore");
  sh(work, "commit", "--quiet", "-m", "base");
  if (own) mkdirSync(join(work, "node_modules", ".bin"), { recursive: true });
  return work;
}

function fakeGh() {
  const state = { body: "" };
  const run = async (file, argv, options = {}) => {
    if (file !== "gh") return execRun(file, argv, options);
    if (argv[1] === "view") return { status: 0, stdout: JSON.stringify({ body: state.body }), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  return run;
}

async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

test("a checkout without node_modules runs the checks with the node_modules its imports resolve to, then drops the link", async (t) => {
  const work = nested(t);
  const result = await withChecks("test -x node_modules/.bin/tool", () => writeVerifyRecord({ url: PR_URL, cwd: work, run: fakeGh() }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(existsSync(join(work, "node_modules")), false, "the link is removed after the run");
});

// The runner records the verify with its deployed copy of verify-record.ts, so a branch's fix there reaches the host only
// after it merges; npm test's global setup makes the same link from the branch's own code.
test("the test global setup links the resolved node_modules into a root that has none, and its undo removes it", (t) => {
  const work = nested(t);
  const undo = linkRootNodeModules(work);
  assert.equal(existsSync(join(work, "node_modules", ".bin", "tool")), true);
  undo();
  assert.equal(existsSync(join(work, "node_modules")), false);
  assert.equal(linkNodeModules(nested(t, { own: true })), null);
});

test("a checkout with its own node_modules keeps it as it is", async (t) => {
  const work = nested(t, { own: true });
  const result = await withChecks("test ! -e node_modules/.bin/tool", () => writeVerifyRecord({ url: PR_URL, cwd: work, run: fakeGh() }));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(lstatSync(join(work, "node_modules")).isDirectory(), true);
});
