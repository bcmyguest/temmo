// The one PR-head push (lib/pr-head.ts): it pushes the head, opens or updates the PR, and records the verify at that
// head, so no PR head moves without its record (docs/harness2-v2.md step 2). Real git and the real harness CLI; gh is
// faked with the PR body held in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRecord } from "../harness-core/verify.mjs";
import { execRun } from "../lib/land.ts";
import { pushBranch, pushPrHead } from "../lib/pr-head.ts";
import { tempDir } from "./helpers/tmp.mjs";

const PR_URL = "https://github.com/acme/demo/pull/190";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function commit(cwd, file, message = `add ${file}`) {
  writeFileSync(join(cwd, file), `${file}\n`);
  sh(cwd, "add", file);
  sh(cwd, "commit", "--quiet", "-m", message);
}

// A bare origin with main, and a work tree on team/run1 with one commit on top of main.
function repo(t) {
  const root = tempDir(t, "pr-head-");
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  commit(work, "a.txt", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  sh(work, "checkout", "--quiet", "-b", "team/run1");
  commit(work, "b.txt");
  return { origin, work, head: () => sh(work, "rev-parse", "HEAD") };
}

// gh answers from state.body; the pushes are real.
function host(body = "Ships the widget.\n") {
  const state = { body, opened: [] };
  const run = async (file, argv, options = {}) => {
    if (file !== "gh") return execRun(file, argv, options);
    if (argv[1] === "view") return ok(JSON.stringify({ body: state.body }));
    if (argv[1] === "edit") {
      const i = argv.indexOf("--body-file");
      state.body = readFileSync(argv[i + 1], "utf8");
      return ok();
    }
    return ok();
  };
  return { run, state };
}

// The harness checks run through HARNESS_VERIFY_CMD (verify.mjs); the CLI inherits it from process.env.
async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

const openPrFor = (state, url = PR_URL) => async (target, rewritten) => {
  state.opened.push({ target, rewritten });
  return { url, created: true };
};

test("pushPrHead pushes the head, opens its PR, and records the verify at that head", async (t) => {
  const { origin, work, head } = repo(t);
  const h = host();
  const { opened, verify } = await withChecks("echo checks-pass", () => pushPrHead({
    run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1", openPr: openPrFor(h.state),
  }));
  assert.equal(sh(origin, "rev-parse", "refs/heads/team/run1"), head());
  assert.deepEqual(h.state.opened, [{ target: "team/run1", rewritten: false }]);
  assert.equal(opened.url, PR_URL);
  assert.deepEqual(verify, { ok: true, sha: head(), exitCode: 0 });
  assert.ok(h.state.body.startsWith("Ships the widget."), h.state.body);
  assert.equal(checkRecord(h.state.body, head()).ok, true);
});

test("pushBranch pushes a branch with no PR and calls no gh", async (t) => {
  const { origin, work, head } = repo(t);
  const calls = [];
  const run = async (file, argv, options) => {
    if (file === "gh") calls.push(argv);
    return file === "gh" ? ok() : execRun(file, argv, options);
  };
  await pushBranch({ run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1" });
  assert.equal(sh(origin, "rev-parse", "refs/heads/team/run1"), head());
  assert.deepEqual(calls, []);
});

test("a failing verify is returned as failing, and the pushed head stays on origin", async (t) => {
  const { origin, work, head } = repo(t);
  const h = host();
  const { verify } = await withChecks("echo boom; exit 3", () => pushPrHead({
    run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1", openPr: openPrFor(h.state),
  }));
  assert.equal(sh(origin, "rev-parse", "refs/heads/team/run1"), head());
  assert.equal(verify.ok, false);
  assert.equal(verify.exitCode, 3);
  assert.equal(checkRecord(h.state.body, head()).ok, false, "the failure is in the body, not hidden");
});

test("a non-fast-forward head goes to <branch>-r1 and the record names that head", async (t) => {
  const { origin, work, head } = repo(t);
  const h = host();
  await pushBranch({ run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1" });
  const first = head();
  sh(work, "commit", "--quiet", "--amend", "-m", "reworded");
  const rewritten = head();
  const { verify } = await withChecks("echo checks-pass", () => pushPrHead({
    run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1", rewrite: true, openPr: openPrFor(h.state),
  }));
  assert.deepEqual(h.state.opened, [{ target: "team/run1-r1", rewritten: true }]);
  assert.equal(sh(origin, "rev-parse", "refs/heads/team/run1"), first, "the old branch is never force-pushed");
  assert.equal(sh(origin, "rev-parse", "refs/heads/team/run1-r1"), rewritten);
  assert.equal(verify.sha, rewritten);
});

test("a lease origin no longer holds refuses the push: nothing is opened or recorded", async (t) => {
  const { work } = repo(t);
  const h = host();
  await pushBranch({ run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1" });
  sh(work, "commit", "--quiet", "--amend", "-m", "reworded");
  await assert.rejects(
    pushPrHead({ run: h.run, cwd: work, source: "refs/heads/team/run1", branch: "team/run1", lease: "0".repeat(40), openPr: openPrFor(h.state) }),
    /git push team\/run1 failed/,
  );
  assert.deepEqual(h.state.opened, []);
  assert.equal(h.state.body, "Ships the widget.\n");
});
