// A pre-push hook that edits the worktree and refuses the push must not leave its edits behind: the guard restores
// exactly the tracked files the push dirtied, the edit that was dirty before the push keeps its changes, an untracked
// file survives, the next commit from the sandbox merges, and the agent's message names the files the hook changed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execRun } from "../lib/land.ts";
import { pushSessionPr } from "../lib/sandbox-pr.ts";
import { tempDir } from "./helpers/tmp.mjs";

const PR_URL = "https://github.com/acme/demo/pull/201";
const NOTES = "notes without a closing newline";
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const statusOf = (cwd) => execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// A bare origin with main, and a worktree clone on team/demo whose tip adds notes.md without its closing newline.
function repo(t) {
  const root = tempDir(t, "temmo-push-hook-");
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "a.txt");
  sh(work, "commit", "--quiet", "-m", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  sh(work, "checkout", "--quiet", "-b", "team/demo");
  writeFileSync(join(work, "notes.md"), NOTES);
  sh(work, "add", "notes.md");
  sh(work, "commit", "--quiet", "-m", "add notes");
  return { root, work };
}

// The fixer hook: adds the missing newline to notes.md, says so, and refuses the push.
function hookInstalling(work, body) {
  const hook = join(work, ".git", "hooks", "pre-push");
  writeFileSync(hook, ["#!/bin/sh", ...body, "exit 1", ""].join("\n"));
  chmodSync(hook, 0o755);
}

const fixingHook = (work) => hookInstalling(work, [
  "printf '\\n' >> notes.md",
  'echo "pre-push: end-of-file-fixer added a newline to notes.md"',
]);

// gh faked (no open PR, create answers a URL); every git call real, so the push runs the real hook.
function host() {
  const run = async (file, argv, options = {}) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[1] === "list") return ok("[]");
    if (file === "gh" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh") return ok();
    return execRun(file, argv, options);
  };
  return { run };
}

const refused = (promise) => promise.then(() => null, (error) => error);

test("a push the hook refuses leaves the worktree as it was and the message names the hook's files", async (t) => {
  const { work } = repo(t);
  fixingHook(work);
  // Dirty before the push: a tracked file with an edit, and an untracked file.
  writeFileSync(join(work, "a.txt"), "a edited before the push\n");
  writeFileSync(join(work, "scratch.txt"), "untracked\n");
  const error = await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run: host().run }));
  assert.ok(error, "the hook should refuse the push");
  assert.match(error.message, /^git push team\/demo failed: /);
  assert.match(error.message, /`notes\.md`/, "the message names the file the hook changed");
  assert.match(error.message, /end-of-file-fixer/, "the message carries the hook's own output");
  assert.match(error.message, /make the same change and commit it/, "the message says what the agent can do");
  // The hook's newline is undone; the edit from before the push and the untracked file are untouched.
  assert.equal(statusOf(work), " M a.txt\n");
  assert.equal(readFileSync(join(work, "notes.md"), "utf8"), NOTES);
  assert.equal(readFileSync(join(work, "a.txt"), "utf8"), "a edited before the push\n");
  assert.ok(existsSync(join(work, "scratch.txt")), "the untracked file survives");
});

test("after the refused push the next commit from the sandbox merges into the worktree", async (t) => {
  const { root, work } = repo(t);
  fixingHook(work);
  assert.ok(await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run: host().run })), "the hook should refuse the push");
  // The sandbox makes the change the hook wanted, then the runner copies it: bundle, fetch, ff-only merge (landCommits).
  const sandbox = join(root, "sandbox");
  execFileSync("git", ["clone", "--quiet", work, sandbox], { stdio: "ignore" });
  sh(sandbox, "checkout", "--quiet", "team/demo");
  writeFileSync(join(sandbox, "notes.md"), "notes with the closing newline\n");
  sh(sandbox, "add", "notes.md");
  sh(sandbox, "commit", "--quiet", "-m", "close the newline");
  const bundle = join(root, "land.bundle");
  sh(sandbox, "bundle", "create", bundle, "team/demo");
  sh(work, "fetch", "--quiet", bundle, "team/demo");
  sh(work, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  assert.equal(readFileSync(join(work, "notes.md"), "utf8"), "notes with the closing newline\n");
  assert.equal(statusOf(work), "");
});

test("a hook that refuses without editing leaves the failure to the push itself", async (t) => {
  const { work } = repo(t);
  hookInstalling(work, ['echo "pre-push: the gate failed" >&2']);
  const error = await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run: host().run }));
  assert.ok(error, "the hook should refuse the push");
  assert.match(error.message, /^git push team\/demo failed: /);
  assert.equal(statusOf(work), "");
});
