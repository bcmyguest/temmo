// A purpose from the agent that starts another reaches the new session's record (docs/threads.md "Purpose").
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { teamStartArgs } from "../lib/catalog/team-start-args.ts";
import { teamStart } from "../lib/catalog/roster.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { listOwned, listSessions, recordSession } from "../lib/sessions/registry.ts";
import { spawn } from "../lib/spawn-cli.ts";
import { spawnAgent } from "../lib/spawn.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { purposeField } from "../runner/start-fields.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const PARENT = { project: "demo", peer: "claude", session: "0123456789abcdef" };

async function runnerIn(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-purpose-start-");
  startInFolder(home);
  const root = path.join(home, "demo"), config = path.join(home, ".config", "temmo");
  mkdirSync(root);
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner",
    TEMMO_PEERS: "codex,claude,operator,runner", TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const durable = openDurable(path.join(home, "runner.db"));
  const runner = createRunner({ projects: [cfg], adapters: new Map([["codex", createFakeAdapter({ harness: "codex" })]]), durable, env, startGapMs: 0, watch: false, pumpMs: 0 });
  t.after(() => runner.stop());
  await runner.boot();
  return { cfg, runner };
}

test("spawn_agent sends a stated purpose and accepts a start without one", async () => {
  const bodies = [];
  const request = async (_method, _path, body) => { bodies.push(body); return { status: 201, body: { session: "codex#fedcba9876543210", cwd: "/x" } }; };
  await spawnAgent(PARENT, { harness: "codex", brief: "You are the reviewer.", purpose: " Check the\nlogin fix " }, { env: { PATH: "" }, request });
  await spawnAgent(PARENT, { harness: "codex", brief: "x" }, { env: { PATH: "" }, request });
  assert.equal(bodies[0].purpose, "Check the login fix");
  assert.equal("purpose" in bodies[1], false);
});

test("temmo spawn and temmo team start take --purpose", async () => {
  const seen = [];
  const sink = { write() {} };
  const code = await spawn(["codex", "--purpose", "Check the login fix", "--brief", "x"], { env: {}, cfg: { ...PARENT, enabled: true }, out: sink, err: sink, readStdin: async () => "", spawn: async (_cfg, input) => { seen.push(input); return { status: "started", session: "s", harness: "codex", model: "", cwd: "" }; } });
  assert.equal(code, 0);
  assert.equal(seen[0].purpose, "Check the login fix");
  assert.deepEqual(teamStartArgs(["web", "--purpose", "Check it", "codex", "do", "it", "--permission", "auto"]), { name: "web", member: "codex", task: "do it", permission: "auto", purpose: "Check it" });
  assert.deepEqual(teamStartArgs(["web", "codex"]), { name: "web", member: "codex", task: "" });
  assert.equal(teamStartArgs(["web", "codex", "--purpose"]), null);
  assert.equal(teamStartArgs(["web"]), null);
});

test("a runner start records the stated purpose, else one read from the prompt", async (t) => {
  const { cfg, runner } = await runnerIn(t);
  const start = async (fields) => (await runner.start({ project: "demo", harness: "codex", place: "folder", managed: true, ...fields })).session;
  const stated = await start({ prompt: "You are the reviewer.", purpose: "Check the login fix" });
  const derived = await start({ prompt: "You are the reviewer.\nCheck the copy" });
  const purposes = () => new Map(listOwned(cfg).map(record => [record.address, record.purpose]));
  assert.equal(purposes().get(stated), "Check the login fix");
  assert.equal(purposes().get(derived), "Check the copy");
});

test("a start without a purpose reads its prompt; one that carries on another's work has none", () => {
  const env = { HOME: "/nonexistent" };
  assert.deepEqual(purposeField({ project: "demo", prompt: "You are the reviewer.\nCheck the login fix" }, env, false), { purpose: "Check the login fix" });
  assert.deepEqual(purposeField({ project: "demo", prompt: "Carry on" }, env, true), {});
  assert.deepEqual(purposeField({ project: "demo" }, env, false), {});
});

test("a team member's purpose goes with its start, and a hook's later write keeps it", async (t) => {
  const home = tempDir(t, "temmo-purpose-team-");
  startInFolder(home);
  const root = path.join(home, "demo"), config = path.join(home, ".config", "temmo");
  mkdirSync(root);
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo", teams: { web: ["codex"] } }]));
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_PROJECT: "demo", TEMMO_PEER: "codex", TEMMO_STATE_DIR: path.join(home, "state") };
  const cfg = loadConfig(env, { cwd: root });
  const starts = [];
  await teamStart(cfg, "web", "codex", "do it", env, { start: async (_cfg, options) => { starts.push(options); return { status: "started" }; }, models: { harnesses: { codex: { models: [] } } }, purpose: "Check the login fix" });
  assert.equal(starts[0].purpose, "Check the login fix");
  const own = { ...cfg, session: sessionLabel("s-1") };
  await recordSession(own, { id: "s-1", cwd: root, harness: "codex", event: "sessionstart", purpose: "Check the login fix" });
  await recordSession(own, { id: "s-1", cwd: root, harness: "codex", event: "stop" });
  assert.equal(listSessions(cfg)[0].purpose, "Check the login fix");
  assert.ok(existsSync(root));
});
