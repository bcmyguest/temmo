// A handoff that cuts a running turn resends the message that turn was working on to the new session, ahead of the
// queued inputs, with one fixed note line: only the operator's own words resend, at most once per move.
import test from "node:test";
import assert from "node:assert/strict";
import { openDurable } from "../lib/durable.ts";
import { sendMessage } from "../lib/messaging.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { MOVE_RESEND_NOTE as NOTE } from "../runner/move-resend.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const BACK = "claude:claude-opus-5";
const CUT_REASON = "moved to another model by the operator";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);

async function withRunner(t, { watch = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const codex = createFakeAdapter({ harness: "codex" });
  const claude = createFakeAdapter({ harness: "claude" });
  let skew = 0;
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable, env: ctx.env, startGapMs: 0, watch, pumpMs: 0, now: () => Date.now() + skew,
  });
  await runner.boot();
  t.after(() => runner.stop());
  const begin = async (prompt = "Fix the parser") => {
    const { session } = await runner.start({ project: "demo", harness: "codex", place: "worktree", prompt });
    await until(() => sends(codex).length, "the first turn");
    return session;
  };
  const record = (address) => readOwned(ctx.cfg, address.split("#")[1]);
  const idle = (address) => until(() => record(address).status === "idle" && !record(address).run && runner.get(address).status === "idle", `${address} idle`);
  const handoff = async (address, target = TARGET) => {
    for (let i = 0; ; i++) {
      try { return await runner.handoff(address, target); } catch (error) {
        if (i > 200 || !/finishing its turn/.test(error.message)) throw error;
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  };
  // Lets the stall watchdog find the running turn silent, so the move can cut it.
  const stall = async () => { skew += 31 * 60_000; await runner.pump(); };
  const answer = async (address) => {
    for (const card of runner.get(address)?.approvals ?? []) await runner.respond(address, card.id, { decision: "allow" });
  };
  // Idle held across consecutive polls, answering cards as they appear: a resent turn would start within
  // milliseconds of the previous one ending, so a gap between turns can never pass for settled.
  const settle = async (address) => {
    let calm = 0;
    for (let i = 0; i < 500 && calm < 30; i++) {
      for (const card of runner.get(address)?.approvals ?? []) void runner.respond(address, card.id, { decision: "allow" }).catch(() => {});
      calm = runner.get(address)?.status === "idle" && !record(address).run && record(address).status === "idle" ? calm + 1 : 0;
      await new Promise((r) => setTimeout(r, 10));
    }
    return calm >= 30;
  };
  return { ctx, codex, claude, runner, begin, record, idle, handoff, stall, answer, settle };
}

test("a cut turn's message is resent to the new session with the note line", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, answer, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm build", operator: true });
  await until(() => runner.get(old).approvals.length, "the approval");
  await stall();
  const moved = await handoff(old);
  // The digest carries the old prompt's "approve:" line, so the new session's first turn asks for approval too.
  const [card] = await until(() => runner.get(moved.session).approvals.length && runner.get(moved.session).approvals, "the new session's approval");
  await runner.respond(moved.session, card.id, { decision: "allow" });
  const resent = `${NOTE}\n\napprove: rm build`;
  await until(() => sends(claude).some((text) => text.includes(resent)), "the resent message");
  assert.equal(record(old).cut.reason, CUT_REASON);
  const send = sends(claude).find((text) => text.includes(resent));
  assert.equal(send.split(NOTE).length, 2, "exactly one note line");
  await answer(moved.session);
});

test("the resent message goes ahead of the inputs queued behind it, in order", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, answer, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm build", operator: true });
  await until(() => runner.get(old).approvals.length, "the approval");
  await runner.send(old, { text: "queued behind the move", steer: false, operator: true });
  await stall();
  const moved = await handoff(old);
  // The resent message is its own turn and, carrying "approve:", raises a card that gates the queued input behind it.
  await until(() => {
    for (const card of runner.get(moved.session)?.approvals ?? []) void runner.respond(moved.session, card.id, { decision: "allow" }).catch(() => {});
    return sends(claude).some((text) => text.includes("queued behind the move"));
  }, "the queued input");
  const all = sends(claude).join("\n");
  assert.ok(all.indexOf(NOTE) < all.indexOf("queued behind the move"), "the resend leads the queue");
  assert.equal(sends(claude).filter((text) => text.includes("queued behind the move")).length, 1, "the queued input once");
  assert.equal(record(old).cut.reason, CUT_REASON);
  await answer(moved.session);
});

