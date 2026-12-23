// The runner treats a configured ACP agent (lib/acp-agents.ts) as a harness: it starts on the host when the caller
// names a host place, tells the agent its own address, and refuses plainly wherever only the sandbox would do.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { ownedSelfNote } from "../lib/spawn.ts";
import { createRunner } from "../runner/runner.ts";
import { route } from "../runner/control.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

// A throwaway HOME: one project, a registry naming gemini and late, and the sandbox as the default start place.
async function setup(t, { adapters = ["codex", "gemini"] } = {}) {
  const fake = await startFakeNtfy();
  const home = tempDir(fileEnd, "temmo-runner-acp-");
  const root = path.join(home, "demo");
  const config = path.join(home, ".config", "temmo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(config, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [{ name: "gemini", label: "Gemini CLI", command: "gemini" }, { name: "late", command: "late" }] }), { mode: 0o600 });
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  const made = new Map(adapters.map((harness) => [harness, createFakeAdapter({ harness, capabilities: harness === "codex" ? { places: ["folder", "worktree", "openshell"], openshellStarts: true } : { places: ["folder", "worktree"] } })]));
  const runner = createRunner({ projects: [cfg], adapters: made, durable: openDurable(path.join(home, "state", "runner.db")), env, startGapMs: 0, watch: false });
  await runner.boot();
  t.after(async () => {
    await runner.stop();
    await fake.close();
    rmSync(home, { recursive: true, force: true });
  });
  return { runner, env, gemini: made.get("gemini"), codex: made.get("codex") };
}

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const opened = (adapter) => adapter.calls.filter((call) => call.op === "open").length;

test("with the sandbox as the default place, a start that names no place is refused, not run on the host", async (t) => {
  const { runner, gemini } = await setup(t);
  await assert.rejects(runner.start({ project: "demo", harness: "gemini", prompt: "hello" }), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /Gemini CLI cannot run in the OpenShell sandbox/);
    assert.match(error.message, /not started on the host/);
    return true;
  });
  assert.equal(opened(gemini), 0);
});

test("a start that names a host place runs, and the first prompt tells the agent its own address", async (t) => {
  const { runner, gemini } = await setup(t);
  const started = await runner.start({ project: "demo", harness: "gemini", prompt: "hello", place: "folder" });
  assert.match(started.session, /^gemini#[a-f0-9]{16}$/);
  const sent = await until(() => gemini.calls.find((call) => call.op === "send"), "the first prompt");
  assert.equal(sent.text, "hello" + ownedSelfNote(started.session));
});

test("spawn_agent of an agent is refused with the reason, and nothing starts on the host", async (t) => {
  const { runner, gemini } = await setup(t);
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  await assert.rejects(runner.start({ project: "demo", harness: "gemini", prompt: "child", place: "folder", managed: true, parent, spawn: true, system: false }), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /Gemini CLI cannot run there/);
    assert.match(error.message, /not started on the host/);
    return true;
  });
  assert.equal(opened(gemini), 0);
});

test("an agent added to the registry after the runner booted says a restart loads it", async (t) => {
  const { runner } = await setup(t);
  await assert.rejects(runner.start({ project: "demo", harness: "late", prompt: "hello", place: "folder" }), /restart temmo-runner/);
});

test("the control socket takes an agent's session address and refuses an unknown harness name", async (t) => {
  const { runner, env } = await setup(t);
  const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const started = await runner.start({ project: "demo", harness: "gemini", prompt: "hello", place: "folder" });
  const [name, label] = started.session.split("#");
  const [status, body] = await route(runner, "GET", new URL(`http://runner/v1/sessions/${name}/${label}`), {});
  assert.equal(status, 200);
  assert.deepEqual(body, runner.get(started.session));
  await assert.rejects(route(runner, "GET", new URL(`http://runner/v1/sessions/nobody/${label}`), {}), (error) => error.status === 400);
});

test("a live session of an agent removed from the registry can still be read, interrupted and closed", async (t) => {
  const { runner, env } = await setup(t);
  const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const started = await runner.start({ project: "demo", harness: "gemini", prompt: "hello", place: "folder" });
  const [name, label] = started.session.split("#");
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [] }), { mode: 0o600 });
  const at = (suffix = "") => new URL(`http://runner/v1/sessions/${name}/${label}${suffix}`);
  assert.equal((await route(runner, "GET", at(), {}))[0], 200);
  assert.equal((await route(runner, "POST", at("/interrupt"), {}))[0], 202);
  assert.equal((await route(runner, "DELETE", at(), {}))[0], 200);
  // A name neither registered nor held is still no address.
  await assert.rejects(route(runner, "GET", new URL(`http://runner/v1/sessions/${name}/${"0".repeat(16)}`), {}), (error) => error.status === 400);
});
