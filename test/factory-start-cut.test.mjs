// A pattern run whose start a runner restart cut, before any role had a turn: it starts again once under the same run
// id, or ends with a plain reason and leaves the day's factory ceiling alone. Scratch state only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { runsToday } from "../lib/factory-status.ts";
import { setFactoryOn, setFactoryState } from "../lib/factory-switch.ts";
import { listRuns, runStatus } from "../lib/pattern-runs.ts";
import { setProjectPaused } from "../lib/project-pause.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const PM = 'pm [agent=claude, prompt="Plan"]; pm -> done [on="shipped"];';
const opens = (adapter) => adapter.calls.filter((call) => call.op === "open");
const live = (ctx, id) => listOwned(ctx.cfg).filter((record) => record.patternRun === id && record.status !== "ended");
const today = (ctx) => runsToday(listRuns(ctx.cfg), "UTC", Date.now());

/** A Claude adapter. stall(n) makes the nth open (from 1) write its "starting" record and then never return. */
function claude({ stall = () => false, stallSend = false } = {}) {
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const open = adapter.open.bind(adapter);
  const stalled = [];
  let count = 0;
  adapter.open = async (options, context) => {
    count += 1;
    if (!stall(count)) {
      const handle = await open(options, context);
      if (stallSend) handle.send = (message) => new Promise((_resolve, reject) => { stalled.push({ signal: context.signal, reject, message }); });
      return handle;
    }
    options.beforeStart(randomUUID());
    return new Promise((_resolve, reject) => { stalled.push({ signal: context.signal, reject }); });
  };
  return { adapter, stalled };
}

/** A scratch project with a team, and boot/cut helpers that stand in for a deploy's restart. */
async function fixture(t, { team = "factory", dot = PM } = {}) {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  assert.ok(ctx.home.startsWith(tmpdir()) && ctx.cfg.stateDir.startsWith(ctx.home + "/"), "the state folder is scratch");
  gitRepo(ctx.root);
  setFactoryOn(ctx.cfg, true);
  await saveTeamText(ctx.cfg, team, `digraph ${team} { ${dot} }`, ctx.env, {});
  const ended = [];
  t.after(async () => {
    for (const end of ended.reverse()) await end();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  });
  const boot = async (options) => {
    const { adapter, stalled } = claude(options);
    const { runner, durable } = makeRunner(ctx, [adapter]);
    let stopping;
    const stop = () => (stopping ??= runner.stop());
    ended.push(async () => { const done = stop(); for (const { reject } of stalled) reject(new Error("killed")); await done; });
    await runner.boot();
    // The process dies here: nothing it was waiting on settles, so its steps stay cut and its record stays "starting".
    const cut = async () => {
      await until(() => stalled.length, "the stalled start");
      void stop();
      await until(() => stalled.every(({ signal }) => signal.aborted), "the runner to stop");
    };
    return { runner, durable, adapter, stalled, cut };
  };
  const start = async (runner) => {
    void runner.startPattern({ project: "demo", name: team, task: "Ship it, then hang" }).catch(() => {});
    return (await until(() => listRuns(ctx.cfg)[0], "the run file")).id;
  };
  return { ctx, boot, start };
}

test("a start cut by a restart is started again once, under the same run", async (t) => {
  const { ctx, boot, start } = await fixture(t);
  const first = await boot({ stall: () => true });
  const id = await start(first.runner);
  await first.cut();
  const [half] = live(ctx, id);
  assert.equal(half.status, "starting");

  const second = await boot();
  await until(() => second.adapter.calls.some((call) => call.op === "send"), "the brief");
  const run = runStatus(ctx.cfg, id);
  assert.equal(run.status, "running", run.error);
  assert.equal(opens(second.adapter).length, 1);
  assert.deepEqual(live(ctx, id).map((record) => record.address), [run.sessions.pm], "one session holds the run");
  assert.equal(listOwned(ctx.cfg).find((record) => record.address === half.address).status, "ended");
  assert.equal(live(ctx, id)[0].cwd, half.cwd, "the cut start's worktree is used again");
  assert.match(run.notes.join("\n"), /^Temmo restarted while this run was starting\. It was started again\.$/m);
  assert.equal(listRuns(ctx.cfg).length, 1);
  assert.equal(today(ctx), 1);
});

test("a start cut twice ends, and the day's ceiling does not count it", async (t) => {
  const { ctx, boot, start } = await fixture(t);
  const first = await boot({ stall: () => true });
  const id = await start(first.runner);
  await first.cut();
  const second = await boot({ stall: () => true });
  await second.cut();
  const third = await boot();
  await until(() => runStatus(ctx.cfg, id).status === "failed", "the run to end");
  assert.equal(opens(third.adapter).length, 0);
  assert.deepEqual(live(ctx, id), []);
  assert.match(runStatus(ctx.cfg, id).error, /^Temmo restarted again while this run was starting, .*next factory check starts a new run/);
  assert.equal(today(ctx), 0);
});

