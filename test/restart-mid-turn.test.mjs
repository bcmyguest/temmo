// A runner restart in the middle of a turn: the record says running with a run whose end event will never come.
// Boot's recovery must cut that run so the thread leaves Working, and the thread must take new input after it.
import assert from "node:assert/strict";
import test from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

test("a runner restart in the middle of a turn leaves the thread working no more", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const first = makeRunner(ctx, [adapter]).runner;
  await first.boot();
  const { session, nativeId } = await first.start({ project: "demo", harness: "codex", prompt: "hang" });
  await until(() => first.get(session).status === "running" && first.get(session).run, "a run in flight");
  const label = sessionLabel(nativeId);
  assert.equal(readOwned(ctx.cfg, label).status, "running", "the record shows the turn before the restart");
  await first.stop();
  assert.equal(readOwned(ctx.cfg, label).status, "running", "a stop leaves the record as it stands; only the restart settles it");

  const second = createFakeAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [second]);
  t.after(() => runner.stop());
  await runner.boot();
  // The recovered workflow re-runs the cut run.wait and ends the run: the record leaves running, and it stays reopenable.
  await until(() => readOwned(ctx.cfg, label).status !== "running", "the thread leaving working", 15_000);
  const record = readOwned(ctx.cfg, label);
  assert.equal(record.status, "idle", "a restart cuts the run; the workflow lives on for the next input");
  assert.equal(record.run, null);

  const address = `codex#${label}`;
  await runner.send(address, { text: "are you there?" });
  await until(() => second.calls.some((c) => c.op === "send" && /are you there\?/.test(c.text)), "the new input reaching the thread", 15_000);
  await until(() => fake.state.publishes.some((m) => /echo: are you there\?/.test(m.message ?? "")), "the turn after the restart finishing", 15_000);
});
