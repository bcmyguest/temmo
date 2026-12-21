// The session panel's Diff tab (web/app/session-diff.tsx) asks /api/thread-diff again whenever the session edits. The
// server answers a repeat from cache, keyed on the worktree's HEAD, index and the browser's activity revision, so a
// second viewer or a reopened tab spawns no git; a new revision, a commit or Refresh (fresh=1) reads the worktree again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { createDiffCache, diffKey, worktreeStamp } from "../web/server/thread-diff.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8798";
const THREAD = "th_" + "1".padStart(16, "0");
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

const git = (cwd, ...args) => execFileSync(REAL_GIT, args, { cwd, encoding: "utf8" }).trim();

/** A project checkout on main with a linked worktree for the thread's branch, which has one commit of its own. */
function repo(home) {
  const root = path.join(home, "project");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, ".gitignore"), ".claude/\n");
  writeFileSync(path.join(root, "app.css"), "a {\n  color: red;\n}\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  const tree = path.join(root, ".claude", "worktrees", "wt");
  git(root, "worktree", "add", "-q", "-b", "feat/diff", tree);
  writeFileSync(path.join(tree, "app.css"), "a {\n  color: blue;\n}\n");
  git(tree, "commit", "-q", "-am", "blue");
  return { root, tree };
}

async function world(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-diff-cache-");
  const { root, tree } = repo(home);
  // git on PATH is a shim that records each run, so a cache hit can be told from a git read.
  const bin = path.join(home, "bin");
  const log = path.join(home, "git.log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${REAL_GIT}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x",
  };
  const thread = { id: THREAD, project: "demo", title: "Diff", worktree: tree, branch: "feat/diff", status: "active", sessions: ["claude#0123456789abcdef"] };
  const store = { list: async () => [thread], get: async () => thread, sync: async () => ({ assigned: [], created: 0 }) };
  const ui = createUi({ cfg: loadConfig(env), env, threadClient: () => store });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");
  const gitRuns = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;
  const diff = async (query) => {
    const response = await ui.threadDiff(new Request(`${base}/api/thread-diff?${new URLSearchParams({ project: "demo", thread: THREAD, ...query })}`, { headers: { Origin: base } }));
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return { text, cache: response.headers.get("X-Diff-Cache"), head: response.headers.get("X-Diff-Head"), base: response.headers.get("X-Diff-Base"), at: Number(response.headers.get("X-Diff-At")) };
  };
  return { root, tree, diff, gitRuns };
}

test("a repeat of the same revision is served from cache without running git", async (t) => {
  const { tree, diff, gitRuns } = await world(t);
  const first = await diff({ rev: "r1" });
  assert.equal(first.cache, "miss");
  assert.match(first.text, /\+ {2}color: blue;/);
  assert.equal(first.head, git(tree, "rev-parse", "HEAD"), "the response names the commit it was read at");
  assert.equal(first.base, "main", "the response names the base ref that resolved, not the first one tried");
  const runs = gitRuns();
  assert.ok(runs > 0);

  const again = await diff({ rev: "r1" });
  assert.equal(again.cache, "hit");
  assert.equal(again.text, first.text);
  assert.equal(again.at, first.at, "a cached answer keeps the time git read it");
  assert.equal(gitRuns(), runs, "a cache hit spawns no git process");
});

test("a new activity revision reads the session's uncommitted edit", async (t) => {
  const { tree, diff, gitRuns } = await world(t);
  await diff({ rev: "r1" });
  writeFileSync(path.join(tree, "app.css"), "a {\n  color: blue;\n  margin: 0;\n}\n");
  writeFileSync(path.join(tree, "new.css"), "b {}\n");
  const runs = gitRuns();
  const edited = await diff({ rev: "r2" });
  assert.equal(edited.cache, "miss");
  assert.ok(gitRuns() > runs);
  assert.match(edited.text, /\+ {2}margin: 0;/);
  assert.match(edited.text, /new\.css/, "untracked files are part of the session's work");
});

test("a commit moves the cache key even when the revision does not", async (t) => {
  const { tree, diff } = await world(t);
  const before = await diff({ rev: "r1" });
  writeFileSync(path.join(tree, "app.css"), "a {\n  color: green;\n}\n");
  git(tree, "commit", "-q", "-am", "green");
  const after = await diff({ rev: "r1" });
  assert.equal(after.cache, "miss");
  assert.notEqual(after.head, before.head);
  assert.match(after.text, /\+ {2}color: green;/);
});

test("Refresh (fresh=1) reads the worktree again and replaces the cached answer", async (t) => {
  const { tree, diff, gitRuns } = await world(t);
  await diff({ rev: "r1" });
  writeFileSync(path.join(tree, "app.css"), "a {\n  color: teal;\n}\n");
  const runs = gitRuns();
  const fresh = await diff({ rev: "r1", fresh: "1" });
  assert.equal(fresh.cache, "miss");
  assert.ok(gitRuns() > runs);
  assert.match(fresh.text, /\+ {2}color: teal;/);
  const next = await diff({ rev: "r1" });
  assert.equal(next.cache, "hit");
  assert.match(next.text, /teal/, "the refreshed answer is the one cached");
});

test("worktreeStamp reads HEAD from a linked worktree, loose or packed refs, and gives up on a non-repo", async (t) => {
  const home = tempDir(t, "temmo-diff-stamp-");
  const { root, tree } = repo(home);
  const loose = await worktreeStamp(tree);
  assert.equal(loose.head, git(tree, "rev-parse", "HEAD"));
  git(root, "pack-refs", "--all");
  const packed = await worktreeStamp(tree);
  assert.equal(packed.head, loose.head, "a branch only in packed-refs still resolves");
  assert.equal((await worktreeStamp(root)).head, git(root, "rev-parse", "HEAD"));
  assert.equal(await worktreeStamp(path.join(home, "missing")), null);
});

test("the cache shares one computation per key, evicts the oldest and forgets a failure", async () => {
  const cache = createDiffCache(2);
  let runs = 0;
  const compute = async () => ({ text: String(++runs), head: "", base: "", at: runs });
  const [a, b] = await Promise.all([cache.get("k1", compute), cache.get("k1", compute)]);
  assert.equal(runs, 1, "concurrent requests for one key share one git read");
  assert.equal(a.diff, b.diff);
  await cache.get("k2", compute);
  await cache.get("k3", compute);
  assert.equal(cache.size, 2);
  assert.equal((await cache.get("k1", compute)).cached, false, "the oldest key was evicted");
  await assert.rejects(cache.get("bad", async () => { throw new Error("git failed"); }));
  assert.equal((await cache.get("bad", compute)).cached, false, "a failed read is not cached");
  assert.equal((await cache.get(null, compute)).cached, false, "no key, no cache");
  assert.equal(diffKey("/t", null, "r"), null);
  assert.notEqual(diffKey("/t", "s", "r1"), diffKey("/t", "s", "r2"));
});