for (const [name, hold, says] of [
  ["paused", (ctx) => setProjectPaused(ctx.cfg, true), /The factory is paused.*Resume it/],
  ["off", (ctx) => setFactoryState(ctx.cfg, "off", ctx.env), /The factory is off.*Turn it on/],
]) {
  test(`a factory that is ${name} at boot does not start the cut run again`, async (t) => {
    const { ctx, boot, start } = await fixture(t);
    const first = await boot({ stall: () => true });
    const id = await start(first.runner);
    await first.cut();
    hold(ctx);
    const second = await boot();
    await until(() => runStatus(ctx.cfg, id).status === "failed", "the run to end");
    assert.equal(opens(second.adapter).length, 0);
    assert.deepEqual(live(ctx, id), []);
    assert.match(runStatus(ctx.cfg, id).error, says);
    assert.match(runStatus(ctx.cfg, id).error, /^Temmo restarted while this run was starting/);
    assert.equal(today(ctx), 0);
  });
}

test("the reason names an update when a deploy caused the restart", async (t) => {
  const { ctx, boot, start } = await fixture(t);
  const first = await boot({ stall: () => true });
  const id = await start(first.runner);
  await first.cut();
  setProjectPaused(ctx.cfg, true);
  writeFileSync(join(ctx.cfg.stateDir, "deploy-last.json"), JSON.stringify({ status: "deployed", by: "auto-deploy", restartAt: new Date().toISOString(), sha: "2".repeat(40) }));
  await boot();
  await until(() => runStatus(ctx.cfg, id).status === "failed", "the run to end");
  assert.match(runStatus(ctx.cfg, id).error, /^Temmo updated while this run was starting/);
});

test("a session the cut start had already opened is kept, and only the missing one starts", async (t) => {
  const { ctx, boot, start } = await fixture(t, { team: "duo", dot: 'pm [agent=claude, prompt="Plan", count=2]; pm -> done [on="shipped"];' });
  const first = await boot({ stall: (n) => n === 2 });
  const id = await start(first.runner);
  await until(() => runStatus(ctx.cfg, id).sessions.pm, "the first instance");
  await first.cut();
  const kept = runStatus(ctx.cfg, id).sessions.pm;
  // The restart can also land between the session's claim and the write of its address on the run.
  const file = join(ctx.cfg.stateDir, "runner", "pattern-runs", "demo", `${id}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), sessions: {}, instances: {} }));

  const second = await boot();
  await until(() => runStatus(ctx.cfg, id).instances.pm?.[1], "the second instance");
  const { instances, status } = runStatus(ctx.cfg, id);
  assert.equal(status, "running");
  assert.equal(instances.pm[0], kept);
  assert.equal(opens(second.adapter).length, 1);
  assert.deepEqual(live(ctx, id).map((record) => record.address).sort(), [...instances.pm].sort());
});

test("a role whose brief was cut before the harness took it gets the brief again in the same session", async (t) => {
  const { ctx, boot, start } = await fixture(t);
  const first = await boot({ stallSend: true });
  const id = await start(first.runner);
  await first.cut();
  const second = await boot();
  const sent = await until(() => second.adapter.calls.find((call) => call.op === "send"), "the brief");
  assert.match(sent.text, /in case it never arrived:/);
  assert.match(sent.text, /Ship it/);
  assert.equal(opens(second.adapter).length, 0);
  assert.equal(live(ctx, id).length, 1);
});

test("a start still waiting in the queue is not started twice", async (t) => {
  const { ctx, boot, start } = await fixture(t);
  writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ concurrency: { starts: { claude: 1 } } }));
  const first = await boot();
  const busy = await first.runner.start({ project: "demo", harness: "claude", prompt: "hang here", place: "openshell" });
  const id = await start(first.runner);
  await until(() => first.runner.queuedStarts().starts.length === 1, "the queued start");
  await first.runner.stop();

  const second = await boot();
  assert.equal(runStatus(ctx.cfg, id).status, "running");
  assert.equal(opens(second.adapter).length, 0);
  await second.runner.close(busy.session);
  await until(() => runStatus(ctx.cfg, id).sessions.pm, "the queued session");
  assert.equal(opens(second.adapter).length, 1);
  assert.equal(live(ctx, id).length, 1);
});

test("only a run that never started is left out of the day's count", () => {
  const now = Date.now();
  const run = { pattern: "factory", status: "failed", startedAt: now };
  assert.equal(runsToday([{ ...run, error: "could not start pm: no login" }, { ...run, neverStarted: true }], "UTC", now), 1);
});
