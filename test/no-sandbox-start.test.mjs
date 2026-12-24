// A start meant for the sandbox, where none is usable: refused with why, unless the person says yes once (noSandbox)
// or this machine remembers it (defaults.json hostStarts). Covers the phone, a mention, teams and limit replacements.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { teamStart } from "../lib/catalog/roster.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { alertLimit, chooseLimit } from "../lib/limit-alert.ts";
import { noSandboxReason, startSession } from "../lib/sessions/launch.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const SESSION = "codex#0123456789abcdef";
const THREAD = "th_0000000000000001";
const NOT_INSTALLED = /no sandbox for it: OpenShell is not installed on this machine\./;
const RISK = /can then read and change anything your account can/;
const UUID = "7a1c2e3d-4b5f-4a6e-9d8c-1b2a3c4d5e6f";

// A git project with fake harnesses, and OpenShell and a runner socket only when asked for.
async function world(t, { defaults = {}, openshell = false, socket = "" } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-no-sandbox-");
  const bin = path.join(home, "bin");
  const root = path.join(home, "project");
  const config = path.join(home, ".config", "temmo");
  for (const dir of [bin, path.join(root, ".git"), config]) mkdirSync(dir, { recursive: true });
  for (const name of ["claude", "codex", "git", ...(openshell ? ["openshell"] : [])]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex", teams: { light: ["codex"] } }]));
  const file = path.join(config, "defaults.json");
  writeFileSync(file, JSON.stringify(defaults));
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex", XDG_CONFIG_HOME: path.join(home, ".config") }),
    HOME: home, PATH: bin + path.delimiter + path.dirname(process.execPath), TEMMO_SCOPE: "off", TEMMO_RUNNER_SOCKET: socket || path.join(home, "runner.sock"),
  };
  return { fake, env, cfg: loadConfig(env), root, file };
}

