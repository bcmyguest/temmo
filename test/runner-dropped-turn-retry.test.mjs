// A turn that ends on a dropped model connection is resent by the runner: the same input goes back to the harness,
// the bus carries a notice per resend, and the retried turn's reply reaches the session like any other. Without the
// resend the failed input sits until the operator sends it again.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { DROPPED_TURN_RETRIES, droppedConnection, retryDroppedTurn } from "../lib/turn-retry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

async function context(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  return { ctx, fake };
}

// The fake adapter whose first `dropTimes` sends end the run with a dropped-connection error; later sends run for real.
function dropAdapter(base, dropTimes) {
  const sent = [];
  let attempt = 0;
  const adapter = wrapOpen(base, async (options, ctx, open) => {
    const handle = await open(options, ctx);
    return {
      ...handle,
      async send(input) {
        attempt += 1;
        sent.push(input.text);
        if (attempt > dropTimes) return handle.send(input);
        const runId = `dropped-${attempt}`;
        const threadId = `codex#${sessionLabel(handle.nativeId)}`;
        ctx.emit({ type: EventType.RUN_STARTED, threadId, runId, input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] } });
        ctx.emit({ type: EventType.RUN_ERROR, message: "TypeError: fetch failed", metadata: { temmo: { runId } } });
        return { runId };
      },
    };
  });
  return { adapter, sent };
}

const notices = (fake) => fake.state.publishes.filter((p) => p.message.includes("resending the turn"));

test("droppedConnection reads the words each CLI says when the model connection drops", () => {
  for (const message of [
    "TypeError: fetch failed",
    "claude session failed: socket hang up",
    "read ECONNRESET",
    "SocketError: other side closed",
    "Connection error.",
    "TypeError: terminated",
    "error decoding response body",
    "stream closed before the reply finished",
  ]) assert.equal(droppedConnection(message), true, message);
  for (const message of [
    "not logged in",
    "usage limit reached: daily bandwidth reached",
    "request too large: prompt is too long",
    "I can't help with that",
    "OpenCode run failed",
    "", undefined, null,
  ]) assert.equal(droppedConnection(message), false, String(message));
});

test("retryDroppedTurn resends only a dropped, uncut turn of a plain session", () => {
  const plain = { builder: false, patternRun: false, retries: 0 };
  assert.equal(retryDroppedTurn({ dropped: true }, plain), true);
  assert.equal(retryDroppedTurn({ dropped: true, cut: true }, plain), false);
  assert.equal(retryDroppedTurn({ outcome: "error" }, plain), false);
  assert.equal(retryDroppedTurn(null, plain), false);
  assert.equal(retryDroppedTurn({ dropped: true }, { ...plain, builder: true }), false);
  assert.equal(retryDroppedTurn({ dropped: true }, { ...plain, patternRun: true }), false);
  assert.equal(retryDroppedTurn({ dropped: true }, { ...plain, retries: DROPPED_TURN_RETRIES }), false);
  assert.equal(retryDroppedTurn({ dropped: true }, { ...plain, retries: DROPPED_TURN_RETRIES - 1 }), true);
});

test("a turn that ends on a dropped model connection is resent and its reply arrives", async (t) => {
  const { ctx, fake } = await context(t);
  const { adapter, sent } = dropAdapter(createFakeAdapter({ harness: "codex" }), 1);
  // A short backoff keeps the test fast while still exercising the wait before the resend.
  const { runner } = makeRunner(ctx, [adapter], { droppedRetryMs: 5 });
  t.after(() => runner.stop());
  await runner.boot();
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
  // The runner resends the dropped turn to the harness instead of leaving the input undelivered.
  await until(() => sent.length === 2 && sent[0] === sent[1], "the dropped turn to be resent");
  await until(() => notices(fake).length === 1, "the resend notice on the bus");
  // The retried turn's reply reaches the app on the bus, and the session ends idle for the CLI.
  await until(() => fake.state.publishes.some((p) => p.message.includes("echo:")), "the retried turn's reply");
  await until(() => runner.get(session).status === "idle", "the session idle");
  const record = readOwned(ctx.cfg, sessionLabel(nativeId));
  assert.equal(record.status, "idle");
  assert.equal(record.run, null);
});

test("a turn that keeps dropping is resent only a bounded number of times", async (t) => {
  const { ctx, fake } = await context(t);
  const { adapter, sent } = dropAdapter(createFakeAdapter({ harness: "codex" }), Infinity);
  const { runner } = makeRunner(ctx, [adapter], { droppedRetryMs: 5 });
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
  const resends = 1 + DROPPED_TURN_RETRIES;
  await until(() => sent.length === resends && notices(fake).length === DROPPED_TURN_RETRIES, "the bounded resends");
  await until(() => runner.get(session).status === "idle", "the session idle");
  assert.equal(sent.length, resends);
  assert.equal(notices(fake).length, DROPPED_TURN_RETRIES);
});