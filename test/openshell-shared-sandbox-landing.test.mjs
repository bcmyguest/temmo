// Two OpenShell sessions started on one project (as the phone starts them) share one sandbox. Each session has its own
// host worktree and its own folder in the sandbox, so each session's commits land only on its own host branch.
// the branch by name; uncommitted work stays in the sandbox, and only a bundle of the new commits crosses (never the clone).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

// A fake Claude whose OpenShell sessions run in the real Claude sandbox host over the fake openshell.
// "commit <file>" commits in the sandbox clone; "loose <file>" leaves an uncommitted file there.
function sandboxedClaude(env) {
  const sandbox = createClaudeSandbox({ env });
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"] } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    if (options.place !== "openshell") return handle;
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home: env.HOME, log: ctx.log });
    const clone = path.join(path.dirname(env.FAKE_OPENSHELL_STATE), "sandboxes", box.name, box.workdir.replace(/^\/sandbox\//, ""));
    const send = handle.send.bind(handle);
    return {
      ...handle,
      clone,
      send(input) {
        const commit = /^commit (\S+)/.exec(input.text)?.[1];
        const loose = /^loose (\S+)/.exec(input.text)?.[1];
        if (commit) {
          writeFileSync(path.join(clone, commit), `${commit}\n`);
          git(clone, "add", commit);
          git(clone, "commit", "--quiet", "-m", `add ${commit}`);
        }
        if (loose) writeFileSync(path.join(clone, loose), `${loose}\n`);
        return send(input);
      },
      syncBack: (opts) => box.syncBack(ctx.log, opts),
      async close() { await handle.close(); await box.close(ctx.log); },
    };
  };
  return adapter;
}

async function lab(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-turn-landing-");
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
  const runner = createRunner({ projects: [cfg], adapters: new Map([["claude", sandboxedClaude(env)]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 15000 });
  await runner.boot();
  t.after(() => runner.stop());
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  return { fake, cfg, runner, calls };
}

const idle = (runner, session) => until(() => runner.get(session).status === "idle", "idle");


test("two OpenShell sessions on one project share a sandbox and each lands only its own commits", async (t) => {
  const { cfg, runner, calls } = await lab(t);
  const a = await runner.start({ project: "demo", harness: "claude", prompt: "commit alpha.txt", place: "openshell", system: false });
  const b = await runner.start({ project: "demo", harness: "claude", prompt: "commit beta.txt", place: "openshell", system: false });
  const worktreeA = readOwned(cfg, a.session.split("#")[1]).cwd;
  const worktreeB = readOwned(cfg, b.session.split("#")[1]).cwd;
  assert.notEqual(worktreeA, worktreeB, "each session has its own host worktree");
  await idle(runner, a.session);
  await idle(runner, b.session);
  await until(() => existsSync(path.join(worktreeA, "alpha.txt")) && existsSync(path.join(worktreeB, "beta.txt")), "the first commits on both host worktrees");
  await until(() => git(worktreeA, "log", "--format=%s", "-1") === "add alpha.txt" && git(worktreeB, "log", "--format=%s", "-1") === "add beta.txt", "the first commits to complete");
  await runner.send(a.session, { text: "commit alpha2.txt" });
  await until(() => git(worktreeA, "log", "--format=%s", "-1") === "add alpha2.txt", "the second commit on A");
  await runner.send(b.session, { text: "commit beta2.txt" });
  await until(() => git(worktreeB, "log", "--format=%s", "-1") === "add beta2.txt", "the second commit on B");
  assert.deepEqual(git(worktreeA, "log", "--format=%s", "-2").split("\n"), ["add alpha2.txt", "add alpha.txt"]);
  assert.deepEqual(git(worktreeB, "log", "--format=%s", "-2").split("\n"), ["add beta2.txt", "add beta.txt"]);
  assert.equal(existsSync(path.join(worktreeA, "beta.txt")), false, "A's branch does not hold B's files");
  assert.equal(existsSync(path.join(worktreeB, "alpha.txt")), false, "B's branch does not hold A's files");
  assert.equal(calls().filter((c) => c[1] === "download").every((c) => !c[3].endsWith("/work")), true, "only bundle directories came down, never a clone");
});
