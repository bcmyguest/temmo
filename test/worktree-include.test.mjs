import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import { copyWorktreeInclude, includedFiles } from "../lib/worktree-include.ts";
import { tempDir } from "./helpers/tmp.mjs";

function repo(t) {
  const root = tempDir(t, "temmo-winc-root-");
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-q");
  // .env, *.pem and local/ are gitignored; tracked.env is tracked; notignored.json matches the include file only.
  writeFileSync(path.join(root, ".gitignore"), ".env\n*.pem\nlocal/\n");
  writeFileSync(path.join(root, ".worktreeinclude"), ".env\n*.pem\nlocal/\ntracked.env\nnotignored.json\n");
  writeFileSync(path.join(root, "tracked.env"), "tracked\n");
  writeFileSync(path.join(root, "notignored.json"), "{}\n");
  git("add", ".gitignore", ".worktreeinclude", "tracked.env", "notignored.json");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  writeFileSync(path.join(root, ".env"), "TOKEN=secret\n", { mode: 0o600 });
  writeFileSync(path.join(root, "key.pem"), "PEM\n");
  mkdirSync(path.join(root, "local", "deep"), { recursive: true });
  writeFileSync(path.join(root, "local", "deep", "cert"), "C\n");
  writeFileSync(path.join(root, "other.pem.txt"), "not matched\n");
  writeFileSync(path.join(root, "tracked.env"), "changed\n");
  return root;
}

test("includedFiles is the gitignored, untracked files the include file matches", async (t) => {
  const root = repo(t);
  assert.deepEqual(await includedFiles(root), [".env", "key.pem", "local/deep/cert"]);
});

test("a repo with no .worktreeinclude has no included files and copies nothing", async (t) => {
  const root = tempDir(t, "temmo-winc-none-");
  const tree = tempDir(t, "temmo-winc-tree-");
  writeFileSync(path.join(root, ".env"), "x\n");
  assert.deepEqual(await includedFiles(root), []);
  assert.deepEqual(await copyWorktreeInclude(root, tree), []);
  assert.equal(existsSync(path.join(tree, ".env")), false);
});

test("copyWorktreeInclude copies the included files into a new worktree and keeps their modes", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-winc-tree-");
  const copied = await copyWorktreeInclude(root, tree);
  assert.deepEqual(copied, [".env", "key.pem", "local/deep/cert"]);
  assert.equal(readFileSync(path.join(tree, ".env"), "utf8"), "TOKEN=secret\n");
  assert.equal(readFileSync(path.join(tree, "local", "deep", "cert"), "utf8"), "C\n");
  assert.equal(statSync(path.join(tree, ".env")).mode & 0o777, 0o600);
  assert.equal(existsSync(path.join(tree, "tracked.env")), false, "a tracked file is not copied");
  assert.equal(existsSync(path.join(tree, "notignored.json")), false, "a file that is not gitignored is not copied");
  assert.equal(existsSync(path.join(tree, "other.pem.txt")), false, "an unmatched file is not copied");
});

test("copyWorktreeInclude leaves a file the worktree already has alone", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-winc-tree-");
  writeFileSync(path.join(tree, ".env"), "already here\n");
  await copyWorktreeInclude(root, tree);
  assert.equal(readFileSync(path.join(tree, ".env"), "utf8"), "already here\n");
});

test("a root that is not a git repository fails loudly instead of copying nothing", async (t) => {
  const root = tempDir(t, "temmo-winc-notgit-");
  writeFileSync(path.join(root, ".worktreeinclude"), ".env\n");
  await assert.rejects(() => includedFiles(root), /git ls-files failed/);
});
