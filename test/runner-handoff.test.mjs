// The operator moves a solo thread to another harness or model (runner/handoff.ts): one session writes the worktree at a
// time, a failed start leaves the old session answering, and input queued during the move reaches the new session once.
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { openDurable } from "../lib/durable.ts";
import { sendMessage } from "../lib/messaging.ts";
import { runnerRequest, runnerSocket } from "../lib/runner-request.ts";
import { openTasks, taskStoreFile } from "../lib/tasks.ts";
import { listOwned, readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl } from "../runner/control.ts";
import { createHandoff } from "../runner/handoff.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);
const count = (adapter, op) => adapter.calls.filter((c) => c.op === op).length;

async function withRunner(t, { codex: codexOptions = {}, claude: claudeOptions = {}, watch = false, startTimeoutMs, stopWaitMs, startGapMs = 0, starts } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  if (starts) writeFileSync(path.join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ concurrency: { starts } }));
  const codex = createFakeAdapter({ harness: "codex", ...codexOptions });
  const claude = createFakeAdapter({ harness: "claude", ...claudeOptions });
  let skew = 0;
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable, env: ctx.env, startGapMs, watch, pumpMs: 0, now: () => Date.now() + skew, ...(startTimeoutMs ? { startTimeoutMs } : {}), ...(stopWaitMs ? { stopWaitMs } : {}),
  });
  await runner.boot();
  t.after(() => runner.stop());
  const begin = async (prompt = "Fix the parser", extra = {}) => {
    const { session } = await runner.start({ project: "demo", harness: "codex", place: "worktree", prompt, ...extra });
    await until(() => sends(codex).length, "the first turn");
    return session;
  };
  const record = (address) => readOwned(ctx.cfg, address.split("#")[1]);
  const idle = (address) => until(() => record(address).status === "idle" && !record(address).run && runner.get(address).status === "idle", `${address} idle`);
  // The turn's after-work outlasts its idle status by a moment, and a handoff then answers 409.
  const handoff = async (address, target = TARGET) => {
    for (let i = 0; ; i++) {
      try { return await runner.handoff(address, target); } catch (error) {
        if (i > 200 || !/finishing its turn/.test(error.message)) throw error;
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  };
  // Lets the stall watchdog find the running turn silent.
  const stall = async () => { skew += 31 * 60_000; await runner.pump(); };
  const live = () => listOwned(ctx.cfg).filter((r) => r.status !== "ended").map((r) => r.address);
  return { fake, ctx, durable, codex, claude, runner, begin, record, idle, handoff, stall, live, skip: (ms) => { skew += ms; } };
}

test("an idle thread moves to the other model in the same worktree, with its brief and transcript", async (t) => {
  const { ctx, codex, claude, runner, begin, record, idle, handoff } = await withRunner(t);
  const old = await begin();
  await idle(old);
  const order = [];
  for (const adapter of [codex, claude]) {
    const push = adapter.calls.push.bind(adapter.calls);
    adapter.calls.push = (c) => { order.push(`${adapter.harness}:${c.op}`); return push(c); };
  }
  const moved = await handoff(old);
  assert.match(moved.session, /^claude#/);
  assert.equal(moved.from, old);
  await until(() => sends(claude).length, "the new session's first turn");
  const [first] = sends(claude);
  assert.match(first, /Fix the parser/);
  assert.ok(first.includes(old), "names the session it took over from");
  assert.match(first, /echo: Fix the parser/, "carries the transcript");
  assert.equal(record(moved.session).cwd, record(old).cwd);
  assert.equal(record(moved.session).model, "claude-opus-5-5");
  assert.equal(record(moved.session).managed, undefined, "stays an operator session");
  assert.equal(record(old).replacedBy, moved.session);
  await until(() => record(old).status === "ended", "the old session to end");
  assert.ok(order.indexOf("codex:close") >= 0 && order.indexOf("codex:close") < order.indexOf("claude:open"), `one writer at a time: ${order}`);
  assert.equal(listOwned(ctx.cfg).filter((r) => r.status !== "ended").length, 1);
  await runner.send(moved.session, { text: "go on" });
  await until(() => sends(claude).includes("go on"), "the thread to keep working");
});

test("a running turn refuses the move and keeps running", async (t) => {
  const { codex, claude, runner, begin, handoff } = await withRunner(t);
  const old = await begin("hang here");
  await until(() => runner.get(old).run, "the turn");
  await assert.rejects(handoff(old), (e) => e.status === 409 && /in a turn/.test(e.message));
  assert.equal(count(claude, "open"), 0);
  assert.equal(count(codex, "close"), 0);
  assert.ok(runner.get(old).run);
});

test("a stalled turn is cut, its approval closes, and input queued behind it reaches the new session once", async (t) => {
  const { claude, codex, runner, begin, record, idle, handoff, stall, ctx } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm -rf build" });
  await until(() => runner.get(old).approvals.length, "the approval");
  await runner.send(old, { text: "queued behind the stall", steer: false });
  await stall();
  const moved = await handoff(old);
  // The fake also asks for approval on the digest's "approve:" line.
  const [card] = await until(() => runner.get(moved.session).approvals.length && runner.get(moved.session).approvals, "the new session's own approval");
  await runner.respond(moved.session, card.id, { decision: "allow" });
  await until(() => sends(claude).some((text) => text.includes("queued behind the stall")), "the queued input");
  assert.equal(record(old).cut.reason, "moved to another model by the operator");
  assert.deepEqual(record(old).approvals, []);
  assert.equal(sends(codex).filter((text) => text.includes("queued behind the stall")).length, 0);
  await runner.send(moved.session, { text: "after" });
  await until(() => sends(claude).includes("after"), "the next turn");
  assert.equal(sends(claude).filter((text) => text.includes("queued behind the stall")).length, 1);
  assert.equal(readOwned(ctx.cfg, old.split("#")[1]).status, "ended");
});

test("a new session that fails to open leaves the old thread answering", async (t) => {
  const { claude, codex, runner, begin, record, idle, handoff, ctx } = await withRunner(t, { claude: { openError: "claude is not logged in" } });
  const old = await begin();
  await idle(old);
  await assert.rejects(handoff(old), /claude is not logged in/);
  assert.equal(record(old).replacedBy, undefined);
  assert.equal(record(old).status, "idle");
  await runner.send(old, { text: "still there?" });
  await until(() => sends(codex).includes("still there?"), "the old session to answer");
  assert.equal(count(claude, "send"), 0);
  assert.equal(listOwned(ctx.cfg).filter((r) => r.status !== "ended").length, 1);
});

test("a new session that never opens is given up, and the old thread answers what was queued meanwhile", async (t) => {
  const { claude, codex, runner, begin, idle, handoff, record } = await withRunner(t, { startTimeoutMs: 3000 });
  claude.open = (_options, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("stopped"))); });
  const old = await begin();
  await idle(old);
  const moving = handoff(old);
  moving.catch(() => {});
  await until(() => count(codex, "close"), "the old handle to close");
  await runner.send(old, { text: "queued meanwhile" });
  await assert.rejects(moving, (e) => e.status === 504);
  await until(() => sends(codex).includes("queued meanwhile"), "the old session to answer");
  assert.equal(record(old).replacedBy, undefined);
});

