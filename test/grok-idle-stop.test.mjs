// Grok ignores asyncRewake, so a finished turn holds Stop and continues when the next inbox message arrives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { loadConfig } from "../lib/config.ts";
import { sendMessage } from "../lib/messaging.ts";
import { decideStop, stopHookRunning } from "../lib/stop.ts";
import { grokIdleHold } from "../lib/hook.mjs";

const SESSION = "aabbccddeeff0123";

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  const env = peerEnv(fake, { peer: "alice", TEMMO_SESSION: SESSION, TEMMO_STOP_POLL_MS: "5000", HOME: home });
  const cfg = loadConfig(env);
  const operator = loadConfig(peerEnv(fake, { peer: "operator", HOME: home, stateDir: env.TEMMO_STATE_DIR }));
  const clock = { t: Date.now(), slept: 0, events: [] };
  const now = () => clock.t;
  const wait = async (ms) => {
    const next = clock.events.sort((a, b) => a.at - b.at)[0];
    const step = next && next.at - clock.t <= ms ? Math.max(0, next.at - clock.t) : ms;
    clock.t += step;
    clock.slept += step;
    if (next && next.at <= clock.t) {
      clock.events.shift();
      await next.run();
    }
  };
  return { cfg, operator, clock, home, deps: { now, wait } };
}

test("grok idle hold: a message that arrives while Stop waits continues the turn", async (t) => {
  const { cfg, operator, clock, deps } = await setup(t);
  clock.events.push({ at: clock.t + 180_000, run: () => sendMessage(operator, `alice#${SESSION}`, "Um hello???") });
  const r = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false, reason: "end_turn" }, idleHold: true, ...deps });
  assert.equal(r.action, "continue");
  assert.equal(r.why, "messages");
  assert.match(r.text, /Um hello\?\?\?/);
  assert.equal(clock.slept, 180_000);
});

test("grok idle hold: an empty inbox stops when the slice ends", async (t) => {
  const { cfg, clock, deps } = await setup(t);
  assert.deepEqual(await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, idleHold: true, sliceMaxS: 30, ...deps }), { action: "stop" });
  assert.equal(clock.slept, 30_000);
});

test("grok idle hold: a message already waiting continues without a wait", async (t) => {
  const { cfg, operator, clock, deps } = await setup(t);
  await sendMessage(operator, `alice#${SESSION}`, "already here");
  const r = await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, idleHold: true, ...deps });
  assert.equal(r.why, "messages");
  assert.match(r.text, /already here/);
  assert.equal(clock.slept, 0);
});

test("without idle hold, mode off still stops at once", async (t) => {
  const { cfg, clock, deps } = await setup(t);
  assert.deepEqual(await decideStop(cfg, { host: "claude", input: { stop_hook_active: false }, ...deps }), { action: "stop" });
  assert.equal(clock.slept, 0);
});

test("grok idle hold ends when the transcript gains a user prompt", async (t) => {
  const { cfg, home, deps } = await setup(t);
  const transcript = path.join(home, "transcript.jsonl");
  writeFileSync(transcript, `${JSON.stringify({ role: "assistant", message: { content: "done" } })}\n`);
  const prev = process.env.GROK_HOOK_EVENT;
  process.env.GROK_HOOK_EVENT = "stop";
  t.after(() => { if (prev === undefined) delete process.env.GROK_HOOK_EVENT; else process.env.GROK_HOOK_EVENT = prev; });
  const pending = decideStop(cfg, {
    host: "claude",
    input: { stop_hook_active: false, reason: "end_turn", transcript_path: transcript },
    idleHold: true,
    sliceMaxS: 8,
  });
  const deadline = Date.now() + 3000;
  while (!stopHookRunning(cfg)) {
    if (Date.now() > deadline) assert.fail("Stop hook never marked itself running");
    await new Promise((r) => setTimeout(r, 20));
  }
  appendFileSync(transcript, `${JSON.stringify({ role: "user", message: { content: "typed at the terminal" } })}\n`);
  assert.deepEqual(await pending, { action: "stop" });
});

test("grok idle hold applies only to a genuine Grok turn end", () => {
  const grok = { GROK_HOOK_EVENT: "Stop" };
  assert.equal(grokIdleHold("cursor", { reason: "end_turn" }, grok), true);
  assert.equal(grokIdleHold("cursor", { reason: "channel_closed" }, grok), false);
  assert.equal(grokIdleHold("cursor", { reason: "shutdown" }, grok), false);
  assert.equal(grokIdleHold("cursor", {}, grok), false);
  assert.equal(grokIdleHold("cursor", { reason: "end_turn" }, {}), false);
  assert.equal(grokIdleHold("claude", { reason: "end_turn" }, grok), false);
});
