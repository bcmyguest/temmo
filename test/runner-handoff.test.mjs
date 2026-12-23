// The operator moves a solo thread to another harness or model (runner/handoff.ts): one session writes the worktree at a
// time, a failed start leaves the old session answering, and input queued during the move reaches the new session once.
import test from "node:test";
import assert from "node:assert/strict";
import { openDurable } from "../lib/durable.ts";
import { sendMessage } from "../lib/messaging.ts";
import { runnerRequest, runnerSocket } from "../lib/runner-request.ts";
import { listOwned, readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl } from "../runner/control.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);
const count = (adapter, op) => adapter.calls.filter((c) => c.op === op).length;

async function withRunner(t, { codex: codexOptions = {}, claude: claudeOptions = {}, watch = false, startTimeoutMs } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const codex = createFakeAdapter({ harness: "codex", ...codexOptions });
  const claude = createFakeAdapter({ harness: "claude", ...claudeOptions });
  let skew = 0;
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch, pumpMs: 0, now: () => Date.now() + skew, ...(startTimeoutMs ? { startTimeoutMs } : {}),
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
  return { fake, ctx, codex, claude, runner, begin, record, idle, handoff, stall };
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
  const { claude, codex, runner, begin, idle, handoff, record } = await withRunner(t, { startTimeoutMs: 100 });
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
