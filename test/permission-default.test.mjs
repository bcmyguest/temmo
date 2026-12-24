import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { PERMISSION_ORDER, permissionDefaults, saferMode, startPermission } from "../lib/permission-default.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { PERMISSION_TABLE } from "../runner/contract.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

// A config dir with defaults.json and a projects.json entry for "demo"; undefined leaves a key out.
function configEnv({ global, project, claude, extra = {} } = {}) {
  const home = tempDir(fileEnd, "perm-default-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const dir = path.join(home, ".config", "temmo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "projects.json"), JSON.stringify([{ root, project: "demo", ...(project !== undefined ? { permissionDefault: project } : {}) }]));
  writeFileSync(path.join(dir, "defaults.json"), JSON.stringify({ ...(global !== undefined ? { permissionDefault: global } : {}), ...(claude !== undefined ? { claudePermissionMode: claude } : {}) }));
  startInFolder(home);
  return { root, env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"), ...extra } };
}

const ALL = Object.keys(PERMISSION_TABLE.claude);
const resolve = (settings, options) => startPermission({ project: "demo", allowed: ALL, env: configEnv(settings).env, ...options });

test("the order runs from safest to least safe, and a harness without the mode takes the next safer one", () => {
  assert.deepEqual(PERMISSION_ORDER, ["supervised", "accept-edits", "auto", "full-access"]);
  assert.equal(saferMode("auto", Object.keys(PERMISSION_TABLE.opencode)), "accept-edits");
  assert.equal(saferMode("auto", Object.keys(PERMISSION_TABLE.pi)), "accept-edits");
  assert.equal(saferMode("auto", Object.keys(PERMISSION_TABLE.cursor)), "auto", "Cursor has Smart Auto");
  assert.equal(saferMode("accept-edits", ["supervised"]), "supervised");
  assert.equal(saferMode("full-access", Object.keys(PERMISSION_TABLE.codex)), "full-access");
  assert.equal(saferMode("supervised", []), null);
});

test("precedence: a per-thread pick, then the project default, then the global default; null when none is set", () => {
  assert.deepEqual(resolve({ global: "auto", project: "accept-edits" }, { picked: "supervised" }), { mode: "supervised", requested: "supervised", source: "thread" });
  assert.deepEqual(resolve({ global: "auto", project: "accept-edits" }), { mode: "accept-edits", requested: "accept-edits", source: "project" });
  assert.deepEqual(resolve({ global: "auto" }), { mode: "auto", requested: "auto", source: "global" });
  assert.equal(resolve({}), null);
  assert.equal(resolve({ claude: "acceptEdits" }), null, "claudePermissionMode is the caller's fallback, not a permissionDefault");
});

test("the safer fallback uses the modes the harness allows at the place", () => {
  assert.deepEqual(resolve({ global: "auto" }, { allowed: Object.keys(PERMISSION_TABLE.opencode) }), { mode: "accept-edits", requested: "auto", source: "global" });
  assert.deepEqual(resolve({ project: "auto" }, { allowed: ["supervised"] }), { mode: "supervised", requested: "auto", source: "project" });
});

test("members and OpenShell starts keep their own mode", () => {
  assert.equal(resolve({ global: "supervised" }, { member: true }), null);
  assert.equal(resolve({ global: "supervised", project: "accept-edits" }, { place: "openshell" }), null);
  assert.equal(resolve({ global: "supervised" }, { member: true, picked: "auto" }), null);
});

test("a pick the harness lacks and an invalid setting refuse the start", () => {
  assert.match(resolve({}, { picked: "auto", allowed: ["supervised", "full-access"] }).error, /permissionMode "auto" is not available/);
  assert.match(resolve({ global: "yolo" }).error, /defaults.json permissionDefault must be one of supervised, accept-edits, auto, full-access/);
  assert.match(resolve({ project: "bypassPermissions" }).error, /projects.json demo permissionDefault/);
  assert.deepEqual(permissionDefaults("demo", configEnv({ global: "auto", project: "supervised" }).env), { global: "auto", project: "supervised", problems: [] });
  assert.deepEqual(permissionDefaults("other", configEnv({ global: "auto", project: "supervised" }).env), { global: "auto", project: null, problems: [] });
});