test("a sandbox whose work cannot reach the worktree keeps the thread where it is", async (t) => {
  const places = ["folder", "worktree", "openshell"];
  const { claude, codex, runner, begin, idle, handoff } = await withRunner(t, { codex: { capabilities: { places, openshellStarts: true } }, claude: { capabilities: { places } } });
  const open = codex.open;
  let landing = () => {};
  let closed = true;
  const boxed = (handle) => ({ ...handle, syncBack: async () => landing(), close: async (opts) => { await handle.close(opts); return closed; } });
  codex.open = async (...args) => boxed(await open(...args));
  const resume = codex.resume;
  codex.resume = async (...args) => boxed(await resume(...args));
  const old = await begin("Fix it", { place: "openshell" });
  await idle(old);
  landing = () => { throw new Error("the worktree has diverged"); };
  await assert.rejects(handoff(old), (e) => e.status === 409 && /has diverged/.test(e.message));
  assert.equal(count(codex, "close"), 0, "nothing closed");
  landing = () => {};
  closed = false;
  await assert.rejects(handoff(old), (e) => e.status === 409);
  assert.equal(count(claude, "open"), 0);
  await runner.send(old, { text: "still here?" });
  await until(() => sends(codex).includes("still here?"), "the old session to answer");
});

test("a session another agent started stays on its harness", async (t) => {
  const { codex, begin, idle, handoff } = await withRunner(t);
  const old = await begin("Fix it", { managed: true });
  await idle(old);
  await assert.rejects(handoff(old), (e) => e.status === 409 && /works for another agent/.test(e.message));
  assert.equal(count(codex, "close"), 0);
});

