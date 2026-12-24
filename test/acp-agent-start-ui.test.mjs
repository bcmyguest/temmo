// The phone's start of a configured ACP agent (lib/acp-agents.ts): a runner session in agent mode, never a CLI run,
// and where the sandbox is the default place the answer says the agent runs on this machine.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { loadProjects } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const SESSION = "gemini#0123456789abcdef";
const FAKE = (record) => `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(record)}, process.argv.slice(2).join(" ") + "\\n");
`;

// One project, a registry naming gemini, fake gemini, git and openshell binaries, and a stand-in runner that records starts.
async function setup(t, { startPlace = "folder", hostStarts, runnerStarts = true, extra = {} } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-acp-start-ui-");
  const bin = path.join(home, "bin");
  const root = path.join(home, "project");
  const runtime = path.join(home, "run");
  const config = path.join(home, ".config", "temmo");
  const ran = path.join(home, "ran.log");
  for (const dir of [bin, path.join(root, ".git"), path.join(runtime, "temmo")]) mkdirSync(dir, { recursive: true });
  mkdirSync(config, { recursive: true, mode: 0o700 });
  for (const name of ["gemini", "git", "openshell"]) {
    writeFileSync(path.join(bin, name), FAKE(ran));
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(runtime, "temmo", "runner.sock"), "");
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,cursor" }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ startPlace, hostStarts }));
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), PATH: bin + path.delimiter + path.dirname(process.execPath), XDG_RUNTIME_DIR: runtime, TEMMO_STATE_DIR: path.join(home, "state"), ...extra };
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [
    { name: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"] },
    { name: "quiet", command: "gemini", asks: false },
  ] }), { mode: 0o600 });
  const starts = [];
  const runner = () => ({
    start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: SESSION } }; },
    continueBuilder: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: SESSION } }; },
  });
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, runner, runnerStarts });
  t.after(() => ui.close());
  const post = async (body, action = "start") => {
    const response = await ui.handle(new Request(`${base}/api/${action}`, {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), action);
    return { status: response.status, body: await response.json() };
  };
  return { post, starts, ran };
}

test("an agent start is a runner session at the named host place, with no warning", async (t) => {
  const { post, starts, ran } = await setup(t);
  const got = await post({ project: "demo", harness: "gemini", prompt: "review the code", place: "folder" });
  assert.equal(got.status, 201, JSON.stringify(got.body));
  assert.equal(got.body.session, SESSION);
  assert.equal(got.body.warning, undefined);
  assert.equal(starts.length, 1);
  assert.deepEqual({ harness: starts[0].harness, place: starts[0].place, prompt: starts[0].prompt }, { harness: "gemini", place: "folder", prompt: "review the code" });
  // The agent's command is the runner's to run: this server never executes it.
  assert.equal(existsSync(ran), false);
});

test("with the sandbox as the default, a start naming no place needs the person's yes, then runs on the host and says so", async (t) => {
  const input = { project: "demo", harness: "gemini", prompt: "review the code" };
  const asked = await setup(t, { startPlace: "openshell" });
  const refused = await asked.post(input);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Gemini CLI cannot run in the OpenShell sandbox/);
  assert.equal(asked.starts.length, 0);
  const remembered = await setup(t, { startPlace: "openshell", hostStarts: true });
  for (const [world, body] of [[asked, { ...input, noSandbox: true }], [remembered, input]]) {
    const got = await world.post(body);
    assert.equal(got.status, 201, JSON.stringify(got.body));
    assert.equal(world.starts[0].place, "folder");
    assert.match(got.body.warning, /Gemini CLI runs on this machine, not in the sandbox/);
  }
});

test("an agent cannot be sent to the sandbox, started in plan mode, in code mode, or without the runner", async (t) => {
  const { post, starts } = await setup(t, { startPlace: "openshell" });
  const sandbox = await post({ project: "demo", harness: "gemini", prompt: "x", place: "openshell" });
  assert.equal(sandbox.status, 400);
  assert.match(sandbox.body.error, /gemini cannot start in OpenShell/);
  const plan = await post({ project: "demo", harness: "gemini", prompt: "x", place: "folder", startMode: "plan" });
  assert.equal(plan.status, 400);
  const code = await post({ project: "demo", harness: "gemini", prompt: "x", place: "folder", codeMode: true });
  assert.equal(code.status, 400);
  assert.match(code.body.error, /Gemini CLI has no code mode/);
  assert.equal(starts.length, 0);

  const cli = await setup(t, { runnerStarts: false });
  const refused = await cli.post({ project: "demo", harness: "gemini", prompt: "x", place: "folder" });
  assert.equal(refused.status, 503);
  assert.match(refused.body.error, /Gemini CLI starts only through the session runner/);
  assert.equal(existsSync(cli.ran), false);
});

test("an agent marked as never asking starts in full-access, named on the start, where the host allows it", async (t) => {
  const { post, starts } = await setup(t, { extra: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  const got = await post({ project: "demo", harness: "quiet", prompt: "x", place: "folder" });
  assert.equal(got.status, 201, JSON.stringify(got.body));
  assert.equal(starts[0].permissionMode, "full-access");
  assert.equal(got.body.permissionMode, "full-access");
});

test("an agent that asks starts with no mode named, so the runner's supervised default applies", async (t) => {
  const { post, starts } = await setup(t, { extra: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  await post({ project: "demo", harness: "gemini", prompt: "x", place: "folder" });
  assert.equal(starts[0].permissionMode, undefined);
});

test("a builder cannot be continued with an agent: that start shows no place and no mode", async (t) => {
  const { post, starts } = await setup(t);
  const got = await post({ project: "demo", id: "task-1", harness: "gemini" }, "continue-builder");
  assert.equal(got.status, 400, JSON.stringify(got.body));
  assert.match(got.body.error, /Gemini CLI cannot continue a builder/);
  assert.equal(starts.length, 0);
});
