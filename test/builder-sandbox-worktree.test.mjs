// A builder's worktree goes once its sandbox is deleted and its task is done; until then review and recovery need it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanBuilders, removeSettledWorktree } from "../lib/builder-clean.ts";
import { stateDir } from "../lib/config.ts";
import { openTasks } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

async function setup(t) {
  const home = tempDir(t, "temmo-builder-sandbox-wt-");
  const repo = path.join(home, "repo");
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_BUILDER_WORKTREES: home };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[key];
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(path.join(repo, "notes.md"), "# notes\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  const tasks = openTasks("demo", env);
  const builder = async (id, { status = "done", ...extra } = {}) => {
    const worktree = path.join(home, `temmo-wt-${id}`);
    git("worktree", "add", "-q", "-b", `builder/${id}`, worktree, "main");
    symlinkSync(path.join(repo, "notes.md"), path.join(worktree, "node_modules"));
    await tasks.add({ id, title: id, status });
    const state = { id, project: "demo", task: id, root: repo, worktree, branch: `builder/${id}`, phase: "finished", landed: true, sandboxDeleted: true, ...extra };
    const dir = path.join(stateDir(env), "builders", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "state.json"), `${JSON.stringify(state)}\n`);
    return state;
  };
  return { home, repo, env, git, builder };
}

test("a done task's builder loses its worktree once its sandbox is gone, and keeps its branch", async (t) => {
  const { env, git, builder } = await setup(t);
  const state = await builder("merged");
  assert.equal(await removeSettledWorktree(state, env), "removed");
  assert.equal(existsSync(state.worktree), false);
  assert.doesNotMatch(git("worktree", "list"), /temmo-wt-merged/);
  assert.match(git("branch", "--list", "builder/merged"), /builder\/merged/);
});

test("a task in review, blocked or building, a live sandbox or a dirty tree keeps its worktree", async (t) => {
  const { env, builder } = await setup(t);
  const cases = [
    [await builder("in-review", { status: "review" }), "kept"],
    [await builder("blocked", { status: "blocked" }), "kept"],
    [await builder("running", { phase: "running" }), "kept"],
    [await builder("sandbox-left", { sandboxDeleted: false }), "kept"],
    [await builder("no-task", { task: "missing" }), "kept"],
  ];
  const dirty = await builder("dirty");
  writeFileSync(path.join(dirty.worktree, "notes.md"), "edited\n");
  cases.push([dirty, "dirty"]);
  const untracked = await builder("untracked");
  writeFileSync(path.join(untracked.worktree, "scratch.txt"), "left behind\n");
  cases.push([untracked, "dirty"]);
  for (const [state, outcome] of cases) {
    assert.equal(await removeSettledWorktree(state, env), outcome, state.id);
    assert.equal(existsSync(state.worktree), true, state.id);
  }
});

test("a worktree that is not the builder's own path, or is a protected checkout, is never removed", async (t) => {
  const { home, repo, env, git, builder } = await setup(t);
  const other = path.join(home, "elsewhere");
  git("worktree", "add", "-q", "-b", "builder/elsewhere", other, "main");
  assert.equal(await removeSettledWorktree({ ...(await builder("mismatch")), worktree: other }, env), "mismatch");
  assert.equal(existsSync(other), true);
  symlinkSync(repo, path.join(home, "temmo-wt-checkout"));
  await openTasks("demo", env).add({ id: "checkout", title: "checkout", status: "done" });
  const checkout = { id: "checkout", project: "demo", task: "checkout", root: repo, worktree: path.join(home, "temmo-wt-checkout"), phase: "finished", sandboxDeleted: true };
  assert.equal(await removeSettledWorktree(checkout, env), "protected");
  assert.equal(existsSync(path.join(repo, "notes.md")), true);
});

test("cleanBuilders removes the worktrees of done builders and keeps their state dirs", async (t) => {
  const { env, builder } = await setup(t);
  const done = await builder("swept");
  const review = await builder("waiting", { status: "review" });
  assert.deepEqual(await cleanBuilders(env), []);
  assert.equal(existsSync(done.worktree), false);
  assert.equal(existsSync(path.join(stateDir(env), "builders", "swept", "state.json")), true);
  assert.equal(existsSync(review.worktree), true);
});