test("input sent while the move is under way goes to exactly one session", async (t) => {
  const { claude, codex, runner, begin, idle, handoff } = await withRunner(t);
  const open = claude.open;
  let release;
  claude.open = async (...args) => { await new Promise((r) => { release = r; }); return open(...args); };
  const old = await begin();
  await idle(old);
  const moving = handoff(old);
  await until(() => release, "the new session to open");
  await runner.send(old, { text: "sent mid-move" });
  await assert.rejects(runner.handoff(old, TARGET), (e) => e.status === 409);
  await assert.rejects(runner.setModel(old, "gpt-9"), (e) => e.status === 409);
  assert.equal(count(codex, "resume"), 0, "the old session does not come back while the new one opens");
  release();
  await moving;
  await until(() => sends(claude).some((text) => text.includes("sent mid-move")), "the forwarded input");
  assert.equal(sends(codex).some((text) => text.includes("sent mid-move")), false);
  assert.equal(sends(claude).filter((text) => text.includes("sent mid-move")).length, 1);
});

test("a direct message to the old address reaches the session that took over", async (t) => {
  const { ctx, codex, claude, begin, idle, handoff, record } = await withRunner(t, { watch: true });
  const old = await begin();
  await idle(old);
  await handoff(old);
  await until(() => record(old).status === "ended", "the old session to end");
  await sendMessage({ ...ctx.cfg, peer: "operator" }, old, "one more thing");
  await until(() => sends(claude).some((text) => text.includes("one more thing")), "the redirected message");
  assert.equal(count(codex, "resume"), 0);
});

test("the new session never gets a wider permission mode than the old one", async (t) => {
  const { begin, idle, handoff, record } = await withRunner(t, { claude: { capabilities: { permissionModes: ["supervised", "full-access"] } } });
  const old = await begin("Fix it", { permissionMode: "accept-edits" });
  await idle(old);
  const { session } = await handoff(old);
  assert.equal(record(session).permissionMode, "supervised");
});

test("a bad target, the same model, an unknown and an ended session are refused before anything closes", async (t) => {
  const { codex, runner, begin, idle, handoff } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await assert.rejects(handoff(old, "claude:claude-nope"), (e) => e.status === 400);
  await assert.rejects(handoff(old, "codex"), (e) => e.status === 409);
  await assert.rejects(handoff("codex#0000000000000000"), (e) => e.status === 404);
  assert.equal(count(codex, "close"), 0);
  await runner.close(old);
  await assert.rejects(handoff(old), (e) => e.status === 409 && /ended/.test(e.message));
});

test("a runner restart mid-move leaves the old thread usable, and one after the move closes the replaced session", async (t) => {
  const { ctx, codex, claude, runner, begin, idle, handoff, record } = await withRunner(t);
  claude.open = (_options, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("stopped"))); });
  const old = await begin();
  await idle(old);
  handoff(old).catch(() => {});
  await until(() => count(codex, "close") === 1, "the old handle to close");
  await runner.stop();
  const [codex2, claude2] = ["codex", "claude"].map((harness) => createFakeAdapter({ harness }));
  const second = makeRunner(ctx, [codex2, claude2]).runner;
  await second.boot();
  await second.send(old, { text: "back again" });
  await until(() => sends(codex2).includes("back again"), "the old session after the restart");
  assert.equal(sends(claude2).length, 0);
  await until(() => second.get(old).status === "idle", "idle");
  await second.stop();

  // A crash between the new session's claim and the old one's close: only the record says who took over.
  writeOwned(ctx.cfg, { ...record(old), replacedBy: "claude#0123456789abcdef" });
  const third = makeRunner(ctx, [createFakeAdapter({ harness: "codex" }), createFakeAdapter({ harness: "claude" })]).runner;
  await third.boot();
  t.after(() => third.stop());
  await until(() => record(old).status === "ended", "the replaced session to close");
});

// Marks the session's workflow as one that passed the restart limit, which boot ends (reconcileGhostRuns).
const killWorkflow = (ctx, record) => {
  const db = new DatabaseSync(ctx.db);
  db.prepare("UPDATE workflows SET status = ? WHERE id = ?").run("MAX_RECOVERY_ATTEMPTS_EXCEEDED", record.workflowId);
  db.close();
};
const reboot = async (t, ctx) => {
  const [codex, claude] = ["codex", "claude"].map((harness) => createFakeAdapter({ harness }));
  const { runner } = makeRunner(ctx, [codex, claude]);
  t.after(() => runner.stop());
  await runner.boot();
  return { runner, codex, claude };
};
const hears = async ({ runner, codex, claude }, text) => {
  await until(() => { void runner.pump(); return [...sends(codex), ...sends(claude)].some((sent) => sent.includes(text)); }, "the message");
  return [sends(codex), sends(claude)].map((all) => all.filter((sent) => sent.includes(text)).length);
};