// A booted runner over fake adapters; cursor and opencode list the modes their real adapters offer.
async function bootRunner(settings) {
  const fake = await startFakeNtfy();
  const { root, env: base } = configEnv(settings);
  const env = { ...base, TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,cursor,opencode,operator,runner", TEMMO_TIMEOUT_MS: "2000" };
  const adapters = new Map([
    ["claude", createFakeAdapter({ harness: "claude" })],
    ["codex", createFakeAdapter({ harness: "codex" })],
    ["cursor", createFakeAdapter({ harness: "cursor", capabilities: { permissionModes: Object.keys(PERMISSION_TABLE.cursor) } })],
    ["opencode", createFakeAdapter({ harness: "opencode", capabilities: { permissionModes: Object.keys(PERMISSION_TABLE.opencode) } })],
  ]);
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters, durable: openDurable(":memory:"), env, startGapMs: 0, watch: false });
  await runner.boot();
  after(async () => { await runner.stop(); await fake.close(); });
  return runner;
}

const modeOf = async (runner, input) => {
  const started = await runner.start({ project: "demo", prompt: "hi", ...input });
  const recorded = runner.get(started.session).permissionMode;
  assert.equal(started.permissionMode, recorded, "the start answer names the mode the session got");
  return recorded;
};

test("runner: an operator start takes the global default, falling back per harness", async () => {
  const runner = await bootRunner({ global: "auto" });
  assert.equal(await modeOf(runner, { harness: "codex" }), "auto");
  assert.equal(await modeOf(runner, { harness: "opencode" }), "accept-edits");
  // Cursor has Smart Auto (`--auto-review`), so a global `auto` reaches it instead of falling back to supervised.
  assert.equal(await modeOf(runner, { harness: "cursor" }), "auto");
});

test("runner: the project default beats the global one and claudePermissionMode; a named mode beats both", async () => {
  const runner = await bootRunner({ global: "auto", project: "accept-edits", claude: "bypassPermissions" });
  assert.equal(await modeOf(runner, { harness: "claude" }), "accept-edits");
  assert.equal(await modeOf(runner, { harness: "codex" }), "accept-edits");
  assert.equal(await modeOf(runner, { harness: "codex", permissionMode: "supervised" }), "supervised");
});

test("runner: without a permissionDefault, claudePermissionMode still sets a Claude start and others stay supervised", async () => {
  const runner = await bootRunner({ claude: "acceptEdits" });
  assert.equal(await modeOf(runner, { harness: "claude" }), "accept-edits");
  assert.equal(await modeOf(runner, { harness: "codex" }), "supervised");
});

test("runner: members keep auto whatever the default says", async () => {
  const runner = await bootRunner({ global: "supervised", project: "supervised" });
  assert.equal(await modeOf(runner, { harness: "codex", managed: true }), "auto");
  assert.equal(await modeOf(runner, { harness: "claude", managed: true }), "auto");
});

test("runner: an operator start takes a full-access default on the host", async () => {
  const runner = await bootRunner({ global: "full-access" });
  assert.equal(await modeOf(runner, { harness: "codex" }), "full-access");
  // Cursor's full-access needs OpenShell or the runner's host allowance, so without either it takes the next safer
  // mode it has, which is Smart Auto.
  assert.equal(await modeOf(runner, { harness: "cursor" }), "auto");
  const allowed = await bootRunner({ global: "full-access", extra: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  assert.equal(await modeOf(allowed, { harness: "codex" }), "full-access");
  assert.equal(await modeOf(allowed, { harness: "cursor" }), "full-access");
});

test("runner: an invalid permissionDefault refuses an operator start and names the valid values", async () => {
  const runner = await bootRunner({ global: "yolo" });
  await assert.rejects(runner.start({ project: "demo", prompt: "hi", harness: "codex" }), /permissionDefault must be one of/);
  assert.equal(await modeOf(runner, { harness: "codex", managed: true }), "auto", "members never read it");
});
