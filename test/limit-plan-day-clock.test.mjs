// The day-aware reset clock: when a reset falls on another day, the wait line and the option's description carry its
// weekday ("Fri 10:01"); a reset later today keeps the bare clock. The line is driven through alertLimit's own auto
// wait branch, so the cards and the plan are the code's, never hand-written.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { alertLimit } from "../lib/limit-alert.ts";
import { resetDayClock, waitDescription } from "../lib/limit-plan.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

// Local 2027-01-15 is a Friday; the plan fires one minute after the 10:00 reset.
const RESETS = new Date(2027, 0, 15, 10, 0, 0).getTime();
const DUE = RESETS + 60_000;
const YESTERDAY = new Date(2027, 0, 14, 9, 0, 0).getTime();
const SAME_DAY = new Date(2027, 0, 15, 9, 0, 0).getTime();
const KNOWN = { window: "five_hour", windowName: "5-hour", resetsAt: RESETS, wording: true, verified: true, source: "test" };

test("resetDayClock carries the weekday for another day and stays bare for today", () => {
  assert.equal(resetDayClock(DUE, YESTERDAY), "Fri 10:01");
  assert.equal(resetDayClock(DUE, SAME_DAY), "10:01");
});

test("the option's description carries the weekday only with a clock to compare against", () => {
  assert.equal(waitDescription({ resetsAt: RESETS }), "Continues by itself at 10:01");
  assert.equal(waitDescription({ resetsAt: RESETS }, YESTERDAY), "Continues by itself at Fri 10:01");
  assert.equal(waitDescription({ resetsAt: RESETS }, SAME_DAY), "Continues by itself at 10:01");
  assert.equal(waitDescription({ resetsAt: null }), "You continue it yourself");
});

// A scratch HOME whose defaults choose the wait action, and a fake bus: the automatic report's own outside world.
async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ limitAction: "wait" }));
  const env = peerEnv(fake, { peer: "alice", HOME: home, XDG_CONFIG_HOME: startInFolder(home), PATH: tempDir(t, "no-bin-") });
  return { fake, env, cfg: loadConfig(env) };
}

const report = (s, now) => alertLimit({ ...s.cfg, session: "aabbccddeeff0011" },
  { harness: "claude", limit: KNOWN, env: s.env, now, auto: true, start: async () => { throw new Error("wait must not start anything"); }, listed: async () => ({}), available: () => [] });
const waitLineOf = (s) => s.fake.state.publishes.map((p) => p.message).find((m) => m.startsWith("Usage limit:"));

test("the wait line carries the weekday when the reset falls on another day", async (t) => {
  const s = await setup(t);
  assert.equal((await report(s, YESTERDAY)).status, "waiting");
  const line = waitLineOf(s);
  assert.ok(line?.includes("continues at Fri 10:01."), `the line says the weekday: ${line}`);
});

test("the wait line stays bare for a reset later today", async (t) => {
  const s = await setup(t);
  assert.equal((await report(s, SAME_DAY)).status, "waiting");
  const line = waitLineOf(s);
  assert.ok(line?.includes("continues at 10:01."), `the line keeps the bare clock: ${line}`);
  assert.ok(!/at \w{3} 10:01/.test(line ?? ""), "no weekday for a reset later today");
});
