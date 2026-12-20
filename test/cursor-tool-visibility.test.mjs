// Cursor's ACP sends a tool call twice: an opening tool_call with rawInput {} and a later tool_call_update carrying
// the command. The adapter must show one row per call, with the command in it. Measured against cursor-agent
// 2026.12.15 (test/helpers/fake-cursor-command.mjs replays that event order): before this, every Cursor row read
// "Terminal {}" and the operator could not see what the agent ran.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { eventProblem } from "../runner/contract.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-command.mjs");
chmodSync(CURSOR, 0o755);

function env() {
  const home = tempDir({ after }, "temmo-cursor-cmd-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  return { root, env: { PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: CURSOR } };
}

function ctxFor() {
  const events = [];
  return { events, emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal };
}

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const calls = (ctx) => ctx.events.filter((e) => e.type === EventType.TOOL_CALL_CHUNK);

test("a shell call shows its command once, from the update that carries it", async () => {
  const t = env();
  const adapter = cursorAdapter({ env: t.env });
  const ctx = ctxFor();
  const handle = await adapter.open({ project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: t.env }, ctx);
  await handle.send({ text: "shell" });
  const done = await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  assert.deepEqual(done.outcome, { type: "success" });

  const [call] = calls(ctx);
  assert.equal(calls(ctx).length, 1, "one row per tool call, not one per ACP update");
  assert.equal(call.toolCallName, "Terminal");
  assert.equal(JSON.parse(call.delta).command, "ls -1 | head -3");

  const result = ctx.events.find((e) => e.type === EventType.TOOL_CALL_RESULT);
  assert.equal(result.toolCallId, call.toolCallId);
  assert.match(result.content, /AGENTS\.md/, "the shell's stdout is the result text");
  assert.doesNotMatch(result.content, /\{"exitCode"/, "the raw output object is rendered, not dumped as JSON");
  for (const e of ctx.events) assert.equal(eventProblem(e), null, `${e.type}: ${eventProblem(e)}`);
  await handle.close();
});

test("a call that finishes without an input still gets a row its result pairs with", async () => {
  const t = env();
  const adapter = cursorAdapter({ env: t.env });
  const ctx = ctxFor();
  const handle = await adapter.open({ project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: t.env }, ctx);
  await handle.send({ text: "bare" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  const [call] = calls(ctx);
  assert.equal(calls(ctx).length, 1);
  assert.equal(call.toolCallName, "Read");
  assert.equal(call.delta, "{}");
  assert.ok(ctx.events.some((e) => e.type === EventType.TOOL_CALL_RESULT && e.toolCallId === call.toolCallId));
  await handle.close();
});

test("an approval card names the command, not an empty object", async () => {
  const t = env();
  const adapter = cursorAdapter({ env: t.env });
  const ctx = ctxFor();
  const handle = await adapter.open({ project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: t.env }, ctx);
  await handle.send({ text: "ask" });
  const asked = await until(() => ctx.events.find((e) => e.name === "temmo.approval-requested"), "approval card");
  // The real CLI's request_permission carries the command in the title and an empty rawInput (probe, 2026-12-20).
  assert.match(asked.value.summary, /ls -1 \| head -3/);
  assert.doesNotMatch(asked.value.summary, /\{\}/);
  await handle.respond(asked.value.interruptId, { behavior: "allow" });
  await until(() => ctx.events.find((e) => e.type === EventType.RUN_FINISHED), "RUN_FINISHED");
  await handle.close();
});
