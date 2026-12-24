import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { START_PLACE, loadConfig, startPlaceSetting } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const PLACES = { places: ["folder", "worktree", "openshell"] };

function home(defaults) {
  const dir = tempDir(fileEnd, "temmo-place-");
  mkdirSync(path.join(dir, ".config", "temmo"), { recursive: true });
  if (defaults) writeFileSync(path.join(dir, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
  return dir;
}

test("the start place is openshell unless defaults.json startPlace names folder or worktree", () => {
  assert.equal(START_PLACE, "openshell");
  const at = (defaults) => startPlaceSetting({ XDG_CONFIG_HOME: path.join(home(defaults), ".config") });
  assert.equal(at(undefined), "openshell");
  assert.equal(at({ startPlace: "folder" }), "folder");
  assert.equal(at({ startPlace: "worktree" }), "worktree");
  assert.equal(at({ startPlace: "../tmp" }), "openshell");
});

async function startWith(t, { defaults, harness, capabilities = PLACES, openshell = true }) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const dir = home(defaults);
  const root = path.join(dir, "demo");
  mkdirSync(root);
  execFileSync("git", ["init", "--quiet", "--template=", root]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "init"]);
  writeFileSync(path.join(dir, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const bin = path.join(dir, "fake-openshell");
  if (openshell) writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const env = {
    PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,cursor,operator,runner",
    TEMMO_STATE_DIR: path.join(dir, "state"), TEMMO_TIMEOUT_MS: "2000", TEMMO_OPENSHELL_BIN: bin,
  };
  const adapter = createFakeAdapter({ harness, capabilities });
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([[harness, adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  const started = await runner.start({ project: "demo", harness, prompt: "hi" });
  return { record: runner.get(started.session), root };
}

test("a runner start with no place goes to openshell with full access when the harness can run there", async (t) => {
  const { record } = await startWith(t, { harness: "cursor" });
  assert.deepEqual([record.place, record.permissionMode], ["openshell", "full-access"]);
});

test("a runner start with no place and no usable sandbox is refused, and uses the folder only where the machine chose it", async (t) => {
  assert.equal((await startWith(t, { harness: "cursor", defaults: { startPlace: "folder" } })).record.place, "folder");
  // Codex with this adapter runs in OpenShell only as a tracked builder.
  for (const [start, why] of [[{ harness: "cursor", openshell: false }, /OpenShell is not installed on this machine/], [{ harness: "claude", capabilities: {} }, /claude cannot run in the OpenShell sandbox here/], [{ harness: "codex" }, /codex cannot run in the OpenShell sandbox here/]]) {
    await assert.rejects(startWith(t, start), (error) => error.status === 409 && why.test(error.message) && /read and change anything your account can/.test(error.message));
    assert.equal((await startWith(t, { ...start, defaults: { hostStarts: true } })).record.place, "folder");
  }
});
