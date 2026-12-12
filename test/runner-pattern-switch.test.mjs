// The runner's switch of a live pattern member to another model: the failover path with reason operator, the old session closed,
// and a target the DOT member check refuses rejected before anything moves.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig } from "../lib/config.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

// A cursor harness whose turns end in an error, so the run fails over to claude and the switch has a live claude member to move.
function brokenAdapter(harness) {
  const adapter = createFakeAdapter({ harness, capabilities: { places: ["openshell"] } });
  const open = adapter.open;
  adapter.open = (options, context) => open(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.RUN_FINISHED) event = { type: EventType.RUN_ERROR, message: "agent: command not found", metadata: { temmo: { runId: event.runId } } };
      context.emit(event);
    },
  });
  return adapter;
}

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
      pm [agent=cursor, prompt="Plan", fallback=claude];
      pm -> done [on="planned"];
    }`, ctx.env, {});
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const instance = makeRunner(ctx, [brokenAdapter("cursor"), claude]);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner, claude, fake });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

test("the runner moves a live pattern member to the chosen model: the old session closes and the run records reason operator", async () => {
  await withRunner(async ({ ctx, runner, claude }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    const failed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    const before = failed.instances.pm[0];
    await until(() => listOwned(ctx.cfg).find((item) => item.address === before && item.status === "idle"), "member idle");

    const moved = await runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: before, to: "claude:sonnet" });
    assert.equal(moved.status, "replaced");
    assert.equal(moved.label, "claude:sonnet");
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.status, "running");
    assert.notEqual(run.instances.pm[0], before);
    assert.match(run.instances.pm[0], /^claude#/);
    const last = run.failovers.at(-1);
    assert.deepEqual({ from: last.from, to: last.to, reason: last.reason, replaced: last.replaced }, { from: "claude", to: "claude:sonnet", reason: "operator", replaced: before });
    assert.ok(claude.calls.some((call) => call.op === "open" && call.options.model === "sonnet" && call.options.patternRun === started.id));
    await until(() => listOwned(ctx.cfg).find((record) => record.address === before && record.status === "ended"), "the old session closes");
  });
});

test("the runner refuses a switch to an unknown model or for a session that holds no role of the run", async () => {
  await withRunner(async ({ ctx, runner }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    const failed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    const member = failed.instances.pm[0];
    await until(() => listOwned(ctx.cfg).find((item) => item.address === member && item.status === "idle"), "member idle");
    await assert.rejects(runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: member, to: "claude:not-a-model" }), (error) => error.status === 400 && /unknown model "not-a-model" for claude/.test(error.message));
    await assert.rejects(runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: "claude#0000000000000000", to: "claude:sonnet" }), (error) => error.status === 409);
    assert.equal(runStatus(ctx.cfg, started.id).instances.pm[0], member);
  });
});

test("the runner refuses a switch while the member's turn is in flight, and moves it once the turn ends", async () => {
  await withRunner(async ({ ctx, runner, claude, fake }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    const failed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    const member = failed.instances.pm[0];
    await until(() => listOwned(ctx.cfg).find((item) => item.address === member && item.status === "idle"), "member idle");
    // "hang" keeps the fake harness's turn open until it is interrupted.
    await runner.send(member, { text: "hang on this turn", steer: false });
    await until(() => JSON.stringify(fake.state.publishes).includes("hang on this turn") && runner.get(member).status === "running", "the turn started");
    await assert.rejects(runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: member, to: "claude:sonnet" }), (error) => error.status === 409 && /mid-turn/.test(error.message));
    assert.equal(runStatus(ctx.cfg, started.id).instances.pm[0], member);
    await runner.interrupt(member);
    await until(() => runner.get(member).status === "idle", "the turn ended");
    const moved = await runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: member, to: "claude:sonnet" });
    assert.equal(moved.status, "replaced");
    assert.notEqual(runStatus(ctx.cfg, started.id).instances.pm[0], member);
    assert.ok(claude.calls.some((call) => call.op === "open" && call.options.model === "sonnet"));
  });
});

test("two switches of one member at once: the second is refused and the role moves once", async () => {
  await withRunner(async ({ ctx, runner }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    const failed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    const member = failed.instances.pm[0];
    await until(() => listOwned(ctx.cfg).find((item) => item.address === member && item.status === "idle"), "member idle");
    const attempts = await Promise.allSettled([
      runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: member, to: "claude:sonnet" }),
      runner.switchPattern({ project: ctx.cfg.project, id: started.id, address: member, to: "claude:opus" }),
    ]);
    const refused = attempts.filter((item) => item.status === "rejected");
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(refused.length, 1);
    assert.equal(refused[0].reason.status, 409);
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.failovers.filter((item) => item.reason === "operator").length, 1);
  });
});