test("a turn that ended by itself resends nothing", async (t) => {
  const { claude, runner, begin, idle, handoff, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  assert.equal(record(old).heldTurn, undefined, "an idle turn holds nothing");
  const moved = await handoff(old);
  await until(() => sends(claude).length, "the new session's first turn");
  await idle(moved.session);
  assert.equal(sends(claude).some((text) => text.includes(NOTE)), false, "nothing is resent");
  assert.equal(record(old).cut, undefined, "an idle move cuts no turn");
});

test("a turn the operator interrupted before the move resends nothing", async (t) => {
  const { claude, runner, begin, idle, handoff, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang on the parser", operator: true });
  await until(() => runner.get(old).run, "the turn");
  await runner.interrupt(old);
  await idle(old);
  assert.equal(record(old).heldTurn, undefined, "the interrupted turn holds nothing");
  const moved = await handoff(old);
  await until(() => sends(claude).length, "the new session's first turn");
  assert.equal(sends(claude).some((text) => text.includes(NOTE)), false, "nothing is resent");
  assert.equal(record(old).cut, undefined, "an idle move cuts no turn");
});

test("a cut turn that was a peer message resends nothing", async (t) => {
  const { ctx, claude, runner, begin, idle, handoff, stall, record } = await withRunner(t, { watch: true });
  const old = await begin();
  await idle(old);
  await sendMessage({ ...ctx.cfg, peer: "runner" }, old, "hang on it");
  await until(() => runner.get(old).run, "the peer turn");
  await stall();
  const moved = await handoff(old);
  await until(() => sends(claude).length, "the new session's first turn");
  assert.equal(record(old).cut.reason, CUT_REASON, "the move did cut the turn");
  assert.equal(sends(claude).some((text) => text.includes(NOTE)), false, "a peer message never resends");
});

test("a thread moved twice resends the same message, never a doubled note", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, answer, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm build", operator: true });
  await until(() => runner.get(old).approvals.length, "the approval");
  await stall();
  const b = (await handoff(old)).session;
  const resent = `${NOTE}\n\napprove: rm build`;
  // Answer B's digest card so the resent message becomes B's running turn; leave that turn running for the next move.
  const [card1] = await until(() => runner.get(b).approvals.length && runner.get(b).approvals, "B's approval");
  await runner.respond(b, card1.id, { decision: "allow" });
  await until(() => sends(claude).includes(resent), "the resent message at B");
  await stall();
  const c = (await handoff(b, BACK)).session;
  const [card2] = await until(() => runner.get(c).approvals.length && runner.get(c).approvals, "C's approval");
  await runner.respond(c, card2.id, { decision: "allow" });
  await until(() => sends(claude).filter((text) => text === resent).length >= 2, "the resent message at C");
  assert.equal(record(b).cut.reason, CUT_REASON, "the second move cut B's turn");
  assert.equal(sends(claude).every((text) => text.split(NOTE).length <= 2), true, "no send carries a doubled note");
  await answer(c);
});

test("a cut turn started by a runner notice resends nothing", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, record, settle } = await withRunner(t);
  const old = await begin();
  await idle(old);
  // Exactly what the runner's own notices pass: no operator stamp, because they are the runner's words, not the operator's.
  // The "approve:" line keeps the turn running on a card, so the cut has a turn to cut and the heir's first turn stays answerable.
  await runner.send(old, { text: "approve: rm build" });
  await until(() => runner.get(old).approvals.length, "the approval");
  await stall();
  const moved = await handoff(old);
  assert.ok(await settle(moved.session), "the new session settled");
  assert.equal(record(old).cut.reason, CUT_REASON, "the move did cut the turn");
  assert.equal(sends(claude).some((text) => text.includes(NOTE)), false, "a runner notice never resends");
});

test("a cut turn started by a slash command resends nothing", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, record, settle } = await withRunner(t);
  const old = await begin();
  await idle(old);
  // A command-flagged input whose turn stays running on a card; the stamp is the operator's, so only the command gate can stop the resend.
  await runner.send(old, { text: "approve: rm build", command: true, operator: true });
  await until(() => runner.get(old).approvals.length, "the approval");
  await stall();
  const moved = await handoff(old);
  assert.ok(await settle(moved.session), "the new session settled");
  assert.equal(record(old).cut.reason, CUT_REASON, "the move did cut the turn");
  assert.equal(sends(claude).some((text) => text.includes(NOTE)), false, "a command never resends as a sentence");
});