test("boot ends a replaced thread whose workflow died, and its messages still reach the new session", async (t) => {
  const { ctx, begin, idle, handoff, record, runner, live } = await withRunner(t);
  const old = await begin();
  await idle(old);
  const { session } = await handoff(old);
  await until(() => record(old).status === "ended", "the old session to end");
  await idle(session);
  await runner.stop();
  // The runner stopped between the claim and the close, and the old workflow is past the restart limit.
  writeOwned(ctx.cfg, { ...record(old), status: "idle" });
  killWorkflow(ctx, record(old));
  const next = await reboot(t, ctx);
  assert.equal(record(old).status, "ended");
  assert.equal(record(old).replacedBy, session);
  assert.deepEqual(live(), [session]);
  await sendMessage({ ...ctx.cfg, peer: "operator" }, old, "still there?");
  assert.deepEqual(await hears(next, "still there?"), [0, 1]);
});

test("boot ends an unclaimed thread whose workflow died mid-move, and a message reopens it alone", async (t) => {
  const { ctx, codex, claude, runner, begin, idle, handoff, record, live } = await withRunner(t);
  claude.open = (_options, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("stopped"))); });
  const old = await begin();
  await idle(old);
  const move = handoff(old).catch(() => {});
  await until(() => count(codex, "close") === 1, "the old handle to close");
  await runner.stop();
  // The stopped move restores the record as it fails, so the reboot starts only after it.
  await move;
  killWorkflow(ctx, record(old));
  const next = await reboot(t, ctx);
  assert.equal(record(old).status, "ended");
  assert.equal(record(old).replacedBy, undefined);
  assert.deepEqual(live(), []);
  await sendMessage({ ...ctx.cfg, peer: "operator" }, old, "still there?");
  assert.deepEqual(await hears(next, "still there?"), [1, 0]);
});

test("boot does not set a replaced thread back to idle while it closes", async (t) => {
  const { ctx, begin, idle, record, runner } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.stop();
  writeOwned(ctx.cfg, { ...record(old), status: "running", run: null, replacedBy: "claude#0123456789abcdef" });
  const next = await reboot(t, ctx);
  await until(() => record(old).status === "ended", "the replaced session to close");
  await next.runner.stop();
  assert.equal(record(old).status, "ended");
  assert.equal(record(old).cut, undefined, "no ghost cut on a session that only closes");
});

test("the control route moves a session", async (t) => {
  const { ctx, runner, begin, idle, record } = await withRunner(t);
  const control = await listenControl(runner, runnerSocket(ctx.env));
  t.after(() => control.close());
  const old = await begin();
  await idle(old);
  const [harness, label] = old.split("#");
  let out;
  for (let i = 0; i < 100 && out?.status !== 200; i++) out = await runnerRequest("POST", `/v1/sessions/${harness}/${label}/handoff`, { to: TARGET }, { socket: runnerSocket(ctx.env), timeoutMs: 10_000 });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(record(out.body.session).harness, "claude");
});

test("a task store that breaks after the new session started does not undo the move", async (t) => {
  const { ctx, claude, begin, idle, handoff, record, live } = await withRunner(t);
  const task = await openTasks("demo", ctx.env).add({ title: "Parser" });
  const old = await begin("Fix it", { taskId: task.id });
  await idle(old);
  const open = claude.open;
  claude.open = async (...args) => { writeFileSync(taskStoreFile("demo", ctx.env), "not json"); return open(...args); };
  const { session } = await handoff(old);
  assert.equal(record(old).replacedBy, session);
  await until(() => record(old).status === "ended", "the old session to end");
  assert.deepEqual(live(), [session]);
});

test("a stalled worktree turn has ended before the new session opens", async (t) => {
  const { codex, claude, begin, idle, handoff, stall, runner } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang here" });
  await until(() => runner.get(old).run, "the turn");
  await stall();
  let atOpen;
  const open = claude.open;
  claude.open = async (...args) => { atOpen = { interrupts: count(codex, "interrupt"), run: runner.get(old).run }; return open(...args); };
  await handoff(old);
  assert.deepEqual(atOpen, { interrupts: 1, run: null });
});

