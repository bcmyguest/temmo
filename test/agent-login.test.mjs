// An agent CLI without a login: the runner keeps the message and marks the session, and the page counts it as waiting.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hasLogin, loginFailure, loginNeed } from "../lib/agent-login.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { waitingItems } from "../web/lib/attention.js";
import { liveRows, sessionTurns } from "../web/lib/project-feed.js";
import { isWorking, sessionState } from "../web/lib/session-state.js";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NO_LOGIN = "Not logged in · Please run /login";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// One owned claude session on the fake adapter, whose turns hang until the test ends them.
async function withSession(t, run) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-agent-login-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const handles = [];
  const adapter = createFakeAdapter({ harness: "claude" });
  for (const op of ["open", "resume"]) {
    const original = adapter[op].bind(adapter);
    // The turn fails and the process stays, as with the real CLIs.
    adapter[op] = async (...args) => {
      const handle = await original(...args.map((arg) => arg?.emit ? { ...arg, exited() {} } : arg));
      handles.push(handle);
      return handle;
    };
  }
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")), env, startGapMs: 0, watch: false,
  });
  await runner.boot();
  try {
    const address = (await runner.start({ project: "demo", harness: "claude", prompt: "hang first task", place: "folder" })).session;
    const sent = () => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);
    const listed = () => listSessions(cfg).find((s) => s.id === address);
    const running = (count) => until(() => runner.get(address).run && sent().length === count, `turn ${count}`);
    const refuse = async () => { handles.at(-1).crash(NO_LOGIN); await until(() => listed()?.login, "the login note"); };
    await run({ runner, adapter, address, sent, listed, running, refuse });
  } finally {
    await runner.stop();
  }
}

test("a turn without a login leaves the session waiting, not working; Try again sends the same message on a new harness", (t) => withSession(t, async ({ runner, adapter, address, sent, listed, running, refuse }) => {
  await running(1);
  await refuse();
  const { login, runnerStatus, offlineReason } = listed();
  assert.equal(offlineReason, undefined);
  assert.equal(login.name, "Claude Code");
  assert.equal(login.command, "claude auth login");
  assert.equal(runnerStatus, "idle");
  const card = { ...listed(), online: true, lastActivityAt: Date.now() };
  assert.equal(sessionState(card, Date.now()), "waiting");
  assert.equal(isWorking(card, Date.now()), false);

  assert.deepEqual(await runner.retry(address), { status: "retrying" });
  await running(2);
  assert.equal(sent()[1], sent()[0]);
  assert.equal(adapter.calls.filter((c) => c.op === "resume").length, 1, "a harness that reads its login anew");
  assert.equal(listed().login, undefined);

  // Still no login: the message is kept again.
  await refuse();
  await runner.retry(address);
  await running(3);
  assert.equal(sent()[2], sent()[0]);
}));

test("a message typed after the login failure carries the kept one, and a retry with nothing kept starts no turn", (t) => withSession(t, async ({ runner, address, sent, running, refuse }) => {
  await running(1);
  assert.deepEqual(await runner.retry(address), { status: "online" });
  await refuse();
  await runner.send(address, { text: "hang and this too" });
  await running(2);
  assert.ok(sent()[1].startsWith(sent()[0]) && sent()[1].includes("hang and this too"), sent()[1]);
}));

test("a kept slash command still runs alone, ahead of the next message, and a second failure keeps both", (t) => withSession(t, async ({ runner, adapter, address, sent, running, refuse }) => {
  await running(1);
  adapter.calls.length = 0;
  await runner.interrupt(address);
  await until(() => !runner.get(address).run, "the first turn's end");
  await runner.send(address, { text: "/hang", command: true });
  await running(1);
  await refuse();
  await runner.send(address, { text: "hang go on" });
  await running(2);
  assert.deepEqual(sent(), ["/hang", "/hang"]);
  await refuse();
  assert.deepEqual(sent(), ["/hang", "/hang"], "nothing runs until the operator tries again");
  await runner.retry(address);
  await running(3);
  assert.equal(sent()[2], "/hang");
  await runner.interrupt(address);
  await running(4);
  assert.equal(sent()[3], "hang go on");
}));

test("a slash command after the login failure runs behind the kept message", (t) => withSession(t, async ({ runner, address, sent, running, refuse }) => {
  await running(1);
  await refuse();
  await runner.send(address, { text: "/hang", command: true });
  await running(2);
  assert.equal(sent()[1], sent()[0]);
  await runner.interrupt(address);
  await running(3);
  assert.equal(sent()[2], "/hang");
}));

