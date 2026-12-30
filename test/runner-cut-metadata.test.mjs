// An adapter event that carries neither a runId nor temmo metadata — the cancelled APPROVAL_RESOLVED the real codex
// adapter emits when an interrupt cancels a pending approval — must not make a cut throw: while a move cuts a turn,
// the cut turn still ends, its approval card still closes, and the move still completes.
import test from "node:test";
import assert from "node:assert/strict";
import { EventType } from "@ag-ui/core";
import { openDurable } from "../lib/durable.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { APPROVAL_RESOLVED } from "../runner/contract.ts";
import { HANDOFF_CUT as CUT_REASON } from "../runner/handoff.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);

// Wraps an adapter's open so the handle's interrupt() — the move's cut — emits late() first: an event with neither a
// runId nor temmo metadata, the shape the real codex adapter emits when an interrupt cancels a pending approval.
function emitLateOnInterrupt(adapter, late) {
  const open = adapter.open;
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    const interrupt = handle.interrupt;
    handle.interrupt = async (...args) => {
      ctx.emit(late());
      return interrupt(...args);
    };
    return handle;
  };
}

async function withRunner(t, { late = null } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const codex = createFakeAdapter({ harness: "codex" });
  if (late) emitLateOnInterrupt(codex, late);
  const claude = createFakeAdapter({ harness: "claude" });
  let skew = 0;
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable, env: ctx.env, startGapMs: 0, pumpMs: 0, now: () => Date.now() + skew,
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
  return { ctx, codex, claude, runner, begin, record, idle, handoff, stall, settle };
}

test("a move cut through a metadata-less approval resolution still ends the cut turn and closes its card", async (t) => {
  // The card's interruptId is only known once the card is up, so the resolution event is built when the interrupt fires.
  let interruptId = null;
  const { claude, runner, begin, idle, handoff, stall, settle, record } = await withRunner(t, {
    late: () => ({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId, status: "cancelled", reason: "cancelled" } }),
  });
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm build", operator: true });
  await until(() => runner.get(old).approvals.length, "the approval");
  // The control view strips the interruptId, so the resolution takes the card's from the record the runner keeps.
  interruptId = record(old).approvals[0].interruptId;
  await stall();
  const moved = await handoff(old);
  assert.equal(record(old).cut.reason, CUT_REASON, "the move did cut the turn");
  assert.equal(record(old).status, "idle", "the cut turn finished");
  assert.ok(!record(old).run, "the cut turn left no run open");
  assert.deepEqual(record(old).approvals, [], "the approval card closed");
  await until(() => sends(claude).length, "the new session's first turn");
  assert.ok(await settle(moved.session), "the new session settled");
});

test("a move cut through a metadata-less text chunk still ends the cut turn", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, record } = await withRunner(t, {
    late: () => ({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m-late", role: "assistant", delta: "a chunk with no runId" }),
  });
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "hang on the parser", operator: true });
  await until(() => runner.get(old).run, "the turn");
  await stall();
  await handoff(old);
  assert.equal(record(old).cut.reason, CUT_REASON, "the move did cut the turn");
  assert.equal(record(old).status, "idle", "the cut turn finished");
  assert.ok(!record(old).run, "the cut turn left no run open");
  await until(() => sends(claude).length, "the new session's first turn");
});
