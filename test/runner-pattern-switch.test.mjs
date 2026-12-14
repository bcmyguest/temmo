// The runner's switch route (POST /v1/pattern-runs/switch on the control socket), with fake adapters. A prompt that says "hang"
// holds the role's turn open (runner/adapters/fake.ts), so the refusal while in a turn is exact; an interrupt ends that turn,
// which then waits idle, and the switch moves the role. Each check waits on the published record, not on an idle guess.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../lib/config.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { listOwned } from "../lib/sessions/registry.ts";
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
      pm [agent=cursor, prompt="Plan hang"];
      pm -> done [on="planned"];
    }`, ctx.env, {});
    const cursor = createFakeAdapter({ harness: "cursor", capabilities: { places: ["openshell"] } });
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const instance = makeRunner(ctx, [cursor, claude]);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

const post = (ctx, body) => runnerRequest("POST", "/v1/pattern-runs/switch", body, { socket: runnerSocket(ctx.env) });
const recordOf = (ctx, address) => listOwned(ctx.cfg).find((record) => record.address === address);

test("the runner's switch route refuses a model the lists do not offer and a session that holds no live role", async () => {
  await withRunner(async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    assert.match(started.session, /^cursor#/);
    const unlisted = await post(ctx, { project: "demo", id: started.id, address: started.session, model: "claude:claude-nope" });
    assert.equal(unlisted.status, 400);
    assert.match(unlisted.body.error, /unknown model "claude-nope" for claude/);
    const stranger = await post(ctx, { project: "demo", id: started.id, address: "claude#ffff000000000000", model: "claude:claude-opus-5-5" });
    assert.equal(stranger.status, 409);
    assert.match(stranger.body.error, /holds no live role/);
    assert.equal(runStatus(ctx.cfg, started.id).failovers ?? null, null);
  });
});

test("a switch while the role's turn is in flight is refused, and nothing moves", async () => {
  await withRunner(async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    await until(() => recordOf(ctx, started.session)?.status === "running" || null, "the role's turn is in flight");
    const refused = await post(ctx, { project: "demo", id: started.id, address: started.session, model: "claude:claude-haiku-5-5" });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /is in a turn; switch it once the turn ends/);
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.failovers ?? null, null);
    assert.equal(run.instances.pm[0], started.session);
    assert.equal(recordOf(ctx, started.session).status, "running");
  });
});

test("a switch of an idle live role moves it to the chosen model, records an operator failover, and closes the old session", async () => {
  await withRunner(async ({ ctx, runner }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    await until(() => recordOf(ctx, started.session)?.status === "running" || null, "the role's turn is in flight");
    // Interrupting the hung turn ends it; an interrupted turn is not nudged, so the role waits idle.
    await runner.interrupt(started.session);
    await until(() => recordOf(ctx, started.session)?.status === "idle" || null, "the role is idle after its turn");
    const moved = await post(ctx, { project: "demo", id: started.id, address: started.session, model: "claude:claude-haiku-5-5" });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.status, "replaced");
    assert.equal(moved.body.label, "claude:claude-haiku-5-5");
    const run = await until(() => { const current = runStatus(ctx.cfg, started.id); return current.failovers?.length ? current : null; }, "the operator failover is recorded");
    assert.deepEqual(run.failovers.map(({ role, from, to, reason, replaced }) => ({ role, from, to, reason, replaced })), [
      { role: "pm", from: "cursor", to: "claude:claude-haiku-5-5", reason: "operator", replaced: started.session },
    ]);
    assert.equal(run.instances.pm[0], moved.body.session);
    assert.match(moved.body.session, /^claude#/);
    await until(() => recordOf(ctx, started.session)?.status === "ended" || null, "the replaced session closes");
  });
});
