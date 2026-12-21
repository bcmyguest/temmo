import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { checkoutOf } from "../lib/git-checkout.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A repo on main with one commit, and a linked worktree on its own branch with a second commit.
function repo(t) {
  const root = tempDir(t, "temmo-checkout-");
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  const tree = path.join(root, ".claude", "worktrees", "spike");
  git(root, "worktree", "add", "-q", "-b", "feat/spike", tree);
  git(tree, "commit", "-q", "--allow-empty", "-m", "spike");
  return { root, tree, mainHead: git(root, "rev-parse", "HEAD"), treeHead: git(tree, "rev-parse", "HEAD") };
}

const self = () => {
  const text = readFileSync("/proc/self/stat", "utf8");
  return { pid: process.pid, start: text.slice(text.lastIndexOf(")") + 2).split(" ")[19] };
};

test("checkout: branch and head of a main checkout, a linked worktree, a subfolder, packed refs and a detached head", (t) => {
  const { root, tree, mainHead, treeHead } = repo(t);
  const now = 1_000;
  assert.deepEqual(checkoutOf(root, now), { branch: "main", head: mainHead });
  assert.deepEqual(checkoutOf(tree, now), { branch: "feat/spike", head: treeHead });
  const sub = path.join(tree, "src");
  mkdirSync(sub);
  assert.deepEqual(checkoutOf(sub, now), { branch: "feat/spike", head: treeHead }, "a cwd below the top reads the same checkout");

  git(root, "pack-refs", "--all");
  assert.deepEqual(checkoutOf(tree, now + 10_000), { branch: "feat/spike", head: treeHead }, "a packed branch still resolves");

  git(tree, "checkout", "-q", "--detach", mainHead);
  assert.deepEqual(checkoutOf(tree, now + 10_000), { branch: "feat/spike", head: treeHead }, "cached for 5 s");
  assert.deepEqual(checkoutOf(tree, now + 20_000), { head: mainHead, detached: true });

  const plain = tempDir(t, "temmo-nogit-");
  assert.equal(checkoutOf(plain, now), null);
  writeFileSync(path.join(plain, ".git"), "not a gitdir file\n");
  assert.equal(checkoutOf(plain, now + 100_000), null, "a malformed .git file is no checkout");
});

test("checkout: a missing cwd under a real checkout does not resolve to the parent", (t) => {
  const { root, tree, treeHead } = repo(t);
  const now = 1_000;
  const gone = path.join(root, ".claude", "worktrees", "removed");
  assert.deepEqual(checkoutOf(tree, now), { branch: "feat/spike", head: treeHead });
  assert.equal(checkoutOf(gone, now), null, "a removed worktree path must not inherit the main checkout");
});

test("snapshot: two sessions in one project carry their own branch and head", async (t) => {
  const { root, tree, mainHead, treeHead } = repo(t);
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-checkout-state-");
  const ids = ["44444444-0000-4000-8000-000000000001", "44444444-0000-4000-8000-000000000002"];
  const claude = { ...loadConfig(peerEnv(fake, { peer: "claude", stateDir, TEMMO_PEERS: "claude" })), session: sessionLabel(ids[0]) };
  await recordSession(claude, { id: ids[0], cwd: root, harness: "claude", event: "SessionStart", proc: self() });
  await recordSession({ ...claude, session: sessionLabel(ids[1]) }, { id: ids[1], cwd: tree, harness: "claude", event: "SessionStart", proc: self() });
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator", stateDir, TEMMO_PEERS: "claude" })) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "view=sessions", d => d.sessions?.length === 2, ctrl.signal);
  const of = id => data.sessions.find(s => s.id === "claude#" + sessionLabel(id)).checkout;
  assert.deepEqual(of(ids[0]), { branch: "main", head: mainHead.slice(0, 12) });
  assert.deepEqual(of(ids[1]), { branch: "feat/spike", head: treeHead.slice(0, 12) });
});

test("snapshot: a sandbox session on a host worktree still carries branch and head", async (t) => {
  const { tree, treeHead } = repo(t);
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-checkout-sandbox-");
  const id = "44444444-0000-4000-8000-000000000003";
  const claude = { ...loadConfig(peerEnv(fake, { peer: "claude", stateDir, TEMMO_PEERS: "claude" })), session: sessionLabel(id) };
  await recordSession(claude, { id, cwd: tree, harness: "claude", event: "SessionStart", proc: self(), sandbox: true });
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator", stateDir, TEMMO_PEERS: "claude" })) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "view=sessions", d => d.sessions?.length === 1, ctrl.signal);
  const row = data.sessions.find(s => s.id === "claude#" + sessionLabel(id));
  assert.equal(row.where, "openshell");
  assert.deepEqual(row.checkout, { branch: "feat/spike", head: treeHead.slice(0, 12) });
});