test("a start that dies for want of a login names the command, not a log file", async (t) => {
  const root = tempDir(t, "temmo-agent-login-start-"), bin = tempDir(t, "temmo-agent-login-bin-"), home = tempDir(t, "temmo-agent-login-home-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "codex" }]));
  const env = { HOME: home, PATH: bin + ":" + process.env.PATH, TEMMO_STATE_DIR: path.join(home, "state") };
  const start = (line) => {
    writeFileSync(path.join(bin, "codex"), "#!/bin/sh\necho '" + line + "' >&2\nexit 1\n", { mode: 0o755 });
    return startSession({ project: "demo", stateDir: env.TEMMO_STATE_DIR }, { harness: "codex", prompt: "hi", env, waitMs: 4000 });
  };
  assert.equal((await start("Error: Not logged in. Run `codex login` or set CODEX_API_KEY.")).detail, "Codex is not logged in: run codex login, then start it again");
  assert.match((await start("Error: out of memory")).detail, /^codex exited 1; see /);
});

test("each CLI's own words for no login are known, and an ordinary failure is not", () => {
  for (const [harness, message, detail] of [
    ["claude", NO_LOGIN], ["claude", "authentication_failed"], ["pi", "No API key found for the selected model.\n\nUse /login"],
    ["codex", "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header"], ["codex", "stream error", { codexErrorInfo: "unauthorized" }],
    ["cursor", "Authentication required"], ["opencode", "Unauthorized", { status: 401 }],
  ]) assert.equal(loginFailure(harness, message, detail), true, harness + ": " + message);
  for (const harness of ["claude", "codex", "cursor", "opencode", "pi", "constructor"])
    for (const message of ["the harness process exited", "API Error: 500", undefined]) assert.equal(loginFailure(harness, message), false, harness + ": " + message);
});

test("the pi command takes its provider from the model", () => {
  assert.equal(loginNeed("pi", { env: {}, model: "anthropic/some-model" }).command, "pi auth login anthropic");
  assert.equal(loginNeed("pi", { env: {} }).command, "pi auth login <provider>");
});

test("the check says no only when the CLI does", async (t) => {
  const bin = tempDir(t, "temmo-agent-login-bin-"), home = tempDir(t, "temmo-agent-login-home-");
  const env = { PATH: bin, HOME: home };
  const cli = (name, body) => writeFileSync(path.join(bin, name), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
  assert.equal(await hasLogin("claude", env), null, "no CLI");
  cli("claude", `echo '{"loggedIn":false}'; exit 1`);
  assert.equal(await hasLogin("claude", env), false);
  cli("claude", `echo '{"loggedIn":true}'`);
  assert.equal(await hasLogin("claude", env), true);
  cli("claude", "echo unknown command; exit 1");
  assert.equal(await hasLogin("claude", env), null);
  cli("codex", "echo Not logged in >&2; exit 1");
  assert.equal(await hasLogin("codex", env), false);
  assert.equal(await hasLogin("codex", { ...env, OPENAI_API_KEY: "x" }), null, "a key may do without");
  mkdirSync(path.join(home, ".codex"));
  writeFileSync(path.join(home, ".codex", "config.toml"), 'model_provider = "local"\n');
  assert.equal(await hasLogin("codex", env), null, "another provider");
  assert.equal(await hasLogin("opencode", env), null);
});

test("the project chat shows no working row for a session whose input failed for want of a login", () => {
  const rows = [{ id: "a", agent: "pi#1", type: "start", input: "session started", time: 100 }, { id: "b", agent: "pi#1", type: "error", output: "input not delivered: No API key found", time: 101 }];
  const live = (...noLogin) => liveRows(sessionTurns(rows), rows, 102_000, ...noLogin).map((row) => row.agent);
  assert.deepEqual(live(), ["pi#1"], "the turn has no stop");
  assert.deepEqual(live(new Set(["pi#1"])), []);
});

test("a session without a login is one waiting item beside its open prompts", () => {
  const login = { name: "Codex", command: "codex login", at: 1 };
  const kinds = (agent) => waitingItems([{ id: "codex#1", online: true, login, ...agent }], 2).map((item) => item.kind);
  assert.deepEqual(kinds({}), ["Login"]);
  assert.deepEqual(kinds({ pending: [{ kind: "Question" }] }), ["Question", "Login"]);
  assert.deepEqual(kinds({ gone: true }), []);
});
