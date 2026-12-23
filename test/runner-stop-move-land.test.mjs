// Stop, a move to another model (runner/handoff.ts) and a sandbox landing, each arriving while another is in progress.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openDurable } from "../lib/durable.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until as poll } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const PLACES = ["folder", "worktree", "openshell"];
// Past the runner's 5 s wait for a turn that is starting.
const until = (check, what) => poll(check, what, 20_000);
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);
const count = (adapter, op) => adapter.calls.filter((c) => c.op === op).length;

// Holds whoever passes it from hold() to release().
function gate() {
  let open = null;
  const g = {
    reached: false,
    hold() { g.reached = false; open = Promise.withResolvers(); },
    release() { open?.resolve(); open = null; },
    async pass() { if (!open) return; g.reached = true; await open.promise; },
  };
  return g;
}

// A codex thread beside a claude to move to. Gates hold the codex send, its landing and its close, and the claude open.
async function lab(t, place) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const gates = { send: gate(), land: gate(), close: gate(), open: gate() };
  const codex = createFakeAdapter({ harness: "codex", capabilities: { places: PLACES, openshellStarts: true } });
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: PLACES } });
  const wrap = (make) => async (...args) => {
    const handle = await make(...args);
    const { send, close } = handle;
    return {
      ...handle,
      send: async (input) => { await gates.send.pass(); return send(input); },
      close: async (opts) => { await gates.close.pass(opts); return close(opts); },
      ...(place === "openshell" ? { syncBack: async () => { await gates.land.pass(); return 0; } } : {}),
    };
  };
  codex.open = wrap(codex.open);
  codex.resume = wrap(codex.resume);
  const { open } = claude;
  claude.open = async (...args) => {
    await gates.open.pass();
    const handle = await open(...args);
    // The digest quotes the old turn's "hang", which the fake would obey again.
    return { ...handle, send: (input) => handle.send({ ...input, text: input.text.replaceAll("hang", "held") }) };
  };
  let skew = 0;
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable: openDurable(ctx.db), env: ctx.env,
    startGapMs: 0, watch: false, pumpMs: 0, now: () => Date.now() + skew,
  });
  await runner.boot();
  t.after(() => { for (const g of Object.values(gates)) g.release(); });
  t.after(() => runner.stop());
  const { session } = await runner.start({ project: "demo", harness: "codex", place, prompt: "Fix the parser" });
  await until(() => sends(codex).length && runner.get(session).status === "idle", "the first turn");
  const move = async () => {
    for (let i = 0; ; i++) {
      try { return await runner.handoff(session, TARGET); } catch (error) {
        if (i > 200 || !/finishing its turn/.test(error.message)) throw error;
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  };
  const stalled = async () => {
    await runner.send(session, { text: "hang here" });
    await until(() => runner.get(session).run, "the turn");
    skew += 31 * 60_000;
    await runner.pump();
  };
  const live = () => listOwned(ctx.cfg).filter((r) => r.status !== "ended").map((r) => r.address);
  const answers = async (adapter, address, text) => {
    await runner.send(address, { text });
    await until(() => sends(adapter).some((sent) => sent.includes(text)) && runner.get(address).status === "idle", `an answer to ${text}`);
  };
  return { fake, runner, codex, claude, gates, session, move, stalled, live, answers };
}

test("a restart that cuts a sandboxed turn holds the session for no landing", async (t) => {
  const { runner, codex, session, stalled, answers } = await lab(t, "openshell");
  await stalled();
  assert.deepEqual(await runner.restart(session), { status: "restarted" });
  await until(() => runner.get(session).status === "idle", "an idle session");
  await answers(codex, session, "go on");
});

test("a stalled sandboxed turn moves to the new model", async (t) => {
  const { claude, move, stalled, live, answers } = await lab(t, "openshell");
  await stalled();
  const moved = await move();
  await until(() => live().join() === moved.session, "the old session to end");
  await answers(claude, moved.session, "go on");
});

test("Stop and a move during a landing leave it alone, and the thread moves after it", async (t) => {
  const { runner, codex, claude, gates, session, move, live } = await lab(t, "openshell");
  gates.land.hold();
  await runner.send(session, { text: "commit it" });
  await until(() => gates.land.reached, "the landing");
  assert.deepEqual(await runner.interrupt(session), { status: "idle" });
  await assert.rejects(runner.handoff(session, TARGET), (e) => e.status === 409 && /finishing its turn/.test(e.message));
  assert.equal(count(codex, "interrupt") + count(codex, "close") + count(claude, "open"), 0);
  gates.land.release();
  const moved = await move();
  await until(() => live().join() === moved.session, "the old session to end");
});

test("Stop during a move changes nothing, and Close waits for the move", async (t) => {
  const { runner, codex, claude, gates, session, move, live, answers } = await lab(t, "worktree");
  gates.open.hold();
  const moving = move();
  await until(() => gates.open.reached, "the new session to open");
  assert.deepEqual(await runner.interrupt(session), { status: "idle" });
  const closed = runner.close(session);
  assert.equal((await runner.send(session, { text: "sent mid-move", steer: true })).status, "sent");
  gates.open.release();
  const moved = await moving;
  assert.deepEqual(await closed, { status: "ended" });
  await until(() => sends(claude).some((text) => text.includes("sent mid-move")), "the forwarded input");
  assert.deepEqual(live(), [moved.session]);
  assert.deepEqual([count(codex, "resume"), sends(codex).length], [0, 1], "the old session starts no turn");
  await answers(claude, moved.session, "go on");
});

test("Stop while a move closes the stalled turn does not break the move", async (t) => {
  const { runner, codex, claude, gates, move, session, stalled, live, answers } = await lab(t, "openshell");
  await stalled();
  gates.close.hold();
  const moving = move();
  await until(() => gates.close.reached, "the old handle to close");
  assert.deepEqual(await runner.interrupt(session), { status: "idle" });
  gates.close.release();
  const moved = await moving;
  await until(() => live().join() === moved.session, "the old session to end");
  assert.equal(count(codex, "resume"), 0);
  await answers(claude, moved.session, "go on");
});

test("a move during a slow start is refused, and works once Stop has cut that turn", async (t) => {
  const { runner, codex, claude, gates, session, move, live } = await lab(t, "openshell");
  gates.send.hold();
  await runner.send(session, { text: "hang here" });
  await until(() => gates.send.reached, "the slow send");
  await assert.rejects(runner.handoff(session, TARGET), (e) => e.status === 409);
  const stopping = runner.interrupt(session);
  await assert.rejects(runner.handoff(session, TARGET), (e) => e.status === 409);
  gates.send.release();
  assert.deepEqual(await stopping, { status: "interrupting" });
  await until(() => count(codex, "interrupt") === 1 && runner.get(session).status === "idle", "the stopped turn to end");
  assert.equal(count(claude, "open"), 0);
  const moved = await move();
  await until(() => live().join() === moved.session, "the old session to end");
});

test("a turn stopped before its slow start still lands, and a Stop during that landing is a no-op", async (t) => {
  const { runner, codex, gates, session, answers } = await lab(t, "openshell");
  gates.send.hold();
  gates.land.hold();
  await runner.send(session, { text: "hang here" });
  await until(() => gates.send.reached, "the slow send");
  const stopping = runner.interrupt(session);
  gates.send.release();
  await stopping;
  await until(() => gates.land.reached, "the landing");
  assert.equal(runner.get(session).status, "running");
  assert.deepEqual(await runner.interrupt(session), { status: "idle" });
  gates.land.release();
  await until(() => runner.get(session).status === "idle", "an idle session");
  assert.equal(count(codex, "interrupt"), 1);
  await answers(codex, session, "go on");
});

test("input held by a move that fails starts slowly on the old session, and Stop cuts it", async (t) => {
  const { runner, codex, claude, gates, session, move, live, answers } = await lab(t, "worktree");
  claude.open = async () => { await gates.open.pass(); throw new Error("claude is not logged in"); };
  gates.open.hold();
  const moving = move();
  await until(() => gates.open.reached, "the new session to open");
  await runner.send(session, { text: "hang here" });
  gates.send.hold();
  gates.open.release();
  await assert.rejects(moving, /not logged in/);
  await until(() => gates.send.reached, "the held input's send");
  const stopping = runner.interrupt(session);
  gates.send.release();
  assert.deepEqual(await stopping, { status: "interrupting" });
  await until(() => count(codex, "interrupt") === 1 && runner.get(session).status === "idle", "the stopped turn to end");
  assert.deepEqual(live(), [session]);
  await answers(codex, session, "go on");
});

test("a move tells the operator about work the old sandbox kept, as a close does", async (t) => {
  const { codex, fake, gates, move } = await lab(t, "openshell");
  gates.close.pass = async (opts) => { await opts?.tell?.("Kept /sandbox/work/demo in sandbox codex-demo"); };
  const moved = await move();
  assert.ok(moved.session);
  assert.equal(count(codex, "close"), 1);
  await until(() => fake.state.publishes.some((p) => JSON.stringify(p).includes("Kept /sandbox/work/demo")), "the kept-work notice");
});
