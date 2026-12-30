// A pre-push hook that edits the worktree and refuses the push must not leave its edits behind: the guard restores
// exactly the tracked files the push dirtied, the edit that was dirty before the push keeps its changes, an untracked
// file survives, the next commit from the sandbox merges, and the agent's message names the files the hook changed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execRun } from "../lib/land.ts";
import { dirtyTracked } from "../lib/push-guard.ts";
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

// A path git quotes in plain porcelain: a space and a non-ASCII letter. The guard reads status with -z, so the
// restore gets the real name and the hook's edit is undone like any other.
test("a hook that edits a file whose name git quotes restores it", async (t) => {
  const { work } = repo(t);
  writeFileSync(join(work, "my café notes.md"), "cafe notes without a closing newline");
  sh(work, "add", "my café notes.md");
  sh(work, "commit", "--quiet", "-m", "add cafe notes");
  hookInstalling(work, [
    'printf \'\\n\' >> "my café notes.md"',
    'echo "pre-push: end-of-file-fixer added a newline to my café notes.md"',
  ]);
  const error = await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run: host().run }));
  assert.ok(error, "the hook should refuse the push");
  assert.match(error.message, /`my café notes\.md`/, "the message names the file by its real name");
  assert.equal(statusOf(work), "", "the hook's edit is undone");
  assert.equal(readFileSync(join(work, "my café notes.md"), "utf8"), "cafe notes without a closing newline");
});

// A hook that runs a test suite prints thousands of lines; the message keeps the last few and counts the rest.
test("the message caps the hook's output and says how many lines were left out", async (t) => {
  const { work } = repo(t);
  const noisy = Array.from({ length: 500 }, (_, i) => `echo "hook noise line ${i + 1}"`).join("\n");
  hookInstalling(work, [noisy, "printf '\\n' >> notes.md"]);
  const error = await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run: host().run }));
  assert.ok(error, "the hook should refuse the push");
  assert.match(error.message, /`notes\.md`/);
  const quoted = error.message.match(/"hook noise line \d+"/g) ?? [];
  assert.ok(quoted.length > 0 && quoted.length <= 20, `at most 20 hook lines are kept, got ${quoted.length}`);
  assert.match(error.message, /more lines of its output left out/, "the message counts what it left out");
  assert.ok(error.message.length < 2400, `the message stays small, was ${error.message.length} chars`);
  assert.equal(statusOf(work), "");
});

// When the restore cannot return every file, the agent is told which ones are still dirty.
test("a file the restore cannot fix is named as still dirty", async (t) => {
  const { work } = repo(t);
  writeFileSync(join(work, "blocker.md"), "blocked without a closing newline");
  sh(work, "add", "blocker.md");
  sh(work, "commit", "--quiet", "-m", "add blocker");
  hookInstalling(work, [
    "printf '\\n' >> notes.md",
    "printf '\\n' >> blocker.md",
    'echo "pre-push: end-of-file-fixer edited two files"',
  ]);
  // The restore of blocker.md fails, as if git could not write it: notes.md is restored, blocker.md stays dirty.
  const run = async (file, argv, options = {}) => {
    if (file === "git" && argv[0] === "restore" && argv.includes("blocker.md")) return { status: 1, stdout: "", stderr: "restore refused" };
    return host().run(file, argv, options);
  };
  const error = await refused(pushSessionPr({ cwd: work, note: "npm test: 2 pass", run }));
  assert.ok(error, "the hook should refuse the push");
  assert.match(error.message, /`blocker\.md`, `notes\.md`|`notes\.md`, `blocker\.md`/, "the message names both files the hook changed");
  assert.match(error.message, /still dirty, not restored: `blocker\.md`/, "the message says which file is still dirty");
  assert.equal(statusOf(work), " M blocker.md\n");
  assert.equal(readFileSync(join(work, "notes.md"), "utf8"), NOTES);
});

// dirtyTracked reads status with -z: a rename is one entry, its old path a separate field that is no file of its own.
test("dirtyTracked reads a rename as the new path only", async (t) => {
  const { work } = repo(t);
  sh(work, "mv", "notes.md", "renamed.md");
  const paths = await dirtyTracked(execRun, work);
  assert.deepEqual([...paths], ["renamed.md"]);
});
