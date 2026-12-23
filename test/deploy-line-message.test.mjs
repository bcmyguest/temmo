// The deploy line names what landed by its commit message; the branch and sha follow in brackets, and "detached" never shows.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DROP_IN, bootWarning } from "../lib/deploy-tree.ts";
import { deploy } from "../lib/land-cli.ts";
import { readLastDeploy } from "../lib/land.ts";
import { PACKAGE_NAME, SERVICE_ROLES, serviceName } from "../lib/names.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Real git on scratch repos; npm, systemctl, systemd-run and node only report success.
function lab(t) {
  const root = realpathSync(tempDir(t, "deploy-line-"));
  const env = { PATH: process.env.PATH, HOME: root, TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"), TEMMO_RUNNER_SOCKET: join(root, "none.sock") };
  for (const role of SERVICE_ROLES) {
    const dir = join(root, "config", "systemd", "user", `${serviceName(role)}.service.d`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, DROP_IN), "[Service]\n");
  }
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env }).trim();
  const author = join(root, "author"), host = join(root, "ai-collab");
  mkdirSync(author);
  git(author, "init", "--quiet", "-b", "main");
  writeFileSync(join(author, "package.json"), JSON.stringify({ name: PACKAGE_NAME }));
  git(author, "add", ".");
  const commit = (subject) => { git(author, "commit", "--quiet", "--allow-empty", "-m", subject, "-m", "Body text."); return git(author, "rev-parse", "HEAD"); };
  const base = commit("chore: base");
  git(root, "clone", "--quiet", author, host);
  const run = async (file, argv, { cwd } = {}) => {
    if (file !== "git") return { status: 0, stdout: "", stderr: "" };
    const { status, stdout, stderr } = spawnSync("git", argv, { cwd, env, encoding: "utf8" });
    return { status, stdout, stderr };
  };
  const ship = async (...args) => {
    const sent = [];
    let output = "";
    const status = await deploy(args, { env, run, hostCheckout: host, npm: ["npm"], inflight: async () => [], out: { write: (text) => { output += text; } }, err: { write: (text) => { output += text; } }, publish: async (line) => { sent.push(line); } });
    assert.equal(status, 0, output);
    return sent;
  };
  return { root, env, git, host, commit, base, ship };
}
const short = (sha) => sha.slice(0, 12);

test("a main deploy names the newest commit and counts the rest", async (t) => {
  const { commit, base, ship } = lab(t);
  const one = commit("fix(chat): keep the draft");
  assert.deepEqual(await ship(), [`deployed "fix(chat): keep the draft" (${short(base)}..${short(one)})`]);
  commit("feat: two");
  const three = commit("feat: three");
  assert.deepEqual(await ship(), [`deployed "feat: three" and 1 more (${short(one)}..${short(three)})`]);
});

test("a detached worktree is named by its commit message, in the deploy line, the skip and the hold message", async (t) => {
  const { root, env, git, host, base, commit, ship } = lab(t);
  commit("feat: on main");
  await ship();
  const tree = join(root, "tree");
  git(host, "worktree", "add", "--quiet", "--detach", tree, base);
  const name = `"chore: base" (${short(base)})`;
  const warning = bootWarning(tree);
  // The scratch tree is under /tmp unless TMPDIR moves it, so its line also carries the reboot warning.
  assert.deepEqual(await ship("--from", tree), [`deployed ${name}${warning && `; ${warning}`}`]);
  assert.equal(readLastDeploy(env).subject, "chore: base");
  assert.match((await ship("--if-moved"))[0], /^updates paused: "chore: base" \([0-9a-f]{12}\) is deployed/);
  assert.deepEqual(await ship(), [`skipped: ${name} is deployed; run temmo deploy --main to return`]);
  assert.equal(readLastDeploy(env).subject, "chore: base", "a skip keeps the running tree's message");
  assert.match((await ship("--main"))[0], /^deployed "feat: on main" \(main [0-9a-f]{12}\)$/);
});

test("a branch keeps its name beside the sha, and a long message is cut for the notification", async (t) => {
  const { git, host, ship, env } = lab(t);
  git(host, "checkout", "--quiet", "-b", "feat/x");
  git(host, "commit", "--quiet", "--allow-empty", "-m", "x".repeat(300));
  const sha = git(host, "rev-parse", "HEAD");
  git(host, "checkout", "--quiet", "main");
  assert.deepEqual(await ship("--from", "feat/x"), [`deployed "${"x".repeat(119)}…" (feat/x ${short(sha)})`]);
  assert.equal(JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), "utf8")).ref, "feat/x");
});
