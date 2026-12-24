// A first prompt may be as long as a message (MAX_BODY_CHARS), on every path that carries it to the harness.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { builderPaths } from "../lib/builder.ts";
import { loadConfig, loadProjects, MAX_BODY_CHARS } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { checkPrompt, startSession } from "../lib/sessions/launch.ts";
import { spawnAgent } from "../lib/spawn.ts";
import { openTasks } from "../lib/tasks.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { MAX_REQUEST_BYTES } from "../runner/control.ts";
import { createRunner } from "../runner/runner.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const ID = "22222222-2222-4333-8444-555555555555";
// Three bytes a character in UTF-8, the widest a UTF-16 code unit gets.
const WIDE = "漢".repeat(MAX_BODY_CHARS);
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_RECORD + ".tmp", process.argv.at(-1));
fs.renameSync(process.env.FAKE_RECORD + ".tmp", process.env.FAKE_RECORD);
console.log(JSON.stringify({ type: "thread.started", thread_id: "${ID}" }));
`;

function home(t, extra = {}) {
  const dir = tempDir(t, "temmo-prompt-limit-");
  const root = join(dir, "project");
  const bin = join(dir, "bin");
  for (const made of [root, bin, join(dir, ".config", "temmo")]) mkdirSync(made, { recursive: true });
  startInFolder(dir);
  writeFileSync(join(bin, "codex"), FAKE_CODEX, { mode: 0o755 });
  writeFileSync(join(bin, "openshell"), "#!/bin/sh\n", { mode: 0o755 });
  const env = { HOME: dir, PATH: `${bin}:${process.env.PATH}`, FAKE_RECORD: join(dir, "prompt"), CODEX_HOME: join(dir, ".codex"), TEMMO_STATE_DIR: join(dir, "state"),
    TEMMO_SESSION: "aaaaaaaaaaaaaaaa", TEMMO_PEER: "claude", TEMMO_UI_ORIGIN: "x", ...extra };
  return { dir, root, env };
}

test("the limit is the message limit, and the refusal names it", () => {
  assert.equal(MAX_BODY_CHARS, 16000);
  assert.equal(checkPrompt("x".repeat(16000)).text?.length, 16000);
  assert.equal(checkPrompt("x".repeat(16001)).error, "Enter a first prompt of 1–16000 characters");
});

test("spawn_agent sends a full multi-byte brief in a request the runner takes", async () => {
  let sent;
  const request = async (_method, _path, body) => { sent = body; return { status: 201, body: { session: "codex#fedcba9876543210" } }; };
  await spawnAgent({ project: "demo", peer: "claude", session: "0123456789abcdef" }, { harness: "codex", brief: WIDE }, { env: { PATH: "" }, request });
  assert.equal(sent.prompt, WIDE);
  assert.ok(Buffer.byteLength(JSON.stringify(sent)) <= MAX_REQUEST_BYTES);
});

test("the composer's start takes a full multi-byte prompt to the harness whole, and refuses one character more", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { dir, root, env } = home(t);
  writeFileSync(join(dir, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  const post = (prompt) => ui.handle(new Request(`${base}/api/start`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", harness: "codex", prompt }),
  }), "start");
  const over = await post("x".repeat(MAX_BODY_CHARS + 1));
  assert.equal(over.status, 400);
  assert.match(await over.text(), /1–16000 characters/);
  const started = await post(WIDE);
  assert.equal(started.status, 201, await started.text());
  for (const end = Date.now() + 5000; !existsSync(env.FAKE_RECORD) && Date.now() < end;) await delay(20);
  assert.equal(readFileSync(env.FAKE_RECORD, "utf8"), WIDE);
});

test("a shared OpenShell sandbox takes a full plain prompt, and a wider one is refused with the byte limit", async (t) => {
  const { dir, root, env } = home(t, { TEMMO_OPENSHELL_SANDBOX: "box" });
  writeFileSync(join(dir, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "codex" }]));
  let runs = 0;
  const run = (_file, _args, options) => {
    runs += 1;
    writeSync(options.stdio[1], `${JSON.stringify({ type: "thread.started", thread_id: ID })}\n`);
    return Object.assign(new EventEmitter(), { unref() {} });
  };
  const start = (prompt) => startSession({ project: "demo", stateDir: env.TEMMO_STATE_DIR, peers: ["codex"], root }, { harness: "codex", prompt, place: "openshell", env, run, waitMs: 2000 });
  const refused = await start(WIDE);
  assert.equal(refused.status, "failed");
  assert.match(refused.detail, /48000 bytes.*takes 32768/);
  assert.equal(runs, 0);
  const started = await start("x".repeat(MAX_BODY_CHARS));
  assert.equal(started.status, "started", started.detail);
});

for (const [length, what] of [[1200, "carries a long progress note whole"], [20000, "says where it was cut when the notes do not fit"]]) {
  test(`the prompt that continues a stopped builder ${what}`, async (t) => {
    const fake = await startFakeNtfy();
    t.after(() => fake.close());
    const { dir, root, env: base } = home(t);
    const env = { ...base, TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "" };
    const cfg = loadConfig(env, { cwd: root });
    const paths = builderPaths("handoff", env);
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-b", "main");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "Initial");
    git("worktree", "add", "-b", "builder/handoff", paths.worktree);
    const owner = "codex#0123456789abcdef";
    const tasks = openTasks("demo", env);
    await tasks.add({ id: "handoff", title: "Finish draft", owner, status: "blocked" });
    const note = `${"word ".repeat(length / 5 - 1)}end.`;
    await tasks.update("handoff", { owner, progress: { by: owner, text: note } });
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.state, JSON.stringify({ id: "handoff", project: "demo", task: "handoff", harness: "codex", address: owner,
      phase: "stopped", branch: "builder/handoff", worktree: paths.worktree }));
    const claude = createFakeAdapter({ harness: "claude" });
    const runner = createRunner({ projects: [cfg], adapters: new Map([["claude", claude]]), durable: openDurable(join(dir, "runner.db")), env, startGapMs: 0, watch: false });
    await runner.boot();
    t.after(() => runner.stop());
    await runner.continueBuilder({ project: "demo", taskId: "handoff", harness: "claude" });
    let text;
    for (const end = Date.now() + 5000; !text && Date.now() < end;) {
      await delay(20);
      text = claude.calls.find((call) => call.op === "send")?.text;
    }
    if (length < MAX_BODY_CHARS) assert.ok(text.includes(note), "the whole note is in the prompt");
    else assert.match(text, /\[temmo\] Cut here\. The rest is in .* and temmo task show handoff\./);
  });
}
