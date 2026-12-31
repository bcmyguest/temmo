// A runner session whose turn ends without a word about its task leaves a line from what it did, and never writes over its own.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { openTasks } from "../lib/tasks.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

// One adapter whose every turn runs `npm test`, and ends when finish() is called.
function adapterOf() {
  let ctx, runs = 0, end = () => {};
  const state = { results: 0 };
  const handle = {
    nativeId: `scripted-${randomUUID()}`,
    async send(input) {
      const runId = `r${++runs}`, threadId = `codex#${sessionLabel(handle.nativeId)}`, id = `c${runs}`;
      end = () => ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: "success" } });
      setImmediate(() => {
        ctx.emit({ type: EventType.RUN_STARTED, threadId, runId, input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] } });
        ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId: id, toolCallName: "Bash", delta: JSON.stringify({ command: "npm test" }) });
        ctx.emit({ type: EventType.TOOL_CALL_RESULT, toolCallId: id, messageId: `${id}:result`, role: "tool", content: `# pass ${runs}\n# fail 0`, metadata: { temmo: { toolCallName: "Bash", failed: false } } });
        state.results++;
      });
      return { runId };
    },
    async steer() {}, async interrupt() { end(); }, async respond() {}, async setPermissionMode() {},
    async contextUsage() { return { tokens: 1, window: 2 }; },
    resumeData: () => ({}), async close() {},
  };
  return {
    harness: "codex", state, finish: () => end(),
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) { ctx = context; return handle; },
    async resume(_record, context) { ctx = context; return handle; },
    async listModels() { return [{ id: "scripted-1", default: true }]; },
    async shutdown() {},
  };
}

test("a silent turn leaves its last check as the line; a turn that spoke keeps its own words", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const adapter = adapterOf();
  const { runner } = makeRunner(ctx, [adapter], { watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "turn one" });
  const owner = `codex#${sessionLabel(nativeId)}`;
  const tasks = openTasks("demo", ctx.env);
  await tasks.add({ id: "t", title: "T", status: "decided" });
  await tasks.update("t", { status: "building", owner });
  const line = () => tasks.get("t").now?.line?.text;
  await until(() => adapter.state.results === 1, "the first turn's check");
  adapter.finish();
  await until(() => line() === "npm test: 1 passed, 0 failed", "the derived line");
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.send(session, { text: "turn two" });
  await until(() => adapter.state.results === 2, "the second turn's check");
  await tasks.now("t", { kind: "line", by: owner, text: "fixing lint" });
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle again");
  await runner.stop();
  assert.equal(line(), "fixing lint");
  assert.deepEqual(tasks.get("t").progress, []);
});
