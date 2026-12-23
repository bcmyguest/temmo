// Stop, Close and a steer that arrive while a turn is still starting: its send, or the resume before it, outlasts the runner's wait.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until as poll } from "./helpers/runner-ctx.mjs";

// The gated send or resume always outlasts this wait.
const START_WAIT_MS = 100;
// Room for a loaded machine.
const until = (check, what) => poll(check, what, 20_000);

// The gate holds a resume, or a send before or after the harness takes the turn. Like the real harnesses, one with no run ignores an interrupt.
function gatedAdapter(options) {
  const adapter = createFakeAdapter({ harness: "claude", ...options });
  const gate = { at: null, reached: false, error: null };
  const pass = async (point) => {
    if (gate.at !== point) return;
    gate.reached = true;
    await new Promise((resolve) => { gate.release = () => { gate.at = null; gate.reached = false; resolve(); }; });
    if (gate.error) throw gate.error;
  };
  const wrap = (make, point) => async (first, ctx, ...rest) => {
    await pass(point);
    let run = false;
    const emit = (event) => {
      if (event.type === "RUN_STARTED") run = true;
      if (event.type === "RUN_FINISHED") run = false;
      ctx.emit(event);
    };
    const handle = await make(first, { ...ctx, emit }, ...rest);
    const { send, interrupt } = handle;
    handle.send = async (input) => {
      await pass("before send");
      const answer = await send(input);
      await pass("after send");
      return answer;
    };
    handle.interrupt = async () => { if (run) await interrupt(); };
    return handle;
  };
  adapter.open = wrap(adapter.open);
  adapter.resume = wrap(adapter.resume, "resume");
  const ops = () => adapter.calls.flatMap(({ op, text }) => (op === "send" || op === "steer" ? [`${op} ${text}`] : op === "interrupt" ? [op] : []));
  return { adapter, gate, ops };
}

async function started(t, options, watch = false) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const first = gatedAdapter(options);
  const { runner } = makeRunner(ctx, [first.adapter], { watch, startWaitMs: START_WAIT_MS });
  t.after(() => first.gate.release?.());
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "first", place: "folder" });
  const idle = (r = runner) => until(() => r.get(session).status === "idle", "an idle session");
  await until(() => first.ops().includes("send first"), "the first turn");
  await idle();
  return { fake, ctx, runner, session, idle, ...first };
}

async function hold({ runner, session, gate }, point, text) {
  gate.at = point;
  await runner.send(session, { text });
  await until(() => gate.reached, `the turn to wait at ${point}`);
}

async function restarted(t) {
  const { ctx, runner, session } = await started(t);
  await runner.stop();
  const next = gatedAdapter();
  const { runner: again } = makeRunner(ctx, [next.adapter], { startWaitMs: START_WAIT_MS });
  t.after(() => next.gate.release?.());
  t.after(() => again.stop());
  await again.boot();
  await until(() => again.get(session)?.status === "idle", "the recovered session");
  return { ctx, runner: again, session, ...next };
}

const cut = ({ runner, session, ops }) => until(() => ops().includes("interrupt") && runner.get(session).status === "idle", "the stopped turn to end");

describe("a turn that is slow to start", { concurrency: 3 }, () => {
  for (const point of ["before send", "after send"]) {
    test(`Stop cuts a turn held ${point}, and the next message runs`, async (t) => {
      const w = await started(t);
      await hold(w, point, "hang");
      assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
      w.gate.release();
      await cut(w);
      await w.runner.send(w.session, { text: "next" });
      await until(() => w.ops().includes("send next"), "the next message");
      await w.idle();
      assert.deepEqual(w.ops(), ["send first", "send hang", "interrupt", "send next"]);
    });
  }

  test("Stop cuts a turn whose resume after a restart is slow", async (t) => {
    const w = await restarted(t);
    await hold(w, "resume", "hang");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    w.gate.release();
    await cut(w);
    assert.deepEqual(w.ops(), ["send hang", "interrupt"]);
  });

  test("Close ends a session whose resume after a restart is slow", async (t) => {
    const w = await restarted(t);
    await hold(w, "resume", "hang");
    const closed = w.runner.close(w.session);
    await until(() => listOwned(w.ctx.cfg).some((record) => record.closing), "the close to outlast its wait");
    w.gate.release();
    assert.equal((await closed).status, "ended");
  });

  test("a steer waits for its turn instead of overtaking it", async (t) => {
    const w = await started(t);
    await hold(w, "before send", "slow");
    assert.equal((await w.runner.send(w.session, { text: "steered", steer: true })).status, "queued");
    w.gate.release();
    await until(() => w.ops().includes("send steered"), "the steer");
    await w.idle();
    assert.deepEqual(w.ops(), ["send first", "send slow", "send steered"]);
  });

  test("an interrupting message cuts a starting turn on a harness that cannot steer", async (t) => {
    const w = await started(t, { capabilities: { steer: false } });
    await hold(w, "before send", "hang");
    assert.equal((await w.runner.send(w.session, { text: "instead", steer: "interrupt" })).status, "interrupted");
    w.gate.release();
    await until(() => w.ops().includes("send instead"), "the interrupting message");
    await w.idle();
    assert.deepEqual(w.ops(), ["send first", "send hang", "interrupt", "send instead"]);
  });

  test("a Stop during a send that is then refused leaves the session idle, and does not cut the next turn", async (t) => {
    const w = await started(t);
    await hold(w, "before send", "hang");
    w.gate.error = new Error("the harness is down");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    w.gate.release();
    await w.idle();
    await w.runner.send(w.session, { text: "next" });
    await until(() => w.ops().includes("send next"), "the next message");
    await w.idle();
    assert.deepEqual(w.ops(), ["send first", "send next"]);
  });

  test("a Stop during a woken session's send ends the retries of a refused one", async (t) => {
    const w = await started(t, {}, true);
    await w.runner.close(w.session);
    w.gate.at = "before send";
    w.gate.error = Object.assign(new Error("thread is closing"), { retryable: true });
    w.fake.inject("temmo-demo--to--claude", JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "claude", toSession: w.session.split("#")[1], operatorThread: true, ts: new Date().toISOString(), body: "hang" }));
    await until(() => w.gate.reached, "the woken turn's send");
    assert.equal((await w.runner.interrupt(w.session)).status, "interrupting");
    w.gate.release();
    await until(() => w.fake.state.publishes.some((p) => JSON.stringify(p).includes("did not take the message")), "the wake to give up");
    assert.deepEqual(w.ops(), ["send first"]);
  });
});