test("a turn that does not stop refuses the move and leaves the thread as it was", async (t) => {
  const { codex, claude, begin, idle, handoff, stall, runner, live } = await withRunner(t, { stopWaitMs: 100 });
  const open = codex.open;
  codex.open = async (...args) => ({ ...await open(...args), interrupt: async () => {} });
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang here" });
  await until(() => runner.get(old).run, "the turn");
  await stall();
  await assert.rejects(handoff(old), (e) => e.status === 409 && /could not be stopped/.test(e.message));
  assert.equal(count(claude, "open"), 0);
  assert.equal(count(codex, "close"), 0);
  assert.ok(runner.get(old).run, "the turn is still on record");
  assert.deepEqual(live(), [old]);
});

test("a stalled harness that exited has no turn to stop, so its thread moves", async (t) => {
  const { codex, begin, idle, handoff, runner, record } = await withRunner(t);
  let exit;
  const open = codex.open;
  codex.open = async (options, ctx) => { exit = () => ctx.exited("the process exited"); return open(options, ctx); };
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang here" });
  await until(() => runner.get(old).run, "the turn");
  exit();
  const { session } = await handoff(old);
  assert.equal(record(old).replacedBy, session);
  assert.equal(record(old).cut.reason, "moved to another model by the operator");
});

test("what start would refuse is refused before the stalled turn stops", async (t) => {
  const { ctx, codex, begin, idle, handoff, stall, runner } = await withRunner(t);
  const task = await openTasks("demo", ctx.env).add({ title: "Parser" });
  const old = await begin("Fix it", { taskId: task.id });
  await idle(old);
  await runner.send(old, { text: "hang here" });
  await until(() => runner.get(old).run, "the turn");
  await stall();
  rmSync(taskStoreFile("demo", ctx.env));
  await assert.rejects(handoff(old), /Unknown task/);
  assert.equal(count(codex, "interrupt"), 0);
  assert.equal(count(codex, "close"), 0);
  assert.ok(runner.get(old).run);
});

test("a move keeps the start limits and the gap between starts", async (t) => {
  const { codex, begin, idle, handoff, runner, skip, live } = await withRunner(t, { startGapMs: 10_000, starts: { codex: 1, claude: 1 } });
  const old = await begin("Fix the parser", { model: "gpt-5.1-codex" });
  await idle(old);
  await assert.rejects(handoff(old), (e) => e.status === 429);
  skip(10_001);
  const { session: other } = await runner.start({ project: "demo", harness: "claude", place: "worktree", prompt: "Something else" });
  skip(10_001);
  await assert.rejects(handoff(old), (e) => e.status === 409 && /claude is at its limit/.test(e.message));
  assert.equal(count(codex, "close"), 0);
  // The old session gives up the codex slot it holds, so a full codex limit does not hold it back.
  const { session } = await handoff(old, "codex");
  await until(() => live().length === 2, "the old session to end");
  assert.deepEqual(live().sort(), [other, session].sort());
});

