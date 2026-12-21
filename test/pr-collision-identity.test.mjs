import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execRun } from "../lib/land.ts";
import { mergeSequenceOk, resolveMergeOrder } from "../lib/pr-collision.ts";
import { hermeticGit } from "./helpers/global-setup.mjs";
import { tempDir } from "./helpers/tmp.mjs";

function git(env, cwd, args) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function runFor(env) {
  return (file, argv, options = {}) => execRun(file, argv, { ...options, env: { ...env, ...options.env } });
}

function identEnv(root) {
  const env = { ...process.env, HOME: root, PATH: process.env.PATH };
  hermeticGit(env, root);
  return env;
}

function noIdentEnv(root) {
  const env = { ...process.env, HOME: root, PATH: process.env.PATH };
  const file = join(root, "gitconfig-noident");
  writeFileSync(file, "[user]\n\tuseConfigOnly = true\n[commit]\n\tgpgsign = false\n");
  env.GIT_CONFIG_GLOBAL = file;
  env.GIT_CONFIG_NOSYSTEM = "1";
  delete env.GIT_AUTHOR_NAME;
  delete env.GIT_AUTHOR_EMAIL;
  delete env.GIT_COMMITTER_NAME;
  delete env.GIT_COMMITTER_EMAIL;
  return env;
}

function initRepo(root) {
  const env = identEnv(root);
  git(env, root, ["init", "-q", "--bare", "-b", "main", "origin.git"]);
  git(env, root, ["clone", "-q", join(root, "origin.git"), "work"]);
  const cwd = join(root, "work");
  writeFileSync(join(cwd, "shared.txt"), "base\n");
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

test("merge order still resolves when the checkout has no git identity", async (t) => {
  const root = tempDir(t, "temmo-pr-collision-noident-");
  const { env, cwd } = initRepo(root);
  const head7 = branchWith(env, cwd, "a", { "solo.txt": "seven\n" });
  const head8 = branchWith(env, cwd, "b", { "other.txt": "eight\n" });
  const main = git(env, cwd, ["rev-parse", "origin/main"]);
  const bare = noIdentEnv(root);
  const probe = spawnSync("git", ["-C", cwd, "commit-tree", `${main}^{tree}`, "-p", main, "-m", "probe"], {
    env: bare,
    encoding: "utf8",
  });
  if (probe.error) throw probe.error;
  assert.equal(probe.status, 128, probe.stderr);
  const scope = { run: runFor(bare), cwd };
  const heads = new Map([[7, head7], [8, head8]]);
  const prs = [{ number: 7, headSha: head7 }, { number: 8, headSha: head8 }];
  assert.equal(await mergeSequenceOk(scope, main, [7, 8], heads), true);
  assert.deepEqual(
    await resolveMergeOrder(scope, main, prs, [{ a: 7, b: 8, sameFiles: [], gitConflict: true }]),
    [7, 8],
  );
});
