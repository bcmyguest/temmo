// A move that fails does not spend the 10 s gap between starts (runner/start-gap.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { openDurable } from "../lib/durable.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { createStartGap } from "../runner/start-gap.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const TARGET = "claude:claude-opus-5-5";
const sends = (adapter) => adapter.calls.filter((c) => c.op === "send").map((c) => c.text);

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
  return { ctx, codex, claude, runner, begin, record, idle, handoff, skip: (ms) => { skew += ms; } };
}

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

test("a failed move gives the gap back only while no other start took it", () => {
  let at = 100_000;
  const gap = createStartGap(10_000, () => at);
  gap.take("move");
  assert.equal(gap.left(), 10_000);
  gap.release("other");
  assert.equal(gap.left(), 10_000);
  gap.release("move");
  assert.ok(gap.left() <= 0);
  gap.take("move");
  at += 10_000;
  gap.take();
  gap.release("move");
  assert.equal(gap.left(), 10_000);
});
