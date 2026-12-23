// A session is idle only once its turn's landing (syncBack) has finished: a caller that sees idle can use the host worktree.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A fake Claude whose OpenShell sessions run in the real Claude sandbox host. The first landing (commitsOnly sync)
// waits on gate.release, so a test can look at the session while its turn is landing.
function sandboxedClaude(env, gate) {
  const sandbox = createClaudeSandbox({ env });
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"], steer: true } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    let runEnded = () => {};
    const handle = await open(options, { ...ctx, emit: (event) => { ctx.emit(event); if (event.type === "RUN_FINISHED") runEnded(); } });
    if (options.place !== "openshell") return handle;
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home: env.HOME, log: ctx.log });
    const clone = path.join(path.dirname(env.FAKE_OPENSHELL_STATE), "sandboxes", box.name, box.workdir.replace(/^\/sandbox\//, ""));
    const send = handle.send.bind(handle);
    return {
      ...handle,
      clone,
      send(input) {
        const commit = /^commit (\S+)/.exec(input.text)?.[1];
        if (commit) {
          writeFileSync(path.join(clone, commit), `${commit}\n`);
          git(clone, "add", commit);
          git(clone, "commit", "--quiet", "-m", `add ${commit}`);
        }
        if (input.text !== "refuse late") return send(input);
        // The run ends before the harness answers the send, as when Codex exits between turn/started and its reply.
        const ended = new Promise((resolve) => { runEnded = resolve; });
        return send(input).then(() => ended).then(() => { throw new Error("connection closed"); });
      },
      async syncBack(opts) {
        if (opts?.commitsOnly && !gate.started) {
          gate.started = true;
          await gate.released;
        }
        return box.syncBack(ctx.log, opts);
      },
      // Like the claude adapter, steer and interrupt fail when no run is in flight; a landing holds the session with none.
      async steer() { throw new Error("no run to steer"); },
      async interrupt() { throw new Error("no run to interrupt"); },
      async close() { await handle.close(); await box.close(ctx.log); },
    };
  };
  return adapter;
}

async function lab(t, gate) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-idle-after-landing-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "init");
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claudeBin = path.join(home, "claude-bin");
  writeFileSync(claudeBin, "#!/bin/sh\n", { mode: 0o755 });
  const log = path.join(home, "openshell.log");
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_OPENSHELL_LOG: log, TEMMO_CLAUDE_BIN: claudeBin,
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "claude,operator,runner", TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const runner = createRunner({ projects: [cfg], adapters: new Map([["claude", sandboxedClaude(env, gate)]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 15000 });
  await runner.boot();
  t.after(() => runner.stop());
  return { fake, cfg, runner };
}

test("a session is not idle while its turn's commits are still landing on the host worktree", async (t) => {
  const gate = { started: false, released: null };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const { cfg, runner } = await lab(t, gate);
  try {
    const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
    const worktree = readOwned(cfg, session.split("#")[1]).cwd;
    await until(() => gate.started, "the landing to start");
    // The landing is held open: the turn has ended, but the host worktree does not have its commit yet. Idle must
    // stay absent for the whole window, so the check runs on every poll rather than once after a fixed wait.
    for (const end = Date.now() + 200; Date.now() < end;) {
      assert.notEqual(runner.get(session).status, "idle", "idle before the landing finished");
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(existsSync(path.join(worktree, "one.txt")), false);
    release();
    await until(() => runner.get(session).status === "idle", "idle after the landing");
    assert.equal(existsSync(path.join(worktree, "one.txt")), true, "the commit is on the host worktree when idle");
    assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt");
  } finally {
    // A failed assertion must not leave the landing held, or the runner's teardown waits on it forever.
    release();
  }
});

test("steer and interrupt during a landing do not reach the harness, and the queued input runs after the landing", async (t) => {
  const gate = { started: false, released: null };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const { cfg, runner } = await lab(t, gate);
  try {
    const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
    const worktree = readOwned(cfg, session.split("#")[1]).cwd;
    await until(() => gate.started, "the landing to start");
    const steered = await runner.send(session, { text: "commit two.txt", steer: true });
    assert.equal(steered.status, "queued", "a steer during a landing queues instead of reaching the harness");
    assert.deepEqual(await runner.interrupt(session), { status: "idle" });
    release();
    await until(() => existsSync(path.join(worktree, "two.txt")), "the queued input's commit");
    await until(() => runner.get(session).status === "idle", "idle after the queued turn");
    assert.equal(git(worktree, "log", "--format=%s", "-1"), "add two.txt");
  } finally {
    release();
  }
});

test("the stop row reaches the bus only once the landing has finished", async (t) => {
  const gate = { started: false, released: null };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const { fake, cfg, runner } = await lab(t, gate);
  const rows = (text) => fake.state.publishes.findIndex((p) => p.message.includes(text));
  try {
    const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
    const worktree = readOwned(cfg, session.split("#")[1]).cwd;
    await until(() => gate.started, "the landing to start");
    for (const end = Date.now() + 200; Date.now() < end;) {
      assert.equal(rows('"event":"stop"'), -1, "a stop row before the landing finished");
      await new Promise((r) => setTimeout(r, 20));
    }
    release();
    await until(() => rows('"event":"stop"') >= 0, "the stop row");
    assert.equal(runner.get(session).status, "idle");
    assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt");
    await until(() => rows("landed 1 commit from the sandbox") > rows('"event":"stop"'), "the landing note after the stop row");
  } finally {
    release();
  }
});

test("a close during a landing waits for it, and the commits reach the host worktree", async (t) => {
  const gate = { started: false, released: null };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const { cfg, runner } = await lab(t, gate);
  try {
    const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
    const worktree = readOwned(cfg, session.split("#")[1]).cwd;
    await until(() => gate.started, "the landing to start");
    const closed = runner.close(session);
    release();
    assert.deepEqual(await closed, { status: "ended" });
    assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt");
    assert.equal(readOwned(cfg, session.split("#")[1]).cut, undefined, "a finished turn is not marked cut");
  } finally {
    release();
  }
});

test("a landing that finishes while the runner stops leaves the session idle on disk", async (t) => {
  const gate = { started: false, released: null };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const { cfg, runner } = await lab(t, gate);
  try {
    const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
    await until(() => gate.started, "the landing to start");
    const stopping = runner.stop();
    release();
    await stopping;
    const record = readOwned(cfg, session.split("#")[1]);
    assert.equal(record.status, "idle");
    assert.equal(record.cut, undefined);
  } finally {
    release();
  }
});

test("a send that fails after its run has ended lets the next message run and a close finish", async (t) => {
  const { fake, cfg, runner } = await lab(t, { started: true });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const worktree = readOwned(cfg, session.split("#")[1]).cwd;
  await until(() => existsSync(path.join(worktree, "one.txt")) && runner.get(session).status === "idle", "idle after the first turn");
  await runner.send(session, { text: "refuse late" });
  await until(() => fake.state.publishes.some((p) => p.message.includes("input not delivered: connection closed")), "the failed send's error row");
  assert.equal(runner.get(session).status, "idle");
  await runner.send(session, { text: "commit two.txt" });
  await until(() => existsSync(path.join(worktree, "two.txt")), "the next message's commit");
  await until(() => runner.get(session).status === "idle", "idle after the next turn");
  assert.deepEqual(await runner.close(session), { status: "ended" });
});
