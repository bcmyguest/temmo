// A runner stop must not shut sessions and adapters down one after another: each close can wait for its openshell
// client process to exit, so they all run in parallel and one slow close does not hold up the rest.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { until } from "./helpers/runner-ctx.mjs";

// A home with one project whose starts choose the project folder, and a scratch env for one runner.
async function fixture(t, harnesses) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-runner-stop-parallel-");
  startInFolder(home);
  const root = path.join(home, "demo");
  mkdirSync(root, { recursive: true });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: [...harnesses, "operator", "runner"].join(","), TEMMO_TIMEOUT_MS: "2000",
  };
  return { home, root, env };
}

// Wraps a close (or shutdown) so it records its start and waits for the test to release it.
function gate() {
  const started = [];
  const releases = [];
  return {
    started,
    wrap(name, fn) {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      releases.push(release);
      return async (...args) => { started.push(name); await held; return fn(...args); };
    },
    releaseAll() { for (const release of releases) release(); },
  };
}

test("a runner stop closes the session handles in parallel, not one after another", async (t) => {
  const { root, env } = await fixture(t, ["opencode"]);
  const handles = [];
  const adapter = createFakeAdapter({ harness: "opencode" });
  for (const op of ["open", "resume"]) {
    const original = adapter[op].bind(adapter);
    adapter[op] = async (...args) => { const handle = await original(...args); handles.push(handle); return handle; };
  }
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  const addresses = [];
  for (const prompt of ["one", "two"]) {
    const made = await runner.start({ project: "demo", harness: "opencode", prompt, system: false });
    assert.equal(made.status, "started", JSON.stringify(made));
    addresses.push(made.session);
  }
  await until(() => handles.length === 2 && addresses.every((address) => runner.get(address).status === "idle"), "both turns to finish");
  const gates = gate();
  for (const handle of handles) handle.close = gates.wrap(handle.nativeId, handle.close.bind(handle));
  t.after(() => gates.releaseAll());
  const stopping = runner.stop();
  try {
    // A stop that closes one handle after another never starts the second close while the first is held.
    await until(() => gates.started.length === 2, "both closes to start in parallel");
  } finally {
    gates.releaseAll();
    await stopping;
  }
  assert.equal(adapter.calls.filter((call) => call.op === "close").length, 2, "both handles did close");
});

test("a runner stop shuts the adapters down in parallel, not one after another", async (t) => {
  const { root, env } = await fixture(t, ["codex", "claude"]);
  const adapters = new Map();
  for (const harness of ["codex", "claude"]) adapters.set(harness, createFakeAdapter({ harness }));
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters, durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  const gates = gate();
  for (const [harness, adapter] of adapters) adapter.shutdown = gates.wrap(harness, adapter.shutdown.bind(adapter));
  t.after(() => gates.releaseAll());
  const stopping = runner.stop();
  try {
    // A stop that shuts one adapter down after another never starts the second shutdown while the first is held.
    await until(() => gates.started.length === 2, "both adapters to shut down in parallel");
  } finally {
    gates.releaseAll();
    await stopping;
  }
  assert.deepEqual([...gates.started].sort(), ["claude", "codex"]);
});