test("input that cannot reach the new session is reported in the old one's log", async (t) => {
  const { fake, codex, claude, runner, begin, idle, handoff, durable } = await withRunner(t);
  const open = claude.open;
  let release;
  claude.open = async (...args) => { await new Promise((r) => { release = r; }); return open(...args); };
  const old = await begin();
  await idle(old);
  const moving = handoff(old);
  await until(() => release, "the new session to open");
  await runner.send(old, { text: "sent mid-move" });
  const send = durable.send;
  durable.send = (id, topic, value, opts) => {
    if (opts?.dedupe?.startsWith("handoff:")) throw new Error("the log is locked");
    return send(id, topic, value, opts);
  };
  release();
  await moving;
  await until(() => fake.state.publishes.some((p) => /1 queued input did not reach claude#/.test(JSON.stringify(p))), "the report");
  assert.equal([...sends(codex), ...sends(claude)].some((text) => text.includes("sent mid-move")), false);
});

test("after a restart a direct message to the old address wakes the ended successor, not the session it replaced", async (t) => {
  const { ctx, begin, idle, handoff, record, runner } = await withRunner(t);
  const old = await begin();
  await idle(old);
  const { session } = await handoff(old);
  await until(() => record(old).status === "ended", "the old session to end");
  await idle(session);
  await runner.close(session);
  await runner.stop();
  const [codex, claude] = ["codex", "claude"].map((harness) => createFakeAdapter({ harness }));
  const second = makeRunner(ctx, [codex, claude]).runner;
  await second.boot();
  t.after(() => second.stop());
  await sendMessage({ ...ctx.cfg, peer: "operator" }, old, "one more thing");
  for (let i = 0; i < 100 && !sends(claude).length && !sends(codex).length; i++) { await second.pump(); await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(sends(claude).filter((text) => text.includes("one more thing")).length, 1);
  assert.equal(count(codex, "resume"), 0);
});

test("only the current attempt's session may take the thread over", async (t) => {
  const { ctx } = await withRunner(t);
  const old = { record: { address: "codex#00000000000000aa", harness: "codex", project: "demo", place: "worktree", permissionMode: "supervised", cwd: ctx.root, status: "idle", approvals: [] }, wake() {} };
  const attempts = [];
  let first = true;
  const moves = createHandoff({
    env: ctx.env, log() {}, durable: {}, sessions: new Map([[old.record.address, old]]), configs: new Map([["demo", ctx.cfg]]), adapterOf: () => createFakeAdapter({ harness: "claude" }), openshellStarts: () => false,
    find: () => old, save() {}, close: async () => {}, stopTurn: async () => true, cutRun: async () => {}, sessionPad: async () => "", brief: async () => "Fix it", notice: async () => {}, seeds: () => [],
    start: async (_request, _run, { probe, moveId }) => {
      if (probe) return {};
      attempts.push(moveId);
      if (first) { first = false; throw Object.assign(new Error("too slow"), { status: 504, stopped: Promise.resolve() }); }
      assert.throws(() => moves.takeOver(old.record.address, "claude#00000000000000b1", attempts[0]), /no longer holds/);
      moves.takeOver(old.record.address, "claude#00000000000000b2", moveId);
      return { session: "claude#00000000000000b2" };
    },
  });
  await assert.rejects(moves.handoff(old.record.address, TARGET), (e) => e.status === 504);
  assert.throws(() => moves.takeOver(old.record.address, "claude#00000000000000b1", attempts[0]), /no longer holds/);
  await moves.handoff(old.record.address, TARGET);
  assert.equal(old.record.replacedBy, "claude#00000000000000b2");
});

const pendingRestart = async (t, options) => {
  const ctx = await withRunner(t, options);
  const old = await ctx.begin();
  await ctx.idle(old);
  await ctx.runner.send(old, { text: "hang here" });
  await until(() => ctx.runner.get(old).run, "the turn");
  await ctx.stall();
  await ctx.runner.send(old, { text: "after the restart" });
  return { ...ctx, old };
};

test("a restart interrupts the stalled turn, then answers the queued input once on a fresh handle", async (t) => {
  const { codex, runner, record, old } = await pendingRestart(t);
  assert.deepEqual(await runner.restart(old), { status: "restarted" });
  const ops = codex.calls.map((c) => c.op);
  assert.ok(ops.indexOf("interrupt") > 0 && ops.indexOf("interrupt") < ops.indexOf("close"), ops.join(" "));
  await until(() => sends(codex).some((text) => text.includes("after the restart")) && runner.get(old).status === "idle", "the queued input");
  assert.ok(codex.calls.findIndex((c) => c.op === "resume") < codex.calls.findIndex((c) => c.op === "send" && c.text.includes("after the restart")));
  assert.equal(sends(codex).filter((text) => text.includes("after the restart")).length, 1);
  assert.equal(record(old).status, "idle");
});

test("a restart whose turn never confirms its end goes on, and the thread moves only after a later turn", async (t) => {
  const { codex, runner, handoff, stall, begin, idle, claude } = await withRunner(t, { stopWaitMs: 100 });
  const open = codex.open;
  codex.open = async (...args) => ({ ...await open(...args), interrupt: async () => {}, close: async () => {} });
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang here" });
  await until(() => runner.get(old).run, "the turn");
  await stall();
  assert.deepEqual(await runner.restart(old), { status: "restarted" });
  await until(() => runner.get(old).status === "idle", "the cut");
  await assert.rejects(handoff(old), (e) => e.status === 409 && /may still write/.test(e.message));
  assert.equal(count(claude, "open"), 0);
  await runner.send(old, { text: "go on" });
  await until(() => sends(codex).some((text) => text.includes("go on")) && runner.get(old).status === "idle", "a later turn");
  assert.equal((await handoff(old)).status, "moved");
});
