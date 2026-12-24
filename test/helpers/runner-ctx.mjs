// Shared setup for runner tests: a throwaway HOME with one project on the fake ntfy, and a runner over a durable log.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { loadConfig } from "../../lib/config.ts";
import { openDurable } from "../../lib/durable.ts";
import { createRunner } from "../../runner/runner.ts";
import { startInFolder } from "./start-place.mjs";
import { scaled } from "./time.mjs";
import { fileEnd, tempDir } from "./tmp.mjs";

// Spawned codex and claude children need OpenShell; the fake stands in so the tests never depend on the host.
export const FAKE_OPENSHELL = fileURLToPath(new URL("./fake-openshell.mjs", import.meta.url));

// A spawned OpenShell child starts on its own worktree, so the project must be a git repo with one commit.
export function gitRepo(root) {
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "init"]);
}

export function setup(fake) {
  const home = tempDir(fileEnd, "temmo-runner-ctx-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  startInFolder(home);
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000", TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL,
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  return { home, root, env, cfg, db: path.join(home, "state", "runner.db") };
}

// A runner over the adapters, with the delivery deps overridden by `delivery`; pump only when called.
export function makeRunner(ctx, adapters, { watch = false, delivery = {}, ...options } = {}) {
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map(adapters.map((a) => [a.harness, a])), durable, env: ctx.env, startGapMs: 0, watch, pumpMs: 0, delivery, ...options,
  });
  return { durable, runner };
}

/** createRunner's startTimer: the real timer, but after hold() the next start times out only once the returned function is called. */
export function startClock() {
  let held = null;
  return {
    startTimer(ms, signal) {
      const expiry = held;
      held = null;
      return expiry ?? delay(ms, null, { signal });
    },
    hold() {
      const { promise, resolve } = Promise.withResolvers();
      held = promise;
      return resolve;
    },
  };
}

/** Polls check until it is truthy; fails naming `what` after ms, stretched by npm test's load factor. */
export async function until(check, what, ms = 4000) {
  const end = Date.now() + scaled(ms);
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// The start tick of a process as the registry stores it (/proc/<pid>/stat field 22).
export function procStart(pid) {
  const text = readFileSync(`/proc/${pid}/stat`, "utf8");
  return text.slice(text.lastIndexOf(")") + 2).split(" ")[19];
}
