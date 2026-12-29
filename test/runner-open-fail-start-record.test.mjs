// When an adapter's open() throws after beforeStart wrote the starting record, that record must end: a failed
// start leaves no phantom "starting" session in the registry, whatever kind of start it was.
import test from "node:test";
import assert from "node:assert/strict";
import { sessionLabel } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";

test("an operator start whose open throws ends the starting record beforeStart wrote", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const nativeId = "native-open-failed";
  const adapter = wrapOpen(createFakeAdapter({ harness: "claude" }), async (options) => {
    await options.beforeStart(nativeId);
    throw new Error("launch failed");
  });
  const { runner } = makeRunner(ctx, [adapter], { watch: false, startTimeoutMs: 1500 });
  await runner.boot();
  try {
    const started = runner.start({ project: "demo", harness: "claude", prompt: "hello" });
    const rejected = assert.rejects(started);
    await until(() => readOwned(ctx.cfg, sessionLabel(nativeId))?.status === "ended", "the starting record to end");
    await rejected;
  } finally {
    await runner.stop();
    await fake.close();
  }
});
