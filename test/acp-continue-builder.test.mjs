// The runner's own continueBuilder must refuse a configured ACP agent as it does for the UI route: a builder
// continuation opens with no place and no mode asked of the operator, and an ACP agent starts only where both show.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acpAgent, acpAgentsFile } from "../lib/acp-agents.ts";
import { setup, gitRepo } from "./helpers/runner-ctx.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { builderPaths } from "../lib/builder.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { openTasks } from "../lib/tasks.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";

// One project on a fake bus with a stopped builder on a task's worktree, and a registry naming a gemini agent.
async function world(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const config = path.join(ctx.home, ".config", "temmo");
  chmodSync(config, 0o700);
  writeFileSync(acpAgentsFile(ctx.env), JSON.stringify({ agents: [{ name: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"] }] }), { mode: 0o600 });
  const tasks = openTasks("demo", ctx.env);
  const paths = builderPaths("handoff", ctx.env);
  const git = (...args) => execFileSync("git", args, { cwd: ctx.root, stdio: "pipe" });
  git("worktree", "add", "-b", "builder/handoff", paths.worktree);
  const owner = "codex#0123456789abcdef";
  await tasks.add({ id: "handoff", title: "Finish draft", owner, status: "blocked" });
  await tasks.update("handoff", { owner });
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.state, JSON.stringify({
    id: "handoff", project: "demo", task: "handoff", harness: "codex", address: owner, phase: "stopped", branch: "builder/handoff", worktree: paths.worktree,
  }));
  const adapter = createFakeAdapter({ harness: "claude" });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  return { ...ctx, adapter, runner };
}

test("the runner refuses a configured ACP agent as a builder continuation", async (t) => {
  const ctx = await world(t);
  // The guard below only means something while the registry really names the agent.
  assert.ok(acpAgent("gemini", ctx.env), "the test registry names gemini");
  await assert.rejects(
    ctx.runner.continueBuilder({ project: "demo", taskId: "handoff", harness: "gemini" }),
    { status: 400, message: /Gemini CLI cannot continue a builder; pick a built-in harness/ },
  );
  assert.equal(ctx.adapter.calls.length, 0, "the agent never opened a session");
  assert.deepEqual(listOwned(ctx.cfg).filter((r) => r.status !== "ended"), [], "no session was claimed");
});

test("a built-in harness still continues the same stopped builder", async (t) => {
  const ctx = await world(t);
  const started = await ctx.runner.continueBuilder({ project: "demo", taskId: "handoff", harness: "claude" });
  assert.equal(started.status, "started");
});
