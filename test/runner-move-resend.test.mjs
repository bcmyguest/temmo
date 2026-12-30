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
  return { ctx, codex, claude, runner, begin, record, idle, handoff, stall, answer };
}

test("a cut turn's message is resent to the new session with the note line", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, answer, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm build" });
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