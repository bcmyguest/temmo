// While the deploy link points at a tree other than the host checkout, the operator hears it once and the UI counts what main has that the tree lacks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pointLink } from "../lib/deploy-tree.ts";
import { deploy } from "../lib/land-cli.ts";
import { writeLastDeploy } from "../lib/land.ts";
import { deployHold } from "../web/server/deploy-hold.ts";
import { tempDir } from "./helpers/tmp.mjs";

const SHA = "1".repeat(40);
const MINUTE = 60_000;

function fixture(t) {
  const root = realpathSync(tempDir(t, "updates-paused-"));
  const host = join(root, "ai-collab"), tree = join(root, "feature");
  for (const dir of [host, tree]) mkdirSync(dir);
  const env = { PATH: process.env.PATH, HOME: root, TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config") };
  return { root, host, tree, env };
}

function hold(env, tree, ref = "feat/x", sha = SHA) {
  pointLink(env, tree);
  writeLastDeploy(env, { status: "deployed", ref, tree, sha });
}

// One auto-deploy tick. Every tick is a new process on the host, so nothing carries over but the state directory.
async function tick(env, host, publish) {
  const sent = [];
  let errors = "";
  const run = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "symbolic-ref" ? "main\n" : `${SHA}\n`, stderr: "" });
  const status = await deploy(["--if-moved"], {
    env, run, hostCheckout: host, npm: ["npm"], inflight: async () => [], out: { write() {} }, err: { write: (text) => { errors += text; } },
    publish: publish ?? (async (line) => { sent.push(line); }),
  });
  return { status, sent, errors };
}

test("a hold sends one message that names the tree and the way back, and later ticks stay quiet", async (t) => {
  const { env, host, tree } = fixture(t);
  hold(env, tree);
  const first = await tick(env, host);
  assert.equal(first.sent.length, 1);
  assert.match(first.sent[0], /feat\/x/);
  assert.match(first.sent[0], /temmo deploy --main/);
  assert.deepEqual((await tick(env, host)).sent, []);
});

test("a link pinned by hand, with no deploy record, still sends the message", async (t) => {
  const { env, host, tree } = fixture(t);
  pointLink(env, tree);
  const { sent } = await tick(env, host);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes(tree));
});

test("returning to main ends the hold, so the next hold sends its own message", async (t) => {
  const { env, host, tree } = fixture(t);
  hold(env, tree);
  await tick(env, host);
  hold(env, host, "main");
  assert.deepEqual((await tick(env, host)).sent.filter((line) => /paused/.test(line)), []);
  hold(env, tree);
  assert.equal((await tick(env, host)).sent.length, 1);
});

test("temmo deploy --main ends the hold at once, with no tick between it and the next hold", async (t) => {
  const { env, host, tree } = fixture(t);
  hold(env, tree);
  await tick(env, host);
  const run = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "symbolic-ref" ? "main\n" : file === "git" && argv[0] === "status" ? "" : `${SHA}\n`, stderr: "" });
  const back = await deploy(["--main"], { env, run, hostCheckout: host, npm: ["npm"], inflight: async () => [], out: { write() {} }, err: { write() {} }, publish: async () => {} });
  assert.equal(back, 0);
  hold(env, tree);
  assert.equal((await tick(env, host)).sent.length, 1);
});

test("a message the bus refused is sent by the next tick; one that reached some projects is not repeated", async (t) => {
  const { env, host, tree } = fixture(t);
  hold(env, tree);
  const refused = await tick(env, host, async () => { throw new Error("bus down"); });
  assert.equal(refused.status, 0);
  assert.match(refused.errors, /bus down/);
  const partly = await tick(env, host, async () => { throw Object.assign(new Error("one refused"), { delivered: 1 }); });
  assert.match(partly.errors, /one refused/);
  assert.deepEqual((await tick(env, host)).sent, []);
});

// A bare origin, the host checkout behind it, and a linked worktree of the host at its first commit.
function repos({ root, host, tree }) {
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: root } }).trim();
  const origin = join(root, "origin.git"), author = join(root, "author");
  mkdirSync(author);
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(author, "init", "--quiet", "-b", "main");
  git(author, "remote", "add", "origin", origin);
  const merge = (name) => {
    writeFileSync(join(author, name), name);
    git(author, "add", name);
    git(author, "commit", "--quiet", "-m", name);
    git(author, "push", "--quiet", "origin", "main");
    return git(author, "rev-parse", "HEAD");
  };
  const base = merge("base");
  git(root, "clone", "--quiet", origin, host);
  git(host, "worktree", "add", "--quiet", "--force", "--detach", tree, base);
  return { base, merge };
}

test("the UI counts the commits on origin/main that the deployed tree lacks, and fetches at most once per 5 minutes", async (t) => {
  const paths = fixture(t);
  const { env, host, tree } = paths;
  const { base, merge } = repos(paths);
  let clock = 0;
  const holds = deployHold(env, { now: () => clock });
  pointLink(env, host);
  assert.equal(await holds.refresh(), false);
  assert.equal(holds.view(), undefined);

  hold(env, tree, "feat/x", base);
  const place = `feat/x ${base.slice(0, 12)}`;
  assert.deepEqual(holds.view(), { place }, "paused shows before the count is known");
  merge("one");
  merge("two");
  assert.equal(await holds.refresh(), true);
  assert.deepEqual(holds.view(), { place, subject: "base", behind: 2 });

  merge("three");
  clock = 4 * MINUTE;
  assert.equal(await holds.refresh(), false);
  assert.equal(holds.view().behind, 2);
  clock = 5 * MINUTE;
  assert.equal(await holds.refresh(), true);
  assert.equal(holds.view().behind, 3);

  pointLink(env, host);
  assert.equal(holds.view(), undefined);
});

test("a tree the record does not name counts from its own HEAD; one git cannot read shows no count", async (t) => {
  const paths = fixture(t);
  const { env, tree, root } = paths;
  const { merge } = repos(paths);
  merge("one");
  pointLink(env, tree);
  const holds = deployHold(env);
  await holds.refresh();
  assert.deepEqual(holds.view(), { place: tree, subject: "base", behind: 1 });
  const plain = join(root, "plain");
  mkdirSync(plain);
  pointLink(env, plain);
  await holds.refresh();
  assert.deepEqual(holds.view(), { place: plain });
});
