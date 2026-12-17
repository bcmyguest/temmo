// The three places a new working copy is made each carry the repo's .worktreeinclude files (lib/worktree-include.ts):
// a runner worktree start, a startSession worktree start and a builder's stage.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { stage as stageBuilder } from "../lib/builder/stage.ts";
import { builderPaths } from "../lib/builder/state.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const OPENSHELL = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "fake-openshell.mjs");
const SETUP = "test -f .env && echo ok > setup-ran";

// A repo at root with an ignored .env that .worktreeinclude names, and a setup that needs .env to be there.
function includeRepo(root) {
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  mkdirSync(path.join(root, ".cursor"), { recursive: true });
  writeFileSync(path.join(root, ".cursor", "worktrees.json"), JSON.stringify({ "setup-worktree": [SETUP] }));
  writeFileSync(path.join(root, ".gitignore"), ".env\nsetup-ran\n");
  writeFileSync(path.join(root, ".worktreeinclude"), ".env\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  writeFileSync(path.join(root, ".env"), "TOKEN=from-host\n", { mode: 0o600 });
  return git;
}

test("a runner worktree start copies the .worktreeinclude files in before the project's setup runs", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  let runner;
  t.after(() => runner?.stop());
  const home = tempDir(t, "temmo-wtinc-runner-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  includeRepo(root);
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
  assert.notEqual(opened.options.cwd, root, "the session runs in a new worktree");
  assert.equal(readFileSync(path.join(opened.options.cwd, ".env"), "utf8"), "TOKEN=from-host\n");
  assert.equal(readFileSync(path.join(opened.options.cwd, "setup-ran"), "utf8"), "ok\n", "setup saw .env");
  for (let i = 0; i < 50 && !adapter.calls.some((call) => call.op === "send"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const [sent] = adapter.calls.filter((call) => call.op === "send");
  assert.match(sent.text, /ran this worktree's setup from \.cursor\/worktrees\.json: 1 step\(s\) ran/, "setup.ok: the prompt reports a finished setup");
});

test("a startSession worktree start copies the .worktreeinclude files in before the project's setup runs", async (t) => {
  const home = tempDir(t, "temmo-wtinc-start-");
  const root = path.join(home, "demo");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  includeRepo(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "opencode" }]));
  writeFileSync(path.join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, TEMMO_STATE_DIR: path.join(home, "state"), GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? "/dev/null" };
  let options;
  const run = (_file, _args, opts) => {
    options = opts;
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit("exit", 0, null));
    return child;
  };
  await startSession({ project: "demo", stateDir: env.TEMMO_STATE_DIR }, { harness: "opencode", prompt: "go", place: "worktree", env, run, waitMs: 50 });
  assert.ok(options, "the harness was spawned");
  assert.ok(options.cwd.startsWith(path.join(root, ".claude", "worktrees")), options.cwd);
  assert.equal(readFileSync(path.join(options.cwd, ".env"), "utf8"), "TOKEN=from-host\n");
  assert.equal(readFileSync(path.join(options.cwd, "setup-ran"), "utf8"), "ok\n", "setup saw .env");
});

test("a builder's stage lists the host's .worktreeinclude files for upload into its clone", async (t) => {
  chmodSync(OPENSHELL, 0o755);
  const home = tempDir(t, "temmo-wtinc-builder-");
  const root = path.join(home, "repo");
  const git = includeRepo(root);
  git("branch", "builder");
  const script = (file) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 }); return file; };
  const node = script(path.join(home, "node", "bin", "node"));
  for (const cli of ["npm-cli.js", "npx-cli.js"]) script(path.join(home, "node", "lib", "node_modules", "npm", "bin", cli));
  script(path.join(home, "git-core", "git-helper"));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, TEMMO_CLAUDE_BIN: script(path.join(home, "claude-2.1.0")),
    TEMMO_BUILDER_NODE: node, TEMMO_BUILDER_GIT_CORE: path.join(home, "git-core"), TEMMO_BUILDER_ONCEBITTEN: script(path.join(home, "oncebitten")),
    TEMMO_BUILDER_NODE_MODULES: "none", FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? "/dev/null",
  };
  const paths = builderPaths("wtinc", env);
  const staged = await stageBuilder({ root, worktree: root, branch: "builder", base: git("rev-parse", "HEAD"), harness: "claude", project: "demo" }, paths, { env, log: () => {} });
  assert.deepEqual(staged.includes, [{ file: path.join(root, ".env"), rel: ".env" }]);
});
