import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execRun } from "../lib/land.ts";
import {
  collisionMatrixCached,
  computeCollisionMatrix,
  mergeSequenceOk,
  pairGitConflict,
  pickMergeOrder,
  prChangedFiles,
  resetCollisionCache,
  resolveMergeOrder,
} from "../lib/pr-collision.ts";
import { hermeticGit } from "./helpers/global-setup.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

function repoEnv(root) {
  const env = { ...process.env, PATH: process.env.PATH, HOME: root };
  hermeticGit(env, root);
  return env;
}

function git(env, cwd, args) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function runFor(env) {
  return (file, argv, options = {}) => execRun(file, argv, { ...options, env: { ...env, ...options.env } });
}

function initRepo(root) {
  const env = repoEnv(root);
  git(env, root, ["init", "-q", "--bare", "-b", "main", "origin.git"]);
  git(env, root, ["clone", "-q", join(root, "origin.git"), "work"]);
  const cwd = join(root, "work");
  writeFileSync(join(cwd, "shared.txt"), "base\n");
  writeFileSync(join(cwd, "solo.txt"), "only-main\n");
  git(env, cwd, ["add", "."]);
  git(env, cwd, ["commit", "-q", "-m", "main"]);
  git(env, cwd, ["push", "-q", "origin", "main"]);
  return { env, cwd };
}

function branchWith(env, cwd, name, files) {
  git(env, cwd, ["checkout", "-q", "main"]);
  git(env, cwd, ["checkout", "-q", "-b", name]);
  for (const [file, body] of Object.entries(files)) writeFileSync(join(cwd, file), body);
  git(env, cwd, ["add", "."]);
  git(env, cwd, ["commit", "-q", "-m", name]);
  const sha = git(env, cwd, ["rev-parse", "HEAD"]);
  git(env, cwd, ["push", "-q", "origin", name]);
  git(env, cwd, ["checkout", "-q", "main"]);
  git(env, cwd, ["fetch", "-q", "origin", sha]);
  return sha;
}

test("pairwise matrix marks shared files and git conflicts from merge-tree", async (t) => {
  const root = tempDir(t, "temmo-pr-collision-");
  const { env, cwd } = initRepo(root);
  const run = runFor(env);
  const head7 = branchWith(env, cwd, "pr7", { "shared.txt": "from-seven\n" });
  const head9 = branchWith(env, cwd, "pr9", { "shared.txt": "from-nine\n" });
  const head3 = branchWith(env, cwd, "pr3", { "other.txt": "solo branch\n" });
  const scope = { run, cwd };
  assert.deepEqual(await prChangedFiles(scope, head7), ["shared.txt"]);
  assert.deepEqual(await prChangedFiles(scope, head9), ["shared.txt"]);
  assert.deepEqual(await prChangedFiles(scope, head3), ["other.txt"]);
  const main = git(env, cwd, ["rev-parse", "origin/main"]);
  assert.equal(await pairGitConflict(scope, main, head7, head9), true);
  assert.equal(await pairGitConflict(scope, main, head7, head3), false);
  const matrix = await computeCollisionMatrix(scope, [
    { number: 7, headSha: head7 },
    { number: 9, headSha: head9 },
    { number: 3, headSha: head3 },
  ]);
  const by = (x, y) => {
    const [a, b] = x < y ? [x, y] : [y, x];
    return matrix.pairs.find(p => p.a === a && p.b === b);
  };
  assert.deepEqual(by(7, 9)?.sameFiles, ["shared.txt"]);
  assert.equal(by(7, 9)?.gitConflict, true);
  assert.deepEqual(by(7, 3)?.sameFiles, []);
  assert.equal(by(7, 3)?.gitConflict, false);
  assert.equal(matrix.mergeOrder, null);
});

