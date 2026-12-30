// A late Stop for a turn that is still starting: its send has landed but the harness has not reported the run yet, so
// the runner remembers the owed interrupt. A second Stop must not cut the harness beside that remembered interrupt,
// and a remembered interrupt that fails must reach the operator, not only the log.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until as poll } from "./helpers/runner-ctx.mjs";

// The gated send always outlasts this wait.
const START_WAIT_MS = 100;
// Room for a loaded machine.
const until = (check, what) => poll(check, what, 20_000);

// The fake with two gates: "before send" holds the send, and "run started" holds the harness's report of the run.
// Like Codex, the fake reports the run after its send returns, so between the two gates the runner holds a Stop's
// interrupt as owed, undelivered. `failInterrupt` makes the harness take the interrupt and then refuse it.
function lateStopAdapter(options = {}) {
  const adapter = createFakeAdapter({ harness: "claude" });
  const open = adapter.open;
  const gate = { at: null, reached: false };
  let held = null;
  const hold = (point) => {
    if (gate.at !== point) return null;
    gate.reached = true;
    const wait = Promise.withResolvers();
    held = () => { gate.at = null; gate.reached = false; held = null; wait.resolve(); };
    return wait.promise;
  };
  adapter.open = async (first, ctx, ...rest) => {
    const handle = await open(first, {
      ...ctx,
      emit: (event) => {
        const wait = event.type === "RUN_STARTED" ? hold("run started") : null;
        if (!wait) return ctx.emit(event);
        void wait.then(() => ctx.emit(event));
      },
    }, ...rest);
    const { send, interrupt } = handle;
    handle.send = async (input) => {
      const wait = hold("before send");
      if (wait) await wait;
      return send(input);
    };
    if (options.failInterrupt) handle.interrupt = async () => { await interrupt(); throw new Error("the harness refused"); };
    return handle;
  };
  const ops = () => adapter.calls.flatMap(({ op, text }) => (op === "send" || op === "steer" ? [`${op} ${text}`] : op === "interrupt" ? [op] : []));
  return { adapter, gate, ops, release: () => held?.() };
}

async function started(t, { failInterrupt = false, log } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const gated = lateStopAdapter({ failInterrupt });
  const { runner } = makeRunner(ctx, [gated.adapter], { startWaitMs: START_WAIT_MS, ...(log ? { log } : {}) });
  t.after(gated.release);
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "first", place: "folder" });
  await until(() => gated.ops().includes("send first"), "the first turn");
  await until(() => runner.get(session).status === "idle", "an idle session");
  return { fake, runner, session, ...gated };
}

describe("a late stop for a turn that is still starting", { concurrency: 2 }, () => {
  test("a second Stop does not interrupt the harness beside the interrupt the send remembers", async (t) => {
    const w = await started(t);
    w.gate.at = "before send";
    await w.runner.send(w.session, { text: "hang" });
    await until(() => w.gate.reached, "the turn to wait before its send");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    // The send lands while the run goes unreported: the owed interrupt is remembered until RUN_STARTED arrives.
    w.release();
    w.gate.at = "run started";
    await until(() => w.gate.reached, "the run to wait after its send");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    w.release();
    // One turn of the event loop is enough for the report, the owed interrupt and the run it cuts to land.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(w.ops(), ["send first", "send hang", "interrupt"]);
    await until(() => w.runner.get(w.session).status === "idle", "the cut turn to end");
  });

  test("a remembered interrupt that fails reaches the operator, not only the log", async (t) => {
    const lines = [];
    const w = await started(t, { failInterrupt: true, log: (message) => lines.push(message) });
    w.gate.at = "before send";
    await w.runner.send(w.session, { text: "hang" });
    await until(() => w.gate.reached, "the turn to wait before its send");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    w.release();
    await until(() => w.fake.state.publishes.some((p) => JSON.stringify(p).includes("interrupt failed: the harness refused")), "the failed interrupt to be published");
    assert.ok(lines.some((line) => line.includes("interrupt failed: the harness refused")), "the failure to be logged");
    await until(() => w.runner.get(w.session).status === "idle", "the cut turn to end");
  });
});
