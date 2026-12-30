// A landing that runs near its 10 minute sync limit is reported once, and a Stop over it says what it is doing.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { broadcastTopic, inboxTopic, loadConfig } from "../lib/config.ts";
import { parseWireEnvelope } from "../lib/agui.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { LANDING_WATCH_MS } from "../runner/landing-watch.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const CHANNEL = broadcastTopic("demo");
const PARENT_INBOX = inboxTopic("demo", "claude");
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

// A fake Claude whose OpenShell sessions land through a gate the test holds, and whose harness interrupt and steer are
// counted: a Stop over a landing must never reach either.
function sandboxedClaude(env, gate) {
  const sandbox = createClaudeSandbox({ env });
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"], steer: true } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    if (options.place !== "openshell") return handle;
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home: env.HOME, log: ctx.log });
    return {
      ...handle,
      async syncBack(opts) {
        if (opts?.commitsOnly && !gate.started) {
          gate.started = true;
          await gate.released;
        }
        return box.syncBack(ctx.log, opts);
      },
      async steer() { throw new Error("no run to steer"); },
      async interrupt() { gate.interrupts += 1; throw new Error("no run to interrupt"); },
      async close() { await handle.close(); await box.close(ctx.log); },
    };
  };
  return adapter;
}

// One openshell session whose turn ends into a landing the test holds open, on a clock the test moves. With `spawn`,
// a parent session starts first and the landing belongs to a spawned child.
async function lab(t, { spawn = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-landing-near-limit-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "init");
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claudeBin = path.join(home, "claude-bin");
  writeFileSync(claudeBin, "#!/bin/sh\n", { mode: 0o755 });
  const gate = { started: false, released: null, interrupts: 0 };
  let release;
  gate.released = new Promise((resolve) => { release = resolve; });
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), TEMMO_CLAUDE_BIN: claudeBin,
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "claude,operator,runner", TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  let clock = Date.now();
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["claude", sandboxedClaude(env, gate)]]), durable: openDurable(":memory:"),
    env, startGapMs: 0, watch: false, startTimeoutMs: 15000, now: () => clock,
  });
  await runner.boot();
  // The gate goes first: the runner's stop waits for a landing the test is holding.
  t.after(release);
  t.after(() => runner.stop());
  const parent = spawn ? (await runner.start({ project: "demo", harness: "claude", prompt: "parent", place: "folder", system: false })).session : null;
  const { session } = await runner.start({
    project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false,
    ...(spawn ? { managed: true, parent, spawn: true } : {}),
  });
  await until(() => gate.started, "the landing to start");
  return {
    runner, session, parent, gate,
    advance: (ms) => { clock += ms; },
    // The channel posts are plain text; a message to a session arrives as a wire envelope.
    notices: () => fake.state.publishes.filter((p) => p.topic === CHANNEL && p.message.includes("has been landing its turn")),
    toParent: () => fake.state.publishes.filter((p) => p.topic === PARENT_INBOX).map((p) => parseWireEnvelope(p.message)).filter((e) => e?.body?.includes("has been landing its turn")),
  };
}

test("a landing past half its sync limit is reported once on the project channel", async (t) => {
  const { runner, session, notices, advance } = await lab(t);
  advance(LANDING_WATCH_MS - 1000);
  await runner.pump();
  assert.equal(notices().length, 0, "a landing still inside the watch says nothing");
  advance(2000);
  await runner.pump();
  const first = await until(() => notices()[0], "the landing notice");
  assert.equal(first.title, "temmo: landing");
  assert.match(first.message, new RegExp(`^${session} has been landing its turn for 5 minutes;`));
  assert.match(first.message, /copying back from the sandbox, which can take up to 10 minutes\. A landing cannot be stopped; it ends when the copy does\.$/);
  await runner.pump();
  await runner.pump();
  assert.equal(notices().length, 1, "one notice per landing");
  assert.equal(runner.get(session).status, "running", "the watch reports a landing, it never cuts it");
});

test("a Stop over a landing past the watch answers with the landing, and a young one still answers idle", async (t) => {
  const { runner, session, gate, advance } = await lab(t);
  assert.deepEqual(await runner.interrupt(session), { status: "idle" }, "a landing young enough to end soon still answers idle");
  advance(LANDING_WATCH_MS + 1000);
  const stopped = await runner.interrupt(session);
  assert.equal(stopped.status, "landing");
  assert.match(stopped.detail, new RegExp(`^${session} has been landing its turn for 5 minutes;`));
  assert.match(stopped.detail, /There is no turn to stop: it ends when the copy does\.$/);
  assert.equal(gate.interrupts, 0, "a Stop over a landing never reaches the harness");
  assert.equal(runner.get(session).status, "running", "the landing goes on");
});

test("a spawned child's landing is reported to its parent, not to the channel", async (t) => {
  const { runner, session, parent, toParent, advance } = await lab(t, { spawn: true });
  advance(LANDING_WATCH_MS + 1000);
  await runner.pump();
  const notice = await until(() => toParent()[0], "the landing notice to the parent");
  assert.equal(notice.toSession, parent.split("#")[1]);
  assert.match(notice.body, new RegExp(`^\\[spawn_agent\\] ${session} has been landing its turn for 5 minutes;`));
});
