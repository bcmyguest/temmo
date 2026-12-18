import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { copyIncludedFiles, includedFiles, INCLUDE_FILE } from "../lib/worktree-include.ts";
import { tempDir } from "./helpers/tmp.mjs";

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
}

// A repo whose .gitignore hides secrets, with a .worktreeinclude that names some of them.
function repo(t) {
  const root = tempDir(t, "temmo-wtinclude-root-");
  git(root, "init", "--quiet", "--template=", "-b", "main");
  writeFileSync(path.join(root, ".gitignore"), ".env\n.env.*\nconfig/local/\n*.pem\nnode_modules/\n");
  writeFileSync(path.join(root, INCLUDE_FILE), ".env\nconfig/local/\n*.pem\n");
  writeFileSync(path.join(root, "README.md"), "tracked\n");
  git(root, "add", ".gitignore", INCLUDE_FILE, "README.md");
  git(root, "commit", "--quiet", "-m", "init");
  writeFileSync(path.join(root, ".env"), "SECRET=1\n");
  writeFileSync(path.join(root, ".env.staging"), "NOT_LISTED=1\n");
  mkdirSync(path.join(root, "config", "local"), { recursive: true });
  writeFileSync(path.join(root, "config", "local", "db.json"), "{}\n");
  writeFileSync(path.join(root, "node_modules-note"), "x\n");
  mkdirSync(path.join(root, "node_modules"));
  writeFileSync(path.join(root, "node_modules", "dep.js"), "x\n");
  writeFileSync(path.join(root, "notes.txt"), "untracked, not ignored\n");
  // Tracked despite the pattern: git already has it, so it is not copied a second time.
  writeFileSync(path.join(root, "cert.pem"), "PEM\n");
  git(root, "add", "-f", "cert.pem");
  git(root, "commit", "--quiet", "-m", "pem");
  writeFileSync(path.join(root, "key.pem"), "KEY\n");
  return root;
}

test("includedFiles lists only gitignored files that .worktreeinclude matches, nested paths included", async (t) => {
  const root = repo(t);
  assert.deepEqual(await includedFiles(root), [".env", "config/local/db.json", "key.pem"]);
});

test("includedFiles is empty when the repo has no .worktreeinclude", async (t) => {
  const root = repo(t);
  git(root, "rm", "--quiet", INCLUDE_FILE);
  git(root, "commit", "--quiet", "-m", "drop include");
  assert.deepEqual(await includedFiles(root), []);
});

test("includedFiles fails loudly outside a git repo rather than copying nothing", async (t) => {
  const dir = tempDir(t, "temmo-wtinclude-plain-");
  writeFileSync(path.join(dir, INCLUDE_FILE), ".env\n");
  await assert.rejects(includedFiles(dir), /git ls-files failed/);
});

test("copyIncludedFiles copies each matched file into the worktree with its mode, and never overwrites", async (t) => {
  const root = repo(t);
  const wt = tempDir(t, "temmo-wtinclude-tree-");
  const copied = await copyIncludedFiles(root, wt);
  assert.deepEqual(copied, [".env", "config/local/db.json", "key.pem"]);
  assert.equal(readFileSync(path.join(wt, ".env"), "utf8"), "SECRET=1\n");
  assert.equal(readFileSync(path.join(wt, "config", "local", "db.json"), "utf8"), "{}\n");
  assert.equal(existsSync(path.join(wt, ".env.staging")), false);
  assert.equal(existsSync(path.join(wt, "node_modules")), false);
  assert.equal(existsSync(path.join(wt, "cert.pem")), false, "a tracked file is not copied");
  // A file that is already in the worktree keeps its contents.
  writeFileSync(path.join(wt, ".env"), "KEPT=1\n");
  await copyIncludedFiles(root, wt);
  assert.equal(readFileSync(path.join(wt, ".env"), "utf8"), "KEPT=1\n");
});

test("copyIncludedFiles keeps a secret's permission bits", async (t) => {
  const root = repo(t);
  const wt = tempDir(t, "temmo-wtinclude-mode-");
  const { chmodSync } = await import("node:fs");
  chmodSync(path.join(root, "key.pem"), 0o600);
  await copyIncludedFiles(root, wt);
  assert.equal(statSync(path.join(wt, "key.pem")).mode & 0o777, 0o600);
});

test("copyIncludedFiles does nothing without a .worktreeinclude", async (t) => {
  const root = repo(t);
  git(root, "rm", "--quiet", INCLUDE_FILE);
  git(root, "commit", "--quiet", "-m", "drop include");
  const wt = tempDir(t, "temmo-wtinclude-none-");
  assert.deepEqual(await copyIncludedFiles(root, wt), []);
  assert.equal(existsSync(path.join(wt, ".env")), false);
});