async function phone(t, options) {
  const made = await world(t, options);
  const starts = [];
  const thread = { id: THREAD, project: "demo", title: "Work", worktree: path.join(made.root, ".claude", "worktrees", "wt"), branch: "feat/x", status: "active", sessions: [] };
  mkdirSync(thread.worktree, { recursive: true });
  const threads = { list: async () => [thread], get: async () => thread, sync: async () => ({ assigned: [], created: 0 }), create: async () => thread, moveSession: async () => thread };
  const ui = createUi({ cfg: made.cfg, env: made.env, runnerStarts: true, threadClient: () => threads, models: async () => ({ claude: [], codex: [] }), runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: SESSION } }; } }) });
  t.after(() => ui.close());
  const post = async (action, body) => {
    const response = await ui.handle(new Request(`${base}/api/${action}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }) }), action);
    return { status: response.status, body: await response.json() };
  };
  const setting = async (method, body, headers = {}) => {
    const response = await ui.hostStarts(new Request(`${base}/api/host-starts`, { method, headers: { Origin: base, "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) }));
    return { status: response.status, body: await response.json() };
  };
  await post("thread", { op: "list" });
  return { ...made, ui, starts, post, setting };
}

const START = { harness: "codex", prompt: "fix the tests" };

test("a start from the phone that names no place is refused with why, and one yes covers one start", async (t) => {
  const { starts, post, file } = await phone(t);
  for (const where of [{}, { thread: THREAD }]) {
    const before = starts.length;
    const refused = await post("start", { ...START, ...where });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, NOT_INSTALLED);
    assert.match(refused.body.error, RISK);
    assert.equal((await post("start", { ...START, ...where, noSandbox: "yes" })).status, 409, "only true is a yes");
    assert.equal(starts.length, before);
  }
  const accepted = await post("start", { ...START, noSandbox: true });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(starts[0].place, "folder");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {}, "a yes is not remembered");
});

test("a yes in a thread starts on the thread's worktree", async (t) => {
  const { starts, post } = await phone(t);
  const accepted = await post("start", { ...START, thread: THREAD, noSandbox: true });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.notEqual(starts[0].place, "openshell");
  assert.match(starts[0].worktreePath, /worktrees\/wt$/);
});

test("a machine that chose host runs, or a start that names its place, is asked nothing", async (t) => {
  for (const defaults of [{ startPlace: "folder" }, { startPlace: "worktree" }, { hostStarts: true }]) {
    const { starts, post } = await phone(t, { defaults });
    const started = await post("start", START);
    assert.equal(started.status, 201, JSON.stringify([defaults, started.body]));
    assert.equal(starts[0].place, defaults.startPlace ?? "folder");
  }
  const named = await phone(t);
  assert.equal((await named.post("start", { ...START, place: "folder" })).status, 201);
});

test("a usable sandbox is used whatever the yes or the setting says", async (t) => {
  const socket = path.join(tempDir(t, "temmo-sock-"), "runner.sock");
  writeFileSync(socket, "");
  const { starts, post } = await phone(t, { openshell: true, socket, defaults: { hostStarts: true } });
  assert.equal((await post("start", { ...START, noSandbox: true })).status, 201);
  assert.equal(starts[0].place, "openshell");
});

test("a mention starts nothing without a sandbox and says why in the chat", async (t) => {
  const { fake, starts, post } = await phone(t);
  await post("send", { target: "all", body: "@codex fix the tests" });
  assert.equal(starts.length, 0);
  const notes = fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((e) => e?.system === true).map((e) => e.body);
  assert.ok(notes.some((body) => NOT_INSTALLED.test(body) && RISK.test(body) && /Run on this machine, no sandbox/.test(body)), JSON.stringify(notes));
});

test("the setting is off until the operator turns it on, keeps other keys, and turns off again", async (t) => {
  const { ui, starts, post, setting, file } = await phone(t, { defaults: { autoDeploy: true } });
  const seen = async () => {
    const data = await stateWhere(ui, "project=demo", () => true);
    return [data.hostStarts, Object.keys(data.noSandbox).sort()];
  };
  assert.deepEqual(await setting("GET"), { status: 200, body: { hostStarts: false } });
  assert.deepEqual(await seen(), [false, ["claude", "codex"]]);
  assert.deepEqual(await setting("PUT", { hostStarts: true }), { status: 200, body: { hostStarts: true } });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { autoDeploy: true, hostStarts: true });
  assert.deepEqual(await seen(), [true, ["claude", "codex"]]);
  assert.equal((await post("start", START)).status, 201);
  assert.equal(starts[0].place, "folder");
  await setting("PUT", { hostStarts: false });
  assert.equal((await post("start", START)).status, 409);
  assert.equal((await setting("PUT", { hostStarts: "yes" })).status, 400);
  assert.equal((await setting("PUT", { hostStarts: true }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await setting("PUT", { hostStarts: true }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await setting("POST", { hostStarts: true })).status, 405);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).hostStarts, false);
});

test("a team member and a limit replacement do not start without a sandbox, unless the machine allows it", async (t) => {
  for (const defaults of [{}, { hostStarts: true }]) {
    const { env, cfg, root } = await world(t, { defaults });
    const calls = [];
    const start = async (_cfg, args) => { calls.push(args); return { status: "started", session: "codex#0123456789abcdef" }; };
    const member = await teamStart(cfg, "light", "codex", "fix tests", env, { start, models: { codex: [] } });
    const own = { ...cfg, peer: "claude", session: sessionLabel(UUID) };
    await recordSession(own, { id: UUID, cwd: root, harness: "claude", event: "start", name: "Fix it", model: "claude-opus-5-5" });
    const card = await alertLimit(own, { harness: "claude", limit: { window: "five_hour", windowName: "5-hour", resetsAt: null, wording: true, verified: true, source: "test" }, env, listed: async () => ({ claude: [], codex: ["gpt-5"], cursor: [], opencode: [] }), available: () => ["codex"] });
    const picked = await chooseLimit(cfg, { id: card.id, label: "codex:gpt-5", start, env });
    if (defaults.hostStarts) assert.deepEqual(calls.map((call) => call.place), ["folder", "folder"]);
    else {
      assert.equal(calls.length, 0);
      assert.equal(member.status, "failed");
      assert.match(member.detail, NOT_INSTALLED);
      assert.match(JSON.stringify(picked), NOT_INSTALLED);
    }
  }
});

test("an OpenShell start with no shared sandbox is the runner's to make, never this process's", async (t) => {
  const socket = path.join(tempDir(t, "temmo-sock-"), "runner.sock");
  const bodies = [];
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; });
    req.on("end", () => {
      bodies.push(JSON.parse(text));
      const ok = bodies.length === 1;
      res.writeHead(ok ? 201 : 409, { "content-type": "application/json" }).end(JSON.stringify(ok ? { status: "started", session: SESSION } : { error: "6 sandboxes are running" }));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => server.close());
  const { env, cfg, root } = await world(t, { openshell: true, socket });
  const run = () => assert.fail("nothing runs on the host");
  assert.equal((await startSession(cfg, { ...START, place: "openshell", codeMode: false, claudePermission: "auto", patternRole: "lead", env, run })).session, SESSION);
  assert.deepEqual([bodies[0].project, bodies[0].place, bodies[0].harness, bodies[0].worktreePath], ["demo", "openshell", "codex", undefined]);
  assert.deepEqual([bodies[0].codeMode, bodies[0].claudePermission, bodies[0].patternRole], [false, "auto", "lead"]);
  assert.match((await startSession(cfg, { ...START, mode: "plan", place: "openshell", env, run })).detail, /agent mode only, not plan/);
  assert.equal(bodies.length, 1);
  const tree = path.join(root, ".claude", "worktrees", "w1");
  mkdirSync(tree, { recursive: true });
  assert.deepEqual(await startSession(cfg, { ...START, place: "openshell", origin: tree, env, run }), { status: "failed", detail: "6 sandboxes are running" });
  assert.equal(bodies[1].worktreePath, tree);
  server.close();
  const gone = await startSession(cfg, { ...START, place: "openshell", env: { ...env, TEMMO_RUNNER_SOCKET: socket + ".gone" }, run });
  assert.deepEqual(gone, { status: "failed", detail: "The session runner is unavailable" });
});

test("the reason names what is missing", async (t) => {
  const { env, cfg, root } = await world(t, { openshell: true });
  assert.match(noSandboxReason(cfg, "claude", env), /session runner, which starts the sandbox, is not running/);
  assert.match(noSandboxReason(cfg, "claude", { ...env, PATH: "/nowhere" }), /OpenShell is not installed/);
  assert.match(noSandboxReason(cfg, "gemini", env), /gemini cannot run in the OpenShell sandbox/);
  const plain = path.join(root, "..", "plain");
  mkdirSync(plain);
  writeFileSync(path.join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root: plain, project: "demo" }]));
  assert.match(noSandboxReason(cfg, "claude", env), /needs a git repository/);
});