test("resolveMergeOrder finds an order when only non-conflicting PRs clash in files", async (t) => {
  const root = tempDir(t, "temmo-pr-order-");
  const { env, cwd } = initRepo(root);
  const run = runFor(env);
  const scope = { run, cwd };
  const head7 = branchWith(env, cwd, "a", { "solo.txt": "seven\n" });
  const head8 = branchWith(env, cwd, "b", { "other.txt": "eight\n" });
  const main = git(env, cwd, ["rev-parse", "origin/main"]);
  const matrix = await computeCollisionMatrix(scope, [{ number: 7, headSha: head7 }, { number: 8, headSha: head8 }]);
  assert.equal(matrix.pairs[0].gitConflict, false);
  assert.deepEqual(matrix.mergeOrder, [7, 8]);
  assert.equal(await mergeSequenceOk(scope, main, [7, 8], new Map([[7, head7], [8, head8]])), true);
  assert.deepEqual(await resolveMergeOrder(scope, main, [{ number: 7, headSha: head7 }, { number: 8, headSha: head8 }], matrix.pairs), [7, 8]);
});

test("collisionMatrixCached reuses the matrix until a PR head changes", async (t) => {
  const root = tempDir(t, "temmo-pr-cache-");
  const { env, cwd } = initRepo(root);
  const head7 = branchWith(env, cwd, "c", { "solo.txt": "cached\n" });
  const head8 = branchWith(env, cwd, "d", { "other.txt": "cached2\n" });
  let fetches = 0;
  const run = async (file, argv, options) => {
    if (file === "git" && argv.includes("fetch")) fetches += 1;
    return runFor(env)(file, argv, options);
  };
  const scope = { run, cwd, now: () => 1_000 };
  resetCollisionCache();
  const prs = [{ number: 7, headSha: head7 }, { number: 8, headSha: head8 }];
  const first = await collisionMatrixCached(scope, prs);
  const second = await collisionMatrixCached(scope, prs);
  assert.equal(first.pairs.length, 1);
  assert.deepEqual(second.pairs, first.pairs);
  const seen = fetches;
  await until(() => fetches === seen, "cache should not refetch");
  assert.equal(fetches, seen);
  resetCollisionCache();
});

test("keeps pair without gitConflict when merge-tree cannot run", async (t) => {
  const sha1 = "a".repeat(40);
  const sha2 = "b".repeat(40);
  const scope = {
    run: async (file, argv) => {
      if (file === "git" && argv.includes("fetch")) return { status: 0, stdout: "", stderr: "" };
      if (file === "git" && argv.includes("rev-parse")) return { status: 0, stdout: "f".repeat(40), stderr: "" };
      if (file === "git" && argv.includes("merge-tree")) return { status: 1, stdout: "", stderr: "nope" };
      if (file === "git" && argv.includes("diff")) return { status: 0, stdout: "shared.ts", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    },
    cwd: "/tmp",
  };
  const matrix = await computeCollisionMatrix(scope, [{ number: 1, headSha: sha1 }, { number: 2, headSha: sha2 }]);
  assert.equal(matrix.pairs.length, 1);
  assert.equal(matrix.pairs[0].gitConflict, undefined);
  assert.deepEqual(matrix.pairs[0].sameFiles, ["shared.ts"]);
  assert.equal(matrix.mergeOrder, null);
  assert.equal(pickMergeOrder([1, 2], matrix.pairs), null);
  assert.equal(await resolveMergeOrder(scope, "f".repeat(40), [{ number: 1, headSha: sha1 }, { number: 2, headSha: sha2 }], matrix.pairs), null);
});

test("records sameFiles null when a PR file list could not be read", async (t) => {
  const root = tempDir(t, "temmo-pr-files-unknown-");
  const { env, cwd } = initRepo(root);
  const run = runFor(env);
  const head7 = branchWith(env, cwd, "e", { "solo.txt": "seven\n" });
  const head8 = branchWith(env, cwd, "f", { "other.txt": "eight\n" });
  const badSha = "0".repeat(40);
  const scope = { run, cwd };
  const matrix = await computeCollisionMatrix(scope, [
    { number: 7, headSha: head7 },
    { number: 8, headSha: badSha },
  ]);
  const pair = matrix.pairs.find(p => p.a === 7 && p.b === 8);
  assert.equal(pair?.sameFiles, null);
  assert.equal(pair?.gitConflict, undefined);
  assert.equal(matrix.mergeOrder, null);
});
