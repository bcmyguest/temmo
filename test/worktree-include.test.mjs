import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { copyIncludedFiles, includedFiles } from "../lib/worktree-include.ts";
import { setupWorktree } from "../lib/worktree-setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

function git(cwd, args) {
  return execFileSync("git", ["-c", "user.name=temmo-test", "-c", "user.email=temmo-test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

// A repo whose .gitignore hides .env, certs/ and keep.txt (tracked before the ignore rule), with a .worktreeinclude that names them.
function repo(t) {
  const root = tempDir(t, "temmo-wtinc-root-");
  git(root, ["init", "--quiet", "-b", "main"]);
  writeFileSync(path.join(root, ".gitignore"), ".env\ncerts/\nkeep.txt\nnode_modules/\n");
  writeFileSync(path.join(root, "README.md"), "x\n");
  writeFileSync(path.join(root, "keep.txt"), "tracked\n");
  git(root, ["add", "-A"]);
  git(root, ["add", "-f", "keep.txt"]);
  git(root, ["commit", "--quiet", "-m", "init"]);
  writeFileSync(path.join(root, ".worktreeinclude"), ".env\ncerts/\nkeep.txt\n");
  writeFileSync(path.join(root, ".env"), "TOKEN=secret\n", { mode: 0o600 });
  mkdirSync(path.join(root, "certs", "local"), { recursive: true });
  writeFileSync(path.join(root, "certs", "local", "dev.pem"), "PEM\n");
  writeFileSync(path.join(root, "unlisted.env"), "nope\n");
  return root;
}

test("includedFiles lists the gitignored untracked files that .worktreeinclude matches, and no tracked ones", async (t) => {
  const root = repo(t);
  const found = await includedFiles(root);
  assert.deepEqual(found.sort(), [".env", "certs/local/dev.pem"]);
});

test("without a .worktreeinclude nothing is copied", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-wtinc-tree-");
  rmFile(path.join(root, ".worktreeinclude"));
  assert.deepEqual(await includedFiles(root), []);
  assert.deepEqual(await copyIncludedFiles(root, tree), []);
  assert.equal(existsSync(path.join(tree, ".env")), false);
});

function rmFile(file) {
  execFileSync("rm", ["-f", file]);
}

test("copyIncludedFiles copies the matched files into the worktree with their modes, never overwriting one there", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-wtinc-tree-");
  writeFileSync(path.join(tree, ".env"), "already here\n");
  const copied = await copyIncludedFiles(root, tree);
  assert.deepEqual(copied, ["certs/local/dev.pem"]);
  assert.equal(readFileSync(path.join(tree, ".env"), "utf8"), "already here\n", "an existing file is left alone");
  assert.equal(readFileSync(path.join(tree, "certs", "local", "dev.pem"), "utf8"), "PEM\n");
  assert.equal(existsSync(path.join(tree, "unlisted.env")), false);
  assert.equal(existsSync(path.join(tree, "keep.txt")), false, "a tracked file is not copied on top of the checkout");
});

test("copyIncludedFiles keeps a copied file's mode", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-wtinc-tree-");
  await copyIncludedFiles(root, tree);
  assert.equal(statSync(path.join(tree, "certs", "local", "dev.pem")).mode & 0o777, statSync(path.join(root, "certs", "local", "dev.pem")).mode & 0o777);
});

test("included files are in a new worktree before its setup script runs", async (t) => {
  const root = repo(t);
  const tree = tempDir(t, "temmo-wtinc-tree-");
  mkdirSync(path.join(root, ".cursor"), { recursive: true });
  writeFileSync(path.join(root, ".cursor", "worktrees.json"), JSON.stringify({ "setup-worktree": ["test -f .env && test -f certs/local/dev.pem && echo ready > setup-ran"] }));
  await copyIncludedFiles(root, tree);
  const setup = await setupWorktree(tree, root);
  assert.equal(setup.ok, true, setup.detail);
  assert.equal(readFileSync(path.join(tree, "setup-ran"), "utf8"), "ready\n");
});
