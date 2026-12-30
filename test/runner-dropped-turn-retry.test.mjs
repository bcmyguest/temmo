// A turn that ends on a dropped model connection is resent by the runner: the same input goes back to the harness,
// the bus carries a notice per resend, and the retried turn's reply reaches the session like any other. Without the
// resend the failed input sits until the operator sends it again.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { parseWireEnvelope } from "../lib/agui.ts";
import { sessionLabel } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { DROPPED_TURN_RETRIES, droppedConnection, retryDroppedTurn } from "../lib/turn-retry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

async function context(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  return { ctx, fake };
}

// The fake adapter whose first `dropTimes` sends end the run with a dropped-connection error; later sends run for real.
// With `tool`, each dropped run first calls a tool.
function dropAdapter(base, dropTimes, { tool = false } = {}) {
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
        if (tool) ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId: `${runId}:tool`, toolCallName: "shell", delta: "{}" });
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
    "the subprocess was terminated by the user",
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

test("a dropped turn that had run a tool is asked to go on, not sent its input again", async (t) => {
  const { ctx } = await context(t);
  const { adapter, sent } = dropAdapter(createFakeAdapter({ harness: "codex" }), 1, { tool: true });
  const { runner } = makeRunner(ctx, [adapter], { droppedRetryMs: 5 });
  t.after(() => runner.stop());
  await runner.boot();
  await runner.start({ project: "demo", harness: "codex", prompt: "deploy it once" });
  await until(() => sent.length === 2, "the second attempt");
  assert.match(sent[0], /deploy it once/);
  assert.doesNotMatch(sent[1], /deploy it once/);
  assert.match(sent[1], /Check what that turn already did/);
});

test("a Stop during the wait calls off the resend, and the next message still runs", async (t) => {
  const { ctx, fake } = await context(t);
  const { adapter, sent } = dropAdapter(createFakeAdapter({ harness: "codex" }), 1);
  const { runner } = makeRunner(ctx, [adapter], { droppedRetryMs: 600_000 });
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
  await until(() => notices(fake).length === 1, "the resend notice");
  assert.deepEqual(await runner.interrupt(session), { status: "interrupting" });
  await runner.send(session, { text: "second" });
  await until(() => sent.length === 2, "the next message");
  assert.match(sent[1], /second/);
});

test("a spawned child that recovers reports only its result to its parent", async (t) => {
  const { ctx, fake } = await context(t);
  gitRepo(ctx.root);
  const parentAdapter = createFakeAdapter({ harness: "claude" });
  const { adapter, sent } = dropAdapter(createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } }), 1);
  const { runner } = makeRunner(ctx, [parentAdapter, adapter], { droppedRetryMs: 5 });
  t.after(() => runner.stop());
  await runner.boot();
  const parent = (await runner.start({ project: "demo", harness: "claude", prompt: "parent", place: "folder", system: false })).session;
  const child = (await runner.start({ project: "demo", harness: "codex", prompt: "child work", place: "folder", system: false, managed: true, parent, spawn: true })).session;
  const reports = () => fake.state.publishes.map((p) => parseWireEnvelope(p.message)).filter((e) => e?.kind === "msg" && e.toSession === parent.split("#")[1] && e.body.includes(child));
  await until(() => sent.length === 2 && reports().length > 0, "the child's report");
  await until(() => runner.get(child).status === "idle", "the child idle");
  assert.equal(reports().length, 1);
  assert.doesNotMatch(reports()[0].body, /fetch failed/);
});
