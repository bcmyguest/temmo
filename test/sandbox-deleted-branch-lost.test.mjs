// A commit on a branch the sandbox deletes reaches no ref, so the work check's refs miss it: before the fix the last
// close and the hourly sweep deleted the sandbox with the commit still in it. HEAD's reflog names it, so the check now
// keeps the sandbox (and tells the operator) until the host has the commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { harnessSandboxName, sandboxLabels } from "../lib/sandbox.ts";
import { sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const BOX = harnessSandboxName("claude", "demo");
const LABELS = sandboxLabels({ project: "demo", kind: "session", owner: "claude-demo" });

function lab(t) {
  const home = tempDir(t, "temmo-deleted-branch-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".claude"));
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: FAKE, TEMMO_CLAUDE_BIN: claude,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [] }));
  const read = () => JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8"));
  return { home, root, env, git, read, logs: [], work: path.join(home, "sandboxes", BOX, "work") };
}

const open = (l, id = "claude#1") => createClaudeSandbox({ env: l.env }).open({ project: "demo", cwd: l.root, home: l.home, id, log: (m) => l.logs.push(m) });
const names = (l) => l.read().sandboxes.map((s) => s.name);
const sweepAll = (l) => sweepOrphanSandboxes({ openshell: FAKE, env: l.env, live: { builder: () => false, project: () => false }, log: (m) => l.logs.push(m) });
const hasCommit = (repo, sha) => { try { execFileSync("git", ["-C", repo, "cat-file", "-t", sha], { encoding: "utf8" }); return true; } catch { return false; } };

/** Commits on a branch `side`, then deletes the branch: the commit reaches no ref, and the worktree stays clean. */
function orphanedCommit(l, dir) {
  l.git(dir, "checkout", "--quiet", "-b", "side");
  l.git(dir, "commit", "--quiet", "--allow-empty", "-m", "on a branch the sandbox deletes");
  const sha = l.git(dir, "rev-parse", "side");
  l.git(dir, "checkout", "--quiet", "main");
  l.git(dir, "branch", "-D", "side");
  assert.equal(l.git(dir, "status", "--porcelain"), "", "the copy looks clean");
  return sha;
}

test("the last close keeps the sandbox and tells the operator when its copy holds a commit on a branch the sandbox deleted", async (t) => {
  const l = lab(t);
  const box = await open(l);
  const sha = orphanedCommit(l, path.join(l.work, "repo"));
  assert.equal(hasCommit(l.root, sha), false, "the host does not have the commit yet");
  const told = [];
  assert.equal(await box.close((m) => l.logs.push(m), { tell: (m) => told.push(m) }), true, l.logs.join("\n"));
  assert.deepEqual(names(l), [BOX], l.logs.join("\n"));
  assert.match(l.logs.join("\n"), new RegExp(`kept sandbox ${BOX}`));
  assert.match(l.logs.join("\n"), /deleted branch side/);
  assert.equal(told.length, 1, l.logs.join("\n"));
  for (const part of [BOX, "/sandbox/work/repo", "deleted branch side", sha.slice(0, 8)]) assert.match(told[0], new RegExp(part));
  assert.ok(existsSync(path.join(l.work, "repo", ".git")), "the copy is still there to copy out");
  assert.equal(hasCommit(path.join(l.work, "repo"), sha), true, "the commit is still in the sandbox copy");
  l.git(l.root, "fetch", "--quiet", path.join(l.work, "repo"), sha);
  assert.deepEqual((await sweepAll(l)).destroyed, [BOX], l.logs.at(-1));
});

test("the hourly sweep keeps a sandbox whose other copy holds a commit on a branch it deleted, and destroys it once the host has the commit", async (t) => {
  const l = lab(t);
  const box = await open(l);
  const other = path.join(l.work, "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  const sha = orphanedCommit(l, other);
  assert.equal(await box.close((m) => l.logs.push(m)), true, l.logs.join("\n"));
  assert.deepEqual(names(l), [BOX], l.logs.join("\n"));
  const kept = await sweepAll(l);
  assert.deepEqual(kept.kept, [BOX], l.logs.at(-1));
  assert.match(l.logs.at(-1), /deleted branch side/);
  l.git(l.root, "fetch", "--quiet", other, sha);
  assert.deepEqual((await sweepAll(l)).destroyed, [BOX], l.logs.at(-1));
});

test("a commit that an amend replaced does not keep the sandbox", async (t) => {
  const l = lab(t);
  const box = await open(l);
  const other = path.join(l.work, "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  l.git(other, "checkout", "--quiet", "-b", "side");
  l.git(other, "commit", "--quiet", "--allow-empty", "-m", "first wording");
  l.git(other, "checkout", "--quiet", "main");
  l.git(other, "checkout", "--quiet", "side");
  l.git(other, "commit", "--quiet", "--amend", "--allow-empty", "-m", "second wording");
  l.git(l.root, "fetch", "--quiet", other, "side");
  assert.equal(await box.close((m) => l.logs.push(m)), true, l.logs.join("\n"));
  assert.deepEqual(names(l), [], l.logs.join("\n"));
});
