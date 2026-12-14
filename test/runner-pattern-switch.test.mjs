// The runner's switch route (POST /v1/pattern-runs/switch on the control socket): a target the lists do not offer and a session that
// holds no live role are refused, and nothing moves. The switch itself is covered at the member seam (test/pattern-switch.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../lib/config.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { runnerRequest, runnerSocket } from "../lib/runner-request.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

async function withRunner(fn) {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "cursor,claude,operator,runner" };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [], patternNudges: 0 }));
    await saveTeamText(ctx.cfg, "duo", `digraph duo {
      pm [agent=cursor, prompt="Plan"];
      pm -> done [on="planned"];
    }`, ctx.env, {});
    const cursor = createFakeAdapter({ harness: "cursor", capabilities: { places: ["openshell"] } });
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const instance = makeRunner(ctx, [cursor, claude]);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

test("the runner's switch route refuses a model the lists do not offer and a session that holds no live role", async () => {
  await withRunner(async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    assert.match(started.session, /^cursor#/);
    await until(() => runStatus(ctx.cfg, started.id).status === "running" ? true : null, "run running");
    const post = (body) => runnerRequest("POST", "/v1/pattern-runs/switch", body, { socket: runnerSocket(ctx.env) });
    const unlisted = await post({ project: "demo", id: started.id, address: started.session, model: "claude:claude-nope" });
    assert.equal(unlisted.status, 400);
    assert.match(unlisted.body.error, /unknown model "claude-nope" for claude/);
    const stranger = await post({ project: "demo", id: started.id, address: "claude#ffff000000000000", model: "claude:claude-opus-5-5" });
    assert.equal(stranger.status, 409);
    assert.match(stranger.body.error, /holds no live role/);
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.status, "running");
    assert.equal(run.failovers ?? null, null);
    assert.equal(run.instances.pm[0], started.session);
  });
});
