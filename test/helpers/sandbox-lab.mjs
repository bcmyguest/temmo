// A runner over the fake bus and the fake openshell whose Claude sessions run in the real Claude sandbox host, for the
// request_pr and spawned-child landing tests.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../lib/config.ts";
import { openDurable } from "../../lib/durable.ts";
import { createRunner } from "../../runner/runner.ts";
import { createFakeAdapter } from "../../runner/adapters/fake.ts";
import { createClaudeSandbox } from "../../runner/adapters/cli-sandbox.ts";
import { scaled } from "./time.mjs";
import { fileEnd, tempDir } from "./tmp.mjs";
import { startFakeNtfy } from "./fake-ntfy.mjs";

const OPENSHELL = fileURLToPath(new URL("./fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
export const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();

/** Polls check until it is truthy; fails naming `what` after ms, stretched by npm test's load factor. */
export async function until(check, what, ms = 20000) {
  const end = Date.now() + scaled(ms);
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A fake Claude whose OpenShell sessions run in the real Claude sandbox host over the fake openshell. Each prompt line
// "branch <name>" checks out a new branch in the sandbox clone, "commit <file>" commits a file there and "loose <file>"
// leaves one uncommitted; prompts records every text the session was sent, boxes each opened session's handle and clone.
function sandboxedClaude(env, prompts, boxes) {
  const sandbox = createClaudeSandbox({ env });
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"] } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    if (options.place !== "openshell") return handle;
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home: env.HOME, log: ctx.log });
    const clone = path.join(path.dirname(env.FAKE_OPENSHELL_STATE), "sandboxes", box.name, box.workdir.replace(/^\/sandbox\//, ""));
    const send = handle.send.bind(handle);
    boxes.push({ handle, clone, name: box.name });
    return {
      ...handle,
      send(input) {
        prompts.push(input.text);
        for (const line of input.text.split("\n")) {
          const branch = /^branch (\S+)/.exec(line)?.[1];
          const commit = /^commit (\S+)/.exec(line)?.[1];
          const loose = /^loose (\S+)/.exec(line)?.[1];
          if (loose) writeFileSync(path.join(clone, loose), `${loose}\n`);
          if (branch) git(clone, "checkout", "--quiet", "-b", branch);
          if (commit) {
            writeFileSync(path.join(clone, commit), `${commit}\n`);
            git(clone, "add", commit);
            git(clone, "commit", "--quiet", "-m", `add ${commit}`);
          }
        }
        return send(input);
      },
      syncBack: (opts) => box.syncBack(ctx.log, opts),
      async close() { await handle.close(); await box.close(ctx.log); },
    };
  };
  return adapter;
}

// A runner over the fake bus and fake openshell, for a repo on main (or on threadBranch when given).
/** createRunner's prCloseTimer without the wait: expire() fires every close still armed, and each one armed after it. */
export function closeClock() {
  const armed = new Set();
  let expired = false;
  let count = 0;
  const soon = (job) => { if (armed.delete(job)) setTimeout(job.fire, 10); };
  return {
    prCloseTimer(fire) {
      const job = { fire };
      armed.add(job);
      count += 1;
      if (expired) soon(job);
      return () => armed.delete(job);
    },
    armed: () => count,
    expire() {
      expired = true;
      for (const job of [...armed]) soon(job);
    },
  };
}

export async function lab(t, { threadBranch = "", watch = false, landRun, prIdleCloseMs, prCloseTimer, verifySweepMs, startTimer } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-sandbox-pr-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "init");
  if (threadBranch) {
    git(root, "checkout", "--quiet", "-b", threadBranch);
    git(root, "commit", "--quiet", "--allow-empty", "-m", "thread work");
  }
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claudeBin = path.join(home, "claude-bin");
  writeFileSync(claudeBin, "#!/bin/sh\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home,
    // An OpenShell sandbox's node and git find their libraries and helpers through these; on a host they are unset.
    ...Object.fromEntries(["LD_LIBRARY_PATH", "GIT_EXEC_PATH"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])), XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), TEMMO_CLAUDE_BIN: claudeBin,
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner", TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const prompts = [];
  const boxes = [];
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["codex", createFakeAdapter({ harness: "codex" })], ["claude", sandboxedClaude(env, prompts, boxes)]]),
    durable: openDurable(":memory:"), env, startGapMs: 0, watch, startTimeoutMs: 15000, ...(startTimer ? { startTimer } : {}), ...(landRun ? { landRun } : {}), ...(prIdleCloseMs ? { prIdleCloseMs } : {}), ...(prCloseTimer ? { prCloseTimer } : {}), ...(verifySweepMs ? { verifySweepMs } : {}),
  });
  await runner.boot();
  t.after(() => runner.stop());
  return { fake, cfg, root, runner, prompts, boxes, env };
}

export const idle = (runner, session) => until(() => runner.get(session).status === "idle", "idle");
