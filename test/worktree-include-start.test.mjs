import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startSession } from "../lib/sessions/launch.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { INCLUDE_FILE } from "../lib/worktree-include.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

// The setup of the worktree must see the .env that .worktreeinclude copies in: the copy happens before the setup runs.
const SETUP = "test -f .env && echo seen > setup-saw-env";

function cursorFile(dir, config) {
  mkdirSync(path.join(dir, ".cursor"), { recursive: true });
  writeFileSync(path.join(dir, ".cursor", "worktrees.json"), JSON.stringify(config));
}

// A repo that hides .env, lists it in .worktreeinclude, and commits a setup that fails unless .env is there.
function repoWithInclude(t, home) {
  const root = path.join(home, "demo");
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { encoding: "utf8" });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  writeFileSync(path.join(root, ".gitignore"), ".env\n");
  writeFileSync(path.join(root, INCLUDE_FILE), ".env\n");
  cursorFile(root, { "setup-worktree": [SETUP] });
  git("add", ".gitignore", INCLUDE_FILE, ".cursor");
  git("commit", "--quiet", "-m", "setup");
  writeFileSync(path.join(root, ".env"), "SECRET=1\n");
  return { root, git };
}

function worktreeOf(root) {
  const dir = path.join(root, ".claude", "worktrees");
  const [name] = readdirSync(dir);
  return path.join(dir, name);
}

test("a runner worktree start copies .worktreeinclude files before the setup runs", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  let runner;
  t.after(() => runner?.stop());
  const home = tempDir(t, "temmo-wsetup-include-runner-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  const { root } = repoWithInclude(t, home);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "opencode,operator,runner", TEMMO_TIMEOUT_MS: "2000",
  };
  const adapter = createFakeAdapter({ harness: "opencode" });
  runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  const made = await runner.start({ project: "demo", harness: "opencode", prompt: "go", system: false, place: "worktree" });
  assert.equal(made.status, "started", JSON.stringify(made));
  const [opened] = adapter.calls.filter((call) => call.op === "open");
  const tree = opened.options.cwd;
  assert.equal(readFileSync(path.join(tree, ".env"), "utf8"), "SECRET=1\n", "the included file is in the new worktree");
  assert.equal(readFileSync(path.join(tree, "setup-saw-env"), "utf8").trim(), "seen", "the setup ran after the copy");
});

test("a session worktree start copies .worktreeinclude files before the setup runs", async (t) => {
  const home = tempDir(t, "temmo-wsetup-include-session-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  const { root } = repoWithInclude(t, home);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "codex"), 0o755);
  const env = { HOME: home, PATH: bin + path.delimiter + process.env.PATH, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state") };
  const cwds = [];
  // Stands in for the harness process: records its cwd and exits 0.
  const run = (file, args, options) => {
    cwds.push(options.cwd);
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit("exit", 0, null));
    return child;
  };
  const cfg = { project: "demo", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const out = await startSession(cfg, { harness: "codex", prompt: "go", place: "worktree", env, run, waitMs: 1000 });
  assert.notEqual(out.status, "failed", out.detail);
  const tree = worktreeOf(root);
  assert.equal(cwds.at(-1), tree, "the harness starts in the new worktree");
  assert.equal(readFileSync(path.join(tree, ".env"), "utf8"), "SECRET=1\n", "the included file is in the new worktree");
  assert.equal(readFileSync(path.join(tree, "setup-saw-env"), "utf8").trim(), "seen", "the setup ran after the copy");
});
