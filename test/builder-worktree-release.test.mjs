import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanBuilders, releaseFinishedWorktrees } from "../lib/builder-clean.ts";
import { stateDir } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A repo plus builder state dirs, each with a linked worktree on its own branch.
function fixture(t) {
  const home = tempDir(t, "temmo-builder-release-");
  const repo = path.join(home, "repo");
  const env = { ...process.env, HOME: home, TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_BUILDER_WORKTREES: home };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  mkdirSync(repo, { recursive: true });
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  writeFileSync(path.join(repo, "notes.md"), "# notes\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  mkdirSync(path.join(repo, "node_modules"));
  const builder = (id, state) => {
    const dir = path.join(stateDir(env), "builders", id);
    const worktree = path.join(home, `temmo-wt-${id}`);
    mkdirSync(dir, { recursive: true });
    git(repo, "worktree", "add", "-q", "-b", `builder/${id}`, worktree, "main");
    symlinkSync(path.join(repo, "node_modules"), path.join(worktree, "node_modules"));
    writeFileSync(path.join(worktree, "work.md"), `${id}\n`);
    git(worktree, "add", "work.md");
    git(worktree, "commit", "-q", "-m", `work ${id}`);
    writeFileSync(path.join(dir, "state.json"), `${JSON.stringify({ id, root: repo, worktree, ...state })}\n`);
    return worktree;
  };
  return { home, repo, env, git, builder };
}

const settled = (status, landed = true) => ({ phase: "finished", sandboxCreated: false, sandboxDeleted: true, settlement: { status, landed, commits: 1 } });

test("a finished build whose sandbox is deleted and whose task waits for review loses its worktree and keeps its branch", async (t) => {
  const { repo, env, git, builder } = fixture(t);
  const review = builder("in-review", settled("review"));
  const done = builder("done", settled("done"));
  const released = await releaseFinishedWorktrees(env);
  assert.deepEqual(released.sort(), ["done", "in-review"]);
  assert.equal(existsSync(review), false);
  assert.equal(existsSync(done), false);
  assert.doesNotMatch(git(repo, "worktree", "list"), /temmo-wt-in-review/);
  assert.match(git(repo, "log", "-1", "--format=%s", "builder/in-review"), /work in-review/);
  assert.equal(existsSync(path.join(repo, "node_modules")), true);
  assert.equal(existsSync(path.join(stateDir(env), "builders", "in-review", "state.json")), true);
});

test("worktrees a handoff or recovery could still resume in are kept", async (t) => {
  const { env, builder } = fixture(t);
  const kept = {
    blocked: builder("blocked", settled("blocked")),
    unlanded: builder("unlanded", settled("review", false)),
    stopped: builder("stopped", { ...settled("review"), phase: "stopped" }),
    failed: builder("failed", { ...settled("review"), phase: "failed" }),
    running: builder("running", { phase: "running", sandboxCreated: true }),
    retained: builder("retained", { ...settled("review"), sandboxCreated: true, sandboxDeleted: false }),
    dirty: builder("dirty", settled("review")),
  };
  writeFileSync(path.join(kept.dirty, "notes.md"), "edited after settlement\n");
  assert.deepEqual(await releaseFinishedWorktrees(env), []);
  for (const [id, worktree] of Object.entries(kept)) assert.equal(existsSync(worktree), true, id);
  assert.equal(readFileSync(path.join(kept.dirty, "notes.md"), "utf8"), "edited after settlement\n");
});

test("builder clean releases finished worktrees below the cap too", async (t) => {
  const { env, builder } = fixture(t);
  const worktree = builder("in-review", settled("review"));
  assert.deepEqual(await cleanBuilders(env), []);
  assert.equal(existsSync(worktree), false);
});
