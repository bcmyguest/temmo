// A move that cuts a stalled turn forwards the operator message the cut turn was working on to the new session, and a
// move that fails does not spend the 10 s gap between starts (runner/handoff.ts, runner/runner.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { openDurable } from "../lib/durable.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);
// A turn of its own: the handoff context rides in the opening send, so a forwarded message is one without that note.
const ownTurns = (adapter, text) => sends(adapter).filter((t) => t.includes(text) && !t.includes("moved this thread"));

async function withRunner(t, { codex: codexOptions = {}, claude: claudeOptions = {}, startGapMs = 0 } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const codex = createFakeAdapter({ harness: "codex", ...codexOptions });
  const claude = createFakeAdapter({ harness: "claude", ...claudeOptions });
  let skew = 0;
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", codex], ["claude", claude]]), durable, env: ctx.env, startGapMs, watch: false, pumpMs: 0, now: () => Date.now() + skew,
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
  // Lets the stall watchdog find the running turn silent.
  const stall = async () => { skew += 31 * 60_000; await runner.pump(); };
  return { ctx, codex, claude, runner, begin, record, idle, handoff, stall, skip: (ms) => { skew += ms; } };
}

test("a move that cuts a stalled turn forwards the operator message the cut turn was working on", async (t) => {
  const { claude, runner, begin, idle, handoff, stall, record } = await withRunner(t);
  const old = await begin();
  await idle(old);
  await runner.send(old, { text: "approve: rm -rf build" });
  await until(() => runner.get(old).approvals.length, "the approval");
  await stall();
  const { session } = await handoff(old);
  assert.equal(record(old).cut.reason, "moved to another model by the operator");
  // The fake also asks for approval on the digest's "approve:" line; answering it frees the new session's first turn.
  const [card] = await until(() => runner.get(session).approvals.length && runner.get(session).approvals, "the new session's own approval");
  await runner.respond(session, card.id, { decision: "allow" });
  // The cut turn's message arrives as a turn of its own, not only inside the handoff context.
  await until(() => ownTurns(claude, "approve: rm -rf build").length, "the cut turn's message at the new session");
  assert.equal(ownTurns(claude, "approve: rm -rf build").length, 1);
  assert.ok(session);
});

test("a failed move does not count against the 10 s start gap", async (t) => {
  const { codex, runner, begin, idle, handoff, skip } = await withRunner(t, { startGapMs: 10_000, claude: { openError: "claude is not logged in" } });
  const old = await begin();
  await idle(old);
  skip(10_001);
  await assert.rejects(handoff(old), /claude is not logged in/);
  // The failed move left the gap as it was, so another start passes at once instead of a 429.
  const { session } = await runner.start({ project: "demo", harness: "codex", place: "worktree", prompt: "Something else" });
  await until(() => sends(codex).some((text) => text.includes("Something else")), "the next start");
  assert.ok(session);
});