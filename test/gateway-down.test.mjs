// OpenShell is installed and its gateway does not answer: a start asks as it does with no OpenShell, names the command
// that fixes it, and never moves to the host by itself. The app keeps OpenShell on offer and uses it once it answers.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { teamStart } from "../lib/catalog/roster.ts";
import { loadConfig } from "../lib/config.ts";
import { createGateway } from "../lib/sandbox-gateway.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gatewayCli, NO_ANSWER, NO_GATEWAY } from "./helpers/gateway-cli.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const SESSION = "codex#0123456789abcdef";
const START = { harness: "codex", prompt: "fix the tests" };
const STOPPED = /OpenShell is installed, but the sandbox is not running/;
const ADD = "openshell gateway add https://127.0.0.1:17670 --local --name openshell";
const PLACES = { places: ["folder", "worktree", "openshell"] };

async function phone(t, { defaults = {}, problem = NO_GATEWAY, unit = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-gateway-");
  const bin = path.join(home, "bin");
  const root = path.join(home, "project");
  const config = path.join(home, ".config", "temmo");
  for (const dir of [bin, path.join(root, ".git"), config]) mkdirSync(dir, { recursive: true });
  for (const name of ["claude", "codex", "git"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const cli = gatewayCli(bin, { problem, unit });
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex", teams: { light: ["codex"] } }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify(defaults));
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex", XDG_CONFIG_HOME: path.join(home, ".config") }),
    HOME: home, PATH: bin + path.delimiter + path.dirname(process.execPath), TEMMO_SCOPE: "off", TEMMO_RUNNER_SOCKET: socket,
  };
  const cfg = loadConfig(env);
  const starts = [];
  const ui = createUi({ cfg, env, runnerStarts: true, models: async () => ({ claude: [], codex: [] }), runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: SESSION } }; } }) });
  t.after(() => ui.close());
  const post = async (action, body) => {
    const response = await ui.handle(new Request(`${base}/api/${action}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }) }), action);
    return { status: response.status, body: await response.json() };
  };
  return { fake, env, cfg, ui, cli, starts, post };
}

test("a start is refused with the reason and the command, and one yes runs it in the folder", async (t) => {
  const { starts, post } = await phone(t);
  const refused = await post("start", START);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, STOPPED);
  assert.ok(refused.body.error.includes(ADD), refused.body.error);
  assert.equal(starts.length, 0);
  const accepted = await post("start", { ...START, noSandbox: true });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(starts[0].place, "folder");
});

test("a start that names OpenShell stays bound to it, whatever the yes or the setting says", async (t) => {
  for (const defaults of [{}, { hostStarts: true }, { startPlace: "folder" }]) {
    const { starts, post } = await phone(t, { defaults });
    const refused = await post("start", { ...START, place: "openshell", noSandbox: true });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, STOPPED);
    assert.equal(starts.length, 0);
  }
});

test("a machine that allows host runs starts in the folder without asking", async (t) => {
  const { starts, post } = await phone(t, { defaults: { hostStarts: true } });
  assert.equal((await post("start", START)).status, 201);
  assert.equal(starts[0].place, "folder");
});

test("the sandbox is used again once it answers, even with a yes", async (t) => {
  const { cli, starts, post } = await phone(t);
  assert.equal((await post("start", START)).status, 409);
  cli.set("");
  assert.equal((await post("start", { ...START, noSandbox: true })).status, 201);
  assert.equal(starts[0].place, "openshell");
});

test("the page keeps OpenShell on offer while it is down and drops the reason when it answers", async (t) => {
  const { ui, cli, post } = await phone(t);
  const down = await stateWhere(ui, "project=demo", (data) => data.sandboxDown);
  assert.equal(down.sandboxDown.command, ADD);
  assert.deepEqual([down.startPlaces.includes("openshell"), down.startPlace, down.openshellHarnesses.includes("codex")], [true, "openshell", true]);
  assert.match(down.noSandbox.codex, STOPPED);
  cli.set("");
  assert.equal((await post("start", START)).status, 201);
  const up = await stateWhere(ui, "project=demo", (data) => !data.sandboxDown);
  assert.deepEqual(up.noSandbox, {});
});

test("a mention and a team member start nothing and say why", async (t) => {
  const { fake, env, cfg, starts, post } = await phone(t);
  await post("send", { target: "all", body: "@codex fix the tests" });
  assert.equal(starts.length, 0);
  const notes = fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((e) => e?.system === true).map((e) => e.body);
  assert.ok(notes.some((body) => STOPPED.test(body) && body.includes(ADD)), JSON.stringify(notes));
  const member = await teamStart(cfg, "light", "codex", "fix tests", env, { start: () => assert.fail("started"), models: { codex: [] } });
  assert.equal(member.status, "failed");
  assert.match(member.detail, STOPPED);
});

test("a gateway that restarts within the grace never counts as down; a longer silence does", async (t) => {
  const bin = tempDir(t, "temmo-gateway-cli-");
  const cli = gatewayCli(bin, { problem: NO_ANSWER, unit: true });
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: bin };
  const patient = createGateway({ env, bin: cli.bin, graceMs: 60_000, retryMs: 5 });
  const asking = patient.check();
  await until(() => cli.asked() >= 3, "three silent asks");
  assert.equal(patient.down, null);
  cli.set("");
  assert.equal(await asking, null);

  cli.set(NO_ANSWER);
  const brief = createGateway({ env, bin: cli.bin, graceMs: 20, retryMs: 5 });
  assert.equal((await brief.check()).command, "systemctl --user restart openshell-gateway");
  assert.ok(brief.down);
  cli.set("");
  assert.equal(await brief.check(), null);
  assert.equal(brief.down, null);

  gatewayCli(bin, { problem: NO_ANSWER });
  assert.equal((await createGateway({ env, bin: cli.bin, graceMs: 0 }).check()).command, "openshell status");
});

test("the runner refuses the same way, and a spawned child never moves to the host", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const bin = tempDir(t, "temmo-gateway-cli-");
  ctx.env.TEMMO_OPENSHELL_BIN = gatewayCli(bin, { problem: NO_GATEWAY }).bin;
  const defaults = path.join(ctx.home, ".config", "temmo", "defaults.json");
  writeFileSync(defaults, "{}");
  const { runner } = makeRunner(ctx, [createFakeAdapter({ harness: "cursor", capabilities: PLACES })]);
  await runner.boot();
  t.after(() => runner.stop());
  const start = (extra) => runner.start({ project: "demo", harness: "cursor", prompt: "work", ...extra });
  const stopped = (error) => error.status === 409 && STOPPED.test(error.message) && error.message.includes(ADD);
  await assert.rejects(start({}), stopped);
  writeFileSync(defaults, JSON.stringify({ hostStarts: true }));
  await assert.rejects(start({ place: "openshell" }), stopped);
  const parent = await start({});
  assert.equal(runner.get(parent.session).place, "folder");
  await assert.rejects(start({ managed: true, spawn: true, system: false, parent: parent.session }), stopped);
});
